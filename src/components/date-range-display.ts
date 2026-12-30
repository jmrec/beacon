import {
  RANGE_PRESETS,
  type RangeSearch,
  rangePresetFor,
} from "#/outages/outage-range.ts";

/**
 * Presentation helpers for the date-range picker: labels and draft selection
 * mechanics. Range semantics (presets, PHT days, spans) live in
 * `#/outages/outage-range.ts`.
 */

export interface DraftRange {
  from?: string;
  to?: string;
}

const MONTH_SHORT = [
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
] as const;

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

function utcDate(year: number, monthIndex: number, day: number): Date {
  const at = new Date(0);
  at.setUTCFullYear(year, monthIndex, day);
  at.setUTCHours(0, 0, 0, 0);
  return at;
}

export function parseIsoDate(
  value: string,
): { year: number; monthIndex: number; day: number } | null {
  const match = ISO_DATE_PATTERN.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const day = Number(match[3]);
  if (monthIndex < 0 || monthIndex > 11 || day < 1) return null;
  const at = utcDate(year, monthIndex, day);
  if (
    at.getUTCFullYear() !== year ||
    at.getUTCMonth() !== monthIndex ||
    at.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, monthIndex, day };
}

/** Convert a PHT calendar day to a local Date for react-day-picker. */
export function isoToLocalDate(value: string | undefined): Date | undefined {
  if (!value) return undefined;
  const parts = parseIsoDate(value);
  if (!parts) return undefined;
  return new Date(parts.year, parts.monthIndex, parts.day);
}

/** Convert a react-day-picker local Date back to a PHT calendar day string. */
export function localDateToIso(date: Date): string {
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function formatIsoDate(value: string): string {
  const parts = parseIsoDate(value);
  if (!parts) return value;
  return `${MONTH_SHORT[parts.monthIndex]} ${parts.day}, ${parts.year}`;
}

export function formatCustomRangeLabel(
  from: string | undefined,
  to: string | undefined,
): string {
  if (!from && !to) return "Today";
  const start = from ? parseIsoDate(from) : null;
  const end = to ? parseIsoDate(to) : null;
  if (from && to && start && end) {
    if (from === to) return formatIsoDate(from);
    if (start.year === end.year) {
      if (start.monthIndex === end.monthIndex) {
        return `${MONTH_SHORT[start.monthIndex]} ${start.day} – ${end.day}, ${end.year}`;
      }
      return `${MONTH_SHORT[start.monthIndex]} ${start.day} – ${MONTH_SHORT[end.monthIndex]} ${end.day}, ${end.year}`;
    }
    return `${formatIsoDate(from)} – ${formatIsoDate(to)}`;
  }
  if (from) return start ? `From ${formatIsoDate(from)}` : `From ${from}`;
  return end && to ? `Until ${formatIsoDate(to)}` : `Until ${to}`;
}

/** Trigger label: the active preset label, or the formatted custom range. */
export function rangeLabel(
  search: RangeSearch,
  now: Date = new Date(),
): string {
  const preset = rangePresetFor(search, now);
  if (preset) {
    return RANGE_PRESETS.find((item) => item.id === preset)?.label ?? preset;
  }
  return formatCustomRangeLabel(search.from, search.to);
}

/** Calendar click: first click starts; second closes (swapping when earlier). */
export function draftAfterClick(
  current: DraftRange,
  clicked: string,
): DraftRange {
  const { from, to } = current;
  if (from === undefined) {
    if (to === undefined) return { from: clicked };
    // Open-ended end date: clicking after it extends the range, otherwise it
    // becomes the start date.
    return clicked > to ? { from: to, to: clicked } : { from: clicked, to };
  }
  if (to !== undefined) return { from: clicked };
  return clicked < from ? { from: clicked, to: from } : { from, to: clicked };
}

export function rangeDraftError(draft: DraftRange): string | null {
  if (draft.from && draft.to && draft.from > draft.to) {
    return "Start date must be on or before the end date.";
  }
  return null;
}

export function draftToSearch(draft: DraftRange): RangeSearch {
  const search: RangeSearch = {};
  if (draft.from) search.from = draft.from;
  if (draft.to) search.to = draft.to;
  return search;
}
