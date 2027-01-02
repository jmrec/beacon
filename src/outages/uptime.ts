import { pcodeAtLevel } from "../lib/psgc.ts";
import type { BarangayScope } from "../resolver/area-types.ts";
import { SystemClock } from "./adms/clock.ts";
import type { Clock, FeederBarangayPair } from "./adms/types.ts";
import { knownEnd } from "./advisory/downtime.ts";
import { linkTwins } from "./advisory/link.ts";
import type { Advisory } from "./advisory/types.ts";
import { ReferenceCache, reachOf, type ServedBarangay } from "./areas/reach.ts";
import {
  ensureGeoBundleLoaded,
  isFullGeoBundleLoaded,
  loadUtilityGeoSlice,
} from "./geo-bundle.ts";
import {
  clip,
  type Interval,
  merge,
  overlapMs,
  subtract,
  totalMs,
} from "./intervals.ts";
import { isFreshPlacement, placementReach } from "./placement.ts";
import { placementKey } from "./store/codec.ts";
import type { Gap, OutageStore } from "./store/types.ts";
import {
  ALL_UTILITIES_ID,
  DEFAULT_UTILITY_ID,
  getUtility,
  listActiveUtilities,
  type OutageRecord,
  outageRecordOf,
} from "./utilities.ts";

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

export type BarState = "powered" | "outage" | "possible" | "no_data";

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
  utilityId?: string;
  feeder: string | null;
  feederRaw: string;
  area: string;
  reason: string;
  consumers: number | null;
  startsAt: Date;
  endsAt: Date | null;
}

export type UptimeBarangay = ServedBarangay;

export interface UptimeReport {
  window: UptimeWindow;
  from: Date;
  to: Date;
  bucketMs: number;
  coverageStart: Date | null;
  outageRecord: OutageRecord;
  feeders: FeederUptime[];
  pairs: FeederBarangayPair[];
  unmapped: UnmappedAdvisory[];
  planned: PlannedAdvisory[];
}

/** How a notice relates to one barangay: it names the barangay, or its text could not be read. */
export type NoticeReach =
  | { kind: "named"; scope: BarangayScope }
  | { kind: "unclear" };

export interface BarangayNotice {
  kind: Advisory["kind"];
  id: number;
  utilityId?: string;
  feeder: string | null;
  feederRaw: string;
  area: string;
  reason: string;
  startsAt: Date | null;
  endsAt: Date | null;
  reach: NoticeReach;
  /** Updates stopped before its end was known. */
  unconfirmed?: true;
}

export interface BarangayPlanned extends PlannedAdvisory {
  reach: NoticeReach;
}

export interface BarangayUptime {
  window: UptimeWindow;
  from: Date;
  to: Date;
  bucketMs: number;
  coverageStart: Date | null;
  /** "partial" when the source misses outages: `uptimePct` is then null and no bar says "powered". */
  outageRecord: OutageRecord;
  barangay: UptimeBarangay;
  bars: UptimeBar[];
  /** Share of observed time with power. Observed time leaves out no-data time and time covered only by unclear notices. */
  uptimePct: number | null;
  downtimeMs: number;
  outages: number;
  possibleOutages: number;
  notices: BarangayNotice[];
  planned: BarangayPlanned[];
}

export interface UptimeServiceOptions {
  store: OutageStore;
  clock?: Clock;
  gapSpanMs?: number;
  plannedHorizonMs?: number;
}

