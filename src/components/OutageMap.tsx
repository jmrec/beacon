import { cn } from "cn";
import {
  Cable,
  Layers,
  Map as MapIcon,
  Scan,
  Settings2,
  X,
  ZapOff,
} from "lucide-react";
import type {
  DataDrivenPropertyValueSpecification,
  MapLayerMouseEvent,
  Map as MapLibreMap,
} from "maplibre-gl";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { psgcToTileId, tileIdToPsgc } from "#/lib/psgc.ts";
import type { OutageFeed, OutagePeriod } from "#/outages/types.ts";
import type { Pcode } from "#/resolver/area-types.ts";
import { getPeriodLabel } from "../outages/outage-period";
import { getUtility } from "../outages/utilities";
import AreaPeek, { AreaStatusLine, type PeekedArea } from "./AreaPeek";
import AreaSheet, { type MapHighlight } from "./AreaSheet";
import {
  type AreaOverlayCounts,
  type AreaOverlayOutage,
  type AreaOverlayPartial,
  aggregateOverlay,
  type CountMap,
  tallyColor,
} from "./area-overlay";
import {
  type AdminLevel,
  addBenguetSource,
  BENGUET_SOURCE,
  boundsForUtility,
  CENTER,
  cityNameFor,
  DARK_STYLE_URL,
  LEVELS,
  LIGHT_STYLE_URL,
  type PcodeKey,
  PHILIPPINES_BOUNDS,
  provinceNameFor,
  utilityFilterForLevel,
} from "./benguet-map.ts";
import {
  type FeederCoverage,
  feederCoverage,
  useMappedBarangays,
} from "./feeders.ts";
import {
  hydrateMapSettings,
  setMapSetting,
  useMapSettings,
} from "./map-settings.ts";
import { setSetting, useSettings } from "./settings.ts";
import {
  affectedPcodesOf,
  areaLevelOf,
  currentAreaNode,
  isAreaNode,
  pcodeAtLevel,
  pushNode,
  type SheetNode,
} from "./sheet.ts";
import UnresolvedAreas from "./UnresolvedAreas";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "./ui/card";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { MapControls, Map as MapView, useMap } from "./ui/map";
import { Separator } from "./ui/separator";
import { Skeleton } from "./ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "./ui/tooltip";
import { useIsMobile } from "./use-is-mobile";
import { useUtilityGeo } from "./use-utility-geo.ts";

const MAP_ID = {
  source: BENGUET_SOURCE,
  boundaryFill: (level: AdminLevel) => `${level}-boundary-fill`,
  boundaryOutline: (level: AdminLevel) => `${level}-boundary-outline`,
  outageFill: (level: AdminLevel) => `${level}-area-fill`,
  selectOutline: (level: AdminLevel) => `${level}-select-outline`,
  selectHalo: (level: AdminLevel) => `${level}-select-halo`,
  selectShadow: (level: AdminLevel) => `${level}-select-shadow`,
  mineHalo: (level: AdminLevel) => `${level}-mine-halo`,
  mineOutline: (level: AdminLevel) => `${level}-mine-outline`,
  serviceAreaOutline: "service-area-outline",
} as const;

const CUSTOM_LAYER_IDS = new Set([
  ...LEVELS.flatMap((level) => [
    MAP_ID.boundaryFill(level.id),
    MAP_ID.boundaryOutline(level.id),
    MAP_ID.outageFill(level.id),
    MAP_ID.selectOutline(level.id),
    MAP_ID.selectHalo(level.id),
    MAP_ID.selectShadow(level.id),
    MAP_ID.mineHalo(level.id),
    MAP_ID.mineOutline(level.id),
    highlightFillId(level.id),
  ]),
  MAP_ID.serviceAreaOutline,
]);

const OVERLAY_OPACITY: Record<AdminLevel, number> = {
  province: 0.35,
  city: 0.45,
  barangay: 0.4,
};

const INITIAL_ZOOM = 12;
const MAX_ZOOM = 16;

const FOCUS_DELAY_MS = 250;
const FOCUS_PADDING = 48;
const FOCUS_MAX_ZOOM = 14;

type Bounds = [[number, number], [number, number]];

function highlightBounds(
  highlight: MapHighlight,
  areaBounds?: Record<string, number[]>,
): Bounds | null {
  let out: Bounds | null = null;
  for (const pcode of highlight.pcodes) {
    const b = areaBounds?.[pcode];
    if (!b) continue;
    out = out
      ? [
          [Math.min(out[0][0], b[0]), Math.min(out[0][1], b[1])],
          [Math.max(out[1][0], b[2]), Math.max(out[1][1], b[3])],
        ]
      : [
          [b[0], b[1]],
          [b[2], b[3]],
        ];
  }
  return out;
}

function sheetPadding(map: MapLibreMap) {
  const pad = {
    top: FOCUS_PADDING,
    bottom: FOCUS_PADDING,
    left: FOCUS_PADDING,
    right: FOCUS_PADDING,
  };
  const sheet = document.querySelector('[data-slot="sheet-content"]');
  if (!sheet) return pad;
  const box = map.getContainer().getBoundingClientRect();
  const cover = sheet.getBoundingClientRect();
  if (cover.top > box.top + 1) {
    pad.bottom += Math.min(box.bottom - cover.top, box.height / 2);
  } else {
    pad.right += Math.min(box.right - cover.left, box.width / 2);
  }
  return pad;
}

function fitHighlight(map: MapLibreMap, bounds: Bounds) {
  map.fitBounds(bounds, {
    padding: sheetPadding(map),
    maxZoom: FOCUS_MAX_ZOOM,
    duration: 600,
  });
}

const MAP_BUTTON =
  "flex size-8 cursor-pointer items-center justify-center bg-background transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset dark:hover:bg-accent/40 [&_svg]:size-4";

function MapButton({
  pressed,
  className,
  ...props
}: React.ComponentProps<"button"> & { pressed?: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      className={cn(
        MAP_BUTTON,
        pressed &&
          "bg-(--lagoon-deep) text-white hover:brightness-90 dark:bg-(--lagoon) dark:text-slate-950 dark:hover:bg-(--lagoon)/85",
        className,
      )}
      {...props}
    />
  );
}

const MAP_BUTTON_FRAME = "rounded-md border shadow-sm";

function MapSkeleton() {
  return (
    <output aria-live="polite" className="absolute inset-0 z-10 bg-background">
      <Skeleton className="absolute inset-0 rounded-none opacity-60" />
      <div className="absolute inset-0 flex items-center justify-center">
        <div className="flex flex-col items-center gap-2 text-muted-foreground">
          <MapIcon aria-hidden="true" className="size-8 animate-pulse" />
          <span className="text-sm font-medium">Loading the outage map…</span>
        </div>
      </div>
    </output>
  );
}

// A new key refits even for the same area.
export interface FitArea {
  pcode: string;
  key: number;
}

function FitToArea({
  area,
  areaBounds,
}: {
  area: FitArea | null;
  areaBounds?: Record<string, number[]>;
}) {
  const { map, isLoaded } = useMap();
  useEffect(() => {
    if (!map || !isLoaded || !area) return;
    const bounds = highlightBounds(
      {
        level: areaLevelOf(area.pcode) ?? "barangay",
        pcodes: [area.pcode],
      },
      areaBounds,
    );
    if (!bounds) return;
    return fitAfterSheet(map, bounds);
  }, [map, isLoaded, area, areaBounds]);
  return null;
}

