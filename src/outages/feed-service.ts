import { SystemClock } from "./adms/clock.ts";
import type { Clock } from "./adms/types.ts";
import { advisoryPhase, knownEnd } from "./advisory/downtime.ts";
import { linkTwins } from "./advisory/link.ts";
import type { Advisory } from "./advisory/types.ts";
import { type OutageQuery, querySpan } from "./outage-range.ts";
import { toIso } from "./outage-time.ts";
import type { OutageStore } from "./store/types.ts";
import type { Outage, OutageFeed, OutageStatus } from "./types.ts";
import { ALL_UTILITIES_ID } from "./utilities.ts";

function statusOf(advisory: Advisory, now: Date): OutageStatus | null {
  if (advisory.state === "withdrawn") return null;
  if (advisory.state === "unconfirmed") {
    return { kind: advisory.kind, state: "unconfirmed" };
  }
  if (advisory.kind === "unscheduled") {
    return {
      kind: "unscheduled",
      state: advisory.state === "ongoing" ? "ongoing" : "restored",
    };
  }
  const phase = advisoryPhase(advisory, now);
  const state =
    phase === "cancelled"
      ? "cancelled"
      : phase === "downtime"
        ? "ongoing"
        : phase === "completed"
          ? "completed"
          : "scheduled";
  return { kind: "scheduled", state };
}

export function toOutage(advisory: Advisory, now: Date): Outage | null {
  const status = statusOf(advisory, now);
  if (!status) return null;
  const endsAt = knownEnd(advisory);
  return {
    id: advisory.id,
    kind: advisory.kind,
    feeder: advisory.feederRaw,
    area: advisory.area,
    status,
    consumers: advisory.consumers,
    purpose: advisory.reason,
    ...(advisory.utilityId ? { utilityId: advisory.utilityId } : {}),
    startsAt: advisory.startsAt && toIso(advisory.startsAt),
    endsAt: endsAt && toIso(endsAt),
    ...(advisory.restoredAheadAt
      ? { restoredAheadAt: toIso(advisory.restoredAheadAt) }
      : {}),
  };
}

export interface OutageFeedServiceOptions {
  store: OutageStore;
  clock?: Clock;
}

export class OutageFeedService {
  private readonly store: OutageStore;
  private readonly clock: Clock;

  constructor(options: OutageFeedServiceOptions) {
    this.store = options.store;
    this.clock = options.clock ?? new SystemClock();
  }

  async getFeed(query: OutageQuery, utilityId?: string): Promise<OutageFeed> {
    const now = this.clock.now();
    const advisories = await this.store.listAdvisories(
      querySpan(query, now),
      utilityId === ALL_UTILITIES_ID ? undefined : utilityId,
    );
    const outages = linkTwins(advisories, now)
      .sort(
        (a, b) =>
          (b.startsAt?.getTime() ?? 0) - (a.startsAt?.getTime() ?? 0) ||
          b.id - a.id,
      )
      .flatMap((advisory) => {
        const outage = toOutage(advisory, now);
        return outage ? [outage] : [];
      });
    return {
      unscheduled: outages.filter((o) => o.kind === "unscheduled"),
      scheduled: outages.filter((o) => o.kind === "scheduled"),
    };
  }
}