interface Frame {
  from: number;
  to: number;
  bucketMs: number;
  buckets: number;
  now: Date;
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

function downtimeOf(advisories: readonly Advisory[], frame: Frame): Interval[] {
  return merge(
    clip(
      advisories.flatMap((a) => {
        const interval = downtimeInterval(a, frame.now);
        return interval ? [interval] : [];
      }),
      frame.from,
      frame.to,
    ),
  );
}

function barsOf(
  frame: Frame,
  down: readonly Interval[],
  possible: readonly Interval[],
  noData: readonly Interval[],
): UptimeBar[] {
  const { from, bucketMs, buckets } = frame;
  const bars: UptimeBar[] = [];
  for (let i = 0; i < buckets; i++) {
    const start = from + i * bucketMs;
    const end = start + bucketMs;
    const downtimeMs = overlapMs(down, start, end);
    const state: BarState =
      downtimeMs > 0
        ? "outage"
        : overlapMs(possible, start, end) > 0
          ? "possible"
          : overlapMs(noData, start, end) >= bucketMs / 2
            ? "no_data"
            : "powered";
    bars.push({
      start: new Date(start),
      end: new Date(end),
      state,
      downtimeMs,
    });
  }
  return bars;
}

/** Without a complete record, a bar with no outage is unknown, not powered. */
function withoutPowered(bars: UptimeBar[]): UptimeBar[] {
  return bars.map((bar) =>
    bar.state === "powered" ? { ...bar, state: "no_data" } : bar,
  );
}

/** The active utilities whose service area includes this barangay's city. */
function utilitiesServing(pcode: string): string[] {
  const city = pcodeAtLevel(pcode, "city");
  if (!city) return [];
  return listActiveUtilities()
    .filter((utility) => utility.municipalities.includes(city))
    .map((utility) => utility.id);
}

export class UptimeService {
  private readonly store: OutageStore;
  private readonly clock: Clock;
  private readonly gapSpanMs: number;
  private readonly plannedHorizonMs: number;
  private readonly reference = new ReferenceCache();

  constructor(options: UptimeServiceOptions) {
    this.store = options.store;
    this.clock = options.clock ?? new SystemClock();
    this.gapSpanMs = options.gapSpanMs ?? 5 * MINUTE;
    this.plannedHorizonMs = options.plannedHorizonMs ?? 14 * DAY;
  }

  async listBarangays(utilityId?: string): Promise<UptimeBarangay[]> {
    const pairSet = await this.store.loadPairs();
    if (utilityId === ALL_UTILITIES_ID) {
      if (!isFullGeoBundleLoaded()) await ensureGeoBundleLoaded();
      return this.reference.getAll(pairSet).barangays;
    }
    if (!isFullGeoBundleLoaded()) {
      await loadUtilityGeoSlice(utilityId ?? DEFAULT_UTILITY_ID);
    }
    return this.reference.get(pairSet, utilityId).barangays;
  }

  async getUptime(
    window: UptimeWindow,
    utilityId?: string,
  ): Promise<UptimeReport> {
    const frame = this.frameOf(window);
    const range = { from: new Date(frame.from), to: frame.now };
    const all = utilityId === ALL_UTILITIES_ID;
    const storeScope = all ? undefined : utilityId;
    if (all && !isFullGeoBundleLoaded()) await ensureGeoBundleLoaded();

    const [advisories, gaps, coverageStart, pairSet] = await Promise.all([
      this.store.listAdvisories(range, storeScope),
      this.store.listGaps(range, storeScope),
      all
        ? this.store.loadCoverageStartAll()
        : this.store.loadCoverageStart(utilityId),
      this.store.loadPairs(),
    ]);
    const nonFeeder =
      all ||
      getUtility(utilityId ?? DEFAULT_UTILITY_ID)?.capabilities.feeders ===
        false;
    const pairs = nonFeeder ? [] : (pairSet?.pairs ?? []);
    const unknown = this.unknownOf(frame, gaps, coverageStart);

    const byFeeder = new Map<string, Advisory[]>();
    const unmapped: UnmappedAdvisory[] = [];
    for (const advisory of advisories) {
      if (!downtimeInterval(advisory, frame.now)) continue;
      if (!advisory.feeder) {
        unmapped.push({
          kind: advisory.kind,
          id: advisory.id,
          feederRaw: advisory.feederRaw,
          area: advisory.area,
          startsAt: advisory.startsAt,
          endsAt: knownEnd(advisory),
        });
        continue;
      }
      byFeeder.set(advisory.feeder, [
        ...(byFeeder.get(advisory.feeder) ?? []),
        advisory,
      ]);
    }

    const feederIds = new Set(
      nonFeeder ? [] : [...pairs.map((p) => p.feeder), ...byFeeder.keys()],
    );
    const feeders = [...feederIds].sort().map((feeder) => {
      const down = downtimeOf(byFeeder.get(feeder) ?? [], frame);
      const noData = subtract(unknown, down);
      const downtimeMs = totalMs(down);
      const observedMs = frame.to - frame.from - totalMs(noData);
      return {
        feeder,
        bars: barsOf(frame, down, [], noData),
        uptimePct: observedMs > 0 ? (1 - downtimeMs / observedMs) * 100 : null,
        downtimeMs,
        outages: down.length,
      };
    });

    return {
      window,
      from: range.from,
      to: frame.now,
      bucketMs: frame.bucketMs,
      coverageStart,
      outageRecord: outageRecordOf(utilityId ?? DEFAULT_UTILITY_ID),
      feeders,
      pairs,
      unmapped,
      planned: (await this.upcomingScheduled(frame, utilityId)).map(toPlanned),
    };
  }

