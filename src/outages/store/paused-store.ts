import { SystemClock } from "../adms/clock.ts";
import type { Clock } from "../adms/types.ts";
import type { Advisory } from "../advisory/types.ts";
import { DEFAULT_UTILITY_ID, updatesPausedSince } from "../utilities.ts";
import type { OutageStore, TimeRange } from "./types.ts";

/**
 * How an advisory reads once its utility's updates stopped: one that was still
 * open, or planned to run past that point, can't be called ongoing or finished.
 * Null when it no longer belongs in the range.
 */
export function settlePaused(
  advisory: Advisory,
  pausedAt: Date,
  range: TimeRange,
  now: Date,
): Advisory | null {
  const { startsAt, endsAt } = advisory;
  if (advisory.kind === "unscheduled") {
    if (advisory.state !== "ongoing") return advisory;
    const cutoff = startsAt && startsAt > pausedAt ? startsAt : pausedAt;
    if (cutoff < range.from) return null;
    return { ...advisory, state: "unconfirmed", endsAt: cutoff };
  }
  if (advisory.state === "cancelled" || advisory.state === "withdrawn") {
    return advisory;
  }
  const started = startsAt !== null && startsAt <= now;
  const ranPastPause = endsAt === null || endsAt > pausedAt;
  return started && ranPastPause
    ? { ...advisory, state: "unconfirmed" }
    : advisory;
}

/** Wraps a store for reading; the poller must keep using the plain one. */
export function withPausedSources(
  store: OutageStore,
  options: {
    clock?: Clock;
    pausedSince?: (utilityId: string) => Date | null;
  } = {},
): OutageStore {
  const clock = options.clock ?? new SystemClock();
  const pausedSince = options.pausedSince ?? updatesPausedSince;
  const listAdvisories: OutageStore["listAdvisories"] = async (
    range,
    utilityId,
  ) => {
    const now = clock.now();
    return (await store.listAdvisories(range, utilityId)).flatMap(
      (advisory) => {
        const pausedAt = pausedSince(advisory.utilityId ?? DEFAULT_UTILITY_ID);
        const settled = pausedAt
          ? settlePaused(advisory, pausedAt, range, now)
          : advisory;
        return settled ? [settled] : [];
      },
    );
  };
  return new Proxy(store, {
    get(target, property) {
      if (property === "listAdvisories") return listAdvisories;
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
