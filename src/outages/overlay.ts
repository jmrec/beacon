import type {
  AreaOverlayOutage,
  PlacedBy,
} from "../components/area-overlay.ts";
import type {
  AreaResolution,
  BarangayAffect,
  MunicipalityAffect,
  Pcode,
} from "../resolver/area-types.ts";
import { mergeResolutions } from "../resolver/merge.ts";
import { resolutionKey } from "../resolver/resolution-key.ts";
import { SystemClock } from "./adms/clock.ts";
import type { Clock, FeederBarangayPair } from "./adms/types.ts";
import { isDowntimeAt } from "./advisory/downtime.ts";
import { linkTwins } from "./advisory/link.ts";
import type { Advisory } from "./advisory/types.ts";
import { matchAdvisory, ReferenceCache } from "./areas/reach.ts";
import { normalizePlace } from "./areas/text.ts";
import type { Crosswalk, CrosswalkEntry } from "./crosswalk/crosswalk.ts";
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
  private readonly reference = new ReferenceCache();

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
    const reference = this.reference.get(pairSet);
    const pairsByFeeder = groupByFeeder(pairSet?.pairs ?? []);

    const active = linkTwins(advisories, now).flatMap((advisory) => {
      const ongoing = isDowntimeAt(advisory, now);
      const resolvedRecently =
        !ongoing &&
        advisory.kind === "unscheduled" &&
        wasDowntime(advisory, now);
      if (!ongoing && !resolvedRecently) return [];
      const match = matchAdvisory(reference, advisory);
      const aiKey =
        match?.complete || !advisory.area.trim()
          ? null
          : resolutionKey(advisory.area, advisory.feeder);
      return [{ advisory, flags: { ongoing, resolvedRecently }, match, aiKey }];
    });

    const aiKeys = active.flatMap(({ aiKey }) => (aiKey ? [aiKey] : []));
    const saved = await this.store.loadResolutions(aiKeys);

    return active.map(({ advisory, flags, match, aiKey }) => {
      if (match?.complete) {
        return fromResolution(advisory, match.resolution, flags, "rules");
      }
      const ai = aiKey ? saved.get(aiKey) : undefined;
      if (ai) {
        const rules = match?.resolution ?? {
          municipalities: [],
          unresolved: [],
        };
        // Names the AI could not place that the matcher now reads (e.g. after an
        // alias was added) are no longer unresolved. Keep any that overlap a
        // name still unread, so a reworded name is not dropped by mistake.
        const unread = match?.unexplained.map(normalizePlace);
        const merged = mergeResolutions(rules, {
          ...ai.resolution,
          unresolved: unread
            ? ai.resolution.unresolved.filter((name) => {
                const n = normalizePlace(name);
                return unread.some((u) => u.includes(n) || n.includes(u));
              })
            : ai.resolution.unresolved,
        });
        if (merged.municipalities.length > 0) {
          return {
            ...fromResolution(advisory, merged, flags, "ai"),
            aiPcodes: aiAdded(rules, merged),
          };
        }
      }
      return toOutcome(
        advisory,
        pairsByFeeder.get(advisory.feeder ?? "") ?? [],
        reference.crosswalk,
        flags,
      );
    });
  }
}

/** Pcodes in `merged` the rules did not read: new barangays, new or widened municipalities. */
function aiAdded(rules: AreaResolution, merged: AreaResolution): Pcode[] {
  const before = new Map(rules.municipalities.map((m) => [m.pcode, m]));
  const known = new Set(rules.municipalities.flatMap((m) => includedPcodes(m)));
  const added: Pcode[] = [];
  for (const m of merged.municipalities) {
    const old = m.pcode ? before.get(m.pcode) : undefined;
    if (m.pcode && (!old || old.scope.kind !== m.scope.kind)) {
      added.push(m.pcode);
    }
    for (const p of includedPcodes(m)) if (!known.has(p)) added.push(p);
  }
  return added;
}

function includedPcodes(m: MunicipalityAffect): Pcode[] {
  return m.scope.kind === "included"
    ? m.scope.barangays.flatMap((b) => (b.pcode ? [b.pcode] : []))
    : [];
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
  placedBy: Exclude<PlacedBy, "feeder">,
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
    placedBy,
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
    placedBy: "feeder",
    ...flags,
  };
}
