import { SystemClock } from "./adms/clock.ts";
import type { Clock } from "./adms/types.ts";
import { advisoryPhase } from "./advisory/downtime.ts";
import { linkTwins } from "./advisory/link.ts";
import type { Advisory } from "./advisory/types.ts";
import { periodSpan } from "./periods.ts";
import type { OutageStore } from "./store/types.ts";
import type {
  Outage,
  OutageFeed,
  OutagePeriod,
  OutageStatus,
} from "./types.ts";

const dateTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Manila",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const timeOnly = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Manila",
  hour: "numeric",
  minute: "2-digit",
});
const dayOnly = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Manila",
  month: "short",
  day: "numeric",
});

const sameDay = (a: Date, b: Date) => dayOnly.format(a) === dayOnly.format(b);

function scheduleText(advisory: Advisory): string {
  const { startsAt, endsAt } = advisory;
  if (!startsAt) return "";
  if (advisory.kind === "scheduled") {
    if (!endsAt) return `${dateTime.format(startsAt)}`;
    const end = sameDay(startsAt, endsAt)
      ? timeOnly.format(endsAt)
      : dateTime.format(endsAt);
    return `${dayOnly.format(startsAt)} · ${timeOnly.format(startsAt)}–${end}`;
  }
  if (!endsAt) return `Off ${dateTime.format(startsAt)} · ongoing`;
  const restored = sameDay(startsAt, endsAt)
    ? timeOnly.format(endsAt)
    : dateTime.format(endsAt);
  return `Off ${dateTime.format(startsAt)} · restored ${restored}`;
}

function statusOf(advisory: Advisory, now: Date): OutageStatus | null {
  if (advisory.state === "withdrawn") return null;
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
  return {
    id: advisory.id,
    kind: advisory.kind,
    feeder: advisory.feederRaw,
    area: advisory.area,
    status,
    consumers: advisory.consumers,
    purpose: advisory.reason,
    schedule: scheduleText(advisory),
    ...(advisory.restoredAheadAt
      ? {
          flag: `Feed marks this restored at ${dateTime.format(advisory.restoredAheadAt)}, which is still ahead; shown as ongoing.`,
        }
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

  async getFeed(period: OutagePeriod): Promise<OutageFeed> {
    const now = this.clock.now();
    const advisories = await this.store.listAdvisories(periodSpan(period, now));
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