  async getBarangayUptime(
    window: UptimeWindow,
    pcode: string,
    utilityId: string = DEFAULT_UTILITY_ID,
  ): Promise<BarangayUptime | null> {
    const serving =
      utilityId === ALL_UTILITIES_ID ? utilitiesServing(pcode) : [utilityId];
    if (utilityId === ALL_UTILITIES_ID) {
      const complete = serving.find((id) => outageRecordOf(id) === "complete");
      const own = complete
        ? await this.getBarangayUptime(window, pcode, complete)
        : null;
      // Null when the utility's feeder mapping leaves this barangay out.
      if (own) return own;
    }
    const outageRecord = outageRecordOf(utilityId);
    const frame = this.frameOf(window);
    const range = { from: new Date(frame.from), to: frame.now };
    const all = utilityId === ALL_UTILITIES_ID;
    const storeScope = all ? undefined : utilityId;
    if (all && !isFullGeoBundleLoaded()) await ensureGeoBundleLoaded();

    const [advisories, gaps, coverageStart, pairSet, upcoming] =
      await Promise.all([
        this.store.listAdvisories(range, storeScope),
        this.store.listGaps(range, storeScope),
        all
          ? this.store.loadCoverageStartAll()
          : this.store.loadCoverageStart(utilityId),
        this.store.loadPairs(),
        this.upcomingScheduled(frame, utilityId),
      ]);
    if (!all && !isFullGeoBundleLoaded()) {
      await loadUtilityGeoSlice(utilityId);
    }
    const reference = all
      ? this.reference.getAll(pairSet)
      : this.reference.get(pairSet, utilityId);
    const barangay = reference.barangays.find((b) => b.pcode === pcode);
    if (!barangay) return null;

    const active = linkTwins(advisories, frame.now).filter((advisory) =>
      downtimeInterval(advisory, frame.now),
    );
    const placements = await this.store.loadPlacements(
      [...active, ...upcoming].map((advisory) => ({
        utilityId: advisory.utilityId ?? DEFAULT_UTILITY_ID,
        kind: advisory.kind,
        id: advisory.id,
      })),
    );
    const reachFor = (advisory: Advisory): NoticeReach | null => {
      // Another utility's unclear notice can't have reached this barangay.
      if (!serving.includes(advisory.utilityId ?? DEFAULT_UTILITY_ID)) {
        return null;
      }
      const key = placementKey(
        advisory.utilityId ?? DEFAULT_UTILITY_ID,
        advisory.kind,
        advisory.id,
      );
      const saved = placements.get(key);
      const fresh = isFreshPlacement(saved, advisory) ? saved : undefined;
      const reach = fresh
        ? placementReach(reference, fresh, advisory, barangay)
        : reachOf(reference, advisory, barangay);
      return reach.kind === "elsewhere" ? null : reach;
    };

    const notices: BarangayNotice[] = [];
    const named: Advisory[] = [];
    const unclear: Advisory[] = [];
    for (const advisory of active) {
      const reach = reachFor(advisory);
      if (!reach) continue;
      (reach.kind === "named" ? named : unclear).push(advisory);
      notices.push({
        kind: advisory.kind,
        id: advisory.id,
        ...(advisory.utilityId ? { utilityId: advisory.utilityId } : {}),
        feeder: advisory.feeder,
        feederRaw: advisory.feederRaw,
        area: advisory.area,
        reason: advisory.reason,
        startsAt: advisory.startsAt,
        endsAt: knownEnd(advisory),
        reach,
        ...(advisory.state === "unconfirmed" ? { unconfirmed: true } : {}),
      });
    }
    notices.sort(
      (a, b) => (b.startsAt?.getTime() ?? 0) - (a.startsAt?.getTime() ?? 0),
    );

    const down = downtimeOf(named, frame);
    const possible = subtract(downtimeOf(unclear, frame), down);
    const noData = subtract(this.unknownOf(frame, gaps, coverageStart), down);
    const downtimeMs = totalMs(down);
    const observedMs =
      frame.to - frame.from - totalMs(merge([...noData, ...possible]));

    const bars = barsOf(frame, down, possible, noData);
    const complete = outageRecord === "complete";

    const planned = upcoming.flatMap((advisory) => {
      const reach = reachFor(advisory);
      return reach ? [{ ...toPlanned(advisory), reach }] : [];
    });

    return {
      window,
      from: range.from,
      to: frame.now,
      bucketMs: frame.bucketMs,
      coverageStart,
      outageRecord,
      barangay,
      bars: complete ? bars : withoutPowered(bars),
      uptimePct:
        complete && observedMs > 0 ? (1 - downtimeMs / observedMs) * 100 : null,
      downtimeMs,
      outages: down.length,
      possibleOutages: possible.length,
      notices,
      planned,
    };
  }