// An opening sheet is measured once it has slid in, so the fit leaves room for it.
function fitAfterSheet(map: MapLibreMap, bounds: Bounds) {
  let cancelled = false;
  const sheet = document.querySelector('[data-slot="sheet-content"]');
  const sliding = sheet?.getAnimations() ?? [];
  void Promise.allSettled(sliding.map((a) => a.finished)).then(() => {
    if (!cancelled) fitHighlight(map, bounds);
  });
  return () => {
    cancelled = true;
  };
}

/** Fits the first selection it is given, once (an outage the page opened on). */
function FitOnce({
  selection,
  areaBounds,
}: {
  selection: MapHighlight | null;
  areaBounds?: Record<string, number[]>;
}) {
  const { map, isLoaded } = useMap();
  const done = useRef(false);
  useEffect(() => {
    if (done.current || !map || !isLoaded || !selection) return;
    const bounds = highlightBounds(selection, areaBounds);
    if (!bounds) return;
    done.current = true;
    return fitAfterSheet(map, bounds);
  }, [map, isLoaded, selection, areaBounds]);
  return null;
}

function FitToUtility({
  bounds,
  fitKey,
  utilityId,
  hasGeo,
}: {
  bounds: Bounds;
  fitKey: number;
  utilityId: string;
  hasGeo: boolean;
}) {
  const { map, isLoaded } = useMap();
  // Fit on first load, whenever the utility or its bounds change, or when
  // requested by the fit-to-utility button. A matching home or sheet area fits
  // after this, so an explicit selection still wins on initial load.
  // biome-ignore lint/correctness/useExhaustiveDependencies: fitKey triggers an explicit refit
  useEffect(() => {
    if (!map || !isLoaded) return;
    if (utilityId !== "beneco" && !hasGeo) return;
    map.fitBounds(bounds, {
      padding: sheetPadding(map),
      duration: 600,
    });
  }, [map, isLoaded, bounds, fitKey, utilityId, hasGeo]);
  return null;
}

function FitToFeeder({
  feeder,
  areaBounds,
}: {
  feeder: FeederCoverage | null;
  areaBounds?: Record<string, number[]>;
}) {
  const { map, isLoaded } = useMap();
  const id = feeder?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: refit only when the feeder or its geo bounds change
  useEffect(() => {
    if (!map || !isLoaded || !feeder) return;
    const bounds = highlightBounds(
      {
        level: "barangay",
        pcodes: feeder.pcodes,
      },
      areaBounds,
    );
    if (!bounds) return;
    const timer = setTimeout(() => fitHighlight(map, bounds), 100);
    return () => clearTimeout(timer);
  }, [map, isLoaded, id, areaBounds]);
  return null;
}

type HoverInfo = {
  x: number;
  y: number;
  props: Record<string, unknown>;
} | null;

function pcodeOf(props: Record<string, unknown>, key: string) {
  return props[key] != null ? tileIdToPsgc(props[key]) : undefined;
}

function cityLabel(
  props: Record<string, unknown>,
  cityNames?: Record<string, string>,
) {
  return (
    cityNameFor(pcodeOf(props, "adm3_psgc"), cityNames) ??
    (props.adm3_en != null ? String(props.adm3_en) : undefined)
  );
}

function provinceLabel(
  props: Record<string, unknown>,
  provinceNames?: Record<string, string>,
) {
  return (
    provinceNameFor(pcodeOf(props, "adm2_psgc"), provinceNames) ??
    (props.adm2_en != null ? String(props.adm2_en) : undefined)
  );
}

function tooltipLabels(
  props: Record<string, unknown>,
  cityNames?: Record<string, string>,
  provinceNames?: Record<string, string>,
) {
  if ("adm4_en" in props || "adm4_psgc" in props) {
    const city = cityLabel(props, cityNames);
    const province = provinceLabel(props, provinceNames);
    return {
      primary: props.adm4_en != null ? String(props.adm4_en) : "",
      secondary: [city, province].filter(Boolean).join(", "),
      tertiary: "",
    };
  }
  if ("adm3_en" in props || "adm3_psgc" in props) {
    return {
      primary: props.adm3_en != null ? String(props.adm3_en) : "",
      secondary: provinceLabel(props, provinceNames) ?? "",
      tertiary: "",
    };
  }
  return {
    primary: String(props.adm2_en ?? provinceLabel(props, provinceNames) ?? ""),
    secondary: "",
    tertiary: "",
  };
}

function labelsFromProps(
  props: Record<string, unknown>,
  cityNames?: Record<string, string>,
  provinceNames?: Record<string, string>,
) {
  const t = tooltipLabels(props, cityNames, provinceNames);
  return {
    primary: t.primary,
    ...(t.secondary ? { secondary: t.secondary } : {}),
    ...(t.tertiary ? { tertiary: t.tertiary } : {}),
  };
}

function updateBaseMapVisibility(map: MapLibreMap, visible: boolean) {
  const style = map.getStyle();
  const visibility = visible ? "visible" : "none";
  for (const layer of style.layers) {
    const isCustomLayer =
      CUSTOM_LAYER_IDS.has(layer.id) || layer.id.includes("gl-draw");
    if (!isCustomLayer) {
      map.setLayoutProperty(layer.id, "visibility", visibility);
    }
  }
}

function updateBoundaryVisibility(
  map: MapLibreMap,
  activeLevel: AdminLevel,
  visible: boolean,
) {
  for (const level of LEVELS) {
    const v = visible && activeLevel === level.id ? "visible" : "none";
    for (const id of [
      MAP_ID.boundaryFill(level.id),
      MAP_ID.boundaryOutline(level.id),
    ]) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", v);
    }
  }
  if (map.getLayer(MAP_ID.serviceAreaOutline)) {
    map.setLayoutProperty(
      MAP_ID.serviceAreaOutline,
      "visibility",
      visible ? "visible" : "none",
    );
  }
}

function updateBoundaryFilters(map: MapLibreMap, utilityId: string) {
  for (const level of LEVELS) {
    const filter = utilityFilterForLevel(utilityId, level.id);
    for (const id of [
      MAP_ID.boundaryFill(level.id),
      MAP_ID.boundaryOutline(level.id),
    ]) {
      if (map.getLayer(id)) map.setFilter(id, filter);
    }
  }
  if (map.getLayer(MAP_ID.serviceAreaOutline)) {
    map.setFilter(
      MAP_ID.serviceAreaOutline,
      utilityFilterForLevel(utilityId, "city"),
    );
  }
}

type FillColorSpec = DataDrivenPropertyValueSpecification<string>;
function buildColorExpression(
  counts: CountMap,
  pcodeKey: PcodeKey,
): FillColorSpec {
  const pairs: (number | string)[] = [];

  for (const [pcode, tally] of counts) {
    const color = tallyColor(tally);
    if (color) pairs.push(psgcToTileId(pcode), color);
  }
  if (pairs.length === 0) return "rgba(0,0,0,0)";

  const expression = ["match", ["get", pcodeKey], ...pairs, "rgba(0,0,0,0)"];
  return expression as FillColorSpec;
}

const solidImageCache = new Map<string, string>();
function solidImageFor(map: MapLibreMap, color: string): string {
  const id = `solid-${color.replace("#", "")}`;
  if (map.hasImage(id)) return id;
  const size = 24;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return id;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, size, size);
  map.addImage(id, ctx.getImageData(0, 0, size, size));
  solidImageCache.set(color, id);
  return id;
}

