import type { AreaOverlayOutage } from "../components/area-overlay.ts";
import { SystemClock } from "./adms/clock.ts";
import type { Clock } from "./adms/types.ts";
import { isDowntimeAt } from "./advisory/downtime.ts";
import { linkTwins } from "./advisory/link.ts";
import type { Advisory } from "./advisory/types.ts";
import { ReferenceCache } from "./areas/reach.ts";
import {
  ensureGeoBundleLoaded,
  isFullGeoBundleLoaded,
  loadUtilityGeoSlice,
} from "./geo-bundle.ts";
import { type OutageQuery, querySpan } from "./outage-range.ts";
import { placeAdvisories } from "./placement.ts";
import type { OutageStore } from "./store/types.ts";
import { ALL_UTILITIES_ID, DEFAULT_UTILITY_ID } from "./utilities.ts";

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
    query: OutageQuery,
    utilityId?: string,
  ): Promise<AreaOverlayOutage[]> {
    const now = this.clock.now();
    const all = utilityId === ALL_UTILITIES_ID;
    const [advisories, pairSet] = await Promise.all([
      this.store.listAdvisories(
        querySpan(query, now),
        all ? undefined : utilityId,
      ),
      this.store.loadPairs(),
    ]);
    if (!isFullGeoBundleLoaded()) {
      if (all) await ensureGeoBundleLoaded();
      else await loadUtilityGeoSlice(utilityId ?? DEFAULT_UTILITY_ID);
    }
    const reference = all
      ? this.reference.getAll(pairSet)
      : this.reference.get(pairSet, utilityId);

    // Stores promise no order: newest start first, then kind and id.
    const ordered = linkTwins(advisories, now).sort(
      (a, b) =>
        (b.startsAt?.getTime() ?? 0) - (a.startsAt?.getTime() ?? 0) ||
        a.kind.localeCompare(b.kind) ||
        b.id - a.id,
    );
    const active = ordered.flatMap((advisory) => {
      const unconfirmed = advisory.state === "unconfirmed";
      const ongoing = isDowntimeAt(advisory, now);
      const resolvedRecently =
        !ongoing && !unconfirmed && wasDowntime(advisory, now);
      const scheduled =
        !ongoing && !resolvedRecently && isUpcomingScheduled(advisory, now);
      if (!ongoing && !resolvedRecently && !scheduled && !unconfirmed) {
        return [];
      }
      return [
        {
          advisory,
          flags: {
            ongoing,
            resolvedRecently,
            ...(scheduled ? { scheduled: true } : {}),
            ...(unconfirmed ? { unconfirmed: true } : {}),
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
