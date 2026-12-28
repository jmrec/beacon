import { psgcToTileId } from "#/lib/psgc.ts";
import type {
  AreaStat,
  DailyStat,
  OutageAnalytics,
} from "#/outages/analytics.ts";

/** Sequential ramps, low to high; the dark one brightens with value so high stays prominent on a dark base map. */
export const RAMPS = {
  light: ["#e8a064", "#dc7a3a", "#c25a28", "#9c3f1a", "#6f2a0f"],
  dark: ["#8a4f2c", "#b5692f", "#d98642", "#f0a35e", "#ffc78c"],
} as const;

const NONE = "rgba(0,0,0,0)";

/** Lower bounds of up to `bins` classes, from the quantiles of the positive values. */
export function classBreaks(values: readonly number[], bins = 5): number[] {
  const sorted = values.filter((v) => v > 0).sort((a, b) => a - b);
  if (sorted.length === 0) return [];
  const breaks: number[] = [];
  for (let i = 0; i < bins; i++) {
    const value = sorted[Math.floor((i * sorted.length) / bins)];
    if (value !== undefined && !breaks.includes(value)) breaks.push(value);
  }
  return breaks;
}

export function binOf(value: number, breaks: readonly number[]): number {
  let bin = -1;
  for (let i = 0; i < breaks.length; i++) {
    if (value >= (breaks[i] ?? Infinity)) bin = i;
  }
  return bin;
}

/** MapLibre `match` expression painting each area by its class; unlisted areas are transparent. */
export function choroplethExpression(
  stats: readonly AreaStat[],
  breaks: readonly number[],
  ramp: readonly string[],
  pcodeKey: string,
  none = NONE,
): unknown[] | string {
  const byColor = new Map<string, number[]>();
  for (const s of stats) {
    const bin = binOf(s.downtimeHours, breaks);
    const color = bin < 0 ? undefined : ramp[Math.min(bin, ramp.length - 1)];
    if (!color) continue;
    byColor.set(color, [...(byColor.get(color) ?? []), psgcToTileId(s.pcode)]);
  }
  if (byColor.size === 0) return none;
  return [
    "match",
    ["get", pcodeKey],
    ...[...byColor].flatMap(([color, pcodes]) => [pcodes, color]),
    none,
  ];
}

export function hoursLabel(hours: number): string {
  if (hours <= 0) return "0 h";
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
  if (hours < 100) return `${hours.toFixed(1).replace(/\.0$/, "")} h`;
  return `${Math.round(hours).toLocaleString("en-US")} h`;
}

export function legendLabels(breaks: readonly number[]): string[] {
  return breaks.map((from, i) => {
    const next = breaks[i + 1];
    return next === undefined
      ? `${hoursLabel(from)} or more`
      : `${hoursLabel(from)} to under ${hoursLabel(next)}`;
  });
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** "2026-12-03" as "Dec 3"; the date is already a Manila calendar day, so no time zone maths. */
export function dayLabel(date: string): string {
  const [, month, day] = date.split("-");
  return `${MONTHS[Number(month) - 1] ?? ""} ${Number(day)}`;
}

export function hourLabel(hour: number): string {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return "";
  const h = hour % 12 === 0 ? 12 : hour % 12;
  return `${h} ${hour < 12 ? "am" : "pm"}`;
}

// Recharts passes the hovered row as payload[0].payload; the tooltip label is
// not the hour when the x-axis key is numeric.
export function hourFromPayload(
  payload: readonly { payload?: Record<string, unknown> }[] | undefined,
): number {
  const hour = payload?.[0]?.payload?.hour;
  return typeof hour === "number" ? hour : Number.NaN;
}

export function peakHour(hourOfDay: readonly number[]): number | null {
  let best = -1;
  let peak: number | null = null;
  hourOfDay.forEach((count, hour) => {
    if (count > best) {
      best = count;
      peak = hour;
    }
  });
  return best > 0 ? peak : null;
}

export function busiestDay(daily: readonly DailyStat[]): DailyStat | null {
  let best: DailyStat | null = null;
  for (const day of daily) {
    const total = day.unscheduled + day.scheduled;
    if (total > 0 && (!best || total > best.unscheduled + best.scheduled)) {
      best = day;
    }
  }
  return best;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

type CauseRow = OutageAnalytics["byCause"][number];

/** Splits cause categories into the page's sections, keeping their order (most outages first). */
export function groupCauses(causes: readonly CauseRow[]) {
  return {
    faults: causes.filter((c) => c.group === "fault"),
    work: causes.filter((c) => c.group === "work"),
    unsorted: causes.filter((c) => c.group === "unsorted"),
  };
}
