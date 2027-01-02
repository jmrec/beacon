import type { BarState } from "./uptime.ts";

const NUMBERED = /^(FEEDER|CIRCUIT)_0*(\d+)([A-Z]?)$/;

export function feederLabel(id: string): string {
  const numbered = NUMBERED.exec(id);
  if (numbered) {
    const [, kind, digits, suffix] = numbered;
    return `${kind === "FEEDER" ? "Feeder" : "Circuit"} ${digits}${suffix}`;
  }
  const named = id.replace(/^FEEDER_/, "").toLowerCase();
  return named.charAt(0).toUpperCase() + named.slice(1);
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function durationLabel(ms: number): string {
  if (ms < MINUTE) return "under a minute";
  const days = Math.floor(ms / DAY);
  const hours = Math.floor((ms % DAY) / HOUR);
  const minutes = Math.floor((ms % HOUR) / MINUTE);
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${minutes}m`;
}

export function uptimeLabel(pct: number | null): string {
  if (pct === null) return "No data";
  if (pct >= 100) return "100%";
  if (pct >= 99.95) return "99.9%";
  return `${pct.toFixed(1)}%`;
}

/** For utilities without a complete outage record, where a percentage would mislead. */
export function reportedOutagesLabel(count: number): string {
  if (count === 0) return "No outages reported";
  return `${count} ${count === 1 ? "outage" : "outages"} reported`;
}

/** Follows an uptime percentage: even a complete record can list an outage late. */
export const WITH_POWER_TEXT = "with power, based on reported outages";

export const PARTIAL_RECORD_NOTE = "Some may be missing.";

export const BAR_STATE_LABEL: Record<BarState, string> = {
  powered: "Power on",
  outage: "Outage",
  possible: "Possible outage",
  no_data: "No data",
};
