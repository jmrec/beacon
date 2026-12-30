import { type AreaLevel, areaLevelOfPsgc, pcodeAtLevel } from "#/lib/psgc.ts";
import type { BarangaysByCity } from "#/outages/geo-bundle.ts";
import type { StatusKey } from "#/outages/outage-status.ts";
import type {
  BarangayAffect,
  MunicipalityAffect,
} from "#/resolver/area-types.ts";
import type { AreaOverlayOutage } from "./area-overlay.ts";

export type { AreaLevel } from "#/lib/psgc.ts";
export { pcodeAtLevel } from "#/lib/psgc.ts";

export function areaLevelOf(pcode: string): AreaLevel | null {
  return areaLevelOfPsgc(pcode);
}

export interface AreaLabels {
  primary: string;
  secondary?: string;
  tertiary?: string;
}

export type SheetNode =
  | { kind: "area"; pcode: string; labels: AreaLabels }
  | { kind: "outage"; outageId: number; scheduled: boolean }
  | { kind: "feeders" };

export function isAreaNode(
  node: SheetNode,
): node is Extract<SheetNode, { kind: "area" }> {
  return node.kind === "area";
}

export function sameNode(a: SheetNode, b: SheetNode): boolean {
  if (a.kind === "feeders" && b.kind === "feeders") return true;
  if (a.kind === "area" && b.kind === "area") return a.pcode === b.pcode;
  if (a.kind === "outage" && b.kind === "outage") {
    return a.outageId === b.outageId && a.scheduled === b.scheduled;
  }
  return false;
}

export function pushNode(
  nodes: readonly SheetNode[],
  node: SheetNode,
): SheetNode[] {
  const index = nodes.findIndex((n) => sameNode(n, node));
  return index >= 0 ? nodes.slice(0, index + 1) : [...nodes, node];
}

export function currentAreaNode(nodes: readonly SheetNode[]): SheetNode | null {
  for (let i = nodes.length - 1; i >= 0; i--) {
    if (isAreaNode(nodes[i])) return nodes[i];
  }
  return null;
}

export interface AffectedArea {
  level: AreaLevel;
  pcode?: string;
  name: string;
  context?: string;
  whole: boolean;
  aiMatched: boolean;
}

function includedBarangays(
  mun: MunicipalityAffect,
): { barangay: BarangayAffect; whole: boolean }[] {
  if (mun.scope.kind !== "included") return [];
  const out: { barangay: BarangayAffect; whole: boolean }[] = [];
  for (const barangay of mun.scope.barangays) {
    if (barangay.scope.kind === "excluded") continue;
    out.push({
      barangay,
      whole: barangay.scope.kind === "whole",
    });
  }
  return out;
}

