import { DEFAULT_UTILITY_ID } from "../utilities.ts";
import type { Advisory } from "./types.ts";

export const TWIN_TOLERANCE_MS = 60 * 60 * 1000;

export const normalizeArea = (area: string) =>
  area
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

export function isTwin(
  scheduled: Advisory,
  unscheduled: Advisory,
  now: Date,
): boolean {
  if (scheduled.kind !== "scheduled" || unscheduled.kind !== "unscheduled") {
    return false;
  }
  if (
    (scheduled.utilityId ?? DEFAULT_UTILITY_ID) !==
    (unscheduled.utilityId ?? DEFAULT_UTILITY_ID)
  ) {
    return false;
  }
  if (scheduled.state === "cancelled" || scheduled.state === "withdrawn") {
    return false;
  }
  if (unscheduled.state === "withdrawn") return false;
  if (!scheduled.feeder || scheduled.feeder !== unscheduled.feeder) {
    return false;
  }
  if (normalizeArea(scheduled.area) !== normalizeArea(unscheduled.area)) {
    return false;
  }

  const { startsAt: from, endsAt: to } = scheduled;
  const { startsAt, endsAt } = unscheduled;
  if (!from || !to || !startsAt) return false;
  const windowStart = from.getTime() - TWIN_TOLERANCE_MS;
  const windowEnd = to.getTime() + TWIN_TOLERANCE_MS;
  const end = endsAt ?? now;
  return startsAt.getTime() >= windowStart && end.getTime() <= windowEnd;
}

export function linkTwins(
  advisories: readonly Advisory[],
  now: Date,
): Advisory[] {
  const scheduled = advisories.filter((a) => a.kind === "scheduled");
  const unscheduled = advisories.filter((a) => a.kind === "unscheduled");
  const hidden = new Set<string>();
  const twinsOf = new Map<string, number[]>();
  const keyOf = (advisory: Advisory) =>
    `${advisory.utilityId ?? DEFAULT_UTILITY_ID}:${advisory.id}`;

  for (const plan of scheduled) {
    const twins = unscheduled.filter((u) => isTwin(plan, u, now));
    if (twins.length === 0) continue;
    twinsOf.set(
      keyOf(plan),
      twins.map((u) => u.id),
    );
    for (const twin of twins) hidden.add(keyOf(twin));
  }

  return advisories.flatMap((advisory) => {
    if (advisory.kind === "unscheduled" && hidden.has(keyOf(advisory))) {
      return [];
    }
    const twinIds =
      advisory.kind === "scheduled" ? twinsOf.get(keyOf(advisory)) : undefined;
    return [twinIds ? { ...advisory, twinIds } : advisory];
  });
}
