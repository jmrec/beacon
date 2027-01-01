import { type PeriodRange, PHT_OFFSET_MS, periodSpan } from "./periods.ts";
import type { OutagePeriod } from "./types.ts";

export type RangePresetId =
  | "today"
  | "last_7_days"
  | "last_14_days"
  | "last_month"
  | "last_year"
  | "all";

export const RANGE_PRESETS: readonly { id: RangePresetId; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "last_7_days", label: "Last 7 days" },
  { id: "last_14_days", label: "Last 14 days" },
  { id: "last_month", label: "Last month" },
  { id: "last_year", label: "Last year" },
  { id: "all", label: "All" },
];

/** Root URL search fields. `from`/`to` are YYYY-MM-DD inclusive PHT days. */
export interface RangeSearch {
  from?: string;
  to?: string;
  range?: "all";
}

export type OutageQuery = OutagePeriod | RangeSearch;

export interface OutageWindowInput extends RangeSearch {
  period?: OutagePeriod;
}

export interface OutageQueryInput extends OutageWindowInput {
  utilityId?: string;
}

export function toOutageQuery(data: OutageWindowInput): OutageQuery {
  if (
    data.from !== undefined ||
    data.to !== undefined ||
    data.range === "all"
  ) {
    const search: RangeSearch = {};
    if (data.from !== undefined) search.from = data.from;
    if (data.to !== undefined) search.to = data.to;
    if (data.range === "all") search.range = "all";
    return search;
  }
  return data.period ?? {};
}

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

function formatUtcDate(at: Date): string {
  return `${pad(at.getUTCFullYear(), 4)}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}`;
}

/** True only for a strictly formatted YYYY-MM-DD real calendar date. */
export function isValidDateString(value: string): boolean {
  const match = ISO_DATE_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const at = new Date(0);
  at.setUTCFullYear(year, month - 1, day);
  at.setUTCHours(0, 0, 0, 0);
  return (
    at.getUTCFullYear() === year &&
    at.getUTCMonth() === month - 1 &&
    at.getUTCDate() === day
  );
}

/** YYYY-MM-DD of the instant in Philippine time (UTC+8, no DST). */
export function getPhtDateString(at: Date = new Date()): string {
  return formatUtcDate(new Date(at.getTime() + PHT_OFFSET_MS));
}

function dateFromParts(year: number, month: number, day: number): Date {
  const at = new Date(0);
  at.setUTCFullYear(year, month - 1, day);
  at.setUTCHours(0, 0, 0, 0);
  return at;
}

function dateParts(date: string): { year: number; month: number; day: number } {
  const [year, month, day] = date.split("-").map(Number);
  return { year, month, day };
}

function addDays(date: string, days: number): string {
  const { year, month, day } = dateParts(date);
  return formatUtcDate(dateFromParts(year, month, day + days));
}

export function rangePresetSearch(
  id: RangePresetId,
  now: Date = new Date(),
): RangeSearch {
  const today = getPhtDateString(now);
  switch (id) {
    case "today":
      return {};
    case "last_7_days":
      return { from: addDays(today, -6), to: today };
    case "last_14_days":
      return { from: addDays(today, -13), to: today };
    case "last_month": {
      const { year, month } = dateParts(today);
      const firstOfThisMonth = `${pad(year, 4)}-${pad(month)}-01`;
      const lastPrev = addDays(firstOfThisMonth, -1);
      const firstPrevMonth = `${lastPrev.slice(0, 8)}01`;
      return { from: firstPrevMonth, to: lastPrev };
    }
    case "last_year": {
      const { year } = dateParts(today);
      const previousYear = pad(year - 1, 4);
      return { from: `${previousYear}-01-01`, to: `${previousYear}-12-31` };
    }
    case "all":
      return { range: "all" };
  }
}

export function rangePresetFor(
  search: RangeSearch,
  now: Date = new Date(),
): RangePresetId | null {
  if (search.range === "all") return "all";
  const { from, to } = search;
  if (from === undefined && to === undefined) return "today";
  for (const preset of RANGE_PRESETS) {
    if (preset.id === "all") continue;
    const candidate = rangePresetSearch(preset.id, now);
    if (candidate.from === from && candidate.to === to) return preset.id;
  }
  const today = getPhtDateString(now);
  if (from === today && to === today) return "today";
  return null;
}

const EARLIEST = new Date(0);
const FAR_FUTURE = new Date(253402300799999);

function startOfPhtDay(date: string): Date {
  const { year, month, day } = dateParts(date);
  return new Date(dateFromParts(year, month, day).getTime() - PHT_OFFSET_MS);
}

function endOfPhtDay(date: string): Date {
  const { year, month, day } = dateParts(date);
  const nextDayStart =
    dateFromParts(year, month, day + 1).getTime() - PHT_OFFSET_MS;
  return new Date(nextDayStart - 1);
}

/** PHT calendar-day span for a range search; both ends inclusive. */
export function rangeSpan(
  search: RangeSearch,
  now: Date = new Date(),
): PeriodRange {
  if (search.range === "all") return { from: EARLIEST, to: FAR_FUTURE };
  const { from, to } = search;
  if (from !== undefined && to !== undefined) {
    const start = from <= to ? from : to;
    const end = from <= to ? to : from;
    return { from: startOfPhtDay(start), to: endOfPhtDay(end) };
  }
  if (from !== undefined) {
    return { from: startOfPhtDay(from), to: FAR_FUTURE };
  }
  if (to !== undefined) {
    return { from: EARLIEST, to: endOfPhtDay(to) };
  }
  const today = getPhtDateString(now);
  return { from: startOfPhtDay(today), to: endOfPhtDay(today) };
}

export function querySpan(
  query: OutageQuery,
  now: Date = new Date(),
): PeriodRange {
  return typeof query === "string"
    ? periodSpan(query, now)
    : rangeSpan(query, now);
}