export function affectedAreasOf(
  outage: AreaOverlayOutage,
  level: AreaLevel,
  provinceName = "Province",
  barangaysByCity?: BarangaysByCity,
): AffectedArea[] {
  const result: AffectedArea[] = [];
  const seen = new Set<string>();
  const ai = new Set(outage.aiPcodes);

  if (level === "barangay") {
    for (const mun of outage.municipalities) {
      if (
        barangaysByCity &&
        (mun.scope.kind === "whole" || mun.scope.kind === "excluded")
      ) {
        const cp =
          pcodeAtLevel(mun.pcode, "city") ??
          pcodeAtLevel(includedBarangays(mun)[0]?.barangay.pcode, "city");
        const excluded = new Set<string>();
        if (mun.scope.kind === "excluded") {
          for (const b of mun.scope.barangays) {
            const bp = pcodeAtLevel(b.pcode, "barangay");
            if (bp) excluded.add(bp);
          }
        }
        for (const b of (cp && barangaysByCity[cp]) || []) {
          if (excluded.has(b.pcode) || seen.has(b.pcode)) continue;
          seen.add(b.pcode);
          result.push({
            level: "barangay",
            pcode: b.pcode,
            name: b.name,
            context: mun.name,
            whole: true,
            aiMatched: ai.has(b.pcode),
          });
        }
        continue;
      }
      for (const { barangay, whole } of includedBarangays(mun)) {
        const key = barangay.pcode ?? `${mun.id}:${barangay.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        result.push({
          level: "barangay",
          pcode: barangay.pcode,
          name: barangay.name,
          context: mun.name,
          whole,
          aiMatched: !!barangay.pcode && ai.has(barangay.pcode),
        });
      }
    }
    return result;
  }

  if (level === "city") {
    for (const mun of outage.municipalities) {
      if (mun.scope.kind === "excluded") continue;
      // Prefer the municipality's own pcode, else derive it from its barangays.
      const fromBarangays = includedBarangays(mun)[0]?.barangay.pcode;
      const pcode =
        pcodeAtLevel(mun.pcode, "city") ?? pcodeAtLevel(fromBarangays, "city");
      const key = pcode ?? `mun:${mun.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({
        level: "city",
        pcode,
        name: mun.name,
        whole: mun.scope.kind === "whole",
        aiMatched:
          (!!mun.pcode && ai.has(mun.pcode)) ||
          includedBarangays(mun).some(
            ({ barangay }) => !!barangay.pcode && ai.has(barangay.pcode),
          ),
      });
    }
    return result;
  }

  // province
  const seenProv = new Set<string>();
  const anyWhole = outage.municipalities.every(
    (mun) => mun.scope.kind === "whole",
  );
  for (const mun of outage.municipalities) {
    const pcode = pcodeAtLevel(mun.pcode, "province");
    if (pcode) {
      if (seenProv.has(pcode)) continue;
      seenProv.add(pcode);
      result.push({
        level: "province",
        pcode,
        name: provinceName,
        whole: anyWhole,
        aiMatched: false,
      });
      return result;
    }
    const first = includedBarangays(mun)[0]?.barangay.pcode;
    const derived = pcodeAtLevel(first, "province");
    if (derived) {
      if (seenProv.has(derived)) continue;
      seenProv.add(derived);
      result.push({
        level: "province",
        pcode: derived,
        name: provinceName,
        whole: anyWhole,
        aiMatched: false,
      });
      return result;
    }
  }
  return result;
}

/** The short label a row gets in the outage view, in text (UR-006). */
export function areaNote(
  outage: AreaOverlayOutage,
  area: AffectedArea,
): string | undefined {
  if (outage.placedBy === "feeder") return "Approximate";
  return area.aiMatched ? "AI-matched" : undefined;
}

/**
 * The pcodes (at `level`) an outage affects — a fast membership view over
 * {@link affectedAreasOf}. Used for map highlighting.
 */
export function affectedPcodesOf(
  outage: AreaOverlayOutage,
  level: AreaLevel,
  provinceName = "Province",
  barangaysByCity?: BarangaysByCity,
): Set<string> {
  const out = new Set<string>();
  for (const area of affectedAreasOf(
    outage,
    level,
    provinceName,
    barangaysByCity,
  )) {
    if (area.pcode) out.add(area.pcode);
  }
  return out;
}

/** Whether an outage is currently shown/colored on the map. */
export function isVisibleOverlay(outage: AreaOverlayOutage): boolean {
  return outage.ongoing || outage.resolvedRecently || !!outage.scheduled;
}

export function overlayFallbackStatus(outage: AreaOverlayOutage): StatusKey {
  if (outage.ongoing) return "ongoing";
  if (outage.scheduled) return "scheduled";
  return outage.kind === "scheduled" ? "completed" : "restored";
}

export function areaOutageSummary(statuses: readonly StatusKey[]): string {
  if (statuses.length === 0) return "No outages affecting this area.";
  let ongoing = 0;
  let scheduled = 0;
  let resolved = 0;
  let cancelled = 0;
  for (const status of statuses) {
    if (status === "ongoing") ongoing++;
    else if (status === "scheduled") scheduled++;
    else if (status === "restored" || status === "completed") resolved++;
    else if (status === "cancelled") cancelled++;
  }
  const labels: string[] = [];
  if (ongoing > 0) labels.push(`${ongoing} ongoing`);
  if (scheduled > 0) labels.push(`${scheduled} scheduled`);
  if (resolved > 0) labels.push(`${resolved} resolved`);
  if (cancelled > 0) labels.push(`${cancelled} cancelled`);
  if (labels.length === 1) {
    return `${labels[0]} ${statuses.length === 1 ? "outage" : "outages"}`;
  }
  return labels.join(", ");
}

/**
 * The outages relevant to a given area (identified by its own-level pcode):
 * active/resolved-recent outages whose affected set at that level includes it.
 */
export function outagesAffecting(
  outages: readonly AreaOverlayOutage[],
  level: AreaLevel,
  pcode: string,
  barangaysByCity?: BarangaysByCity,
): AreaOverlayOutage[] {
  const want = pcodeAtLevel(pcode, level) ?? pcode;
  const result: AreaOverlayOutage[] = [];
  for (const outage of outages) {
    if (!isVisibleOverlay(outage)) continue;
    if (affectedPcodesOf(outage, level, undefined, barangaysByCity).has(want))
      result.push(outage);
  }
  return result;
}
