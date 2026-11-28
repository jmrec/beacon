import { SystemClock } from "./adms/clock.ts";
import type { Clock, FeederBarangayPair } from "./adms/types.ts";
import type { Advisory } from "./advisory/types.ts";
import {
  clip,
  type Interval,
  merge,
  overlapMs,
  subtract,
  totalMs,
} from "./intervals.ts";
import type { OutageStore } from "./store/types.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export type UptimeWindow = "24h" | "7d" | "30d" | "90d";

const WINDOWS: Record<UptimeWindow, { bucketMs: number; buckets: number }> = {
  "24h": { bucketMs: HOUR, buckets: 24 },
  "7d": { bucketMs: 6 * HOUR, buckets: 28 },
  "30d": { bucketMs: DAY, buckets: 30 },
  "90d": { bucketMs: DAY, buckets: 90 },
};

export const UPTIME_WINDOWS = Object.keys(WINDOWS) as UptimeWindow[];

export type BarState = "powered" | "outage" | "no_data";

export interface UptimeBar {
  start: Date;
  end: Date;
  state: BarState;
  downtimeMs: number;
}

export interface FeederUptime {
  feeder: string;
  bars: UptimeBar[];
  uptimePct: number | null;
  downtimeMs: number;
  outages: number;
}

export interface UnmappedAdvisory {
  kind: Advisory["kind"];
  id: number;
  feederRaw: string;
  area: string;
  startsAt: Date | null;
  endsAt: Date | null;
}

export interface PlannedAdvisory {
  id: number;
  feeder: string | null;
  feederRaw: string;
  area: string;
  reason: string;
  consumers: number | null;
  startsAt: Date;
  endsAt: Date | null;
}

export interface UptimeReport {
  window: UptimeWindow;
  from: Date;
  to: Date;
  bucketMs: number;
  coverageStart: Date | null;
  feeders: FeederUptime[];
  pairs: FeederBarangayPair[];
  unmapped: UnmappedAdvisory[];
  planned: PlannedAdvisory[];
}

export interface UptimeServiceOptions {
  store: OutageStore;
  clock?: Clock;
  gapSpanMs?: number;
  plannedHorizonMs?: number;
}

export function downtimeInterval(
  advisory: Advisory,
  now: Date,
): Interval | null {
  if (advisory.state === "cancelled" || advisory.state === "withdrawn") {
    return null;
  }
  if (!advisory.timesConsistent) return null;
  const { startsAt, endsAt } = advisory;
  if (!startsAt) return null;
  const start = startsAt.getTime();
  if (advisory.kind === "scheduled") {
    if (!endsAt) return null;
    const end = Math.min(endsAt.getTime(), now.getTime());
    return end > start ? { start, end } : null;
  }
  const end = Math.min(endsAt?.getTime() ?? now.getTime(), now.getTime());
  return end > start ? { start, end } : null;
}

export class UptimeService {
  private readonly store: OutageStore;
  private readonly clock: Clock;
  private readonly gapSpanMs: number;
  private readonly plannedHorizonMs: number;

  constructor(options: UptimeServiceOptions) {
    this.store = options.store;
    this.clock = options.clock ?? new SystemClock();
    this.gapSpanMs = options.gapSpanMs ?? 5 * MINUTE;
    this.plannedHorizonMs = options.plannedHorizonMs ?? 14 * DAY;
  }

  async getUptime(window: UptimeWindow): Promise<UptimeReport> {
    const now = this.clock.now();
    const { bucketMs, buckets } = WINDOWS[window];
    const to = now.getTime();
    const from = to - bucketMs * buckets;
    const range = { from: new Date(from), to: now };

    const [advisories, gaps, coverageStart, pairSet] = await Promise.all([
      this.store.listAdvisories(range),
      this.store.listGaps(range),
      this.store.loadCoverageStart(),
      this.store.loadPairs(),
    ]);
    const pairs = pairSet?.pairs ?? [];

    const unknown: Interval[] = [];
    const coveredFrom = coverageStart ? coverageStart.getTime() : to;
    if (coveredFrom > from) unknown.push({ start: from, end: coveredFrom });
    for (const gap of gaps) {
      const end = gap.at.getTime();
      unknown.push({ start: end - this.gapSpanMs, end });
    }
    const unknownWindow = merge(clip(unknown, from, to));

    const byFeeder = new Map<string, Advisory[]>();
    const unmapped: UnmappedAdvisory[] = [];
    for (const advisory of advisories) {
      if (!downtimeInterval(advisory, now)) continue;
      if (!advisory.feeder) {
        unmapped.push({
          kind: advisory.kind,
          id: advisory.id,
          feederRaw: advisory.feederRaw,
          area: advisory.area,
          startsAt: advisory.startsAt,
          endsAt: advisory.endsAt,
        });
        continue;
      }
      byFeeder.set(advisory.feeder, [
        ...(byFeeder.get(advisory.feeder) ?? []),
        advisory,
      ]);
    }

    const feederIds = new Set([
      ...pairs.map((p) => p.feeder),
      ...byFeeder.keys(),
    ]);
    const feeders = [...feederIds].sort().map((feeder) =>
      this.feederUptime(feeder, byFeeder.get(feeder) ?? [], unknownWindow, {
        from,
        to,
        bucketMs,
        buckets,
        now,
      }),
    );

    const horizon = to + this.plannedHorizonMs;
    const planned = (
      await this.store.listAdvisories({
        from: now,
        to: new Date(horizon),
      })
    )
      .filter(
        (a): a is Advisory & { startsAt: Date } =>
          a.kind === "scheduled" &&
          a.state === "scheduled" &&
          a.startsAt !== null &&
          a.startsAt.getTime() > to,
      )
      .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
      .map((a) => ({
        id: a.id,
        feeder: a.feeder,
        feederRaw: a.feederRaw,
        area: a.area,
        reason: a.reason,
        consumers: a.consumers,
        startsAt: a.startsAt,
        endsAt: a.endsAt,
      }));

    return {
      window,
      from: range.from,
      to: now,
      bucketMs,
      coverageStart,
      feeders,
      pairs,
      unmapped,
      planned,
    };
  }

  private feederUptime(
    feeder: string,
    advisories: readonly Advisory[],
    unknownWindow: readonly Interval[],
    frame: {
      from: number;
      to: number;
      bucketMs: number;
      buckets: number;
      now: Date;
    },
  ): FeederUptime {
    const { from, to, bucketMs, buckets, now } = frame;
    const down = merge(
      clip(
        advisories.flatMap((a) => {
          const interval = downtimeInterval(a, now);
          return interval ? [interval] : [];
        }),
        from,
        to,
      ),
    );
    const noData = subtract(unknownWindow, down);

    const bars: UptimeBar[] = [];
    for (let i = 0; i < buckets; i++) {
      const start = from + i * bucketMs;
      const end = start + bucketMs;
      const downtimeMs = overlapMs(down, start, end);
      const noDataMs = overlapMs(noData, start, end);
      const state: BarState =
        downtimeMs > 0
          ? "outage"
          : noDataMs >= bucketMs / 2
            ? "no_data"
            : "powered";
      bars.push({
        start: new Date(start),
        end: new Date(end),
        state,
        downtimeMs,
      });
    }

    const downtimeMs = totalMs(down);
    const observedMs = to - from - totalMs(noData);
    return {
      feeder,
      bars,
      uptimePct: observedMs > 0 ? (1 - downtimeMs / observedMs) * 100 : null,
      downtimeMs,
      outages: down.length,
    };
  }
}
