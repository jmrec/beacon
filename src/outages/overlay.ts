import type { AreaOverlayOutage } from "../components/area-overlay.ts";
import type {
  AreaResolution,
  BarangayAffect,
  MunicipalityAffect,
} from "../resolver/area-types.ts";
import { SystemClock } from "./adms/clock.ts";
import type { Clock, FeederBarangayPair } from "./adms/types.ts";
import { isDowntimeAt } from "./advisory/downtime.ts";
import { linkTwins } from "./advisory/link.ts";
import type { Advisory } from "./advisory/types.ts";
import { AreaMatcher } from "./areas/matcher.ts";
import {
  buildCrosswalk,
  type Crosswalk,
  type CrosswalkEntry,
} from "./crosswalk/crosswalk.ts";
import { periodRange } from "./periods.ts";
import type { OutageStore } from "./store/types.ts";
import type { OutagePeriod } from "./types.ts";

export interface OverlayServiceOptions {
  store: OutageStore;
  clock?: Clock;
}

const numericId = (pcode: string) => Number(pcode.replace(/\D/g, ""));

export class OverlayService {
  private readonly store: OutageStore;
  private readonly clock: Clock;
  private reference: {
    refreshedAt: number;
    crosswalk: Crosswalk;
    matcher: AreaMatcher;
  } | null = null;

  constructor(options: OverlayServiceOptions) {
    this.store = options.store;
    this.clock = options.clock ?? new SystemClock();
  }

  async getOverlay(period: OutagePeriod): Promise<AreaOverlayOutage[]> {
    const now = this.clock.now();
    const [advisories, pairSet] = await Promise.all([
      this.store.listAdvisories(periodRange(period, now)),
      this.store.loadPairs(),
    ]);
    const pairs = pairSet?.pairs ?? [];
    const { crosswalk, matcher } = this.referenceFor(
      pairs,
      pairSet?.refreshedAt.getTime() ?? 0,
    );
    const pairsByFeeder = groupByFeeder(pairs);

    return linkTwins(advisories, now).flatMap((advisory) => {
      const ongoing = isDowntimeAt(advisory, now);
      const resolvedRecently =
        !ongoing &&
        advisory.kind === "unscheduled" &&
        wasDowntime(advisory, now);
      if (!ongoing && !resolvedRecently) return [];
      const flags = { ongoing, resolvedRecently };
      const feederPairs = pairsByFeeder.get(advisory.feeder ?? "") ?? [];
      const match =
        feederPairs.length > 0 && advisory.area
          ? matcher.match({ feeder: advisory.feeder, text: advisory.area })
          : null;
      if (match?.complete) {
        return [fromResolution(advisory, match.resolution, flags)];
      }
      return [toOutcome(advisory, feederPairs, crosswalk, flags)];
    });
  }

  private referenceFor(
    pairs: readonly FeederBarangayPair[],
    refreshedAt: number,
  ): { crosswalk: Crosswalk; matcher: AreaMatcher } {
    if (this.reference?.refreshedAt === refreshedAt) return this.reference;
    const unique = new Map(
      pairs.map((p) => [
        p.barangayId,
        {
          barangayId: p.barangayId,
          barangay: p.barangay,
          municipality: p.municipality,
        },
      ]),
    );
    const crosswalk = buildCrosswalk([...unique.values()]);
    const matcher = new AreaMatcher({ pairs, crosswalk });
    this.reference = { refreshedAt, crosswalk, matcher };
    return this.reference;
  }
}

function wasDowntime(advisory: Advisory, now: Date): boolean {
  if (advisory.state === "cancelled" || advisory.state === "withdrawn") {
    return false;
  }
  if (!advisory.timesConsistent) return false;
  const { startsAt, endsAt } = advisory;
  return !!startsAt && !!endsAt && startsAt <= now && endsAt <= now;
}

function groupByFeeder(
  pairs: readonly FeederBarangayPair[],
): Map<string, FeederBarangayPair[]> {
  const map = new Map<string, FeederBarangayPair[]>();
  for (const pair of pairs) {
    map.set(pair.feeder, [...(map.get(pair.feeder) ?? []), pair]);
  }
  return map;
}

function fromResolution(
  advisory: Advisory,
  resolution: AreaResolution,
  flags: { ongoing: boolean; resolvedRecently: boolean },
): AreaOverlayOutage {
  const unresolved = [...resolution.unresolved];
  const municipalities: MunicipalityAffect[] = [];
  for (const municipality of resolution.municipalities) {
    if (municipality.scope.kind !== "included") {
      municipalities.push(municipality);
      continue;
    }
    const placed: BarangayAffect[] = [];
    for (const barangay of municipality.scope.barangays) {
      if (barangay.pcode) placed.push(barangay);
      else unresolved.push(`${barangay.name} (${municipality.name})`);
    }
    if (placed.length > 0) {
      municipalities.push({
        ...municipality,
        scope: {
          kind: "included",
          barangays: placed as [BarangayAffect, ...BarangayAffect[]],
        },
      });
    }
  }
  return {
    key: `${advisory.kind}:${advisory.id}`,
    kind: advisory.kind,
    outageId: advisory.id,
    municipalities,
    unresolved,
    ...flags,
  };
}

function toOutcome(
  advisory: Advisory,
  pairs: readonly FeederBarangayPair[],
  crosswalk: Crosswalk,
  flags: { ongoing: boolean; resolvedRecently: boolean },
): AreaOverlayOutage {
  const byCity = new Map<
    string,
    { entry: CrosswalkEntry; barangays: BarangayAffect[] }
  >();
  const unresolved: string[] = [];
  const seen = new Set<number>();

  for (const pair of pairs) {
    if (seen.has(pair.barangayId)) continue;
    seen.add(pair.barangayId);
    const entry = crosswalk.entries.get(pair.barangayId);
    if (!entry) {
      unresolved.push(`${pair.barangay} (${pair.municipality})`);
      continue;
    }
    const group = byCity.get(entry.cityPcode) ?? { entry, barangays: [] };
    group.barangays.push({
      id: pair.barangayId,
      name: entry.barangay,
      pcode: entry.pcode,
      confidence: "medium",
      scope: { kind: "partial" },
    });
    byCity.set(entry.cityPcode, group);
  }
  if (pairs.length === 0) unresolved.push(advisory.area || advisory.feederRaw);

  const municipalities: MunicipalityAffect[] = [...byCity.values()].map(
    ({ entry, barangays }) => ({
      id: numericId(entry.cityPcode),
      name: entry.city,
      pcode: entry.cityPcode,
      confidence: "medium",
      scope: {
        kind: "included",
        barangays: barangays as [BarangayAffect, ...BarangayAffect[]],
      },
    }),
  );

  return {
    key: `${advisory.kind}:${advisory.id}`,
    kind: advisory.kind,
    outageId: advisory.id,
    municipalities,
    unresolved,
    ...flags,
  };
}