const stripeImageCache = new Map<string, string>();
function stripeImageFor(map: MapLibreMap, color: string): string {
  const id = `stripe-${color.replace("#", "")}`;
  if (map.hasImage(id)) return id;
  const size = 24;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return id;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = "rgba(0,0,0,0.35)";
  ctx.lineWidth = 4;
  for (let x = -size; x < size * 2; x += size / 2) {
    ctx.beginPath();
    ctx.moveTo(x, size);
    ctx.lineTo(x + size, 0);
    ctx.stroke();
  }
  map.addImage(id, ctx.getImageData(0, 0, size, size));
  stripeImageCache.set(color, id);
  return id;
}

function buildPatternExpression(
  map: MapLibreMap,
  counts: CountMap,
  partial: Set<string>,
  pcodeKey: PcodeKey,
): FillColorSpec {
  const pairs: (number | string)[] = [];
  for (const [pcode, tally] of counts) {
    const color = tallyColor(tally);
    if (!color) continue;
    const image = partial.has(pcode)
      ? stripeImageFor(map, color)
      : solidImageFor(map, color);
    pairs.push(psgcToTileId(pcode), image);
  }
  if (pairs.length === 0) return "";
  const expression = ["match", ["get", pcodeKey], ...pairs, ""];
  return expression as FillColorSpec;
}

function buildOpacityExpression(
  counts: CountMap,
  partial: Set<string>,
  pcodeKey: PcodeKey,
  level: AdminLevel,
  hoveredPcode?: string | null,
  selectedPcodes?: readonly string[] | null,
): DataDrivenPropertyValueSpecification<number> {
  const selected = new Set(selectedPcodes ?? []);
  const dim = selected.size > 0 ? SPOTLIGHT_DIM : 1;
  const solid = OVERLAY_OPACITY[level] * dim;
  const striped = solid * 0.5;
  const pairs: (number | string)[] = [];
  for (const pcode of counts.keys()) {
    if (selected.has(pcode)) {
      pairs.push(psgcToTileId(pcode), SELECTED_OPACITY);
    } else if (hoveredPcode && pcode === hoveredPcode) {
      pairs.push(psgcToTileId(pcode), 0.9);
    } else if (partial.has(pcode)) {
      pairs.push(psgcToTileId(pcode), striped);
    }
  }
  if (pairs.length === 0) return solid;
  const expression = ["match", ["get", pcodeKey], ...pairs, solid];
  return expression as DataDrivenPropertyValueSpecification<number>;
}

function applyOverlayLayer(
  map: MapLibreMap,
  id: string,
  sourceLayer: string,
  before: string,
  pcodeKey: PcodeKey,
  level: AdminLevel,
  counts: CountMap,
  visible: boolean,
  partial: Set<string>,
) {
  if (!map.getLayer(id)) {
    map.addLayer(
      {
        id,
        type: "fill",
        source: MAP_ID.source,
        "source-layer": sourceLayer,
        layout: { visibility: "none" },
        paint: {
          "fill-color": "rgba(0,0,0,0)",
          "fill-opacity": OVERLAY_OPACITY[level],
        },
      },
      before,
    );
  }
  map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
  map.setPaintProperty(
    id,
    "fill-color",
    buildColorExpression(counts, pcodeKey),
  );
  map.setPaintProperty(
    id,
    "fill-pattern",
    buildPatternExpression(map, counts, partial, pcodeKey),
  );
  map.setPaintProperty(
    id,
    "fill-opacity",
    buildOpacityExpression(counts, partial, pcodeKey, level),
  );
}

function updateAreaOverlays(
  map: MapLibreMap,
  counts: AreaOverlayCounts,
  activeLevel: AdminLevel,
  show: boolean,
  partial: AreaOverlayPartial,
) {
  for (const level of LEVELS) {
    applyOverlayLayer(
      map,
      MAP_ID.outageFill(level.id),
      level.sourceLayer,
      MAP_ID.boundaryOutline(level.id),
      level.pcodeKey,
      level.id,
      counts[level.id],
      show && activeLevel === level.id && counts[level.id].size > 0,
      partial[level.id],
    );
  }
}

function setAreaOpacity(
  map: MapLibreMap,
  level: AdminLevel,
  hoveredPcode: string | null,
  selectedPcodes: readonly string[] | null,
  counts: AreaOverlayCounts,
  partial: AreaOverlayPartial,
) {
  const layerId = MAP_ID.outageFill(level);
  const cfg = LEVELS.find((l) => l.id === level);
  if (!cfg || !map.getLayer(layerId)) return;
  map.setPaintProperty(
    layerId,
    "fill-opacity",
    buildOpacityExpression(
      counts[level],
      partial[level],
      cfg.pcodeKey,
      level,
      hoveredPcode,
      selectedPcodes,
    ),
  );
}

const SELECTED_OPACITY = 0.85;
const SPOTLIGHT_DIM = 0.45;
const BOUNDARY_FILL_OPACITY = 0.05;
const SELECTED_TINT_OPACITY = 0.3;

const isDark = () => document.documentElement.classList.contains("dark");

function onlySelected(
  pcodeKey: PcodeKey,
  pcodes: readonly Pcode[],
  value: string,
): FillColorSpec {
  return [
    "match",
    ["get", pcodeKey],
    [...pcodes.map(psgcToTileId)],
    value,
    "rgba(0,0,0,0)",
  ] as unknown as FillColorSpec;
}

function ensureSelectLayers(map: MapLibreMap, level: AdminLevel) {
  const cfg = LEVELS.find((l) => l.id === level);
  if (!cfg) return;
  const base = {
    source: MAP_ID.source,
    "source-layer": cfg.sourceLayer,
    layout: { visibility: "none" as const },
  };
  if (!map.getLayer(MAP_ID.selectShadow(level))) {
    map.addLayer(
      {
        ...base,
        id: MAP_ID.selectShadow(level),
        type: "line",
        paint: {
          "line-color": "rgba(0,0,0,0)",
          "line-width": 12,
          "line-blur": 10,
          "line-translate": [4, 6],
        },
      },
      map.getLayer(MAP_ID.outageFill(level))
        ? MAP_ID.outageFill(level)
        : MAP_ID.boundaryOutline(level),
    );
  }
  if (!map.getLayer(MAP_ID.selectHalo(level))) {
    map.addLayer({
      ...base,
      id: MAP_ID.selectHalo(level),
      type: "line",
      paint: { "line-color": "rgba(0,0,0,0)", "line-width": 6 },
    });
  }
  if (!map.getLayer(MAP_ID.selectOutline(level))) {
    map.addLayer({
      ...base,
      id: MAP_ID.selectOutline(level),
      type: "line",
      paint: { "line-color": "rgba(0,0,0,0)", "line-width": 2.5 },
    });
  }
}

