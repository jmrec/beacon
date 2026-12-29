import type { Feature, FeatureCollection, Point } from "geojson";
import type { DataDrivenPropertyValueSpecification } from "maplibre-gl";
import { provinceTilePcodes, psgcToTileId, tilePsgcFor } from "../lib/psgc.ts";

import type { UtilityConfig } from "../outages/utilities.ts";
import { listActiveUtilities } from "../outages/utilities.ts";
import type { UtilitiesOverview } from "../outages/utilities-overview.ts";
import type { AdminLevel } from "./benguet-map.ts";

type UtilityMunicipalities = Pick<UtilityConfig, "id" | "municipalities">;

/** All active utilities serving each municipality, in registry order. */
export function utilitiesByMunicipalityTileId(
  utilities: readonly UtilityMunicipalities[] = listActiveUtilities(),
): Map<number, string[]> {
  const byTile = new Map<number, string[]>();
  for (const utility of utilities) {
    for (const pcode of utility.municipalities) {
      const tileId = psgcToTileId(tilePsgcFor(pcode));
      const serving = byTile.get(tileId);
      if (!serving) byTile.set(tileId, [utility.id]);
      else if (!serving.includes(utility.id)) serving.push(utility.id);
    }
  }
  return byTile;
}

/** All active utilities serving each province, in registry order. */
export function utilitiesByProvinceTileId(
  utilities: readonly UtilityMunicipalities[] = listActiveUtilities(),
): Map<number, string[]> {
  const byTile = new Map<number, string[]>();
  for (const utility of utilities) {
    for (const pcode of utility.municipalities) {
      for (const province of provinceTilePcodes(pcode)) {
        const tileId = psgcToTileId(province);
        const serving = byTile.get(tileId);
        if (!serving) byTile.set(tileId, [utility.id]);
        else if (!serving.includes(utility.id)) serving.push(utility.id);
      }
    }
  }
  return byTile;
}

/** Each municipality's primary utility: the first one in registry order. */
export function utilityByMunicipalityTileId(
  utilities: readonly UtilityMunicipalities[] = listActiveUtilities(),
): Map<number, string> {
  const byTile = new Map<number, string>();
  for (const utility of utilities) {
    for (const pcode of utility.municipalities) {
      const tileId = psgcToTileId(tilePsgcFor(pcode));
      if (!byTile.has(tileId)) byTile.set(tileId, utility.id);
    }
  }
  return byTile;
}

/**
 * Picks the utility a shared municipality should focus on: the one with the
 * most notices (if any), else the first in registry order.
 */
export function resolveTileUtilityId(
  tileId: number,
  overview: UtilitiesOverview | undefined,
  map: ReadonlyMap<number, readonly string[]> = utilitiesByMunicipalityTileId(),
): string | undefined {
  const serving = map.get(tileId);
  if (!serving || serving.length === 0) return undefined;
  const counts = new Map(
    (overview?.utilities ?? []).map((utility) => [
      utility.id,
      utility.counts.total,
    ]),
  );
  let best: string | undefined;
  let bestTotal = 0;
  for (const utilityId of serving) {
    const total = counts.get(utilityId) ?? 0;
    if (total > bestTotal) {
      best = utilityId;
      bestTotal = total;
    }
  }
  return best ?? serving[0];
}

export function allUtilityMunicipalityTileIds(
  utilities: readonly UtilityMunicipalities[] = listActiveUtilities(),
): number[] {
  const ids = new Set<number>();
  for (const utility of utilities) {
    for (const pcode of utility.municipalities) {
      ids.add(psgcToTileId(tilePsgcFor(pcode)));
    }
  }
  return [...ids];
}

export function allUtilityProvinceTileIds(
  utilities: readonly UtilityMunicipalities[] = listActiveUtilities(),
): number[] {
  return [...utilitiesByProvinceTileId(utilities).keys()];
}

function fillColor(total: number, dark: boolean): string {
  if (total >= 6) return dark ? "#f87171" : "#dc2626";
  if (total >= 3) return dark ? "#fb923c" : "#ea580c";
  if (total >= 1) return dark ? "#fbbf24" : "#f59e0b";
  return dark ? "#334155" : "#cbd5e1";
}

export function nationalFillColorExpression(
  overview: UtilitiesOverview | undefined,
  dark: boolean,
  level: AdminLevel = "city",
): DataDrivenPropertyValueSpecification<string> {
  const counts = new Map(
    (overview?.utilities ?? []).map((utility) => [
      utility.id,
      utility.counts.total,
    ]),
  );
  const province = level === "province";
  const byTile = province
    ? utilitiesByProvinceTileId()
    : utilitiesByMunicipalityTileId();
  const pairs: (number | string)[] = [];
  for (const [tileId, utilityIds] of byTile) {
    // A shared area shows the busiest utility's color so a secondary
    // utility's notices are never hidden by the primary one.
    const total = Math.max(
      0,
      ...utilityIds.map((utilityId) => counts.get(utilityId) ?? 0),
    );
    pairs.push(tileId, fillColor(total, dark));
  }
  return [
    "match",
    ["get", province ? "adm2_psgc" : "adm3_psgc"],
    ...pairs,
    dark ? "#1e293b" : "#f1f5f9",
  ] as unknown as DataDrivenPropertyValueSpecification<string>;
}

export function resolveNationalUtilityIds(
  props: Record<string, unknown>,
  level: AdminLevel,
  overview: UtilitiesOverview | undefined,
): string[] {
  const raw = level === "province" ? props.adm2_psgc : props.adm3_psgc;
  if (raw == null || raw === "") return [];
  const tileId = Number(raw);
  if (!Number.isFinite(tileId)) return [];
  const map =
    level === "province"
      ? utilitiesByProvinceTileId()
      : utilitiesByMunicipalityTileId();
  const serving = map.get(tileId);
  if (!serving || serving.length === 0) return [];
  const counts = new Map(
    (overview?.utilities ?? []).map((utility) => [utility.id, utility.counts]),
  );
  return serving
    .map((id, order) => ({
      id,
      order,
      total: counts.get(id)?.total ?? 0,
      ongoing: counts.get(id)?.ongoing ?? 0,
    }))
    .sort(
      (a, b) => b.total - a.total || b.ongoing - a.ongoing || a.order - b.order,
    )
    .map((entry) => entry.id);
}

export function resolveNationalUtilityId(
  props: Record<string, unknown>,
  level: AdminLevel,
  overview: UtilitiesOverview | undefined,
): string | undefined {
  return resolveNationalUtilityIds(props, level, overview)[0];
}

export function nationalCountGeoJson(
  overview: UtilitiesOverview | undefined,
): FeatureCollection<Point> {
  const features: Feature<Point>[] = [];
  for (const utility of overview?.utilities ?? []) {
    if (utility.counts.total < 1 || !utility.center) continue;
    features.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: utility.center },
      properties: {
        utilityId: utility.id,
        shortName: utility.shortName,
        name: utility.name,
        total: utility.counts.total,
        ongoing: utility.counts.ongoing,
        scheduled: utility.counts.scheduled,
        unscheduled: utility.counts.unscheduled,
      },
    });
  }
  return { type: "FeatureCollection", features };
}
