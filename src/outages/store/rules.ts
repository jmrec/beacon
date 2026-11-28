import type { Advisory } from "../advisory/types.ts";
import type { TimeRange } from "./types.ts";

export const advisoryKey = (advisory: Pick<Advisory, "kind" | "id">) =>
  `${advisory.kind}:${advisory.id}`;

export const isOpen = (advisory: Advisory) => advisory.state === "ongoing";

export const indexScore = (advisory: Advisory) =>
  advisory.startsAt?.getTime() ?? 0;

export function overlaps(advisory: Advisory, range: TimeRange): boolean {
  const { startsAt, endsAt } = advisory;
  if (!startsAt) return isOpen(advisory);
  const end =
    endsAt ?? (isOpen(advisory) ? Number.POSITIVE_INFINITY : startsAt);
  return (
    startsAt.getTime() <= range.to.getTime() &&
    (typeof end === "number" ? end : end.getTime()) >= range.from.getTime()
  );
}

export function isExpired(advisory: Advisory, before: Date): boolean {
  if (isOpen(advisory)) return false;
  const last = advisory.endsAt ?? advisory.startsAt;
  return !last || last.getTime() < before.getTime();
}