function setSelectOutline(
  map: MapLibreMap,
  level: AdminLevel,
  selectedPcodes: readonly Pcode[] | null,
) {
  const cfg = LEVELS.find((l) => l.id === level);
  if (!cfg) return;
  ensureSelectLayers(map, level);
  const ids = [
    MAP_ID.selectShadow(level),
    MAP_ID.selectHalo(level),
    MAP_ID.selectOutline(level),
  ];
  const fill = MAP_ID.boundaryFill(level);
  if (!selectedPcodes?.length) {
    for (const id of ids) map.setLayoutProperty(id, "visibility", "none");
    map.setPaintProperty(fill, "fill-opacity", BOUNDARY_FILL_OPACITY);
    return;
  }
  const dark = isDark();
  const colors: Record<string, string> = {
    [MAP_ID.selectShadow(level)]: dark
      ? "rgba(0,0,0,0.7)"
      : "rgba(15,23,42,0.4)",
    [MAP_ID.selectHalo(level)]: dark ? "#0f172a" : "#ffffff",
    [MAP_ID.selectOutline(level)]: dark ? "#f8fafc" : "#0f172a",
  };
  for (const id of ids) {
    map.setLayoutProperty(id, "visibility", "visible");
    map.setPaintProperty(
      id,
      "line-color",
      onlySelected(cfg.pcodeKey, selectedPcodes, colors[id]),
    );
  }
  map.setPaintProperty(fill, "fill-opacity", [
    "match",
    ["get", cfg.pcodeKey],
    [...selectedPcodes.map(psgcToTileId)],
    SELECTED_TINT_OPACITY,
    BOUNDARY_FILL_OPACITY * SPOTLIGHT_DIM,
  ]);
}

const HIGHLIGHT_COLOR = "#38bdf8";
const HIGHLIGHT_OPACITY = 0.85;

function highlightFillId(level: AdminLevel): string {
  return `${level}-highlight-fill`;
}

function ensureHighlightLayers(map: MapLibreMap) {
  for (const level of LEVELS) {
    const id = highlightFillId(level.id);
    if (map.getLayer(id)) continue;
    map.addLayer(
      {
        id,
        type: "fill",
        source: MAP_ID.source,
        "source-layer": level.sourceLayer,
        layout: { visibility: "none" },
        paint: {
          "fill-color": HIGHLIGHT_COLOR,
          "fill-opacity": HIGHLIGHT_OPACITY,
        },
      },
      MAP_ID.boundaryOutline(level.id),
    );
  }
}

function updateHighlightLayers(
  map: MapLibreMap,
  highlight: MapHighlight | null,
) {
  for (const level of LEVELS) {
    const id = highlightFillId(level.id);
    if (!map.getLayer(id)) continue;
    const active =
      highlight && highlight.level === level.id && highlight.pcodes.length > 0;
    if (active) {
      // Same match-expression technique the outage overlay uses, so ALL affected
      // pcodes turn sky (a filter-based approach here was unreliable).
      const pairs: (number | string)[] = [];
      for (const pcode of highlight.pcodes) {
        pairs.push(psgcToTileId(pcode), HIGHLIGHT_COLOR);
      }
      const expression = [
        "match",
        ["get", level.pcodeKey],
        ...pairs,
        "rgba(0,0,0,0)",
      ] as unknown as FillColorSpec;
      map.setPaintProperty(id, "fill-color", expression);
      map.setPaintProperty(id, "fill-opacity", HIGHLIGHT_OPACITY);
      map.setLayoutProperty(id, "visibility", "visible");
    } else {
      map.setLayoutProperty(id, "visibility", "none");
    }
  }
}

function setMineOutline(map: MapLibreMap, pcode: Pcode | null) {
  const level = pcode ? areaLevelOf(pcode) : null;
  const dark = isDark();
  for (const cfg of LEVELS) {
    const halo = MAP_ID.mineHalo(cfg.id);
    const line = MAP_ID.mineOutline(cfg.id);
    const base = { source: MAP_ID.source, "source-layer": cfg.sourceLayer };
    if (!map.getLayer(halo)) {
      map.addLayer({
        ...base,
        id: halo,
        type: "line",
        layout: { visibility: "none" },
        paint: { "line-width": 5 },
      });
    }
    if (!map.getLayer(line)) {
      map.addLayer({
        ...base,
        id: line,
        type: "line",
        layout: { visibility: "none" },
        paint: { "line-width": 2.5, "line-dasharray": [2, 1.5] },
      });
    }
    const on = !!pcode && level === cfg.id;
    for (const id of [halo, line]) {
      map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    }
    if (!on || !pcode) continue;
    const only = (color: string) =>
      onlySelected(cfg.pcodeKey, [pcode], color) as unknown as string;
    map.setPaintProperty(
      halo,
      "line-color",
      only(dark ? "#0f172a" : "#ffffff"),
    );
    map.setPaintProperty(
      line,
      "line-color",
      only(dark ? "#8de5db" : "#1f6f76"),
    );
  }
}

function addBoundaryLevels(map: MapLibreMap) {
  for (const level of LEVELS) {
    if (!map.getLayer(MAP_ID.boundaryFill(level.id))) {
      map.addLayer({
        id: MAP_ID.boundaryFill(level.id),
        type: "fill",
        source: MAP_ID.source,
        "source-layer": level.sourceLayer,
        paint: { "fill-color": level.color, "fill-opacity": 0.05 },
      });
    }
    if (!map.getLayer(MAP_ID.boundaryOutline(level.id))) {
      map.addLayer({
        id: MAP_ID.boundaryOutline(level.id),
        type: "line",
        source: MAP_ID.source,
        "source-layer": level.sourceLayer,
        paint: {
          "line-color": level.color,
          ...(level.id === "barangay"
            ? {
                "line-opacity": [
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  8,
                  0,
                  10,
                  0.35,
                  12,
                  0.7,
                ],
                "line-width": [
                  "interpolate",
                  ["linear"],
                  ["zoom"],
                  9,
                  0.4,
                  12,
                  0.8,
                  15,
                  1.2,
                ],
              }
            : level.id === "city"
              ? {
                  "line-opacity": [
                    "interpolate",
                    ["linear"],
                    ["zoom"],
                    6,
                    0.25,
                    8,
                    0.55,
                    11,
                    0.85,
                  ],
                  "line-width": [
                    "interpolate",
                    ["linear"],
                    ["zoom"],
                    6,
                    0.7,
                    10,
                    1.3,
                    14,
                    1.8,
                  ],
                }
              : {
                  "line-opacity": 0.85,
                  "line-width": [
                    "interpolate",
                    ["linear"],
                    ["zoom"],
                    5,
                    1,
                    9,
                    1.8,
                  ],
                }),
        },
      });
    }
  }
  if (!map.getLayer(MAP_ID.serviceAreaOutline)) {
    map.addLayer({
      id: MAP_ID.serviceAreaOutline,
      type: "line",
      source: MAP_ID.source,
      "source-layer": "PH_Adm3_MuniCities",
      paint: {
        "line-color": "#088",
        "line-width": ["interpolate", ["linear"], ["zoom"], 6, 1.0, 11, 1.6],
        "line-opacity": 0.65,
      },
    });
  }
}

function removeBoundaryLayers(map: MapLibreMap) {
  for (const level of LEVELS) {
    for (const id of [
      MAP_ID.boundaryFill(level.id),
      MAP_ID.boundaryOutline(level.id),
      MAP_ID.outageFill(level.id),
      MAP_ID.selectOutline(level.id),
      MAP_ID.selectHalo(level.id),
      MAP_ID.selectShadow(level.id),
      MAP_ID.mineHalo(level.id),
      MAP_ID.mineOutline(level.id),
      highlightFillId(level.id),
    ]) {
      if (map.getLayer(id)) map.removeLayer(id);
    }
  }
  if (map.getLayer(MAP_ID.serviceAreaOutline)) {
    map.removeLayer(MAP_ID.serviceAreaOutline);
  }
  if (map.getSource(MAP_ID.source)) map.removeSource(MAP_ID.source);
}

