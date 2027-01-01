import { pcodeAtLevel } from "../lib/psgc.ts";
import { SystemClock } from "./adms/clock.ts";
import type { Clock } from "./adms/types.ts";
import { isDowntimeAt } from "./advisory/downtime.ts";
import { linkTwins } from "./advisory/link.ts";
import type { AnalyticsWindow } from "./analytics-window.ts";
import { ReferenceCache } from "./areas/reach.ts";
import { causeCategory, normalizeCause } from "./causes.ts";
import {
  type AreaCentroids,
  ensureGeoBundleLoaded,
  getAreaBounds,
  isFullGeoBundleLoaded,
  loadAreaCentroids,
  loadUtilityGeoSlice,
} from "./geo-bundle.ts";
import { clip, type Interval, merge, overlapMs, totalMs } from "./intervals.ts";
import { toIso } from "./outage-time.ts";
import { advisoryScopeKey, placeAdvisories } from "./placement.ts";
import type { OutageStore } from "./store/types.ts";
import { downtimeInterval } from "./uptime.ts";
import { ALL_UTILITIES_ID, DEFAULT_UTILITY_ID } from "./utilities.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const PHT_OFFSET = 8 * HOUR;
const TOP_WORDINGS = 5;
const TOP_FEEDERS = 10;

export { ANALYTICS_WINDOWS, type AnalyticsWindow } from "./analytics-window.ts";

const WINDOW_DAYS: Record<AnalyticsWindow, number> = {
  "7d": 7,
  "30d": 30,
  "90d": 90,
};

/**
 * Counting rules, shared by every field below:
 * - The window is the last N Asia/Manila calendar days, today included (so
 *   today is partial), ending at "now".
 * - An outage is counted once, on the day and hour it started, and only when
 *   it started inside the window. Downtime hours are clipped to the window, so
 *   an outage that began before it still adds its in-window hours.
 * - Cancelled and withdrawn notices, and notices with inconsistent or missing
 *   times, have no downtime and are not counted. Unscheduled outages that a
 *   scheduled notice covers are folded into it (linkTwins).
 */
export interface OutageAnalytics {
  window: AnalyticsWindow;
  /** ISO with +08:00; the start of the first Manila day. */
  from: string;
  to: string;
  totals: AnalyticsTotals;
  /** Barangays with at least one placed outage, most downtime first. */
  barangays: AreaStat[];
  /** Municipalities/cities (10-digit PSGC), most downtime first. */
  municipalities: AreaStat[];
  /** One entry per Manila day in the window, oldest first, zeros included. */
  daily: DailyStat[];
  /** 24 entries, index = Manila hour; unscheduled outage starts. */
  hourOfDay: number[];
  /** Unscheduled outages only, most frequent first; the long tail is "Other". */
  byCause: CauseStat[];
  /** Feeders by downtime hours, top few. */
  byFeeder: FeederStat[];
  /** Heatmap input: one per placed unscheduled outage per barangay. */
  points: HeatPoint[];
  heatmapMeta?: {
    method: "hrsl" | "bbox";
    censusVintage?: number;
    hrslVintage?: number;
  };
  coverage: AnalyticsCoverage;
}

export interface AnalyticsTotals {
  outages: number;
  unscheduled: number;
  scheduled: number;
  /** Cancelled scheduled notices that would have started in the window. They carry no downtime. */
  cancelled: number;
  /** Sum over outages of in-window hours; overlapping outages on different feeders both count. */
  downtimeHours: number;
  /** consumers x in-window hours, over outages whose consumer count is known (scheduled ones). */
  customerOutageHours: number;
  /** How many outages `customerOutageHours` is based on. */
  outagesWithConsumers: number;
  /** Median / 90th percentile (nearest rank) duration of unscheduled outages, hours; null when there are none. */
  medianUnscheduledHours: number | null;
  p90UnscheduledHours: number | null;
  /** In downtime right now, any kind (not limited to the window's start). */
  ongoing: number;
  /** Outages that could not be placed on any barangay or municipality. */
  unplaced: number;
}

export interface AreaStat {
  /** Barangay or municipality 10-digit PSGC; matches PMTiles feature ids. */
  pcode: string;
  outages: number;
  unscheduled: number;
  /** Merged intervals, so overlapping notices are not double counted. */
  downtimeHours: number;
  /** Sum of the notices' consumer counts (known ones only); a notice's count is for its whole area and is not split between barangays. */
  consumersAffected: number;
  /** True when no notice covered the whole area ("parts of", or placed from the feeder only). */
  partial: boolean;
}

export interface DailyStat {
  /** Manila date, YYYY-MM-DD. */
  date: string;
  unscheduled: number;
  scheduled: number;
  downtimeHours: number;
}

