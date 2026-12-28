import type { Advisory } from "../advisory/types.ts";
import { DEFAULT_UTILITY_ID } from "../utilities.ts";
import type { TimeRange } from "./types.ts";

export const advisoryKey = (
  advisory: Pick<Advisory, "kind" | "id" | "utilityId">,
) =>
  `${advisory.utilityId ?? DEFAULT_UTILITY_ID}:${advisory.kind}:${advisory.id}`;

export const isOpen = (advisory: Advisory) => advisory.state === "ongoing";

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
