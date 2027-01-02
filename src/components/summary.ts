import type { BarangaysByCity } from "#/outages/geo-bundle.ts";
import { type RangeSearch, rangePresetFor } from "#/outages/outage-range.ts";
import type {
  BarangayUptime,
  FeederUptime,
  UptimeWindow,
} from "#/outages/uptime.ts";
import type { AreaOverlayOutage } from "./area-overlay.ts";
import {
  type AreaLabels,
  type AreaLevel,
  affectedAreasOf,
  areaLevelOf,
  pcodeAtLevel,
} from "./sheet.ts";

/** Uptime keeps a 24 h window only for Today; every other range uses the last 7 days. */
export function summaryWindow(
  search: RangeSearch,
  now: Date = new Date(),
): UptimeWindow {
  return rangePresetFor(search, now) === "today" ? "24h" : "7d";
}

export const WINDOW_TEXT: Record<
  "24h" | "7d",
  { label: string; span: string }
> = {
  "24h": { label: "last 24 hours", span: "1 hour" },
  "7d": { label: "last 7 days", span: "6 hours" },
};

export interface AreaOutage {
  outage: AreaOverlayOutage;
  /** The notice names only part of the area. */
  partial: boolean;
}

export interface AreaStatus {
  ongoing: AreaOutage[];
  restored: AreaOutage[];
}

/** An area outage tagged with the utility that reported it. */
export type AreaOutageWithUtility = AreaOutage & { utilityId: string };

export interface AreaStatusWithUtility {
  ongoing: AreaOutageWithUtility[];
  restored: AreaOutageWithUtility[];
}

/** Flattens per-utility statuses in part order, keeping the utility each outage came from. */
export function combineAreaStatus(
  parts: readonly { utilityId: string; status: AreaStatus }[],
): AreaStatusWithUtility {
  const combined: AreaStatusWithUtility = { ongoing: [], restored: [] };
  for (const { utilityId, status } of parts) {
    for (const entry of status.ongoing) {
      combined.ongoing.push({ ...entry, utilityId });
    }
    for (const entry of status.restored) {
      combined.restored.push({ ...entry, utilityId });
    }
  }
  return combined;
}

export interface AreaStatusTextInput {
  ongoing?: number;
  restored?: number;
  pending?: boolean;
  failed?: boolean;
  scheduledOnly?: boolean;
  /** Updates are paused for every utility serving the area. */
  paused?: boolean;
}

/** Status line for a pinned row; null while the first overlay is still loading. */
export function areaStatusText({
  ongoing = 0,
  restored = 0,
  pending = false,
  failed = false,
  scheduledOnly = false,
  paused = false,
}: AreaStatusTextInput): string | null {
  if (ongoing > 0) return "Outage now";
  if (pending) return null;
  if (failed) return "Status unavailable";
  if (paused) return "Updates paused";
  if (restored > 0) return "Restored";
  if (scheduledOnly) return "No scheduled outage";
  // Every source can miss or delay an outage, so never claim there is none.
  return "No outage reported";
}

export interface PickedUptimeReport {
  index: number;
  report: BarangayUptime;
}

/**
 * Picks which utility's uptime report to show for an area served by several.
 * Prefers the first report with a known uptime percentage; if every report is
 * null, falls back to the first non-null report so the rest of it still shows.
 */
export function pickUptimeReport(
  results: readonly { data?: BarangayUptime | null }[],
): PickedUptimeReport | null {
  let fallback: PickedUptimeReport | null = null;
  for (let index = 0; index < results.length; index++) {
    const report = results[index]?.data;
    if (!report) continue;
    if (report.uptimePct != null) return { index, report };
    fallback ??= { index, report };
  }
  return fallback;
}

const AREA_LEVEL_LABEL: Record<AreaLevel, string> = {
  barangay: "Barangay",
  city: "City or municipality",
  province: "Province",
};

/** The place line under an area name: its parent labels, else its level. */
export function areaSubline(labels: AreaLabels, pcode: string): string {
  const places = [labels.secondary, labels.tertiary].filter(Boolean).join(", ");
  if (places) return places;
  const level = areaLevelOf(pcode);
  return level ? AREA_LEVEL_LABEL[level] : "Area";
}

/** The outages in the overlay that reach an area, split into ongoing and recently restored. */
export function areaStatus(
  overlay: readonly AreaOverlayOutage[],
  pcode: string,
  barangaysByCity?: BarangaysByCity,
): AreaStatus {
  const status: AreaStatus = { ongoing: [], restored: [] };
  const level = areaLevelOf(pcode);
  if (!level) return status;
  const want = pcodeAtLevel(pcode, level) ?? pcode;
  for (const outage of overlay) {
    if (!outage.ongoing && !outage.resolvedRecently) continue;
    const area = affectedAreasOf(
      outage,
      level,
      undefined,
      barangaysByCity,
    ).find((a) => a.pcode === want);
    if (!area) continue;
    const entry = { outage, partial: !area.whole };
    (outage.ongoing ? status.ongoing : status.restored).push(entry);
  }
  return status;
}

/** Feeders with the lowest uptime first; ties go to the one with more outages. */
export function leastReliable(
  feeders: readonly FeederUptime[],
  limit = 5,
): (FeederUptime & { uptimePct: number })[] {
  return feeders
    .filter(
      (f): f is FeederUptime & { uptimePct: number } =>
        f.uptimePct !== null && f.outages > 0,
    )
    .sort((a, b) => a.uptimePct - b.uptimePct || b.outages - a.outages)
    .slice(0, limit);
}
