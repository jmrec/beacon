import type { BarangaysByCity } from "#/outages/geo-bundle.ts";
import type { OutagePeriod } from "#/outages/types.ts";
import type { FeederUptime, UptimeWindow } from "#/outages/uptime.ts";
import type { AreaOverlayOutage } from "./area-overlay.ts";
import { affectedAreasOf, areaLevelOf, pcodeAtLevel } from "./sheet.ts";

/** Uptime has no "last week" window, so both weekly periods use the last 7 days. */
export function summaryWindow(period: OutagePeriod): UptimeWindow {
  return period === "today" ? "24h" : "7d";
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
