import { cn } from "cn";
import { Map as MapIcon, Scan } from "lucide-react";
import type {
  DataDrivenPropertyValueSpecification,
  GeoJSONSource,
  MapLayerMouseEvent,
} from "maplibre-gl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { repairMojibake } from "#/lib/mojibake.ts";
import { psgcToTileId, tileIdToPsgc } from "#/lib/psgc.ts";
import type { AreaStat, OutageAnalytics } from "#/outages/analytics.ts";
import { getUtility } from "#/outages/utilities.ts";
import {
  choroplethExpression,
  classBreaks,
  hoursLabel,
  legendLabels,
  plural,
  RAMPS,
} from "./analytics-view.ts";
import {
  addBenguetSource,
  BENGUET_SOURCE,
  boundsForUtility,
  cityNameFor,
  LEVELS,
  PHILIPPINES_BOUNDS,
  provinceNameFor,
  utilityFilterForLevel,
} from "./benguet-map.ts";
import { MapControls, Map as MapView, useMap } from "./ui/map";
import { Skeleton } from "./ui/skeleton";
import { useUtilityGeo } from "./use-utility-geo.ts";

export type AnalyticsView = "barangay" | "city" | "heat";

const VIEWS: { value: AnalyticsView; label: string }[] = [
  { value: "barangay", label: "Barangays" },
  { value: "city", label: "Municipalities" },
  { value: "heat", label: "Heatmap" },
];

type Breaks = { barangay: number[]; city: number[] };
const LEGEND_BOX =
  "absolute bottom-8 left-2 z-10 flex max-w-[70%] flex-col gap-1 rounded-none border border-(--line) bg-(--surface-strong) p-2 text-xs text-(--sea-ink)";
const AREA_LEVELS = LEVELS.filter((l) => l.id !== "province");
const POINTS = "analytics-points";
const HEAT = "analytics-heat";
const fillId = (level: string) => `analytics-fill-${level}`;
const lineId = (level: string) => `analytics-line-${level}`;
const pickId = (level: string) => `analytics-pick-${level}`;
const HOVER_LINE_OPACITY = [
  "case",
  ["boolean", ["feature-state", "hover"], false],
  1,
  0,
] as DataDrivenPropertyValueSpecification<number>;

/** Areas with no recorded outage stay faintly filled so they can still be inspected. */
const NO_OUTAGE = { light: "#e4e7e5", dark: "#243234" };

interface Pick {
  level: "barangay" | "city";
  pcode: string;
  name: string;
  place: string;
}

function pcodeOf(props: Record<string, unknown>, key: string) {
  return props[key] != null ? tileIdToPsgc(props[key]) : undefined;
}

function pickOf(
  level: Pick["level"],
  props: Record<string, unknown>,
  cityNames?: Record<string, string>,
  provinceNames?: Record<string, string>,
): Pick {
  if (level === "barangay") {
    const cityPcode = pcodeOf(props, "adm3_psgc");
    return {
      level,
      pcode: pcodeOf(props, "adm4_psgc") ?? "",
      name: repairMojibake(props.adm4_en != null ? String(props.adm4_en) : ""),
      place: repairMojibake(
        cityNameFor(cityPcode, cityNames) ??
          (props.adm3_en != null ? String(props.adm3_en) : ""),
      ),
    };
  }
  const provincePcode = pcodeOf(props, "adm2_psgc");
  return {
    level,
    pcode: pcodeOf(props, "adm3_psgc") ?? "",
    name: repairMojibake(props.adm3_en != null ? String(props.adm3_en) : ""),
    place: repairMojibake(
      provinceNameFor(provincePcode, provinceNames) ??
        (props.adm2_en != null ? String(props.adm2_en) : ""),
    ),
  };
}