  private frameOf(window: UptimeWindow): Frame {
    const now = this.clock.now();
    const { bucketMs, buckets } = WINDOWS[window];
    const to = now.getTime();
    return { from: to - bucketMs * buckets, to, bucketMs, buckets, now };
  }

  private unknownOf(
    frame: Frame,
    gaps: readonly Gap[],
    coverageStart: Date | null,
  ): Interval[] {
    const unknown: Interval[] = [];
    const coveredFrom = coverageStart ? coverageStart.getTime() : frame.to;
    if (coveredFrom > frame.from) {
      unknown.push({ start: frame.from, end: coveredFrom });
    }
    for (const gap of gaps) {
      const end = gap.at.getTime();
      unknown.push({ start: end - this.gapSpanMs, end });
    }
    return merge(clip(unknown, frame.from, frame.to));
  }

  private async upcomingScheduled(
    frame: Frame,
    utilityId: string = DEFAULT_UTILITY_ID,
  ): Promise<(Advisory & { startsAt: Date })[]> {
    const upcoming = await this.store.listAdvisories(
      {
        from: frame.now,
        to: new Date(frame.to + this.plannedHorizonMs),
      },
      utilityId === ALL_UTILITIES_ID ? undefined : utilityId,
    );
    return upcoming
      .filter(
        (a): a is Advisory & { startsAt: Date } =>
          a.kind === "scheduled" &&
          a.state === "scheduled" &&
          a.startsAt !== null &&
          a.startsAt.getTime() > frame.to,
      )
      .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  }
}

function toPlanned(a: Advisory & { startsAt: Date }): PlannedAdvisory {
  return {
    id: a.id,
    ...(a.utilityId ? { utilityId: a.utilityId } : {}),
    feeder: a.feeder,
    feederRaw: a.feederRaw,
    area: a.area,
    reason: a.reason,
    consumers: a.consumers,
    startsAt: a.startsAt,
    endsAt: a.endsAt,
  };
}
