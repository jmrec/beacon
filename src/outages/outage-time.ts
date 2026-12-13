import type { Outage } from "./types.ts";

const TIME_ZONE = "Asia/Manila";
const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;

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

/** `Dec 14, 8:00 AM`, or "" when there is no time. */
export function dateTimeText(value: string | Date | null | undefined): string {
  return value ? dateTime.format(new Date(value)) : "";
}

/** Why an outage is flagged, or null when it is not. */
export function flagText(
  outage: Pick<Outage, "restoredAheadAt">,
): string | null {
  if (!outage.restoredAheadAt) return null;
  const at = dateTimeText(outage.restoredAheadAt);
  return `Feed marks this restored at ${at}, which is still ahead; shown as ongoing.`;
}
