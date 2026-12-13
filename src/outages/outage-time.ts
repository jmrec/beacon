import type { Outage } from "./types.ts";

// Outage times travel as ISO 8601 strings; this is the one place they are
// produced and turned into display text.

const TIME_ZONE = "Asia/Manila";
// Manila has no DST, so its offset is fixed.
const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;

/** `2026-12-14T08:00:00+08:00` */
export function toIso(date: Date): string {
  const local = new Date(date.getTime() + MANILA_OFFSET_MS);
  return `${local.toISOString().slice(0, 19)}+08:00`;
}

const dateTime = new Intl.DateTimeFormat("en-US", {
  timeZone: TIME_ZONE,
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const timeOnly = new Intl.DateTimeFormat("en-US", {
  timeZone: TIME_ZONE,
  hour: "numeric",
  minute: "2-digit",
});
const dayOnly = new Intl.DateTimeFormat("en-US", {
  timeZone: TIME_ZONE,
  month: "short",
  day: "numeric",
});

const sameDay = (a: Date, b: Date) => dayOnly.format(a) === dayOnly.format(b);

/** `Dec 14 · 8:00 AM–5:00 PM`, `Off Dec 14, 9:12 AM · restored 11:40 AM` */
export function scheduleText(
  outage: Pick<Outage, "kind" | "startsAt" | "endsAt">,
): string {
  if (!outage.startsAt) return "";
  const start = new Date(outage.startsAt);
  const end = outage.endsAt ? new Date(outage.endsAt) : null;
  const endText =
    end && (sameDay(start, end) ? timeOnly.format(end) : dateTime.format(end));
  if (outage.kind === "scheduled") {
    if (!endText) return dateTime.format(start);
    return `${dayOnly.format(start)} · ${timeOnly.format(start)}–${endText}`;
  }
  if (!endText) return `Off ${dateTime.format(start)} · ongoing`;
  return `Off ${dateTime.format(start)} · restored ${endText}`;
}

/** Why an outage is flagged, or null when it is not. */
export function flagText(
  outage: Pick<Outage, "restoredAheadAt">,
): string | null {
  if (!outage.restoredAheadAt) return null;
  const at = dateTime.format(new Date(outage.restoredAheadAt));
  return `Feed marks this restored at ${at}, which is still ahead; shown as ongoing.`;
}
