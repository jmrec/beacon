import { cn } from "cn";
import {
  Cable,
  CircleCheck,
  Globe,
  Layers,
  Map as MapIcon,
  Scan,
  Settings2,
  X,
  Zap,
  ZapOff,
} from "lucide-react";
import type {
  DataDrivenPropertyValueSpecification,
  FilterSpecification,
  GeoJSONSource,
  MapLayerMouseEvent,
  Map as MapLibreMap,
} from "maplibre-gl";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { repairMojibake } from "#/lib/mojibake.ts";
import { psgcToTileId, tileIdToPsgc, tilePsgcFor } from "#/lib/psgc.ts";
import type { OutageFeed } from "#/outages/types.ts";
import type { Pcode } from "#/resolver/area-types.ts";
import { getUtility, updatesPausedSince } from "../outages/utilities";
import type { UtilitiesOverview } from "../outages/utilities-overview.ts";
import AreaPeek, { AreaStatusLine, type PeekedArea } from "./AreaPeek";
import AreaSheet, { type MapHighlight } from "./AreaSheet";
import {
  type AreaOverlayCounts,
  type AreaOverlayOutage,
  type AreaOverlayPartial,
  aggregateOverlay,
  type CountMap,
  tallyColor,
  tallyStrokeColor,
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
import { saveHomeArea } from "./home-area.ts";
import {
  geolocationErrorMessage,
  type LocatedAreaResolution,
  type PolygonFeatureLike,
  resolveLocatedArea,
} from "./locate-area.ts";
import { summarizeMapLegend } from "./map-legend.ts";
import {
  hydrateMapSettings,
  setMapSetting,
  useMapSettings,
} from "./map-settings.ts";
import {
  nationalCountGeoJson,
  nationalFillColorExpression,
  resolveNationalUtilityIds,
} from "./national-map.ts";
import { setSetting, useSettings } from "./settings.ts";
import {
  affectedPcodesOf,
  areaLevelOf,
  isAreaNode,
  pcodeAtLevel,
  pushNode,
  type SheetNode,
} from "./sheet.ts";
import UnresolvedAreas from "./UnresolvedAreas";
import { Button } from "./ui/button";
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
  outageHalo: (level: AdminLevel) => `${level}-area-halo`,
  outageOutline: (level: AdminLevel) => `${level}-area-outline`,
  selectOutline: (level: AdminLevel) => `${level}-select-outline`,
  selectHalo: (level: AdminLevel) => `${level}-select-halo`,
  selectShadow: (level: AdminLevel) => `${level}-select-shadow`,
  mineHalo: (level: AdminLevel) => `${level}-mine-halo`,
  mineOutline: (level: AdminLevel) => `${level}-mine-outline`,
  serviceAreaOutline: "service-area-outline",
} as const;

const NATIONAL_ID = {
  fill: (level: AdminLevel) => `national-${level}-fill`,
  line: (level: AdminLevel) => `national-${level}-line`,
  countsSource: "national-utility-counts",
  countsCircle: "national-utility-circles",
  countsSymbol: "national-utility-labels",
} as const;

const CUSTOM_LAYER_IDS = new Set([
  ...LEVELS.flatMap((level) => [
    MAP_ID.boundaryFill(level.id),
    MAP_ID.boundaryOutline(level.id),
    MAP_ID.outageFill(level.id),
    MAP_ID.outageHalo(level.id),
    MAP_ID.outageOutline(level.id),
    MAP_ID.selectOutline(level.id),
    MAP_ID.selectHalo(level.id),
    MAP_ID.selectShadow(level.id),
    MAP_ID.mineHalo(level.id),
    MAP_ID.mineOutline(level.id),
    highlightFillId(level.id),
  ]),
  MAP_ID.serviceAreaOutline,
  ...LEVELS.flatMap((level) => [
    NATIONAL_ID.fill(level.id),
    NATIONAL_ID.line(level.id),
  ]),
  NATIONAL_ID.countsCircle,
  NATIONAL_ID.countsSymbol,
]);

const OVERLAY_OPACITY: Record<AdminLevel, number> = {
  province: 0.45,
  city: 0.55,
  barangay: 0.52,
};

const INITIAL_ZOOM = 12;
const MAX_ZOOM = 16;

const FOCUS_DELAY_MS = 250;
const FOCUS_PADDING = 48;
const FOCUS_MAX_ZOOM = 14;

type Bounds = [[number, number], [number, number]];