type RefreshArgs = {
  activeLevel: AdminLevel;
  showBaseMap: boolean;
  showBoundaries: boolean;
  counts: AreaOverlayCounts;
  partial: AreaOverlayPartial;
  hoveredPcode: Pcode | null;
  selectedPcodes: readonly Pcode[] | null;
};

function refreshBoundaries(map: MapLibreMap, args: RefreshArgs) {
  updateBaseMapVisibility(map, args.showBaseMap);
  updateBoundaryVisibility(map, args.activeLevel, args.showBoundaries);
  updateAreaOverlays(
    map,
    args.counts,
    args.activeLevel,
    args.showBoundaries,
    args.partial,
  );
  setAreaOpacity(
    map,
    args.activeLevel,
    args.hoveredPcode,
    args.selectedPcodes,
    args.counts,
    args.partial,
  );
  for (const level of LEVELS) {
    setSelectOutline(
      map,
      level.id,
      args.showBoundaries && level.id === args.activeLevel
        ? args.selectedPcodes
        : null,
    );
  }
}

type SelectedArea = {
  level: AdminLevel;
  pcode: Pcode;
  props: Record<string, unknown>;
};

// Every area the open sheet is about: one clicked area, or all an outage reaches.
type MapSelection = {
  level: AdminLevel;
  pcodes: Pcode[];
};

type BoundaryLayersProps = {
  utilityId: string;
  areaBounds?: Record<string, number[]>;
  activeLevel: AdminLevel;
  showBaseMap: boolean;
  showBoundaries: boolean;
  counts: AreaOverlayCounts;
  partial: AreaOverlayPartial;
  selected: MapSelection | null;
  highlight: MapHighlight | null;
  mine: Pcode | null;
  onHover: (info: HoverInfo) => void;
  onSelect: (sel: SelectedArea) => void;
};

function BoundaryLayers({
  utilityId,
  areaBounds,
  activeLevel,
  showBaseMap,
  showBoundaries,
  counts,
  partial,
  selected,
  highlight,
  mine,
  onHover,
  onSelect,
}: BoundaryLayersProps) {
  const { map, isLoaded } = useMap();

  const utilityIdRef = useRef(utilityId);
  utilityIdRef.current = utilityId;
  const activeLevelRef = useRef(activeLevel);
  activeLevelRef.current = activeLevel;
  const showBaseMapRef = useRef(showBaseMap);
  showBaseMapRef.current = showBaseMap;
  const showBoundariesRef = useRef(showBoundaries);
  showBoundariesRef.current = showBoundaries;
  const countsRef = useRef(counts);
  countsRef.current = counts;
  const partialRef = useRef(partial);
  partialRef.current = partial;
  const hoveredRef = useRef<string | null>(null);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const onHoverRef = useRef(onHover);
  onHoverRef.current = onHover;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const highlightRef = useRef(highlight);
  highlightRef.current = highlight;
  const mineRef = useRef(mine);
  mineRef.current = mine;

  useEffect(() => {
    const m = map;
    if (!m || !isLoaded) return;

    addBenguetSource(m);
    addBoundaryLevels(m);
    updateBoundaryFilters(m, utilityIdRef.current);
    refreshBoundaries(m, {
      activeLevel: activeLevelRef.current,
      showBaseMap: showBaseMapRef.current,
      showBoundaries: showBoundariesRef.current,
      counts: countsRef.current,
      partial: partialRef.current,
      hoveredPcode: hoveredRef.current,
      selectedPcodes:
        selectedRef.current?.level === activeLevelRef.current
          ? selectedRef.current.pcodes
          : null,
    });
    ensureHighlightLayers(m);
    updateHighlightLayers(m, highlightRef.current);
    setMineOutline(m, mineRef.current);

    const moves: Array<[string, (e: MapLayerMouseEvent) => void]> = [];
    const leaves: Array<[string, () => void]> = [];
    const clicks: Array<[string, (e: MapLayerMouseEvent) => void]> = [];
    for (const level of LEVELS) {
      const id = MAP_ID.boundaryFill(level.id);
      const move = (e: MapLayerMouseEvent) => {
        const feature = e.features?.[0];
        if (feature && activeLevelRef.current === level.id) {
          m.getCanvas().style.cursor = "pointer";
          onHoverRef.current({
            x: e.point.x,
            y: e.point.y,
            props: (feature.properties ?? {}) as Record<string, unknown>,
          });
          const raw = feature.properties?.[level.pcodeKey];
          if (raw != null) {
            hoveredRef.current = tileIdToPsgc(raw);
            const sel =
              selectedRef.current?.level === level.id
                ? selectedRef.current.pcodes
                : null;
            setAreaOpacity(
              m,
              level.id,
              hoveredRef.current,
              sel,
              countsRef.current,
              partialRef.current,
            );
          }
        }
      };
      const leave = () => {
        m.getCanvas().style.cursor = "";
        onHoverRef.current(null);
        hoveredRef.current = null;
        const sel =
          selectedRef.current?.level === level.id
            ? selectedRef.current.pcodes
            : null;
        setAreaOpacity(
          m,
          level.id,
          null,
          sel,
          countsRef.current,
          partialRef.current,
        );
      };
      const click = (e: MapLayerMouseEvent) => {
        const feature = e.features?.[0];
        if (feature && activeLevelRef.current === level.id) {
          const raw = feature.properties?.[level.pcodeKey];
          if (raw != null) {
            onSelectRef.current({
              level: level.id,
              pcode: tileIdToPsgc(raw),
              props: (feature.properties ?? {}) as Record<string, unknown>,
            });
          }
        }
      };
      m.on("mousemove", id, move);
      m.on("mouseleave", id, leave);
      m.on("click", id, click);
      moves.push([id, move]);
      leaves.push([id, leave]);
      clicks.push([id, click]);
    }

    return () => {
      for (const [id, move] of moves) m.off("mousemove", id, move);
      for (const [id, leave] of leaves) m.off("mouseleave", id, leave);
      for (const [id, click] of clicks) m.off("click", id, click);
      removeBoundaryLayers(m);
    };
  }, [map, isLoaded]);

  useEffect(() => {
    if (!map || !isLoaded || !map.getSource(MAP_ID.source)) return;
    updateBoundaryFilters(map, utilityId);
  }, [map, isLoaded, utilityId]);

  useEffect(() => {
    if (!map || !isLoaded || !map.getSource(MAP_ID.source)) return;
    const sel =
      selected && selected.level === activeLevel ? selected.pcodes : null;
    refreshBoundaries(map, {
      activeLevel,
      showBaseMap,
      showBoundaries,
      counts,
      partial,
      hoveredPcode: hoveredRef.current,
      selectedPcodes: sel,
    });
  }, [
    map,
    isLoaded,
    activeLevel,
    showBaseMap,
    showBoundaries,
    counts,
    partial,
    selected,
  ]);

  useEffect(() => {
    const m = map;
    if (!m || !isLoaded || !m.getSource(MAP_ID.source)) return;
    ensureHighlightLayers(m);
    updateHighlightLayers(m, highlight);
  }, [map, isLoaded, highlight]);

  useEffect(() => {
    if (!map || !isLoaded || !map.getSource(MAP_ID.source)) return;
    setMineOutline(map, mine);
  }, [map, isLoaded, mine]);

  useEffect(() => {
    const m = map;
    if (!m || !isLoaded || !highlight?.focus) return;
    const bounds = highlightBounds(highlight, areaBounds);
    if (!bounds) return;
    const timer = setTimeout(() => fitHighlight(m, bounds), FOCUS_DELAY_MS);
    return () => clearTimeout(timer);
  }, [map, isLoaded, highlight, areaBounds]);

  useEffect(() => {
    const m = map;
    if (!m || !isLoaded) return;
    const container = m.getContainer();
    const observer = new ResizeObserver(() => m.resize());
    observer.observe(container);
    m.resize();
    return () => observer.disconnect();
  }, [map, isLoaded]);

  return null;
}

