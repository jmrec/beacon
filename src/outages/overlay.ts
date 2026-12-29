import type { AreaOverlayOutage } from "../components/area-overlay.ts";
import { SystemClock } from "./adms/clock.ts";
import type { Clock } from "./adms/types.ts";
import { isDowntimeAt } from "./advisory/downtime.ts";
import { linkTwins } from "./advisory/link.ts";
import type { Advisory } from "./advisory/types.ts";
import { ReferenceCache } from "./areas/reach.ts";
import { isFullGeoBundleLoaded, loadUtilityGeoSlice } from "./geo-bundle.ts";
import { periodSpan } from "./periods.ts";
import { placeAdvisories } from "./placement.ts";
import type { OutageStore } from "./store/types.ts";
import type { OutagePeriod } from "./types.ts";
import { DEFAULT_UTILITY_ID } from "./utilities.ts";

export interface OverlayServiceOptions {
  store: OutageStore;
  clock?: Clock;
}

export class OverlayService {
  private readonly store: OutageStore;
  private readonly clock: Clock;
  private readonly reference = new ReferenceCache();

  constructor(options: OverlayServiceOptions) {
    this.store = options.store;
    this.clock = options.clock ?? new SystemClock();
  }

  async getOverlay(
    period: OutagePeriod,
    utilityId?: string,
  ): Promise<AreaOverlayOutage[]> {
    const now = this.clock.now();
    const [advisories, pairSet] = await Promise.all([
      this.store.listAdvisories(periodSpan(period, now), utilityId),
      this.store.loadPairs(),
    ]);
    if (!isFullGeoBundleLoaded()) {
      await loadUtilityGeoSlice(utilityId ?? DEFAULT_UTILITY_ID);
    }
    const reference = this.reference.get(pairSet, utilityId);

    const active = linkTwins(advisories, now).flatMap((advisory) => {
      const ongoing = isDowntimeAt(advisory, now);
      const resolvedRecently =
        !ongoing &&
        advisory.kind === "unscheduled" &&
        wasDowntime(advisory, now);
      const scheduled =
        !ongoing && !resolvedRecently && isUpcomingScheduled(advisory, now);
      if (!ongoing && !resolvedRecently && !scheduled) return [];
      return [
        {
          advisory,
          flags: {
            ongoing,
            resolvedRecently,
            ...(scheduled ? { scheduled: true } : {}),
          },
        },
      ];
    });

    return placeAdvisories(
      this.store,
      reference,
      reference.mappedFeeders.size === 0 ? [] : (pairSet?.pairs ?? []),
      active,
    );
  }
}

function isUpcomingScheduled(advisory: Advisory, now: Date): boolean {
  if (advisory.kind !== "scheduled") return false;
  if (advisory.state === "cancelled" || advisory.state === "withdrawn") {
    return false;
  }
  if (!advisory.timesConsistent || !advisory.startsAt) return false;
  return advisory.startsAt > now;
}

function wasDowntime(advisory: Advisory, now: Date): boolean {
  if (advisory.state === "cancelled" || advisory.state === "withdrawn") {
    return false;
  }
  if (!advisory.timesConsistent) return false;
  const { startsAt, endsAt } = advisory;
  return !!startsAt && !!endsAt && startsAt <= now && endsAt <= now;
}