export function highlightBounds(
  highlight: MapHighlight,
  areaBounds?: Record<string, number[]>,
): Bounds | null {
  let out: Bounds | null = null;
  for (const pcode of highlight.pcodes) {
    const b = areaBounds?.[pcode] ?? areaBounds?.[tilePsgcFor(pcode)];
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

function extendBoundsFromCoords(
  coords: unknown,
  acc: [number, number, number, number],
) {
  if (!Array.isArray(coords) || coords.length === 0) return;
  if (typeof coords[0] === "number" && typeof coords[1] === "number") {
    const lng = coords[0];
    const lat = coords[1];
    if (lng < acc[0]) acc[0] = lng;
    if (lat < acc[1]) acc[1] = lat;
    if (lng > acc[2]) acc[2] = lng;
    if (lat > acc[3]) acc[3] = lat;
    return;
  }
  for (const child of coords) {
    extendBoundsFromCoords(child, acc);
  }
}

export function boundsFromFeatures(
  features: ReadonlyArray<{ geometry?: { coordinates?: unknown } | null }>,
): Bounds | null {
  const acc: [number, number, number, number] = [
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ];
  for (const feature of features) {
    if (feature.geometry && "coordinates" in feature.geometry) {
      extendBoundsFromCoords(feature.geometry.coordinates, acc);
    }
  }
  if (!Number.isFinite(acc[0])) return null;
  return [
    [acc[0], acc[1]],
    [acc[2], acc[3]],
  ];
}

function resolveAreaBounds(
  map: MapLibreMap,
  highlight: MapHighlight,
  areaBounds?: Record<string, number[]>,
): Bounds | null {
  const fromGeo = highlightBounds(highlight, areaBounds);
  if (fromGeo) return fromGeo;
  if (!map.getSource(MAP_ID.source) || highlight.pcodes.length === 0) {
    return null;
  }
  const cfg = LEVELS.find((l) => l.id === highlight.level);
  if (!cfg) return null;
  const tileIds = [
    ...new Set(
      highlight.pcodes.flatMap((p) => [
        psgcToTileId(p),
        psgcToTileId(tilePsgcFor(p)),
      ]),
    ),
  ];
  const features = map.querySourceFeatures(MAP_ID.source, {
    sourceLayer: cfg.sourceLayer,
    filter: ["in", ["get", cfg.pcodeKey], ["literal", tileIds]],
  });
  return boundsFromFeatures(
    features as ReadonlyArray<{ geometry?: { coordinates?: unknown } | null }>,
  );
}

function sheetPadding(map: MapLibreMap) {
  const pad = {
    top: FOCUS_PADDING,
    bottom: FOCUS_PADDING,
    left: FOCUS_PADDING,
    right: FOCUS_PADDING,
  };
  const sheet =
    document.querySelector<HTMLElement>(
      '[data-slot="sheet-content"][data-state="open"]',
    ) ?? document.querySelector<HTMLElement>('[data-slot="area-peek"]');
  if (!sheet) return pad;
  const box = map.getContainer().getBoundingClientRect();
  // Use offsetWidth/offsetHeight so padding is exact immediately even while
  // the sheet is still sliding in via CSS transform.
  if (sheet.dataset.slot === "area-peek") {
    pad.bottom += Math.min(sheet.offsetHeight + 12, box.height / 2);
    return pad;
  }
  // Full-screen mobile sheets (h-dvh) cover the entire map; leave default padding.
  if (sheet.offsetWidth >= box.width - 16) {
    return pad;
  }
  pad.right += Math.min(sheet.offsetWidth, box.width / 2);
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
  "flex size-8 cursor-pointer items-center justify-center rounded-none border border-[var(--input)] bg-background transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset dark:hover:bg-accent/40 [&_svg]:size-4";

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

const MAP_BUTTON_FRAME =
  "rounded-none border border-[var(--input)] shadow-none";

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

export function resolveClickFit(
  seen: string | null | undefined,
  topAreaPcode: string | null,
): { seen: string | null | undefined; fit: string | null } {
  if (seen === undefined) return { seen: topAreaPcode, fit: null };
  if (!topAreaPcode || topAreaPcode === seen) {
    return { seen: topAreaPcode, fit: null };
  }
  return { seen: topAreaPcode, fit: topAreaPcode };
}

export function clearSelectionOnLocate({
  onClearSelection,
  clearNodes,
  clearFeeder,
}: {
  onClearSelection?: () => void;
  clearNodes: () => void;
  clearFeeder: () => void;
}) {
  if (onClearSelection) {
    onClearSelection();
    return;
  }
  clearNodes();
  clearFeeder();
}

function FitToArea({
  area,
  areaBounds,
  paused = false,
}: {
  area: FitArea | null;
  areaBounds?: Record<string, number[]>;
  paused?: boolean;
}) {
  const { map, isLoaded } = useMap();
  const lastFittedKey = useRef<number | null>(null);
  useEffect(() => {
    if (!map || !isLoaded || !area || paused) return;
    if (lastFittedKey.current === area.key) return;
    const bounds = resolveAreaBounds(
      map,
      {
        level: areaLevelOf(area.pcode) ?? "barangay",
        pcodes: [area.pcode],
      },
      areaBounds,
    );
    if (!bounds) return;
    return fitAfterSheet(map, bounds, () => {
      lastFittedKey.current = area.key;
    });
  }, [map, isLoaded, area, areaBounds, paused]);
  return null;
}

// Wait at most one frame so a newly opened sheet/peek is in the DOM before
// reading its offset dimensions, then zoom immediately in parallel with slide-in.
function fitAfterSheet(map: MapLibreMap, bounds: Bounds, onFit?: () => void) {
  let cancelled = false;
  const raf = requestAnimationFrame(() => {
    if (cancelled) return;
    onFit?.();
    fitHighlight(map, bounds);
  });
  return () => {
    cancelled = true;
    cancelAnimationFrame(raf);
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
    const bounds = resolveAreaBounds(map, selection, areaBounds);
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
  paused = false,
  skipAutoFitForUtilityRef,
}: {
  bounds: Bounds;
  fitKey: number;
  utilityId: string;
  hasGeo: boolean;
  paused?: boolean;
  skipAutoFitForUtilityRef?: React.RefObject<string | null>;
}) {
  const { map, isLoaded } = useMap();
  const prevFitKeyRef = useRef(fitKey);
  // Fit on first load, whenever the utility or its bounds change, or when
  // requested by the fit-to-utility button. A matching home or sheet area fits
  // after this, so an explicit selection still wins on initial load.
  useEffect(() => {
    const explicit = fitKey !== prevFitKeyRef.current;
    prevFitKeyRef.current = fitKey;
    if (!map || !isLoaded || paused) return;
    if (utilityId !== "beneco" && !hasGeo) return;
    if (skipAutoFitForUtilityRef) {
      if (explicit) {
        skipAutoFitForUtilityRef.current = null;
      } else if (skipAutoFitForUtilityRef.current === utilityId) {
        return;
      } else {
        skipAutoFitForUtilityRef.current = null;
      }
    }
    map.fitBounds(bounds, {
      padding: sheetPadding(map),
      duration: 600,
    });
  }, [
    map,
    isLoaded,
    bounds,
    fitKey,
    utilityId,
    hasGeo,
    paused,
    skipAutoFitForUtilityRef,
  ]);
  return null;
}

type LocatedTarget = {
  longitude: number;
  latitude: number;
  key: number;
};

function LocateResolver({
  target,
  utilityId,
  cityNames,
  provinceNames,
  onResolved,
}: {
  target: LocatedTarget | null;
  utilityId: string;
  cityNames?: Record<string, string>;
  provinceNames?: Record<string, string>;
  onResolved: (resolution: LocatedAreaResolution) => void;
}) {
  const { map, isLoaded } = useMap();
  const latestRef = useRef({
    utilityId,
    cityNames,
    provinceNames,
    onResolved,
  });
  latestRef.current = { utilityId, cityNames, provinceNames, onResolved };
  const resolvedKeyRef = useRef<number | null>(null);

  useEffect(() => {
    if (!map || !isLoaded || !target) return;
    if (resolvedKeyRef.current === target.key) return;
    let cancelled = false;
    const resolve = () => {
      if (cancelled || resolvedKeyRef.current === target.key) return;
      if (!map.getSource(MAP_ID.source)) return;
      const barangayFeatures = map.querySourceFeatures(MAP_ID.source, {
        sourceLayer: "PH_Adm4_BgySubMuns",
      }) as unknown as PolygonFeatureLike[];
      const cityFeatures = map.querySourceFeatures(MAP_ID.source, {
        sourceLayer: "PH_Adm3_MuniCities",
      }) as unknown as PolygonFeatureLike[];
      const {
        utilityId: currentUtility,
        cityNames: cNames,
        provinceNames: pNames,
        onResolved: finish,
      } = latestRef.current;
      const result = resolveLocatedArea({
        coords: target,
        barangayFeatures,
        cityFeatures,
        currentUtilityId: currentUtility,
        cityNames: cNames,
        provinceNames: pNames,
      });
      if (!result) return;
      resolvedKeyRef.current = target.key;
      finish(result);
    };
    map.once("idle", resolve);
    return () => {
      cancelled = true;
      map.off("idle", resolve);
    };
  }, [map, isLoaded, target]);

  return null;
}

function FitToNational({ active }: { active: boolean }) {
  const { map, isLoaded } = useMap();
  useEffect(() => {
    if (!map || !isLoaded || !active) return;
    map.fitBounds(PHILIPPINES_BOUNDS, { padding: 24, duration: 600 });
  }, [map, isLoaded, active]);
  return null;
}

function FitToFeeder({
  feeder,
  areaBounds,
  paused = false,
}: {
  feeder: FeederCoverage | null;
  areaBounds?: Record<string, number[]>;
  paused?: boolean;
}) {
  const { map, isLoaded } = useMap();
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const id = feeder?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: refit only when the feeder or its geo bounds change
  useEffect(() => {
    if (!map || !isLoaded || !feeder || pausedRef.current) return;
    const bounds = resolveAreaBounds(
      map,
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

type UtilityChooser = {
  primary: string;
  secondary: string;
  utilities: NationalUtilityRow[];
} | null;

type NationalHover =
  | {
      x: number;
      y: number;
      type: "area";
      props: Record<string, unknown>;
    }
  | {
      x: number;
      y: number;
      type: "utility";
      utilityId: string;
      shortName: string;
      name: string;
      total: number;
      ongoing: number;
    }
  | null;

function noticeText(total: number, ongoing: number): string {
  const count =
    total >= 1
      ? `${total} ${total === 1 ? "notice" : "notices"}`
      : "No notices";
  return ongoing > 0 ? `${count} · ${ongoing} ongoing` : count;
}

type NationalUtilityRow = {
  id: string;
  shortName: string;
  name: string;
  total: number;
  ongoing: number;
  notice: string | null;
};

function nationalUtilityRows(
  utilityIds: readonly string[],
  overview: UtilitiesOverview | undefined,
): NationalUtilityRow[] {
  return utilityIds.map((id) => {
    const overviewItem = overview?.utilities.find((u) => u.id === id);
    const registry = getUtility(id);
    const total = overviewItem?.counts.total ?? 0;
    const ongoing = overviewItem?.counts.ongoing ?? 0;
    return {
      id,
      shortName: overviewItem?.shortName ?? registry?.shortName ?? id,
      name: overviewItem?.name ?? registry?.name ?? id,
      total,
      ongoing,
      notice: overview ? noticeText(total, ongoing) : null,
    };
  });
}

function nationalAreaHover(
  props: Record<string, unknown>,
  level: AdminLevel,
  overview: UtilitiesOverview | undefined,
  cityNames?: Record<string, string>,
  provinceNames?: Record<string, string>,
) {
  const labels = tooltipLabels(props, cityNames, provinceNames);
  const utilityIds = resolveNationalUtilityIds(props, level, overview);
  return {
    labels,
    utilities: nationalUtilityRows(utilityIds, overview),
  };
}

function UtilityStatusIcon({
  total,
  ongoing,
}: {
  total: number;
  ongoing: number;
}) {
  if (total > 0) {
    const tone =
      ongoing > 0
        ? "text-rose-600 dark:text-rose-400"
        : "text-amber-600 dark:text-amber-400";
    return <Zap aria-hidden="true" className={`size-3.5 shrink-0 ${tone}`} />;
  }
  return (
    <CircleCheck
      aria-hidden="true"
      className="size-3.5 shrink-0 text-muted-foreground"
    />
  );
}

function pcodeOf(props: Record<string, unknown>, key: string) {
  return props[key] != null ? tileIdToPsgc(props[key]) : undefined;
}

function cityLabel(
  props: Record<string, unknown>,
  cityNames?: Record<string, string>,
) {
  const label =
    cityNameFor(pcodeOf(props, "adm3_psgc"), cityNames) ??
    (props.adm3_en != null ? String(props.adm3_en) : undefined);
  return label == null ? undefined : repairMojibake(label);
}

function provinceLabel(
  props: Record<string, unknown>,
  provinceNames?: Record<string, string>,
) {
  const label =
    provinceNameFor(pcodeOf(props, "adm2_psgc"), provinceNames) ??
    (props.adm2_en != null ? String(props.adm2_en) : undefined);
  return label == null ? undefined : repairMojibake(label);
}

export function tooltipLabels(
  props: Record<string, unknown>,
  cityNames?: Record<string, string>,
  provinceNames?: Record<string, string>,
) {
  if ("adm4_en" in props || "adm4_psgc" in props) {
    const city = cityLabel(props, cityNames);
    const province = provinceLabel(props, provinceNames);
    return {
      primary: repairMojibake(
        props.adm4_en != null ? String(props.adm4_en) : "",
      ),
      secondary: [city, province].filter(Boolean).join(", "),
      tertiary: "",
    };
  }
  if ("adm3_en" in props || "adm3_psgc" in props) {
    return {
      primary: repairMojibake(
        props.adm3_en != null ? String(props.adm3_en) : "",
      ),
      secondary: provinceLabel(props, provinceNames) ?? "",
      tertiary: "",
    };
  }
  return {
    primary:
      props.adm2_en != null
        ? repairMojibake(String(props.adm2_en))
        : (provinceLabel(props, provinceNames) ?? ""),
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
      MAP_ID.selectShadow(level.id),
      MAP_ID.selectHalo(level.id),
      MAP_ID.selectOutline(level.id),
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
      MAP_ID.selectShadow(level.id),
      MAP_ID.selectHalo(level.id),
      MAP_ID.selectOutline(level.id),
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

function buildStrokeColorExpression(
  counts: CountMap,
  pcodeKey: PcodeKey,
): FillColorSpec {
  const pairs: (number | string)[] = [];

  for (const [pcode, tally] of counts) {
    const color = tallyStrokeColor(tally);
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

export function buildOpacityExpression(
  counts: CountMap,
  partial: Set<string>,
  pcodeKey: PcodeKey,
  level: AdminLevel,
  hasSelection: boolean,
): DataDrivenPropertyValueSpecification<number> {
  const dim = hasSelection ? SPOTLIGHT_DIM : 1;
  const solid = OVERLAY_OPACITY[level] * dim;
  const striped = solid * 0.75;
  const pairs: (number | string)[] = [];
  for (const pcode of counts.keys()) {
    if (partial.has(pcode)) {
      pairs.push(psgcToTileId(pcode), striped);
    }
  }
  const base =
    pairs.length === 0
      ? solid
      : ([
          "match",
          ["get", pcodeKey],
          ...pairs,
          solid,
        ] as unknown as DataDrivenPropertyValueSpecification<number>);
  return [
    "case",
    ["boolean", ["feature-state", "selected"], false],
    SELECTED_OPACITY,
    ["boolean", ["feature-state", "hover"], false],
    0.9,
    base,
  ] as DataDrivenPropertyValueSpecification<number>;
}

export function buildBoundaryFillOpacityExpression(
  hasSelection: boolean,
): DataDrivenPropertyValueSpecification<number> {
  return [
    "case",
    ["boolean", ["feature-state", "selected"], false],
    SELECTED_TINT_OPACITY,
    hasSelection
      ? BOUNDARY_FILL_OPACITY * SPOTLIGHT_DIM
      : BOUNDARY_FILL_OPACITY,
  ] as DataDrivenPropertyValueSpecification<number>;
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
  hasSelection: boolean,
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
    buildOpacityExpression(counts, partial, pcodeKey, level, hasSelection),
  );
}

function layerAfter(map: MapLibreMap, id: string): string | undefined {
  const layers = map.getStyle().layers ?? [];
  const index = layers.findIndex((layer) => layer.id === id);
  return index >= 0 ? layers[index + 1]?.id : undefined;
}

// Outage lines sit above the gray boundaries and fill layers, and below
// selection and "mine" outlines so those interactive states stay on top.
function outageLineAnchor(
  map: MapLibreMap,
  level: AdminLevel,
): string | undefined {
  for (const id of [
    MAP_ID.selectShadow(level),
    MAP_ID.selectHalo(level),
    MAP_ID.selectOutline(level),
    MAP_ID.mineHalo(level),
    MAP_ID.mineOutline(level),
  ]) {
    if (map.getLayer(id)) return id;
  }
  const layers = map.getStyle().layers ?? [];
  const boundary = layers.findIndex(
    (layer) => layer.id === MAP_ID.boundaryOutline(level),
  );
  if (boundary < 0) return undefined;
  for (let i = boundary + 1; i < layers.length; i++) {
    const id = layers[i]?.id;
    if (id === MAP_ID.outageHalo(level) || id === MAP_ID.outageOutline(level)) {
      continue;
    }
    return id;
  }
  return undefined;
}

function applyOutageLineLayers(
  map: MapLibreMap,
  level: AdminLevel,
  sourceLayer: string,
  pcodeKey: PcodeKey,
  counts: CountMap,
  visible: boolean,
) {
  const haloId = MAP_ID.outageHalo(level);
  const outlineId = MAP_ID.outageOutline(level);
  const anchor = outageLineAnchor(map, level);
  const tileIds = [...counts.keys()].map(psgcToTileId);
  const filter: FilterSpecification = [
    "in",
    ["get", pcodeKey],
    ["literal", tileIds],
  ];
  const on = visible && counts.size > 0;
  const layout = {
    visibility: on ? "visible" : "none",
    "line-join": "round",
    "line-cap": "round",
  } as const;

  if (!map.getLayer(haloId)) {
    map.addLayer(
      {
        id: haloId,
        type: "line",
        source: MAP_ID.source,
        "source-layer": sourceLayer,
        filter,
        layout,
        paint: {
          "line-color": buildColorExpression(counts, pcodeKey),
          "line-width": [
            "interpolate",
            ["linear"],
            ["zoom"],
            6,
            6,
            10,
            4,
            14,
            2,
          ],
          "line-blur": [
            "interpolate",
            ["linear"],
            ["zoom"],
            6,
            4,
            10,
            2.5,
            14,
            1,
          ],
          "line-opacity": [
            "interpolate",
            ["linear"],
            ["zoom"],
            6,
            0.55,
            11,
            0.35,
            14,
            0.2,
          ],
        },
      },
      map.getLayer(outlineId) ? outlineId : anchor,
    );
  }
  if (!map.getLayer(outlineId)) {
    map.addLayer(
      {
        id: outlineId,
        type: "line",
        source: MAP_ID.source,
        "source-layer": sourceLayer,
        filter,
        layout,
        paint: {
          "line-color": buildStrokeColorExpression(counts, pcodeKey),
          "line-width": [
            "interpolate",
            ["linear"],
            ["zoom"],
            6,
            1.5,
            10,
            2,
            14,
            2.5,
          ],
          "line-opacity": 0.9,
        },
      },
      anchor,
    );
  }

  for (const id of [haloId, outlineId]) {
    map.setFilter(id, filter);
    map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
  }
  map.setPaintProperty(
    haloId,
    "line-color",
    buildColorExpression(counts, pcodeKey),
  );
  map.setPaintProperty(
    outlineId,
    "line-color",
    buildStrokeColorExpression(counts, pcodeKey),
  );
}

function updateAreaOverlays(
  map: MapLibreMap,
  counts: AreaOverlayCounts,
  activeLevel: AdminLevel,
  show: boolean,
  partial: AreaOverlayPartial,
  hasSelection: boolean,
) {
  for (const level of LEVELS) {
    const visible =
      show && activeLevel === level.id && counts[level.id].size > 0;
    applyOverlayLayer(
      map,
      MAP_ID.outageFill(level.id),
      level.sourceLayer,
      MAP_ID.boundaryOutline(level.id),
      level.pcodeKey,
      level.id,
      counts[level.id],
      visible,
      partial[level.id],
      hasSelection,
    );
    applyOutageLineLayers(
      map,
      level.id,
      level.sourceLayer,
      level.pcodeKey,
      counts[level.id],
      show && activeLevel === level.id,
    );
  }
}

function updateOverlayOpacity(
  map: MapLibreMap,
  level: AdminLevel,
  counts: AreaOverlayCounts,
  partial: AreaOverlayPartial,
  hasSelection: boolean,
) {
  const cfg = LEVELS.find((l) => l.id === level);
  const layerId = MAP_ID.outageFill(level);
  if (!cfg || !map.getLayer(layerId)) return;
  map.setPaintProperty(
    layerId,
    "fill-opacity",
    buildOpacityExpression(
      counts[level],
      partial[level],
      cfg.pcodeKey,
      level,
      hasSelection,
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

const SELECT_LINE_OPACITY = [
  "case",
  ["boolean", ["feature-state", "selected"], false],
  1,
  0,
] as DataDrivenPropertyValueSpecification<number>;

function selectLineColors(
  level: AdminLevel,
  dark: boolean,
): Record<string, string> {
  return {
    [MAP_ID.selectShadow(level)]: dark
      ? "rgba(0,0,0,0.7)"
      : "rgba(15,23,42,0.4)",
    [MAP_ID.selectHalo(level)]: dark ? "#0f172a" : "#ffffff",
    [MAP_ID.selectOutline(level)]: dark ? "#f8fafc" : "#0f172a",
  };
}

function ensureSelectLayers(map: MapLibreMap, utilityId: string) {
  const dark = isDark();
  for (const level of LEVELS) {
    const cfg = LEVELS.find((l) => l.id === level.id);
    if (!cfg) continue;
    const filter = utilityFilterForLevel(utilityId, level.id);
    const colors = selectLineColors(level.id, dark);
    const base = {
      source: MAP_ID.source,
      "source-layer": cfg.sourceLayer,
      filter,
      layout: { visibility: "none" as const },
    };
    if (!map.getLayer(MAP_ID.selectShadow(level.id))) {
      map.addLayer(
        {
          ...base,
          id: MAP_ID.selectShadow(level.id),
          type: "line",
          paint: {
            "line-color": colors[MAP_ID.selectShadow(level.id)],
            "line-width": 12,
            "line-blur": 10,
            "line-translate": [4, 6],
            "line-opacity": SELECT_LINE_OPACITY,
          },
        },
        map.getLayer(MAP_ID.outageOutline(level.id))
          ? layerAfter(map, MAP_ID.outageOutline(level.id))
          : map.getLayer(MAP_ID.outageHalo(level.id))
            ? layerAfter(map, MAP_ID.outageHalo(level.id))
            : map.getLayer(MAP_ID.outageFill(level.id))
              ? MAP_ID.outageFill(level.id)
              : MAP_ID.boundaryOutline(level.id),
      );
    }
    if (!map.getLayer(MAP_ID.selectHalo(level.id))) {
      map.addLayer({
        ...base,
        id: MAP_ID.selectHalo(level.id),
        type: "line",
        paint: {
          "line-color": colors[MAP_ID.selectHalo(level.id)],
          "line-width": 6,
          "line-opacity": SELECT_LINE_OPACITY,
        },
      });
    }
    if (!map.getLayer(MAP_ID.selectOutline(level.id))) {
      map.addLayer({
        ...base,
        id: MAP_ID.selectOutline(level.id),
        type: "line",
        paint: {
          "line-color": colors[MAP_ID.selectOutline(level.id)],
          "line-width": 2.5,
          "line-opacity": SELECT_LINE_OPACITY,
        },
      });
    }
  }
}

function updateSelectTheme(map: MapLibreMap, dark: boolean) {
  for (const level of LEVELS) {
    const colors = selectLineColors(level.id, dark);
    for (const id of [
      MAP_ID.selectShadow(level.id),
      MAP_ID.selectHalo(level.id),
      MAP_ID.selectOutline(level.id),
    ]) {
      if (map.getLayer(id)) {
        map.setPaintProperty(id, "line-color", colors[id]);
      }
    }
  }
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
      MAP_ID.outageHalo(level.id),
      MAP_ID.outageOutline(level.id),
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

function nationalFilter(level: AdminLevel): FilterSpecification | undefined {
  if (level === "barangay") {
    return ["!=", ["get", "geo_level"], "SubMun"];
  }
  return undefined;
}

function addNationalLayers(map: MapLibreMap) {
  if (!map.getSource(NATIONAL_ID.countsSource)) {
    map.addSource(NATIONAL_ID.countsSource, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
  }
  for (const level of LEVELS) {
    const fillId = NATIONAL_ID.fill(level.id);
    const lineId = NATIONAL_ID.line(level.id);
    const filter = nationalFilter(level.id);
    if (!map.getLayer(fillId)) {
      map.addLayer({
        id: fillId,
        type: "fill",
        source: MAP_ID.source,
        "source-layer": level.sourceLayer,
        ...(filter ? { filter } : {}),
        layout: { visibility: "none" },
        paint: { "fill-color": "#cbd5e1", "fill-opacity": 0.55 },
      });
    }
    if (!map.getLayer(lineId)) {
      map.addLayer({
        id: lineId,
        type: "line",
        source: MAP_ID.source,
        "source-layer": level.sourceLayer,
        ...(filter ? { filter } : {}),
        layout: { visibility: "none" },
        paint: {
          "line-color": "rgba(100,116,139,0.45)",
          "line-width": 0.8,
        },
      });
    }
  }
  if (!map.getLayer(NATIONAL_ID.countsCircle)) {
    map.addLayer({
      id: NATIONAL_ID.countsCircle,
      type: "circle",
      source: NATIONAL_ID.countsSource,
      layout: { visibility: "none" },
      paint: {
        "circle-radius": 13,
        "circle-color": "#b91c1c",
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 1.5,
      },
    });
  }
  if (!map.getLayer(NATIONAL_ID.countsSymbol)) {
    map.addLayer({
      id: NATIONAL_ID.countsSymbol,
      type: "symbol",
      source: NATIONAL_ID.countsSource,
      layout: {
        visibility: "none",
        "text-field": ["to-string", ["get", "total"]],
        "text-font": ["Noto Sans Bold"],
        "text-size": 12,
        "text-allow-overlap": true,
        "text-ignore-placement": true,
      },
      paint: { "text-color": "#ffffff" },
    });
  }
}

function removeNationalLayers(map: MapLibreMap) {
  for (const level of LEVELS) {
    for (const id of [NATIONAL_ID.fill(level.id), NATIONAL_ID.line(level.id)]) {
      if (map.getLayer(id)) map.removeLayer(id);
    }
  }
  for (const id of [NATIONAL_ID.countsSymbol, NATIONAL_ID.countsCircle]) {
    if (map.getLayer(id)) map.removeLayer(id);
  }
  if (map.getSource(NATIONAL_ID.countsSource)) {
    map.removeSource(NATIONAL_ID.countsSource);
  }
}

type SelectedArea = {
  level: AdminLevel;
  pcode: Pcode;
  props: Record<string, unknown>;
};

// Every area the open sheet is about: one clicked area, or all an outage reaches.
export type MapSelection = {
  level: AdminLevel;
  pcodes: Pcode[];
};

export type SelectedFeatureSet = {
  sourceLayer: string;
  ids: Set<number>;
};

export function selectedFeatureSet(
  selection: MapSelection | null,
  activeLevel: AdminLevel,
  enabled: boolean,
): SelectedFeatureSet {
  const sourceLayer =
    LEVELS.find((level) => level.id === activeLevel)?.sourceLayer ?? "";
  if (!enabled || !selection || selection.level !== activeLevel) {
    return { sourceLayer, ids: new Set() };
  }
  return {
    sourceLayer,
    ids: new Set(selection.pcodes.map(psgcToTileId)),
  };
}

export function diffFeatureIds(
  prev: SelectedFeatureSet,
  next: SelectedFeatureSet,
): {
  clear: { sourceLayer: string; id: number }[];
  set: { sourceLayer: string; id: number }[];
} {
  const sameLayer = prev.sourceLayer === next.sourceLayer;
  const clear: { sourceLayer: string; id: number }[] = [];
  const set: { sourceLayer: string; id: number }[] = [];
  for (const id of prev.ids) {
    if (!sameLayer || !next.ids.has(id)) {
      clear.push({ sourceLayer: prev.sourceLayer, id });
    }
  }
  for (const id of next.ids) {
    if (!sameLayer || !prev.ids.has(id)) {
      set.push({ sourceLayer: next.sourceLayer, id });
    }
  }
  return { clear, set };
}

type BoundaryLayersProps = {
  utilityId: string;
  areaBounds?: Record<string, number[]>;
  activeLevel: AdminLevel;
  nationalLevel: AdminLevel;
  showBaseMap: boolean;
  showBoundaries: boolean;
  counts: AreaOverlayCounts;
  partial: AreaOverlayPartial;
  selected: MapSelection | null;
  highlight: MapHighlight | null;
  mine: Pcode | null;
  scope?: "national";
  nationalOverview?: UtilitiesOverview;
  onHover: (info: HoverInfo) => void;
  onSelect: (sel: SelectedArea) => void;
  onNationalHover: (info: NationalHover) => void;
  onNationalAreaClick: (
    props: Record<string, unknown>,
    level: AdminLevel,
  ) => void;
  onSelectUtility?: (utilityId: string) => void;
};

function BoundaryLayers({
  utilityId,
  areaBounds,
  activeLevel,
  nationalLevel,
  showBaseMap,
  showBoundaries,
  counts,
  partial,
  selected,
  highlight,
  mine,
  scope,
  nationalOverview,
  onHover,
  onSelect,
  onNationalHover,
  onNationalAreaClick,
  onSelectUtility,
}: BoundaryLayersProps) {
  const { map, isLoaded, resolvedTheme } = useMap();
  const isNational = scope === "national";

  const utilityIdRef = useRef(utilityId);
  utilityIdRef.current = utilityId;
  const activeLevelRef = useRef(activeLevel);
  activeLevelRef.current = activeLevel;
  const nationalLevelRef = useRef(nationalLevel);
  nationalLevelRef.current = nationalLevel;
  const showBaseMapRef = useRef(showBaseMap);
  showBaseMapRef.current = showBaseMap;
  const showBoundariesRef = useRef(showBoundaries);
  showBoundariesRef.current = showBoundaries;
  const countsRef = useRef(counts);
  countsRef.current = counts;
  const partialRef = useRef(partial);
  partialRef.current = partial;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const hoveredFeatureRef = useRef<{
    sourceLayer: string;
    id: number;
  } | null>(null);
  const appliedSelectionRef = useRef<SelectedFeatureSet>({
    sourceLayer: "",
    ids: new Set<number>(),
  });
  const appliedPaintRef = useRef<{
    hasSelection: boolean;
    level: AdminLevel | null;
  }>({ hasSelection: false, level: null });
  const onHoverRef = useRef(onHover);
  onHoverRef.current = onHover;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const highlightRef = useRef(highlight);
  highlightRef.current = highlight;
  const mineRef = useRef(mine);
  mineRef.current = mine;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const onNationalHoverRef = useRef(onNationalHover);
  onNationalHoverRef.current = onNationalHover;
  const onNationalAreaClickRef = useRef(onNationalAreaClick);
  onNationalAreaClickRef.current = onNationalAreaClick;
  const onSelectUtilityRef = useRef(onSelectUtility);
  onSelectUtilityRef.current = onSelectUtility;

  useEffect(() => {
    const m = map;
    if (!m || !isLoaded) return;

    addBenguetSource(m);
    addBoundaryLevels(m);
    addNationalLayers(m);
    const national = scopeRef.current === "national";
    const initialSelection = selectedFeatureSet(
      selectedRef.current,
      activeLevelRef.current,
      !national && showBoundariesRef.current,
    );
    updateAreaOverlays(
      m,
      countsRef.current,
      activeLevelRef.current,
      !national && showBoundariesRef.current,
      partialRef.current,
      initialSelection.ids.size > 0,
    );
    ensureSelectLayers(m, utilityIdRef.current);
    updateBoundaryFilters(m, utilityIdRef.current);
    updateBoundaryVisibility(
      m,
      activeLevelRef.current,
      !national && showBoundariesRef.current,
    );
    updateBaseMapVisibility(m, showBaseMapRef.current);
    ensureHighlightLayers(m);
    updateHighlightLayers(m, national ? null : highlightRef.current);
    setMineOutline(m, national ? null : mineRef.current);

    const moves: Array<[string, (e: MapLayerMouseEvent) => void]> = [];
    const leaves: Array<[string, () => void]> = [];
    const clicks: Array<[string, (e: MapLayerMouseEvent) => void]> = [];
    for (const level of LEVELS) {
      const id = MAP_ID.boundaryFill(level.id);
      const move = (e: MapLayerMouseEvent) => {
        if (scopeRef.current === "national") return;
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
            const next = {
              sourceLayer: level.sourceLayer,
              id: psgcToTileId(tileIdToPsgc(raw)),
            };
            const prev = hoveredFeatureRef.current;
            if (
              !prev ||
              prev.sourceLayer !== next.sourceLayer ||
              prev.id !== next.id
            ) {
              if (prev) {
                m.setFeatureState(
                  {
                    source: MAP_ID.source,
                    sourceLayer: prev.sourceLayer,
                    id: prev.id,
                  },
                  { hover: false },
                );
              }
              m.setFeatureState(
                {
                  source: MAP_ID.source,
                  sourceLayer: next.sourceLayer,
                  id: next.id,
                },
                { hover: true },
              );
              hoveredFeatureRef.current = next;
            }
          }
        }
      };
      const leave = () => {
        if (scopeRef.current === "national") return;
        m.getCanvas().style.cursor = "";
        onHoverRef.current(null);
        const prev = hoveredFeatureRef.current;
        if (prev && prev.sourceLayer === level.sourceLayer) {
          m.setFeatureState(
            {
              source: MAP_ID.source,
              sourceLayer: prev.sourceLayer,
              id: prev.id,
            },
            { hover: false },
          );
          hoveredFeatureRef.current = null;
        }
      };
      const click = (e: MapLayerMouseEvent) => {
        if (scopeRef.current === "national") return;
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

    for (const level of LEVELS) {
      const id = NATIONAL_ID.fill(level.id);
      const move = (e: MapLayerMouseEvent) => {
        if (
          scopeRef.current !== "national" ||
          nationalLevelRef.current !== level.id
        ) {
          return;
        }
        const feature = e.features?.[0];
        if (!feature) return;
        const props = (feature.properties ?? {}) as Record<string, unknown>;
        m.getCanvas().style.cursor =
          resolveNationalUtilityIds(props, level.id, undefined).length > 0
            ? "pointer"
            : "";
        onNationalHoverRef.current({
          x: e.point.x,
          y: e.point.y,
          type: "area",
          props,
        });
      };
      const leave = () => {
        if (scopeRef.current !== "national") return;
        m.getCanvas().style.cursor = "";
        onNationalHoverRef.current(null);
      };
      const click = (e: MapLayerMouseEvent) => {
        if (
          scopeRef.current !== "national" ||
          nationalLevelRef.current !== level.id
        ) {
          return;
        }
        const props = (e.features?.[0]?.properties ?? {}) as Record<
          string,
          unknown
        >;
        onNationalAreaClickRef.current(props, level.id);
      };
      m.on("mousemove", id, move);
      m.on("mouseleave", id, leave);
      m.on("click", id, click);
      moves.push([id, move]);
      leaves.push([id, leave]);
      clicks.push([id, click]);
    }

    const nationalLeave = () => {
      if (scopeRef.current !== "national") return;
      m.getCanvas().style.cursor = "";
      onNationalHoverRef.current(null);
    };
    const countsMove = (e: MapLayerMouseEvent) => {
      if (scopeRef.current !== "national") return;
      const props = e.features?.[0]?.properties;
      if (!props?.utilityId) return;
      m.getCanvas().style.cursor = "pointer";
      onNationalHoverRef.current({
        x: e.point.x,
        y: e.point.y,
        type: "utility",
        utilityId: String(props.utilityId),
        shortName: String(props.shortName ?? ""),
        name: String(props.name ?? ""),
        total: Number(props.total ?? 0),
        ongoing: Number(props.ongoing ?? 0),
      });
    };
    const countsClick = (e: MapLayerMouseEvent) => {
      if (scopeRef.current !== "national") return;
      const utilityId = e.features?.[0]?.properties?.utilityId;
      if (utilityId != null) {
        onSelectUtilityRef.current?.(String(utilityId));
      }
    };

    for (const id of [NATIONAL_ID.countsCircle, NATIONAL_ID.countsSymbol]) {
      m.on("mousemove", id, countsMove);
      m.on("mouseleave", id, nationalLeave);
      m.on("click", id, countsClick);
    }
    moves.push(
      [NATIONAL_ID.countsCircle, countsMove],
      [NATIONAL_ID.countsSymbol, countsMove],
    );
    leaves.push(
      [NATIONAL_ID.countsCircle, nationalLeave],
      [NATIONAL_ID.countsSymbol, nationalLeave],
    );
    clicks.push(
      [NATIONAL_ID.countsCircle, countsClick],
      [NATIONAL_ID.countsSymbol, countsClick],
    );

    return () => {
      for (const [id, move] of moves) m.off("mousemove", id, move);
      for (const [id, leave] of leaves) m.off("mouseleave", id, leave);
      for (const [id, click] of clicks) m.off("click", id, click);
      const hovered = hoveredFeatureRef.current;
      if (hovered) {
        if (m.getSource(MAP_ID.source)) {
          m.setFeatureState(
            {
              source: MAP_ID.source,
              sourceLayer: hovered.sourceLayer,
              id: hovered.id,
            },
            { hover: false },
          );
        }
        hoveredFeatureRef.current = null;
      }
      appliedSelectionRef.current = {
        sourceLayer: "",
        ids: new Set<number>(),
      };
      appliedPaintRef.current = { hasSelection: false, level: null };
      removeNationalLayers(m);
      removeBoundaryLayers(m);
    };
  }, [map, isLoaded]);

  useEffect(() => {
    if (!map || !isLoaded || !map.getSource(MAP_ID.source)) return;
    updateBoundaryFilters(map, utilityId);
  }, [map, isLoaded, utilityId]);

  useEffect(() => {
    if (!map || !isLoaded) return;
    updateBaseMapVisibility(map, showBaseMap);
  }, [map, isLoaded, showBaseMap]);

  useEffect(() => {
    if (!map || !isLoaded || !map.getSource(MAP_ID.source)) return;
    updateBoundaryVisibility(map, activeLevel, !isNational && showBoundaries);
  }, [map, isLoaded, activeLevel, showBoundaries, isNational]);

  useEffect(() => {
    if (!map || !isLoaded || !map.getSource(MAP_ID.source)) return;
    const selection = selectedFeatureSet(
      selectedRef.current,
      activeLevel,
      !isNational && showBoundaries,
    );
    updateAreaOverlays(
      map,
      counts,
      activeLevel,
      !isNational && showBoundaries,
      partial,
      selection.ids.size > 0,
    );
  }, [map, isLoaded, counts, partial, activeLevel, showBoundaries, isNational]);

  useEffect(() => {
    const m = map;
    if (!m || !isLoaded || !m.getSource(MAP_ID.source)) return;
    const next = selectedFeatureSet(
      selected,
      activeLevel,
      !isNational && showBoundaries,
    );
    const { clear, set } = diffFeatureIds(appliedSelectionRef.current, next);
    for (const item of clear) {
      m.setFeatureState(
        {
          source: MAP_ID.source,
          sourceLayer: item.sourceLayer,
          id: item.id,
        },
        { selected: false },
      );
    }
    for (const item of set) {
      m.setFeatureState(
        {
          source: MAP_ID.source,
          sourceLayer: item.sourceLayer,
          id: item.id,
        },
        { selected: true },
      );
    }
    appliedSelectionRef.current = next;
    const hasSelection = next.ids.size > 0;
    const applied = appliedPaintRef.current;
    if (
      hasSelection !== applied.hasSelection ||
      activeLevel !== applied.level
    ) {
      appliedPaintRef.current = { hasSelection, level: activeLevel };
      const fillId = MAP_ID.boundaryFill(activeLevel);
      if (m.getLayer(fillId)) {
        m.setPaintProperty(
          fillId,
          "fill-opacity",
          buildBoundaryFillOpacityExpression(hasSelection),
        );
      }
      updateOverlayOpacity(
        m,
        activeLevel,
        countsRef.current,
        partialRef.current,
        hasSelection,
      );
    }
  }, [map, isLoaded, selected, activeLevel, showBoundaries, isNational]);

  useEffect(() => {
    const m = map;
    if (!m || !isLoaded || !m.getSource(MAP_ID.source)) return;
    updateSelectTheme(m, resolvedTheme === "dark");
  }, [map, isLoaded, resolvedTheme]);

  useEffect(() => {
    const m = map;
    if (!m || !isLoaded || !m.getSource(MAP_ID.source)) return;
    ensureHighlightLayers(m);
    updateHighlightLayers(m, isNational ? null : highlight);
  }, [map, isLoaded, highlight, isNational]);

  useEffect(() => {
    if (!map || !isLoaded || !map.getSource(MAP_ID.source)) return;
    setMineOutline(map, isNational ? null : mine);
  }, [map, isLoaded, mine, isNational]);

  useEffect(() => {
    const m = map;
    if (!m || !isLoaded || !m.getLayer(NATIONAL_ID.countsCircle)) return;
    const dark = resolvedTheme === "dark";
    for (const level of LEVELS) {
      const fillId = NATIONAL_ID.fill(level.id);
      const lineId = NATIONAL_ID.line(level.id);
      const visibility =
        isNational && nationalLevel === level.id ? "visible" : "none";
      const filter = nationalFilter(level.id);
      for (const id of [fillId, lineId]) {
        if (!m.getLayer(id)) continue;
        m.setLayoutProperty(id, "visibility", visibility);
        m.setFilter(id, filter ?? null);
      }
      if (m.getLayer(fillId)) {
        m.setPaintProperty(
          fillId,
          "fill-color",
          nationalFillColorExpression(nationalOverview, dark, level.id),
        );
        m.setPaintProperty(fillId, "fill-opacity", 0.55);
      }
      if (m.getLayer(lineId)) {
        m.setPaintProperty(
          lineId,
          "line-color",
          dark ? "rgba(148,163,184,0.55)" : "rgba(100,116,139,0.45)",
        );
        m.setPaintProperty(lineId, "line-width", 0.8);
      }
    }
    const countsVisibility = isNational ? "visible" : "none";
    for (const id of [NATIONAL_ID.countsCircle, NATIONAL_ID.countsSymbol]) {
      m.setLayoutProperty(id, "visibility", countsVisibility);
    }
    if (!isNational) {
      onNationalHoverRef.current(null);
      return;
    }
    m.setPaintProperty(
      NATIONAL_ID.countsCircle,
      "circle-color",
      dark ? "#dc2626" : "#b91c1c",
    );
    const source = m.getSource<GeoJSONSource>(NATIONAL_ID.countsSource);
    source?.setData(nationalCountGeoJson(nationalOverview));
  }, [
    map,
    isLoaded,
    isNational,
    nationalLevel,
    nationalOverview,
    resolvedTheme,
  ]);

  useEffect(() => {
    const m = map;
    if (!m || !isLoaded || !highlight?.focus) return;
    const bounds = resolveAreaBounds(m, highlight, areaBounds);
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
  utilityId,
  outages,
  nodes,
  onNodesChange,
  fitArea = null,
  myArea = null,
  loading = false,
  feeder = null,
  onFeederChange,
  scope,
  nationalOverview,
  nationalError = false,
  onRetryNational,
  onScopeChange,
  onSelectUtility,
  onLocatedUtility,
  onClearSelection,
}: {
  resolvedAreas?: AreaOverlayOutage[];
  utilityId?: string;
  outages?: OutageFeed;
  nodes: SheetNode[];
  onNodesChange: (nodes: SheetNode[]) => void;
  fitArea?: FitArea | null;
  /** The user's current area, outlined with a dashed line. */
  myArea?: Pcode | null;
  loading?: boolean;
  feeder?: string | null;
  onFeederChange: (feeder: string | null) => void;
  scope?: "national";
  nationalOverview?: UtilitiesOverview;
  nationalError?: boolean;
  onRetryNational?: () => void;
  onScopeChange?: () => void;
  /** An explicit choice from the national map; may be persisted by the page. */
  onSelectUtility?: (utilityId: string) => void;
  /** A utility inferred from the user's location; never persisted as a preference. */
  onLocatedUtility?: (utilityId: string) => void;
  onClearSelection?: () => void;
}) {
  const isNational = scope === "national";
  const containerRef = useRef<HTMLDivElement>(null);
  const {
    showBaseMap,
    showBoundaries,
    showResolvedOutages,
    activeLevel,
    nationalLevel,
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
  const setNationalLevel = (v: AdminLevel) => setMapSetting("nationalLevel", v);
  const shownLevel = isNational ? nationalLevel : activeLevel;
  const handleLevelChange = (value: string) => {
    if (isNational) {
      setNationalLevel(value as AdminLevel);
      setNationalHover(null);
      return;
    }
    setActiveLevel(value as AdminLevel);
    onNodesChange([]);
  };
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [fitUtilityKey, setFitUtilityKey] = useState(0);
  const { data: geo } = useUtilityGeo(utilityId);
  const utilityBounds = useMemo(
    () =>
      isNational
        ? PHILIPPINES_BOUNDS
        : boundsForUtility(utilityId ?? "", geo?.bounds),
    [isNational, utilityId, geo?.bounds],
  );
  const utility = getUtility(utilityId ?? "");
  const paused = updatesPausedSince(utilityId) !== null;
  const capabilities = utility?.capabilities;
  const feedersEnabled = capabilities?.feeders === true;
  const unscheduledEnabled = capabilities?.unscheduled !== false;
  const utilityName = utility?.shortName ?? "All utilities";
  const fitUtilityLabel = `Fit ${utilityName} in view`;
  const legendSummary = useMemo(() => summarizeMapLegend(outages), [outages]);

  useEffect(() => {
    hydrateMapSettings();
  }, []);

  useEffect(() => {
    const level = fitArea && areaLevelOf(fitArea.pcode);
    if (level) setMapSetting("activeLevel", level);
  }, [fitArea]);
  const [hoveredInfo, setHoveredInfo] = useState<HoverInfo>(null);
  const [nationalHover, setNationalHover] = useState<NationalHover>(null);
  const [utilityChooser, setUtilityChooser] = useState<UtilityChooser>(null);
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
        : resolvedAreas?.filter((o) => o.ongoing || o.scheduled)) ?? [],
    [resolvedAreas, showResolvedOutages],
  );
  const overlay = useMemo(
    () => aggregateOverlay(overlayAreas, geo?.barangaysByCity),
    [overlayAreas, geo?.barangaysByCity],
  );
  const affectedCounts = overlay.counts;
  const affectedPartial = overlay.partial;

  const popupRef = useRef<HTMLDivElement>(null);
  const popupWidthRef = useRef(0);
  const [popupSide, setPopupSide] = useState<"left" | "right">("right");

  const tooltipAnchor = isNational ? nationalHover : hoveredInfo;

  useLayoutEffect(() => {
    const el = popupRef.current;
    if (!el || !tooltipAnchor) return;
    popupWidthRef.current = el.offsetWidth;
    const containerWidth = containerRef.current?.clientWidth ?? 0;
    const useRightSide = tooltipAnchor.x <= containerWidth / 1.3;
    setPopupSide((prev) =>
      prev === (useRightSide ? "right" : "left")
        ? prev
        : useRightSide
          ? "right"
          : "left",
    );
  }, [tooltipAnchor]);

  const labels =
    !isNational && hoveredInfo
      ? tooltipLabels(hoveredInfo.props, geo?.cityNames, geo?.provinceNames)
      : null;
  const hoveredKey = LEVELS.find((l) => l.id === activeLevel)?.pcodeKey;
  const hoveredPcode =
    !isNational &&
    hoveredInfo &&
    hoveredKey &&
    hoveredInfo.props[hoveredKey] != null
      ? tileIdToPsgc(hoveredInfo.props[hoveredKey])
      : null;
  const nationalCityNames = nationalOverview?.cityNames ?? geo?.cityNames;
  const nationalProvinceNames =
    nationalOverview?.provinceNames ?? geo?.provinceNames;
  const nationalArea =
    isNational && nationalHover?.type === "area"
      ? nationalAreaHover(
          nationalHover.props,
          nationalLevel,
          nationalOverview,
          nationalCityNames,
          nationalProvinceNames,
        )
      : null;

  // A clicked area gets a quick look first; the sheet opens from its "Details".
  const [peeked, setPeeked] = useState<PeekedArea | null>(null);
  const isMobile = useIsMobile();

  useEffect(() => {
    setHoveredInfo(null);
    setNationalHover(null);
    if (isNational) setPeeked(null);
  }, [isNational]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: close when the scope or level changes
  useEffect(() => setUtilityChooser(null), [isNational, nationalLevel]);

  useEffect(() => {
    if (!utilityChooser) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setUtilityChooser(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [utilityChooser]);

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
      const pcodes = [
        ...affectedPcodesOf(
          outage,
          activeLevel,
          undefined,
          geo?.barangaysByCity,
        ),
      ];
      return pcodes.length > 0 ? { level: activeLevel, pcodes } : null;
    }
    return null;
  }, [nodes, resolvedAreas, activeLevel, geo?.barangaysByCity]);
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
  const lastNode = nodes[nodes.length - 1];
  const topAreaPcode = lastNode?.kind === "area" ? lastNode.pcode : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: fit only when the picked area changes
  useEffect(() => {
    const { seen, fit } = resolveClickFit(seenAreaRef.current, topAreaPcode);
    seenAreaRef.current = seen;
    if (!fit || !fitOnAreaClick) return;
    setClickFit((prev) => ({
      pcode: fit,
      key: (prev?.key ?? 0) + 1,
    }));
  }, [topAreaPcode]);

  const feedersOpen =
    feedersEnabled && nodes[nodes.length - 1]?.kind === "feeders";
  const toggleFeeders = () =>
    onNodesChange(
      feedersOpen ? nodes.slice(0, -1) : pushNode(nodes, { kind: "feeders" }),
    );
  const feedersLabel = feedersOpen ? "Close feeders" : "Show a feeder";

  const triggerClickFit = (pcode: string, markSeen = true) => {
    if (!fitOnAreaClick) return;
    if (markSeen) seenAreaRef.current = pcode;
    setClickFit((prev) => ({ pcode, key: (prev?.key ?? 0) + 1 }));
  };

  // Desktop: hovering already shows the status, so a click opens the sheet.
  // Phones have no hover, so a tap shows the quick look first.
  const handleSelect = (sel: SelectedArea) => {
    const area: PeekedArea = {
      pcode: sel.pcode,
      level: sel.level,
      labels: labelsFromProps(sel.props, geo?.cityNames, geo?.provinceNames),
    };
    if (isMobile) {
      const opening = peeked?.pcode !== area.pcode;
      setPeeked(opening ? area : null);
      if (opening) triggerClickFit(area.pcode, false);
      return;
    }
    const open =
      nodes.length === 1 &&
      nodes[0] !== undefined &&
      isAreaNode(nodes[0]) &&
      nodes[0].pcode === area.pcode;
    if (open) {
      openDetails(null);
      return;
    }
    openDetails(area);
    triggerClickFit(area.pcode);
  };

  const [locateError, setLocateError] = useState<string | null>(null);

  useEffect(() => {
    if (!locateError) return;
    const timer = setTimeout(() => setLocateError(null), 6000);
    return () => clearTimeout(timer);
  }, [locateError]);

  const [locatedTarget, setLocatedTarget] = useState<LocatedTarget | null>(
    null,
  );
  const skipAutoFitForUtilityRef = useRef<string | null>(null);

  const handleLocate = (coords: { longitude: number; latitude: number }) => {
    setLocateError(null);
    setPeeked(null);
    setHighlight(null);
    setUtilityChooser(null);
    setClickFit(null);
    setLocatedTarget((prev) => ({
      ...coords,
      key: (prev?.key ?? 0) + 1,
    }));
    clearSelectionOnLocate({
      onClearSelection,
      clearNodes: () => onNodesChange([]),
      clearFeeder: () => onFeederChange(null),
    });
  };

  const handleLocatedResolved = ({
    homeArea,
    utilityId: nextUtilityId,
  }: LocatedAreaResolution) => {
    saveHomeArea(homeArea);
    if (nextUtilityId && (nextUtilityId !== utilityId || isNational)) {
      skipAutoFitForUtilityRef.current = nextUtilityId;
      (onLocatedUtility ?? onSelectUtility)?.(nextUtilityId);
    }
  };

  const handleLocateError = (error: GeolocationPositionError | Error) => {
    setLocateError(geolocationErrorMessage(error));
  };

  const openDetails = (area: PeekedArea | null) => {
    setPeeked(null);
    onNodesChange(
      area ? [{ kind: "area", pcode: area.pcode, labels: area.labels }] : [],
    );
  };

  const handleNationalAreaClick = (
    props: Record<string, unknown>,
    level: AdminLevel,
  ) => {
    const utilityIds = resolveNationalUtilityIds(
      props,
      level,
      nationalOverview,
    );
    if (utilityIds.length === 0) return;
    if (utilityIds.length === 1) {
      onSelectUtility?.(utilityIds[0]);
      setUtilityChooser(null);
      return;
    }
    const areaLabels = tooltipLabels(
      props,
      nationalCityNames,
      nationalProvinceNames,
    );
    setUtilityChooser({
      primary: areaLabels.primary,
      secondary: areaLabels.secondary,
      utilities: nationalUtilityRows(utilityIds, nationalOverview),
    });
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
          onLocate={handleLocate}
          onLocateError={handleLocateError}
          className={showBaseMap ? undefined : "bottom-3"}
        />
        <BoundaryLayers
          utilityId={utilityId ?? ""}
          areaBounds={geo?.bounds}
          activeLevel={activeLevel}
          nationalLevel={nationalLevel}
          showBaseMap={showBaseMap}
          showBoundaries={showBoundaries}
          counts={affectedCounts}
          partial={affectedPartial}
          selected={mapSelected}
          highlight={highlight ?? feederHighlight}
          mine={myArea}
          scope={scope}
          nationalOverview={nationalOverview}
          onHover={setHoveredInfo}
          onSelect={handleSelect}
          onNationalHover={setNationalHover}
          onNationalAreaClick={handleNationalAreaClick}
          onSelectUtility={onSelectUtility}
        />
        <FitToUtility
          bounds={utilityBounds}
          fitKey={fitUtilityKey}
          utilityId={utilityId ?? ""}
          hasGeo={geo !== undefined}
          paused={isNational}
          skipAutoFitForUtilityRef={skipAutoFitForUtilityRef}
        />
        <LocateResolver
          target={locatedTarget}
          utilityId={utilityId ?? ""}
          cityNames={geo?.cityNames}
          provinceNames={geo?.provinceNames}
          onResolved={handleLocatedResolved}
        />
        <FitToNational active={isNational} />
        <FitToArea
          area={fitArea}
          areaBounds={geo?.bounds}
          paused={isNational}
        />
        <FitToArea
          area={clickFit}
          areaBounds={geo?.bounds}
          paused={isNational}
        />
        <FitOnce
          selection={!isNational && openedOnOutage ? mapSelected : null}
          areaBounds={geo?.bounds}
        />
        <FitToFeeder
          feeder={shownFeeder}
          areaBounds={geo?.bounds}
          paused={isNational}
        />
      </MapView>

      {shownFeeder && !isNational && (
        <div className="absolute bottom-3 left-1/2 z-10 flex max-w-[calc(100%-12rem)] -translate-x-1/2 items-center gap-1 rounded-none border border-[var(--input)] bg-background py-1 pl-3 pr-1 text-xs shadow-none">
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
            className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-none hover:bg-accent"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}

      {locateError && (
        <output className="absolute left-3 right-14 top-3 z-20 flex items-start justify-between gap-2 rounded-none border border-[var(--input)] bg-background px-3 py-2 text-xs text-foreground shadow-none sm:right-auto sm:max-w-xs">
          <p>{locateError}</p>
          <button
            type="button"
            aria-label="Dismiss location error"
            onClick={() => setLocateError(null)}
            className="-m-1 shrink-0 cursor-pointer rounded-none p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X aria-hidden="true" className="size-3.5" />
          </button>
        </output>
      )}

      {!isNational && (
        <UnresolvedAreas
          overlay={overlayAreas}
          outages={outages ?? { unscheduled: [], scheduled: [] }}
        />
      )}

      <TooltipProvider delayDuration={200}>
        <div className="absolute right-2 top-3 z-10 hidden flex-col overflow-hidden rounded-none border border-[var(--input)] bg-background shadow-none lg:flex [&>*:not(:last-child)]:border-b">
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

          {!isNational && (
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
          )}

          {unscheduledEnabled && !isNational && (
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

          {feedersEnabled && !isNational && (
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

          {!isNational && (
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
          )}

          {utility && (
            <Tooltip>
              <TooltipTrigger asChild>
                <MapButton
                  pressed={isNational}
                  aria-label={
                    isNational
                      ? `Return to ${utilityName}`
                      : "Show all Philippines utilities"
                  }
                  onClick={() => onScopeChange?.()}
                >
                  <Globe />
                </MapButton>
              </TooltipTrigger>
              <TooltipContent side="left">
                {isNational
                  ? `Return to ${utilityName}`
                  : "Show all Philippines utilities"}
              </TooltipContent>
            </Tooltip>
          )}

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
              {!isNational && (
                <>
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
                    <DropdownMenuLabel>
                      Zoom when the map opens
                    </DropdownMenuLabel>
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
                    <DropdownMenuLabel>
                      Zoom when opening details
                    </DropdownMenuLabel>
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
                </>
              )}
              <DropdownMenuGroup>
                <DropdownMenuLabel>Admin level</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={shownLevel}
                  onValueChange={handleLevelChange}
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
              {!isNational && (
                <DropdownMenuCheckboxItem
                  checked={showBoundaries}
                  onCheckedChange={setShowBoundaries}
                >
                  Boundaries
                </DropdownMenuCheckboxItem>
              )}
              {unscheduledEnabled && !isNational && (
                <DropdownMenuCheckboxItem
                  checked={showResolvedOutages}
                  onCheckedChange={setShowResolvedOutages}
                >
                  Resolved outages
                </DropdownMenuCheckboxItem>
              )}
            </DropdownMenuGroup>
            {!isNational && (
              <>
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
                  <DropdownMenuLabel>
                    Zoom when opening details
                  </DropdownMenuLabel>
                  <DropdownMenuCheckboxItem
                    checked={fitOnAreaClick}
                    onCheckedChange={(v) => setSetting("fitOnAreaClick", v)}
                  >
                    Areas
                  </DropdownMenuCheckboxItem>
                </DropdownMenuGroup>
              </>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>Admin level</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={shownLevel}
                onValueChange={handleLevelChange}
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
        {!isNational && (
          <MapButton
            aria-label={fitUtilityLabel}
            onClick={() => setFitUtilityKey((k) => k + 1)}
            className={MAP_BUTTON_FRAME}
          >
            <Scan />
          </MapButton>
        )}
        {utility && (
          <MapButton
            pressed={isNational}
            aria-label={
              isNational
                ? `Return to ${utilityName}`
                : "Show all Philippines utilities"
            }
            onClick={() => onScopeChange?.()}
            className={MAP_BUTTON_FRAME}
          >
            <Globe />
          </MapButton>
        )}
        {feedersEnabled && !isNational && (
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
          className={`w-48 gap-2 py-3 ${legendOpen ? "" : "hidden"} lg:flex`}
        >
          <CardHeader className="text-center">
            <CardTitle className="text-xs font-semibold">Legend</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 px-3 text-xs">
            {isNational ? (
              <>
                <div className="flex items-center gap-2">
                  <span className="size-3 shrink-0 rounded-full bg-[#cbd5e1] dark:bg-[#334155]" />
                  <span>No notices</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="size-3 shrink-0 rounded-full border border-border/60 bg-[#f1f5f9] dark:bg-[#1e293b]" />
                  <span>Not yet tracked</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="size-3 shrink-0 rounded-full bg-[#f59e0b] dark:bg-[#fbbf24]" />
                  <span>1-2 notices</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="size-3 shrink-0 rounded-full bg-[#ea580c] dark:bg-[#fb923c]" />
                  <span>3-5 notices</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="size-3 shrink-0 rounded-full bg-[#dc2626] dark:bg-[#f87171]" />
                  <span>6+ notices</span>
                </div>
                <Separator />
                <div className="flex items-center gap-2">
                  <span className="flex size-4 shrink-0 items-center justify-center rounded-full border border-white bg-[#b91c1c] text-[9px] font-bold text-white shadow-xs dark:bg-[#dc2626]">
                    2
                  </span>
                  <span>Total notices for utility</span>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2">
                    {paused ? (
                      // Not drawn on the map, so no swatch; keeps labels aligned.
                      <span aria-hidden className="size-3 shrink-0" />
                    ) : (
                      <span className="size-3 shrink-0 rounded-full bg-[#ef4444]" />
                    )}
                    <span>{paused ? "Not confirmed" : "Active outage"}</span>
                  </span>
                  {!loading && (
                    <span className="font-mono font-medium tabular-nums">
                      {paused
                        ? legendSummary.unconfirmed
                        : legendSummary.active}
                    </span>
                  )}
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2">
                    <span className="size-3 shrink-0 rounded-full bg-[#3b82f6]" />
                    <span>Scheduled</span>
                  </span>
                  {!loading && (
                    <span className="font-mono font-medium tabular-nums">
                      {legendSummary.scheduled}
                    </span>
                  )}
                </div>
                {unscheduledEnabled && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                      <span className="size-3 shrink-0 rounded-full bg-[#22c55e]" />
                      <span>Resolved</span>
                    </span>
                    {!loading && (
                      <span className="font-mono font-medium tabular-nums">
                        {legendSummary.resolved}
                      </span>
                    )}
                  </div>
                )}
                {feedersEnabled && (
                  <>
                    <Separator />
                    <p>Solid = Whole area</p>
                    <p>Striped = Partial area</p>
                  </>
                )}
              </>
            )}
          </CardContent>
          <Separator />
          <CardFooter className="flex flex-col items-start gap-1 px-3">
            {isNational ? (
              <>
                {nationalOverview && (
                  <p className="text-xs text-muted-foreground tabular-nums">
                    {nationalOverview.totals.notices === 0
                      ? "No notices in this range."
                      : `${nationalOverview.totals.notices} notices across ${nationalOverview.totals.utilitiesWithNotices} utilities.`}
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  Counts show what was reported, not which utility has more
                  outages.
                </p>
                <p className="text-xs text-muted-foreground">
                  Click a utility to open its map.
                </p>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">
                {paused
                  ? "Updates paused. No color doesn't mean the power is on."
                  : "No color = no outage reported"}
              </p>
            )}
          </CardFooter>
        </Card>
      </div>

      {peeked && isMobile && !isNational && (
        <AreaPeek
          area={peeked}
          overlay={resolvedAreas ?? []}
          barangaysByCity={geo?.barangaysByCity}
          paused={paused}
          onDetails={() => openDetails(peeked)}
          onClose={() => setPeeked(null)}
        />
      )}

      {isNational && nationalHover && (
        <div
          ref={popupRef}
          className="pointer-events-none absolute z-30 flex flex-col gap-0.5 rounded-none border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-none"
          style={{
            left:
              popupSide === "left"
                ? nationalHover.x - popupWidthRef.current - 12
                : nationalHover.x + 12,
            top: nationalHover.y + 12,
          }}
        >
          {nationalHover.type === "utility" ? (
            <>
              <p className="font-semibold">{nationalHover.shortName}</p>
              <p className="text-muted-foreground">{nationalHover.name}</p>
              {nationalOverview && (
                <p className="mt-0.5 border-t pt-1">
                  {noticeText(nationalHover.total, nationalHover.ongoing)}
                </p>
              )}
            </>
          ) : (
            nationalArea && (
              <>
                <p className="font-semibold">{nationalArea.labels.primary}</p>
                {nationalArea.labels.secondary && (
                  <p className="text-muted-foreground">
                    {nationalArea.labels.secondary}
                  </p>
                )}
                {nationalArea.labels.tertiary && (
                  <p className="text-muted-foreground">
                    {nationalArea.labels.tertiary}
                  </p>
                )}
                {nationalArea.utilities.length === 0 && (
                  <p className="mt-0.5 border-t pt-1 text-muted-foreground">
                    No tracked utility yet
                  </p>
                )}
                {nationalArea.utilities.length > 0 && (
                  <div className="mt-0.5 flex flex-col gap-0.5 border-t pt-1">
                    {nationalArea.utilities.slice(0, 4).map((utility) => (
                      <div
                        key={utility.id}
                        className="flex items-start gap-1.5"
                      >
                        {utility.notice !== null && (
                          <span className="mt-px">
                            <UtilityStatusIcon
                              total={utility.total}
                              ongoing={utility.ongoing}
                            />
                          </span>
                        )}
                        <p className="min-w-0">
                          <span className="font-medium">
                            {utility.shortName}
                          </span>
                          {utility.notice !== null && (
                            <span className="text-muted-foreground">
                              {" "}
                              · {utility.notice}
                            </span>
                          )}
                        </p>
                      </div>
                    ))}
                    {nationalArea.utilities.length > 4 && (
                      <p className="text-muted-foreground">
                        +{nationalArea.utilities.length - 4} more
                      </p>
                    )}
                  </div>
                )}
              </>
            )
          )}
        </div>
      )}

      {isNational && utilityChooser && (
        <section
          role="dialog"
          aria-label="Choose utility"
          className="absolute inset-x-3 bottom-16 z-40 mx-auto flex max-w-sm flex-col gap-2 rounded-none border border-[var(--input)] bg-popover p-3 text-popover-foreground shadow-none"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 flex-col">
              <h2 className="truncate text-sm font-semibold">
                {utilityChooser.primary || "Area"} ·{" "}
                {utilityChooser.utilities.length} utilities
              </h2>
              {utilityChooser.secondary && (
                <p className="truncate text-xs text-muted-foreground">
                  {utilityChooser.secondary}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => setUtilityChooser(null)}
              aria-label="Close"
              className="-m-1 cursor-pointer rounded-none p-1 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X aria-hidden="true" className="size-4" />
            </button>
          </div>
          <div className="flex flex-col gap-1.5">
            {utilityChooser.utilities.map((utility) => (
              <button
                key={utility.id}
                type="button"
                onClick={() => {
                  onSelectUtility?.(utility.id);
                  setUtilityChooser(null);
                }}
                className="flex w-full cursor-pointer items-start gap-2 rounded-none border border-[var(--line)] px-2.5 py-2 text-left text-xs hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="mt-0.5 flex size-3.5 shrink-0 items-center justify-center">
                  {utility.notice !== null && (
                    <UtilityStatusIcon
                      total={utility.total}
                      ongoing={utility.ongoing}
                    />
                  )}
                </span>
                <span className="flex min-w-0 flex-col">
                  <span className="font-semibold">{utility.shortName}</span>
                  <span className="truncate text-muted-foreground">
                    {utility.name}
                  </span>
                  <span className="text-muted-foreground">
                    {utility.notice ?? "Loading notices…"}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {isNational && nationalError && (
        <div
          role="alert"
          className="absolute left-3 right-14 top-3 z-20 flex flex-col items-start gap-2 rounded-none border border-[var(--input)] bg-background p-3 text-sm shadow-none sm:right-auto sm:w-80"
        >
          <p className="font-medium">
            Couldn't load the national utility overview.
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => onRetryNational?.()}
          >
            Try again
          </Button>
        </div>
      )}

      {labels && hoveredInfo && !peeked && (
        <div
          ref={popupRef}
          className="pointer-events-none absolute z-30 flex flex-col gap-0.5 rounded-none border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-none"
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
              barangaysByCity={geo?.barangaysByCity}
              paused={paused}
              className="mt-0.5 border-t pt-1"
            />
          )}
        </div>
      )}

      {!isNational && (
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
          barangaysByCity={geo?.barangaysByCity}
        />
      )}
    </div>
  );
}
