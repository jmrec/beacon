import { z } from "zod";
import {
  type BenecoScheduledItem,
  type BenecoUnscheduledItem,
  scheduledItemSchema,
  unscheduledItemSchema,
} from "../../providers/beneco/schema.ts";
import { SystemClock } from "../adms/clock.ts";
import { normalizeFeederId } from "../adms/feeder.ts";
import { createJsonFetcher } from "../adms/http.ts";
import type { Clock } from "../adms/types.ts";
import type { OutagePeriod } from "../types.ts";
import { parseDateTime, parseScheduleWindow } from "./time.ts";
import type { Advisory, AdvisorySource } from "./types.ts";

export interface AdvisoryClientOptions {
  unscheduledUrl: string;
  scheduledUrl: string;
  clock?: Clock;
  fetch?: typeof fetch;
}

const feedSchema = z.union([
  z.array(z.unknown()),
  z.record(z.string(), z.unknown()),
]);

export class AdvisoryClient implements AdvisorySource {
  private readonly unscheduledUrl: string;
  private readonly scheduledUrl: string;
  private readonly clock: Clock;
  private readonly fetcher: ReturnType<typeof createJsonFetcher>;

  constructor(options: AdvisoryClientOptions) {
    this.unscheduledUrl = options.unscheduledUrl;
    this.scheduledUrl = options.scheduledUrl;
    this.clock = options.clock ?? new SystemClock();
    this.fetcher = createJsonFetcher(options.fetch);
  }

  async fetchAdvisories(
    period: OutagePeriod,
    signal?: AbortSignal,
  ): Promise<Advisory[]> {
    const [unscheduled, scheduled] = await Promise.all([
      this.fetchRows(this.unscheduledUrl, period, signal),
      this.fetchRows(this.scheduledUrl, period, signal),
    ]);
    const now = this.clock.now();
    return [
      ...unscheduled.map((row) =>
        fromUnscheduled(unscheduledItemSchema.parse(row), now),
      ),
      ...scheduled.map((row) => fromScheduled(scheduledItemSchema.parse(row))),
    ];
  }

  private async fetchRows(
    url: string,
    period: OutagePeriod,
    signal?: AbortSignal,
  ): Promise<unknown[]> {
    const body = await this.fetcher(url, {
      params: { period, _t: this.clock.now().getTime() },
      schema: feedSchema,
      signal,
    });
    return Array.isArray(body) ? body : [];
  }
}

const isConsistent = (startsAt: Date | null, endsAt: Date | null) =>
  !startsAt || !endsAt || endsAt >= startsAt;

export function fromUnscheduled(
  item: BenecoUnscheduledItem,
  now: Date,
): Advisory {
  const startsAt = parseDateTime(item.timeoff);
  const restoredAt = parseDateTime(item.timerestored);
  const restoredAhead =
    !/ongoing/i.test(item.status) && !!restoredAt && restoredAt > now;
  const ongoing = /ongoing/i.test(item.status) || restoredAhead;
  const endsAt = ongoing ? null : restoredAt;
  return {
    id: item.id,
    kind: "unscheduled",
    state: ongoing ? "ongoing" : "restored",
    feederRaw: item.feeder,
    feeder: normalizeFeederId(item.feeder),
    area: item.area,
    reason: item.cause,
    consumers: null,
    startsAt,
    endsAt,
    timesConsistent: isConsistent(startsAt, endsAt),
    ...(restoredAhead && restoredAt ? { restoredAheadAt: restoredAt } : {}),
  };
}

export function fromScheduled(item: BenecoScheduledItem): Advisory {
  const { startsAt, endsAt } = parseScheduleWindow(
    item.date,
    item.timeoff,
    item.timerestored,
  );
  return {
    id: item.id,
    kind: "scheduled",
    state: item.cancelled === 1 ? "cancelled" : "scheduled",
    feederRaw: item.feeder,
    feeder: normalizeFeederId(item.feeder),
    area: item.areas,
    reason: item.purpose,
    consumers: item.noofcons,
    startsAt,
    endsAt,
    timesConsistent: isConsistent(startsAt, endsAt),
  };
}