function Layers({
  data,
  view,
  breaks,
  utilityId,
  areaBounds,
  cityNames,
  provinceNames,
  hasGeo,
  onHover,
  onSelect,
}: {
  data: OutageAnalytics;
  view: AnalyticsView;
  breaks: Breaks;
  utilityId?: string;
  areaBounds?: Record<string, number[]>;
  cityNames?: Record<string, string>;
  provinceNames?: Record<string, string>;
  hasGeo: boolean;
  onHover: (pick: Pick | null) => void;
  onSelect: (pick: Pick) => void;
}) {
  const { map, isLoaded, resolvedTheme } = useMap();
  const viewRef = useRef(view);
  viewRef.current = view;
  const utilityIdRef = useRef(utilityId);
  utilityIdRef.current = utilityId;
  const cityNamesRef = useRef(cityNames);
  cityNamesRef.current = cityNames;
  const provinceNamesRef = useRef(provinceNames);
  provinceNamesRef.current = provinceNames;
  const onHoverRef = useRef(onHover);
  onHoverRef.current = onHover;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const hoveredRef = useRef<{
    sourceLayer: string;
    id: number;
    pcode: string;
  } | null>(null);
  const clearHover = useCallback(() => {
    if (!map) return;
    const prev = hoveredRef.current;
    if (!prev) return;
    if (map.getSource(BENGUET_SOURCE)) {
      map.setFeatureState(
        {
          source: BENGUET_SOURCE,
          sourceLayer: prev.sourceLayer,
          id: prev.id,
        },
        { hover: false },
      );
    }
    hoveredRef.current = null;
  }, [map]);

  useEffect(() => {
    if (!map || !isLoaded) return;
    addBenguetSource(map);
    map.addSource(POINTS, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
    for (const level of AREA_LEVELS) {
      const base = {
        source: BENGUET_SOURCE,
        "source-layer": level.sourceLayer,
      };
      const filter = utilityIdRef.current
        ? utilityFilterForLevel(utilityIdRef.current, level.id)
        : undefined;
      map.addLayer({
        ...base,
        id: fillId(level.id),
        type: "fill",
        ...(filter ? { filter } : {}),
        paint: { "fill-opacity": 0.78 },
      });
      map.addLayer({
        ...base,
        id: lineId(level.id),
        type: "line",
        ...(filter ? { filter } : {}),
        paint: { "line-width": level.id === "city" ? 1.2 : 0.6 },
      });
      map.addLayer({
        ...base,
        id: pickId(level.id),
        type: "line",
        ...(filter ? { filter } : {}),
        paint: { "line-width": 3, "line-opacity": HOVER_LINE_OPACITY },
      });
    }
    map.addLayer({ id: HEAT, type: "heatmap", source: POINTS });

    const handlers = AREA_LEVELS.map((level) => {
      const id = fillId(level.id);
      const pickAt = (e: MapLayerMouseEvent) => {
        const props = e.features?.[0]?.properties;
        return props
          ? pickOf(
              level.id as Pick["level"],
              props,
              cityNamesRef.current,
              provinceNamesRef.current,
            )
          : null;
      };
      const move = (e: MapLayerMouseEvent) => {
        const pick = pickAt(e);
        if (!pick) return;
        const sourceLayer = level.sourceLayer;
        const id = psgcToTileId(pick.pcode);
        const prev = hoveredRef.current;
        if (prev && prev.id === id && prev.sourceLayer === sourceLayer) return;
        map.getCanvas().style.cursor = "pointer";
        if (prev) {
          map.setFeatureState(
            {
              source: BENGUET_SOURCE,
              sourceLayer: prev.sourceLayer,
              id: prev.id,
            },
            { hover: false },
          );
        }
        map.setFeatureState(
          { source: BENGUET_SOURCE, sourceLayer, id },
          { hover: true },
        );
        hoveredRef.current = { sourceLayer, id, pcode: pick.pcode };
        onHoverRef.current(pick);
      };
      const leave = () => {
        map.getCanvas().style.cursor = "";
        clearHover();
        onHoverRef.current(null);
      };
      const click = (e: MapLayerMouseEvent) => {
        const pick = pickAt(e);
        if (pick) onSelectRef.current(pick);
      };
      map.on("mousemove", id, move);
      map.on("mouseleave", id, leave);
      map.on("click", id, click);
      return () => {
        map.off("mousemove", id, move);
        map.off("mouseleave", id, leave);
        map.off("click", id, click);
      };
    });

    return () => {
      for (const off of handlers) off();
      clearHover();
      for (const level of AREA_LEVELS) {
        for (const id of [
          pickId(level.id),
          lineId(level.id),
          fillId(level.id),
        ]) {
          if (map.getLayer(id)) map.removeLayer(id);
        }
      }
      if (map.getLayer(HEAT)) map.removeLayer(HEAT);
      if (map.getSource(POINTS)) map.removeSource(POINTS);
    };
  }, [map, isLoaded, clearHover]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: clear hover state when switching views
  useEffect(() => {
    clearHover();
  }, [view, clearHover]);

  useEffect(() => {
    if (!map || !isLoaded) return;
    for (const level of AREA_LEVELS) {
      const filter = utilityId
        ? utilityFilterForLevel(utilityId, level.id)
        : null;
      if (map.getLayer(fillId(level.id)))
        map.setFilter(fillId(level.id), filter);
      if (map.getLayer(lineId(level.id)))
        map.setFilter(lineId(level.id), filter);
      if (map.getLayer(pickId(level.id)))
        map.setFilter(pickId(level.id), filter);
    }
  }, [map, isLoaded, utilityId]);

  // Fit to where the outages are; the whole province is too wide on a phone.
  useEffect(() => {
    if (!map || !isLoaded) return;
    if (
      data.barangays.length === 0 &&
      utilityId &&
      utilityId !== "beneco" &&
      !hasGeo
    ) {
      return;
    }
    let box: [number, number, number, number] | null = null;
    for (const stat of data.barangays) {
      const b = areaBounds?.[stat.pcode];
      if (!b || b.length < 4) continue;
      box = box
        ? [
            Math.min(box[0], b[0] ?? 0),
            Math.min(box[1], b[1] ?? 0),
            Math.max(box[2], b[2] ?? 0),
            Math.max(box[3], b[3] ?? 0),
          ]
        : [b[0] ?? 0, b[1] ?? 0, b[2] ?? 0, b[3] ?? 0];
    }
    map.fitBounds(
      box
        ? [
            [box[0], box[1]],
            [box[2], box[3]],
          ]
        : utilityId
          ? boundsForUtility(utilityId, areaBounds)
          : PHILIPPINES_BOUNDS,
      { padding: 24, maxZoom: 12, duration: 0 },
    );
  }, [map, isLoaded, data.barangays, utilityId, areaBounds, hasGeo]);

  useEffect(() => {
    if (!map || !isLoaded || !map.getLayer(HEAT)) return;
    const dark = resolvedTheme === "dark";
    const ramp = RAMPS[dark ? "dark" : "light"];
    const stats = { barangay: data.barangays, city: data.municipalities };
    for (const level of AREA_LEVELS) {
      const active = view === level.id;
      const visibility = active ? "visible" : "none";
      map.setLayoutProperty(fillId(level.id), "visibility", visibility);
      map.setLayoutProperty(pickId(level.id), "visibility", visibility);
      map.setPaintProperty(
        fillId(level.id),
        "fill-color",
        choroplethExpression(
          stats[level.id as Pick["level"]],
          breaks[level.id as Pick["level"]],
          ramp,
          level.pcodeKey,
          dark ? NO_OUTAGE.dark : NO_OUTAGE.light,
        ) as string,
      );
      map.setPaintProperty(
        lineId(level.id),
        "line-color",
        dark ? "rgba(215,236,232,0.35)" : "rgba(23,58,64,0.35)",
      );
      if (level.id === "barangay") {
        map.setPaintProperty(lineId(level.id), "line-opacity", [
          "interpolate",
          ["linear"],
          ["zoom"],
          8,
          0,
          10,
          0.35,
          12,
          0.7,
        ]);
      }
      // Heatmap shows only municipality borders for orientation; the others are noise.
      map.setLayoutProperty(
        lineId(level.id),
        "visibility",
        active || (view === "heat" && level.id === "city") ? "visible" : "none",
      );
      map.setPaintProperty(
        pickId(level.id),
        "line-color",
        dark ? "#ffffff" : "#0f172a",
      );
    }

    map.setLayoutProperty(
      HEAT,
      "visibility",
      view === "heat" ? "visible" : "none",
    );
    const maxWeight = Math.max(1, ...data.points.map((p) => p.weight));
    map.setPaintProperty(HEAT, "heatmap-weight", [
      "interpolate",
      ["linear"],
      ["get", "weight"],
      0,
      0,
      maxWeight,
      1,
    ]);
    map.setPaintProperty(HEAT, "heatmap-intensity", [
      "interpolate",
      ["linear"],
      ["zoom"],
      8,
      0.7,
      13,
      2,
    ]);
    map.setPaintProperty(HEAT, "heatmap-radius", [
      "interpolate",
      ["linear"],
      ["zoom"],
      8,
      14,
      13,
      42,
    ]);
    map.setPaintProperty(HEAT, "heatmap-opacity", 0.9);
    map.setPaintProperty(HEAT, "heatmap-color", [
      "interpolate",
      ["linear"],
      ["heatmap-density"],
      0,
      "rgba(0,0,0,0)",
      0.15,
      ramp[0],
      0.4,
      ramp[1],
      0.6,
      ramp[2],
      0.8,
      ramp[3],
      1,
      ramp[4],
    ]);

    const source = map.getSource<GeoJSONSource>(POINTS);
    if (source) {
      source.setData({
        type: "FeatureCollection",
        features: data.points.map((p) => ({
          type: "Feature",
          properties: { weight: p.weight },
          geometry: { type: "Point", coordinates: [p.lng, p.lat] },
        })),
      });
    }
  }, [map, isLoaded, resolvedTheme, view, data, breaks]);

  return null;
}

function Legend({ view, breaks }: { view: AnalyticsView; breaks: Breaks }) {
  const { resolvedTheme } = useMap();
  const dark = resolvedTheme === "dark";
  const ramp = RAMPS[dark ? "dark" : "light"];
  if (view === "heat") {
    return (
      <div className={LEGEND_BOX}>
        <div
          aria-hidden="true"
          className="h-2.5 w-40 rounded-none"
          style={{
            background: `linear-gradient(to right, ${ramp.join(", ")})`,
          }}
        />
        <div className="flex w-40 justify-between gap-2">
          <span>Fewer outage hours</span>
          <span>More</span>
        </div>
      </div>
    );
  }
  const labels = legendLabels(breaks[view]);
  return (
    <ul
      aria-label="Downtime hours per area"
      className={cn(LEGEND_BOX, "gap-1")}
    >
      <li className="flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="size-3 rounded-none border border-(--line)"
          style={{ background: dark ? NO_OUTAGE.dark : NO_OUTAGE.light }}
        />
        No outage reported
      </li>
      {labels.map((label, i) => (
        <li key={label} className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="size-3 rounded-none"
            style={{ background: ramp[Math.min(i, ramp.length - 1)] }}
          />
          {label}
        </li>
      ))}
    </ul>
  );
}

function Details({
  data,
  view,
  pick,
}: {
  data: OutageAnalytics;
  view: AnalyticsView;
  pick: Pick | null;
}) {
  let body: React.ReactNode;
  if (view === "heat") {
    const vintage =
      data.heatmapMeta?.method === "hrsl"
        ? data.heatmapMeta.censusVintage
        : undefined;
    const centre =
      data.heatmapMeta?.method === "hrsl"
        ? `population-weighted centre${vintage ? ` (${vintage} census)` : ""}`
        : "geometric centre";
    body = `Each placed unscheduled outage is a point at its barangay's ${centre}, weighted by its duration. Switch to Barangays or Municipalities to inspect an area.`;
  } else if (!pick) {
    body = "Hover or tap an area to see its outages.";
  } else {
    const stat: AreaStat | undefined = (
      pick.level === "barangay" ? data.barangays : data.municipalities
    ).find((s) => s.pcode === pick.pcode);
    body = (
      <>
        <span className="block font-semibold text-(--sea-ink)">
          {pick.name}
          <span className="font-normal text-(--sea-ink-soft)">
            {" "}
            · {pick.place}
          </span>
        </span>
        {stat ? (
          <span className="block">
            {plural(stat.outages, "outage")} ({stat.unscheduled} unscheduled) ·{" "}
            {hoursLabel(stat.downtimeHours)} without power
            {stat.partial &&
              " · Partial: no notice named the whole area, so only parts of it may have been affected"}
          </span>
        ) : (
          <span className="block">No outages reported in this window.</span>
        )}
      </>
    );
  }
  return (
    <p aria-live="polite" className="min-h-10 text-sm text-(--sea-ink-soft)">
      {body}
    </p>
  );
}

function FitUtilityButton({
  utilityId,
  areaBounds,
}: {
  utilityId?: string;
  areaBounds?: Record<string, number[]>;
}) {
  const { map, isLoaded } = useMap();
  const utilityName = utilityId
    ? (getUtility(utilityId)?.shortName ?? utilityId)
    : "Philippines";
  const label = `Fit ${utilityName} in view`;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={!map || !isLoaded}
      onClick={() => {
        if (!map || !isLoaded) return;
        map.fitBounds(
          utilityId
            ? boundsForUtility(utilityId, areaBounds)
            : PHILIPPINES_BOUNDS,
          {
            padding: 24,
            duration: 600,
          },
        );
      }}
      className="absolute right-2 top-2 z-10 flex size-8 cursor-pointer items-center justify-center rounded-none border border-[var(--input)] bg-background shadow-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-accent/40 [&_svg]:size-4"
    >
      <Scan />
    </button>
  );
}

function MapSkeleton() {
  return (
    <output aria-live="polite" className="absolute inset-0 z-10 bg-background">
      <Skeleton className="absolute inset-0 rounded-none opacity-60" />
      <div className="absolute inset-0 flex items-center justify-center">
        <div className="flex flex-col items-center gap-2 text-muted-foreground">
          <MapIcon aria-hidden="true" className="size-8 animate-pulse" />
          <span className="text-sm font-medium">Loading the map…</span>
        </div>
      </div>
    </output>
  );
}

export default function AnalyticsMap({
  data,
  view,
  onViewChange,
  updating,
  utilityId,
}: {
  data: OutageAnalytics;
  view: AnalyticsView;
  onViewChange: (view: AnalyticsView) => void;
  updating: boolean;
  utilityId?: string;
}) {
  const [hover, setHover] = useState<Pick | null>(null);
  const [selected, setSelected] = useState<Pick | null>(null);
  const { data: geo } = useUtilityGeo(utilityId);
  const utilityBounds = useMemo(
    () =>
      utilityId ? boundsForUtility(utilityId, geo?.bounds) : PHILIPPINES_BOUNDS,
    [utilityId, geo?.bounds],
  );
  const breaks = useMemo(
    () => ({
      barangay: classBreaks(data.barangays.map((s) => s.downtimeHours)),
      city: classBreaks(data.municipalities.map((s) => s.downtimeHours)),
    }),
    [data.barangays, data.municipalities],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: clear the picks when the view changes
  useEffect(() => {
    setHover(null);
    setSelected(null);
  }, [view]);

  return (
    <section
      aria-labelledby="analytics-map-heading"
      className="flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2
          id="analytics-map-heading"
          className="text-lg font-semibold text-(--sea-ink)"
        >
          Where the power went out
        </h2>
        <fieldset className="flex rounded-none border border-(--line) bg-(--surface) p-0.5">
          <legend className="sr-only">Map view</legend>
          {VIEWS.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={option.value === view}
              onClick={() => onViewChange(option.value)}
              className={cn(
                "cursor-pointer rounded-none px-3 py-1.5 text-sm font-semibold outline-none transition focus-visible:ring-2 focus-visible:ring-(--lagoon-deep)",
                option.value === view
                  ? "bg-(--sea-ink) text-(--bg-base)"
                  : "text-(--sea-ink-soft) hover:text-(--sea-ink)",
              )}
            >
              {option.label}
            </button>
          ))}
        </fieldset>
      </div>

      <section
        aria-label="Map of outage downtime by area. The ranked table below lists the same figures."
        className={cn(
          "relative h-[26rem] overflow-hidden rounded-none border border-(--line) bg-muted/40 transition-opacity sm:h-[34rem]",
          updating && "opacity-70",
        )}
      >
        <MapView
          className="absolute inset-0 h-full w-full"
          bounds={utilityBounds}
          fitBoundsOptions={{ padding: 8 }}
          maxBounds={PHILIPPINES_BOUNDS}
          loader={<MapSkeleton />}
          blank
        >
          <MapControls position="bottom-right" showZoom />
          <FitUtilityButton utilityId={utilityId} areaBounds={geo?.bounds} />
          <Layers
            data={data}
            view={view}
            breaks={breaks}
            utilityId={utilityId}
            areaBounds={geo?.bounds}
            cityNames={geo?.cityNames}
            provinceNames={geo?.provinceNames}
            hasGeo={geo !== undefined}
            onHover={setHover}
            onSelect={setSelected}
          />
          <Legend view={view} breaks={breaks} />
        </MapView>
      </section>

      <Details data={data} view={view} pick={hover ?? selected} />
    </section>
  );
}