export interface CauseStat {
  /** A cause category id, or "unsorted" while the AI has not sorted the wording. */
  category: string;
  label: string;
  group: "fault" | "work" | "unsorted";
  outages: number;
  downtimeHours: number;
  /** BENECO's own wordings in this category, most frequent first. */
  wordings: { text: string; outages: number }[];
}

export interface FeederStat {
  feeder: string;
  outages: number;
  /** Merged intervals on that feeder. */
  downtimeHours: number;
}

export interface HeatPoint {
  pcode: string;
  /** HRSL centroid when available, else the centre of the barangay's bounding box. */
  lng: number;
  lat: number;
  /** Duration in hours (to now when still ongoing). */
  weight: number;
}

export interface AnalyticsCoverage {
  /** ISO; when recording began. Null if nothing has been recorded. */
  since: string | null;
  /** True when recording began after the window start: figures understate the window. */
  partial: boolean;
  gapCount: number;
  gapHours: number;
}

export interface AnalyticsServiceOptions {
  store: OutageStore;
  clock?: Clock;
  gapSpanMs?: number;
  centroids?: AreaCentroids | null | (() => Promise<AreaCentroids | null>);
}

const hours = (ms: number) => ms / HOUR;
const manilaDate = (t: number) =>
  new Date(t + PHT_OFFSET).toISOString().slice(0, 10);
const startOfManilaDay = (t: number) =>
  Math.floor((t + PHT_OFFSET) / DAY) * DAY - PHT_OFFSET;

function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}

interface AreaAcc {
  ids: Set<string>;
  unscheduled: number;
  intervals: Interval[];
  consumers: number;
  whole: boolean;
}

export class AnalyticsService {
  private readonly store: OutageStore;
  private readonly clock: Clock;
  private readonly gapSpanMs: number;
  private readonly centroids: AnalyticsServiceOptions["centroids"];
  private readonly reference = new ReferenceCache();

  constructor(options: AnalyticsServiceOptions) {
    this.store = options.store;
    this.clock = options.clock ?? new SystemClock();
    this.gapSpanMs = options.gapSpanMs ?? 5 * MINUTE;
    this.centroids = options.centroids;
  }

  private async loadCentroids(
    source: AnalyticsServiceOptions["centroids"],
  ): Promise<AreaCentroids | null> {
    try {
      const value =
        typeof source === "function" ? await source() : (source ?? null);
      return value;
    } catch {
      return null;
    }
  }

