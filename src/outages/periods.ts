import type { OutagePeriod } from "./types.ts";

export const PHT_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface PeriodRange {
  from: Date;
  to: Date;
}

export function startOfDayPht(at: Date): number {
  const local = at.getTime() + PHT_OFFSET_MS;
  return Math.floor(local / DAY_MS) * DAY_MS - PHT_OFFSET_MS;
}

function startOfWeekPht(at: Date): number {
  const dayStart = startOfDayPht(at);
  const localDay = new Date(dayStart + PHT_OFFSET_MS).getUTCDay();
  const sinceMonday = (localDay + 6) % 7;
  return dayStart - sinceMonday * DAY_MS;
}

export function periodSpan(period: OutagePeriod, now: Date): PeriodRange {
  const { from } = periodRange(period, now);
  if (period === "today") {
    return { from, to: new Date(from.getTime() + DAY_MS - 1) };
  }
  return { from, to: new Date(from.getTime() + 7 * DAY_MS - 1) };
}

export function periodRange(period: OutagePeriod, now: Date): PeriodRange {
  if (period === "today") {
    return { from: new Date(startOfDayPht(now)), to: now };
  }
  const thisWeek = startOfWeekPht(now);
  if (period === "this_week") return { from: new Date(thisWeek), to: now };
  return {
    from: new Date(thisWeek - 7 * DAY_MS),
    to: new Date(thisWeek - 1),
  };
}