export default function OutageMap({
  resolvedAreas,
  utilityId = "beneco",
  period,
  outages,
  nodes,
  onNodesChange,
  fitArea = null,
  myArea = null,
  loading = false,
  feeder = null,
  onFeederChange,
}: {
  resolvedAreas?: AreaOverlayOutage[];
  utilityId?: string;
  period: OutagePeriod;
  outages?: OutageFeed;
  nodes: SheetNode[];
  onNodesChange: (nodes: SheetNode[]) => void;
  fitArea?: FitArea | null;
  /** The user's current area, outlined with a dashed line. */
  myArea?: Pcode | null;
  loading?: boolean;
  feeder?: string | null;
  onFeederChange: (feeder: string | null) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const {
    showBaseMap,
    showBoundaries,
    showResolvedOutages,
    activeLevel,
    legendOpen,
  } = useMapSettings();
  const { fitOnOutageHover, fitOnAreaHover, fitOnAreaClick, fitOnMapOpen } =
    useSettings();
  const setShowBaseMap = (v: boolean | ((p: boolean) => boolean)) =>
    setMapSetting("showBaseMap", v);
  const setShowBoundaries = (v: boolean | ((p: boolean) => boolean)) =>
    setMapSetting("showBoundaries", v);
  const setShowResolvedOutages = (v: boolean | ((p: boolean) => boolean)) =>
    setMapSetting("showResolvedOutages", v);
  const setLegendOpen = (v: boolean | ((p: boolean) => boolean)) =>
    setMapSetting("legendOpen", v);
  const setActiveLevel = (v: AdminLevel) => setMapSetting("activeLevel", v);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [fitUtilityKey, setFitUtilityKey] = useState(0);
  const { data: geo } = useUtilityGeo(utilityId);
  const utilityBounds = useMemo(
    () => boundsForUtility(utilityId, geo?.bounds),
    [utilityId, geo?.bounds],
  );
  const utility = getUtility(utilityId);
  const capabilities = utility?.capabilities;
  const feedersEnabled = capabilities?.feeders !== false;
  const unscheduledEnabled = capabilities?.unscheduled !== false;
  const utilityName = utility?.shortName ?? utilityId;
  const fitUtilityLabel = `Fit ${utilityName} in view`;

  useEffect(() => {
    hydrateMapSettings();
  }, []);

  useEffect(() => {
    const level = fitArea && areaLevelOf(fitArea.pcode);
    if (level) setMapSetting("activeLevel", level);
  }, [fitArea]);
  const [hoveredInfo, setHoveredInfo] = useState<HoverInfo>(null);
  const [highlight, setHighlight] = useState<MapHighlight | null>(null);

  const mappedBarangays = useMappedBarangays(utilityId);
  const feeders = useMemo(
    () => feederCoverage(mappedBarangays.data ?? []),
    [mappedBarangays.data],
  );
  const shownFeeder = feedersEnabled
    ? (feeders.find((f) => f.id === feeder) ?? null)
    : null;
  const feederHighlight = useMemo<MapHighlight | null>(() => {
    if (!shownFeeder) return null;
    const pcodes = [
      ...new Set(
        shownFeeder.pcodes.flatMap((p) => pcodeAtLevel(p, activeLevel) ?? []),
      ),
    ];
    return pcodes.length > 0 ? { level: activeLevel, pcodes } : null;
  }, [shownFeeder, activeLevel]);

  const overlayAreas = useMemo(
    () =>
      (showResolvedOutages
        ? resolvedAreas
        : resolvedAreas?.filter((o) => o.ongoing)) ?? [],
    [resolvedAreas, showResolvedOutages],
  );
  const overlay = useMemo(() => aggregateOverlay(overlayAreas), [overlayAreas]);
  const affectedCounts = overlay.counts;
  const affectedPartial = overlay.partial;

  const popupRef = useRef<HTMLDivElement>(null);
  const popupWidthRef = useRef(0);
  const [popupSide, setPopupSide] = useState<"left" | "right">("right");

  useLayoutEffect(() => {
    const el = popupRef.current;
    if (!el || !hoveredInfo) return;
    popupWidthRef.current = el.offsetWidth;
    const containerWidth = containerRef.current?.clientWidth ?? 0;
    const useRightSide = hoveredInfo.x <= containerWidth / 1.3;
    setPopupSide((prev) =>
      prev === (useRightSide ? "right" : "left")
        ? prev
        : useRightSide
          ? "right"
          : "left",
    );
  }, [hoveredInfo]);

  const labels = hoveredInfo
    ? tooltipLabels(hoveredInfo.props, geo?.cityNames, geo?.provinceNames)
    : null;
  const hoveredKey = LEVELS.find((l) => l.id === activeLevel)?.pcodeKey;
  const hoveredPcode =
    hoveredInfo && hoveredKey && hoveredInfo.props[hoveredKey] != null
      ? tileIdToPsgc(hoveredInfo.props[hoveredKey])
      : null;

  // A clicked area gets a quick look first; the sheet opens from its "Details".
  const [peeked, setPeeked] = useState<PeekedArea | null>(null);
  const isMobile = useIsMobile();

  // The map outlines what the sheet is about (the deepest area or outage
  // crumb), or else the area being looked at.
  const sheetSelected: MapSelection | null = useMemo(() => {
    const node = [...nodes]
      .reverse()
      .find((n) => n.kind === "area" || n.kind === "outage");
    if (node?.kind === "area") {
      const level = areaLevelOf(node.pcode) as AdminLevel | null;
      return level ? { level, pcodes: [node.pcode] } : null;
    }
    if (node?.kind === "outage") {
      const outage = resolvedAreas?.find(
        (o) =>
          o.outageId === node.outageId &&
          o.kind === (node.scheduled ? "scheduled" : "unscheduled"),
      );
      if (!outage) return null;
      const pcodes = [...affectedPcodesOf(outage, activeLevel)];
      return pcodes.length > 0 ? { level: activeLevel, pcodes } : null;
    }
    return null;
  }, [nodes, resolvedAreas, activeLevel]);
  const mapSelected: MapSelection | null =
    sheetSelected ??
    (peeked ? { level: peeked.level, pcodes: [peeked.pcode] } : null);

  useEffect(() => {
    if (nodes.length > 0) setPeeked(null);
  }, [nodes]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: close when the level changes
  useEffect(() => setPeeked(null), [activeLevel]);
  useEffect(() => {
    if (!peeked) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPeeked(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [peeked]);

  useEffect(() => {
    if (nodes.length === 0) setHighlight(null);
  }, [nodes]);

  // A link can open the map on an outage (from /outages); fit it once it loads.
  const [openedOnOutage] = useState(() => nodes[0]?.kind === "outage");

  // The page fits the area a link opens with, so only later picks refit here.
  const [clickFit, setClickFit] = useState<FitArea | null>(null);
  const seenAreaRef = useRef<string | null | undefined>(undefined);
  const areaNode = currentAreaNode(nodes);
  const selectedPcode = areaNode?.kind === "area" ? areaNode.pcode : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: fit only when the picked area changes
  useEffect(() => {
    const first = seenAreaRef.current === undefined;
    seenAreaRef.current = selectedPcode;
    if (first || !selectedPcode || !fitOnAreaClick) return;
    setClickFit((prev) => ({
      pcode: selectedPcode,
      key: (prev?.key ?? 0) + 1,
    }));
  }, [selectedPcode]);

  const feedersOpen =
    feedersEnabled && nodes[nodes.length - 1]?.kind === "feeders";
  const toggleFeeders = () =>
    onNodesChange(
      feedersOpen ? nodes.slice(0, -1) : pushNode(nodes, { kind: "feeders" }),
    );
  const feedersLabel = feedersOpen ? "Close feeders" : "Show a feeder";

  // Desktop: hovering already shows the status, so a click opens the sheet.
  // Phones have no hover, so a tap shows the quick look first.
  const handleSelect = (sel: SelectedArea) => {
    const area: PeekedArea = {
      pcode: sel.pcode,
      level: sel.level,
      labels: labelsFromProps(sel.props, geo?.cityNames, geo?.provinceNames),
    };
    if (isMobile) {
      setPeeked((prev) => (prev?.pcode === area.pcode ? null : area));
      return;
    }
    const open =
      nodes.length === 1 &&
      nodes[0] !== undefined &&
      isAreaNode(nodes[0]) &&
      nodes[0].pcode === area.pcode;
    openDetails(open ? null : area);
  };

  const openDetails = (area: PeekedArea | null) => {
    setPeeked(null);
    onNodesChange(
      area ? [{ kind: "area", pcode: area.pcode, labels: area.labels }] : [],
    );
  };

  return (
    <div
      ref={containerRef}
      className={cn(
        "relative h-full w-full overflow-hidden",
        !showBaseMap && "[&_.maplibregl-ctrl-attrib]:hidden",
      )}
    >
      <MapView
        className="absolute inset-0 h-full w-full"
        center={CENTER}
        zoom={INITIAL_ZOOM}
        maxZoom={MAX_ZOOM}
        maxBounds={PHILIPPINES_BOUNDS}
        loading={loading}
        loader={<MapSkeleton />}
        styles={{ light: LIGHT_STYLE_URL, dark: DARK_STYLE_URL }}
      >
        {/* Raised only to clear the base map's credits, shown with it. */}
        <MapControls
          position="bottom-right"
          showZoom
          showLocate
          className={showBaseMap ? undefined : "bottom-3"}
        />
        <BoundaryLayers
          utilityId={utilityId}
          areaBounds={geo?.bounds}
          activeLevel={activeLevel}
          showBaseMap={showBaseMap}
          showBoundaries={showBoundaries}
          counts={affectedCounts}
          partial={affectedPartial}
          selected={mapSelected}
          highlight={highlight ?? feederHighlight}
          mine={myArea}
          onHover={setHoveredInfo}
          onSelect={handleSelect}
        />
        <FitToUtility
          bounds={utilityBounds}
          fitKey={fitUtilityKey}
          utilityId={utilityId}
          hasGeo={geo !== undefined}
        />
        <FitToArea area={fitArea} areaBounds={geo?.bounds} />
        <FitToArea area={clickFit} areaBounds={geo?.bounds} />
        <FitOnce
          selection={openedOnOutage ? mapSelected : null}
          areaBounds={geo?.bounds}
        />
        <FitToFeeder feeder={shownFeeder} areaBounds={geo?.bounds} />
      </MapView>

      {shownFeeder && (
        <div className="absolute bottom-3 left-1/2 z-10 flex max-w-[calc(100%-12rem)] -translate-x-1/2 items-center gap-1 rounded-md border bg-background py-1 pl-3 pr-1 text-xs shadow-sm">
          <button
            type="button"
            onClick={() => {
              if (!feedersOpen) toggleFeeders();
            }}
            className="cursor-pointer truncate hover:underline"
          >
            <span className="font-semibold">{shownFeeder.label}</span>
            <span className="text-muted-foreground">
              {" "}
              · {shownFeeder.barangays.length}{" "}
              {shownFeeder.barangays.length === 1 ? "barangay" : "barangays"}
            </span>
          </button>
          <button
            type="button"
            aria-label={`Stop showing ${shownFeeder.label}`}
            onClick={() => onFeederChange(null)}
            className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm hover:bg-accent"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}

      <UnresolvedAreas
        overlay={overlayAreas}
        outages={outages ?? { unscheduled: [], scheduled: [] }}
      />

      <TooltipProvider delayDuration={200}>
        <div className="absolute right-2 top-3 z-10 hidden flex-col overflow-hidden rounded-md border bg-background shadow-sm lg:flex [&>*:not(:last-child)]:border-b">
          <Tooltip>
            <TooltipTrigger asChild>
              <MapButton
                pressed={showBaseMap}
                aria-label={showBaseMap ? "Hide base map" : "Show base map"}
                onClick={() => setShowBaseMap((v) => !v)}
              >
                <MapIcon />
              </MapButton>
            </TooltipTrigger>
            <TooltipContent side="left">
              {showBaseMap ? "Hide base map" : "Show base map"}
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <MapButton
                pressed={showBoundaries}
                aria-label={
                  showBoundaries ? "Hide boundaries" : "Show boundaries"
                }
                onClick={() => setShowBoundaries((v) => !v)}
              >
                <Layers />
              </MapButton>
            </TooltipTrigger>
            <TooltipContent side="left">
              {showBoundaries ? "Hide boundaries" : "Show boundaries"}
            </TooltipContent>
          </Tooltip>

          {unscheduledEnabled && (
            <Tooltip>
              <TooltipTrigger asChild>
                <MapButton
                  pressed={showResolvedOutages}
                  aria-label={
                    showResolvedOutages
                      ? "Hide resolved outages"
                      : "Show resolved outages"
                  }
                  onClick={() => setShowResolvedOutages((v) => !v)}
                >
                  <ZapOff />
                </MapButton>
              </TooltipTrigger>
              <TooltipContent side="left">
                {showResolvedOutages
                  ? "Hide resolved outages"
                  : "Show resolved outages"}
              </TooltipContent>
            </Tooltip>
          )}

          {feedersEnabled && (
            <Tooltip>
              <TooltipTrigger asChild>
                <MapButton
                  pressed={feedersOpen || shownFeeder !== null}
                  aria-label={feedersLabel}
                  onClick={toggleFeeders}
                >
                  <Cable />
                </MapButton>
              </TooltipTrigger>
              <TooltipContent side="left">{feedersLabel}</TooltipContent>
            </Tooltip>
          )}

          <Tooltip>
            <TooltipTrigger asChild>
              <MapButton
                aria-label={fitUtilityLabel}
                onClick={() => setFitUtilityKey((k) => k + 1)}
              >
                <Scan />
              </MapButton>
            </TooltipTrigger>
            <TooltipContent side="left">{fitUtilityLabel}</TooltipContent>
          </Tooltip>

          <DropdownMenu open={isMenuOpen} onOpenChange={setIsMenuOpen}>
            <DropdownMenuTrigger asChild>
              <MapButton
                aria-label="Map settings"
                className="data-[state=open]:bg-accent"
              >
                <Settings2 />
              </MapButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuGroup>
                <DropdownMenuLabel>Zoom to on hover</DropdownMenuLabel>
                <DropdownMenuCheckboxItem
                  checked={fitOnOutageHover}
                  onCheckedChange={(v) => setSetting("fitOnOutageHover", v)}
                  onSelect={(e) => e.preventDefault()}
                  className="cursor-pointer"
                >
                  Outages
                </DropdownMenuCheckboxItem>
                <DropdownMenuCheckboxItem
                  checked={fitOnAreaHover}
                  onCheckedChange={(v) => setSetting("fitOnAreaHover", v)}
                  onSelect={(e) => e.preventDefault()}
                  className="cursor-pointer"
                >
                  Areas
                </DropdownMenuCheckboxItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>Zoom when the map opens</DropdownMenuLabel>
                <DropdownMenuCheckboxItem
                  checked={fitOnMapOpen}
                  onCheckedChange={(v) => setSetting("fitOnMapOpen", v)}
                  onSelect={(e) => e.preventDefault()}
                  className="cursor-pointer"
                >
                  My area
                </DropdownMenuCheckboxItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>Zoom when opening details</DropdownMenuLabel>
                <DropdownMenuCheckboxItem
                  checked={fitOnAreaClick}
                  onCheckedChange={(v) => setSetting("fitOnAreaClick", v)}
                  onSelect={(e) => e.preventDefault()}
                  className="cursor-pointer"
                >
                  Areas
                </DropdownMenuCheckboxItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>Admin level</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={activeLevel}
                  onValueChange={(value) => {
                    setActiveLevel(value as AdminLevel);
                    onNodesChange([]);
                  }}
                >
                  {LEVELS.map((level) => (
                    <DropdownMenuRadioItem
                      key={level.id}
                      value={level.id}
                      className="cursor-pointer"
                    >
                      {level.label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </TooltipProvider>

      <div className="absolute right-2 top-3 z-10 flex flex-col gap-1.5 lg:hidden">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <MapButton
              aria-label="Map layers"
              className={cn(MAP_BUTTON_FRAME, "data-[state=open]:bg-accent")}
            >
              <Layers />
            </MapButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuGroup>
              <DropdownMenuLabel>Show</DropdownMenuLabel>
              <DropdownMenuCheckboxItem
                checked={showBaseMap}
                onCheckedChange={setShowBaseMap}
              >
                Base map
              </DropdownMenuCheckboxItem>
              <DropdownMenuCheckboxItem
                checked={showBoundaries}
                onCheckedChange={setShowBoundaries}
              >
                Boundaries
              </DropdownMenuCheckboxItem>
              {unscheduledEnabled && (
                <DropdownMenuCheckboxItem
                  checked={showResolvedOutages}
                  onCheckedChange={setShowResolvedOutages}
                >
                  Resolved outages
                </DropdownMenuCheckboxItem>
              )}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>Zoom when the map opens</DropdownMenuLabel>
              <DropdownMenuCheckboxItem
                checked={fitOnMapOpen}
                onCheckedChange={(v) => setSetting("fitOnMapOpen", v)}
              >
                My area
              </DropdownMenuCheckboxItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>Zoom when opening details</DropdownMenuLabel>
              <DropdownMenuCheckboxItem
                checked={fitOnAreaClick}
                onCheckedChange={(v) => setSetting("fitOnAreaClick", v)}
              >
                Areas
              </DropdownMenuCheckboxItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>Admin level</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={activeLevel}
                onValueChange={(value) => {
                  setActiveLevel(value as AdminLevel);
                  onNodesChange([]);
                }}
              >
                {LEVELS.map((level) => (
                  <DropdownMenuRadioItem key={level.id} value={level.id}>
                    {level.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <MapButton
          aria-label={fitUtilityLabel}
          onClick={() => setFitUtilityKey((k) => k + 1)}
          className={MAP_BUTTON_FRAME}
        >
          <Scan />
        </MapButton>
        {feedersEnabled && (
          <MapButton
            pressed={feedersOpen || shownFeeder !== null}
            aria-label={feedersLabel}
            onClick={toggleFeeders}
            className={MAP_BUTTON_FRAME}
          >
            <Cable />
          </MapButton>
        )}
      </div>

      <div className="absolute bottom-3 left-3 z-10 flex flex-col-reverse items-start gap-1.5">
        <MapButton
          pressed={legendOpen}
          aria-expanded={legendOpen}
          onClick={() => setLegendOpen((v) => !v)}
          className={cn(
            MAP_BUTTON_FRAME,
            "w-auto px-3 text-xs font-semibold lg:hidden",
          )}
        >
          Legend
        </MapButton>
        <Card
          className={`w-37 gap-2 py-3 ${legendOpen ? "" : "hidden"} lg:flex`}
        >
          <CardHeader className="text-center">
            <CardTitle className="text-xs font-semibold">Legend</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 text-xs px-3">
            <div className="flex items-center gap-2">
              <span className="size-3 shrink-0 rounded-full bg-[#ef4444]" />
              <span>Active outage</span>
            </div>
            {unscheduledEnabled && (
              <div className="flex items-center gap-2">
                <span className="size-3 shrink-0 rounded-full bg-[#22c55e]" />
                <span>Resolved outage within period</span>
              </div>
            )}
            <Separator />
            <p>Solid = Whole area</p>
            <p>Striped = Partial area</p>
          </CardContent>
          <Separator />
          <CardFooter className="flex flex-col gap-1 px-2">
            <p className="text-muted-foreground text-xs">
              No color = no outage
            </p>
            <p className="text-muted-foreground text-xs">
              Period: {getPeriodLabel(period)}
            </p>
            {capabilities?.unscheduled === false && (
              <p className="text-muted-foreground text-xs">
                Scheduled notices only — live unscheduled outages are not
                available for {utilityName} yet.
              </p>
            )}
          </CardFooter>
        </Card>
      </div>

      {peeked && isMobile && (
        <AreaPeek
          area={peeked}
          overlay={resolvedAreas ?? []}
          onDetails={() => openDetails(peeked)}
          onClose={() => setPeeked(null)}
        />
      )}

      {labels && hoveredInfo && !peeked && (
        <div
          ref={popupRef}
          className="pointer-events-none absolute z-30 flex flex-col gap-0.5 rounded-md border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-md backdrop-blur-sm"
          style={{
            left:
              popupSide === "left"
                ? hoveredInfo.x - popupWidthRef.current - 12
                : hoveredInfo.x + 12,
            top: hoveredInfo.y + 12,
          }}
        >
          <p className="font-semibold">{labels.primary}</p>
          {labels.secondary && (
            <p className="text-muted-foreground">{labels.secondary}</p>
          )}
          {labels.tertiary && (
            <p className="text-muted-foreground">{labels.tertiary}</p>
          )}
          {hoveredPcode && (
            <AreaStatusLine
              overlay={resolvedAreas ?? []}
              pcode={hoveredPcode}
              className="mt-0.5 border-t pt-1"
            />
          )}
        </div>
      )}

      <AreaSheet
        nodes={nodes}
        onNodesChange={onNodesChange}
        activeLevel={activeLevel}
        resolvedAreas={resolvedAreas ?? []}
        outages={outages ?? { unscheduled: [], scheduled: [] }}
        onHighlight={setHighlight}
        feeders={feeders}
        shownFeeder={shownFeeder?.id ?? null}
        onShowFeeder={onFeederChange}
      />
    </div>
  );
}