  async getAnalytics(
    window: AnalyticsWindow,
    utilityId?: string,
  ): Promise<OutageAnalytics> {
    const now = this.clock.now();
    const to = now.getTime();
    const days = WINDOW_DAYS[window];
    const from = startOfManilaDay(to) - (days - 1) * DAY;
    const range = { from: new Date(from), to: now };

    const all = utilityId === ALL_UTILITIES_ID;
    const storeScope = all ? undefined : utilityId;
    const scopedUtilityId = utilityId ?? DEFAULT_UTILITY_ID;
    const fullLoaded = isFullGeoBundleLoaded();
    if (all && !fullLoaded) await ensureGeoBundleLoaded();
    const useFull = fullLoaded || all;
    const slice = useFull ? null : await loadUtilityGeoSlice(scopedUtilityId);
    const boxes = useFull ? getAreaBounds() : (slice?.bounds ?? {});
    const centroidSource =
      this.centroids !== undefined
        ? this.centroids
        : useFull
          ? loadAreaCentroids
          : async () => slice?.centroids ?? null;
    const [listed, gaps, coverageStart, pairSet, savedCauses, centroids] =
      await Promise.all([
        this.store.listAdvisories(range, storeScope),
        this.store.listGaps(range, storeScope),
        all
          ? this.store.loadCoverageStartAll()
          : this.store.loadCoverageStart(utilityId),
        this.store.loadPairs(),
        this.store.loadCauses(),
        this.loadCentroids(centroidSource),
      ]);
    const reference = all
      ? this.reference.getAll(pairSet)
      : this.reference.get(pairSet, utilityId);

    const advisories = linkTwins(listed, now);
    const rows = advisories.flatMap((advisory) => {
      const interval = downtimeInterval(advisory, now);
      const clipped = interval ? clip([interval], from, to)[0] : undefined;
      return interval && clipped ? [{ advisory, interval, clipped }] : [];
    });
    const startedIn = (r: (typeof rows)[number]) =>
      r.interval.start >= from && r.interval.start < to;
    const counted = rows.filter(startedIn);
    const countedKeys = new Set(
      counted.map((r) => advisoryScopeKey(r.advisory)),
    );

    const placed = await placeAdvisories(
      this.store,
      reference,
      reference.mappedFeeders.size === 0 ? [] : (pairSet?.pairs ?? []),
      rows.map(({ advisory }) => ({
        advisory,
        flags: { ongoing: false, resolvedRecently: false },
      })),
    );
    const placement = new Map(
      placed.map((p, index) => [advisoryScopeKey(rows[index].advisory), p]),
    );

    // Per area, accumulated once per advisory.
    const barangays = new Map<string, AreaAcc>();
    const cities = new Map<string, AreaAcc>();
    const feeders = new Map<string, { ids: number; intervals: Interval[] }>();
    const causes = new Map<
      string,
      { label: string; shouty: boolean; outages: number; ms: number }
    >();
    const points: HeatPoint[] = [];
    const pointed = new Set<string>();
    let usedCentroids = false;
    let unplaced = 0;

    const touch = (
      map: Map<string, AreaAcc>,
      pcode: string,
      id: string,
      row: (typeof rows)[number],
      whole: boolean,
    ) => {
      const acc = map.get(pcode) ?? {
        ids: new Set<string>(),
        unscheduled: 0,
        intervals: [],
        consumers: 0,
        whole: false,
      };
      if (!acc.ids.has(id)) {
        acc.ids.add(id);
        acc.intervals.push(row.clipped);
        if (startedIn(row) && row.advisory.kind === "unscheduled") {
          acc.unscheduled++;
        }
        acc.consumers += row.advisory.consumers ?? 0;
      }
      acc.whole ||= whole;
      map.set(pcode, acc);
    };

    for (const row of rows) {
      const { advisory } = row;
      const key = advisoryScopeKey(advisory);
      const outcome = placement.get(key);
      let any = false;
      for (const m of outcome?.municipalities ?? []) {
        if (m.scope.kind === "included") {
          for (const b of m.scope.barangays) {
            if (!b.pcode) continue;
            any = true;
            touch(barangays, b.pcode, key, row, b.scope.kind === "whole");
            touch(
              cities,
              pcodeAtLevel(b.pcode, "city") ?? b.pcode,
              key,
              row,
              false,
            );
            const centroid = centroids?.areas[b.pcode];
            const box = boxes[b.pcode];
            if (
              (centroid || box) &&
              advisory.kind === "unscheduled" &&
              startedIn(row) &&
              !pointed.has(`${key}|${b.pcode}`)
            ) {
              pointed.add(`${key}|${b.pcode}`);
              let lng: number;
              let lat: number;
              if (centroid) {
                lng = centroid.lon;
                lat = centroid.lat;
                usedCentroids = true;
              } else {
                lng = (box[0] + box[2]) / 2;
                lat = (box[1] + box[3]) / 2;
              }
              points.push({
                pcode: b.pcode,
                lng,
                lat,
                weight: hours(row.interval.end - row.interval.start),
              });
            }
          }
        } else if (m.pcode) {
          any = true;
          touch(cities, m.pcode, key, row, m.scope.kind === "whole");
        }
      }
      if (!any && startedIn(row)) unplaced++;
    }

    // Feeder downtime includes outages that began before the window.
    for (const row of rows) {
      if (!row.advisory.feeder) continue;
      const acc = feeders.get(row.advisory.feeder) ?? { ids: 0, intervals: [] };
      if (startedIn(row)) acc.ids++;
      acc.intervals.push(row.clipped);
      feeders.set(row.advisory.feeder, acc);
    }

    const unscheduledDurations: number[] = [];
    const hourOfDay = new Array<number>(24).fill(0);
    const daily: DailyStat[] = Array.from({ length: days }, (_, i) => ({
      date: manilaDate(from + i * DAY),
      unscheduled: 0,
      scheduled: 0,
      downtimeHours: 0,
    }));
    const totals: AnalyticsTotals = {
      outages: counted.length,
      unscheduled: 0,
      scheduled: 0,
      cancelled: 0,
      downtimeHours: 0,
      customerOutageHours: 0,
      outagesWithConsumers: 0,
      medianUnscheduledHours: null,
      p90UnscheduledHours: null,
      ongoing: advisories.filter((a) => isDowntimeAt(a, now)).length,
      unplaced,
    };

    for (const row of rows) {
      const { advisory, clipped } = row;
      const ms = clipped.end - clipped.start;
      totals.downtimeHours += hours(ms);
      if (advisory.consumers !== null && startedIn(row)) {
        totals.customerOutageHours += advisory.consumers * hours(ms);
        totals.outagesWithConsumers++;
      }
      for (let i = 0; i < days; i++) {
        const dayStart = from + i * DAY;
        daily[i].downtimeHours += hours(
          overlapMs([clipped], dayStart, dayStart + DAY),
        );
      }
    }

    for (const row of counted) {
      const { advisory, interval } = row;
      const day = Math.floor((interval.start - from) / DAY);
      if (advisory.kind === "scheduled") {
        totals.scheduled++;
        daily[day].scheduled++;
        continue;
      }
      totals.unscheduled++;
      daily[day].unscheduled++;
      hourOfDay[new Date(interval.start + PHT_OFFSET).getUTCHours()] += 1;
      unscheduledDurations.push(hours(interval.end - interval.start));
      const cause = normalizeCause(advisory.reason);
      const acc = causes.get(cause.key) ?? { ...cause, outages: 0, ms: 0 };
      // Prefer a label from mixed-case text, which keeps acronyms.
      if (acc.shouty && !cause.shouty) Object.assign(acc, cause);
      acc.outages++;
      acc.ms += row.clipped.end - row.clipped.start;
      causes.set(cause.key, acc);
    }
    unscheduledDurations.sort((a, b) => a - b);
    const mid = unscheduledDurations.length >> 1;
    totals.medianUnscheduledHours =
      unscheduledDurations.length === 0
        ? null
        : unscheduledDurations.length % 2
          ? unscheduledDurations[mid]
          : (unscheduledDurations[mid - 1] + unscheduledDurations[mid]) / 2;
    totals.p90UnscheduledHours = percentile(unscheduledDurations, 0.9);
    totals.cancelled = listed.filter(
      (a) =>
        a.kind === "scheduled" &&
        a.state === "cancelled" &&
        a.startsAt &&
        a.startsAt.getTime() >= from &&
        a.startsAt.getTime() < to,
    ).length;

    const areaStats = (map: Map<string, AreaAcc>): AreaStat[] =>
      [...map]
        .map(([pcode, acc]) => ({
          pcode,
          outages: [...acc.ids].filter((id) => countedKeys.has(id)).length,
          unscheduled: acc.unscheduled,
          downtimeHours: hours(totalMs(merge(acc.intervals))),
          consumersAffected: acc.consumers,
          partial: !acc.whole,
        }))
        .sort((a, b) => b.downtimeHours - a.downtimeHours);

    const categories = new Map<
      string,
      { ms: number; wordings: { text: string; outages: number }[] }
    >();
    for (const [key, c] of causes) {
      // Blank text is "other" without asking the AI.
      const saved =
        key === "unknown" ? "other" : savedCauses.get(key)?.category;
      const id = saved && causeCategory(saved) ? saved : "unsorted";
      const acc = categories.get(id) ?? { ms: 0, wordings: [] };
      acc.ms += c.ms;
      acc.wordings.push({ text: c.label, outages: c.outages });
      categories.set(id, acc);
    }
    const byCause: CauseStat[] = [...categories]
      .map(([id, acc]): CauseStat => {
        const meta = causeCategory(id);
        const wordings = acc.wordings.sort(
          (a, b) => b.outages - a.outages || a.text.localeCompare(b.text),
        );
        return {
          category: id,
          label: meta?.label ?? "Not yet sorted",
          group: meta?.group ?? "unsorted",
          outages: wordings.reduce((n, w) => n + w.outages, 0),
          downtimeHours: hours(acc.ms),
          wordings: wordings.slice(0, TOP_WORDINGS),
        };
      })
      .sort((a, b) => b.outages - a.outages || a.label.localeCompare(b.label));

    const gapSpans = merge(
      clip(
        gaps.map((g) => ({
          start: g.at.getTime() - this.gapSpanMs,
          end: g.at.getTime(),
        })),
        from,
        to,
      ),
    );

    return {
      window,
      from: toIso(range.from),
      to: toIso(now),
      totals,
      barangays: areaStats(barangays),
      municipalities: areaStats(cities),
      daily,
      hourOfDay,
      byCause,
      byFeeder: [...feeders]
        .map(([feeder, f]) => ({
          feeder,
          outages: f.ids,
          downtimeHours: hours(totalMs(merge(f.intervals))),
        }))
        .sort((a, b) => b.downtimeHours - a.downtimeHours)
        .slice(0, TOP_FEEDERS),
      points,
      heatmapMeta: usedCentroids
        ? {
            method: "hrsl",
            ...(centroids?.censusVintage !== undefined
              ? { censusVintage: centroids.censusVintage }
              : {}),
            ...(centroids?.hrslVintage !== undefined
              ? { hrslVintage: centroids.hrslVintage }
              : {}),
          }
        : { method: "bbox" },
      coverage: {
        since: coverageStart ? toIso(coverageStart) : null,
        partial: !coverageStart || coverageStart.getTime() > from,
        gapCount: gaps.length,
        gapHours: hours(totalMs(gapSpans)),
      },
    };
  }
}
