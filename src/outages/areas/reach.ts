import { pcodeAtLevel } from "../../lib/psgc.ts";
import type {
  AreaResolution,
  BarangayScope,
} from "../../resolver/area-types.ts";
import type { FeederBarangayPair } from "../adms/types.ts";
import type { Advisory } from "../advisory/types.ts";
import {
  buildCrosswalk,
  type Crosswalk,
  type CrosswalkEntry,
} from "../crosswalk/crosswalk.ts";
import {
  getGeoBundleVersion,
  getLoadedPsgcGazetteer,
  getLoadedUtilityGeoSlice,
} from "../geo-bundle.ts";
import type { PairSet } from "../store/types.ts";
import {
  DEFAULT_UTILITY_ID,
  getUtility,
  listActiveUtilities,
} from "../utilities.ts";
import { AreaMatcher, type MatchResult } from "./matcher.ts";
import { normalizePlace } from "./text.ts";

export interface ServedBarangay {
  id: number;
  name: string;
  benecoName: string;
  municipality: string;
  pcode?: string;
  feeders: string[];
}

export interface AreaReference {
  crosswalk: Crosswalk;
  matcher: AreaMatcher;
  barangays: ServedBarangay[];
  mappedFeeders: Set<string>;
}

export type Reach =
  | { kind: "named"; scope: BarangayScope }
  | { kind: "unclear" }
  | { kind: "elsewhere" };

export function buildReference(
  pairs: readonly FeederBarangayPair[],
): AreaReference {
  const byId = new Map<number, ServedBarangay>();
  for (const pair of pairs) {
    const existing = byId.get(pair.barangayId);
    if (existing) {
      if (!existing.feeders.includes(pair.feeder)) {
        existing.feeders.push(pair.feeder);
      }
      continue;
    }
    byId.set(pair.barangayId, {
      id: pair.barangayId,
      name: pair.barangay,
      benecoName: pair.barangay,
      municipality: pair.municipality,
      feeders: [pair.feeder],
    });
  }
  const crosswalk = buildCrosswalk(
    [...byId.values()].map((b) => ({
      barangayId: b.id,
      barangay: b.benecoName,
      municipality: b.municipality,
    })),
  );
  const barangays = [...byId.values()]
    .map((barangay) => {
      const entry = crosswalk.entries.get(barangay.id);
      return {
        ...barangay,
        feeders: barangay.feeders.sort(),
        ...(entry
          ? {
              name: entry.barangay,
              municipality: entry.city,
              pcode: entry.pcode,
            }
          : {}),
      };
    })
    .sort(
      (a, b) =>
        a.municipality.localeCompare(b.municipality) ||
        a.name.localeCompare(b.name),
    );
  return withLazyMatcher(
    {
      crosswalk,
      barangays,
      mappedFeeders: new Set(pairs.map((p) => p.feeder)),
    },
    () => new AreaMatcher({ pairs, crosswalk }),
  );
}

function withLazyMatcher(
  reference: Omit<AreaReference, "matcher">,
  create: () => AreaMatcher,
): AreaReference {
  let matcher: AreaMatcher | undefined;
  return {
    ...reference,
    get matcher() {
      matcher ??= create();
      return matcher;
    },
  };
}

export function buildUtilityReference(
  utilityId: string,
  pairs: readonly FeederBarangayPair[] = [],
): AreaReference {
  const utility = getUtility(utilityId);
  if (utility?.capabilities.feeders) return buildReference(pairs);
  if (!utility) {
    const crosswalk: Crosswalk = {
      entries: new Map<number, CrosswalkEntry>(),
      unmatched: [],
    };
    return withLazyMatcher(
      {
        crosswalk,
        barangays: [],
        mappedFeeders: new Set<string>(),
      },
      () =>
        new AreaMatcher({
          pairs: [],
          crosswalk,
          tiles: [],
          municipalities: [],
        }),
    );
  }

  const municipalities = new Set(utility.municipalities);
  const slice = getLoadedUtilityGeoSlice(utilityId);
  const scopedBarangays = (
    slice?.barangays ??
    getLoadedPsgcGazetteer()?.barangays ??
    []
  ).filter((b) => municipalities.has(b.cityPcode));
  const crosswalk: Crosswalk = {
    entries: new Map<number, CrosswalkEntry>(),
    unmatched: [],
  };
  const barangays = scopedBarangays
    .map((b) => ({
      id: Number(b.pcode),
      name: b.barangay,
      benecoName: b.barangay,
      municipality: b.city,
      pcode: b.pcode,
      feeders: [] as string[],
    }))
    .sort(
      (a, b) =>
        a.municipality.localeCompare(b.municipality) ||
        a.name.localeCompare(b.name),
    );
  return withLazyMatcher(
    {
      crosswalk,
      barangays,
      mappedFeeders: new Set<string>(),
    },
    () =>
      new AreaMatcher({
        pairs: [],
        crosswalk,
        tiles: scopedBarangays,
        municipalities: utility.municipalities,
      }),
  );
}

/**
 * Reference for a query across every active utility: all served barangays and
 * municipalities in one matcher, without feeder pairs: feeder ids are only
 * meaningful within the one utility that publishes them.
 */
export function buildAllUtilitiesReference(): AreaReference {
  const municipalities = new Set(
    listActiveUtilities().flatMap((utility) => utility.municipalities),
  );
  const scopedBarangays = (getLoadedPsgcGazetteer()?.barangays ?? []).filter(
    (barangay) => municipalities.has(barangay.cityPcode),
  );
  const crosswalk: Crosswalk = {
    entries: new Map<number, CrosswalkEntry>(),
    unmatched: [],
  };
  const barangays = scopedBarangays
    .map((barangay) => ({
      id: Number(barangay.pcode),
      name: barangay.barangay,
      benecoName: barangay.barangay,
      municipality: barangay.city,
      pcode: barangay.pcode,
      feeders: [] as string[],
    }))
    .sort(
      (a, b) =>
        a.municipality.localeCompare(b.municipality) ||
        a.name.localeCompare(b.name),
    );
  return withLazyMatcher(
    {
      crosswalk,
      barangays,
      mappedFeeders: new Set<string>(),
    },
    () =>
      new AreaMatcher({
        pairs: [],
        crosswalk,
        tiles: scopedBarangays,
        municipalities: [...municipalities],
      }),
  );
}

export class ReferenceCache {
  private readonly cached = new Map<
    string,
    { refreshedAt: number; geoVersion: number; value: AreaReference }
  >();

  get(pairSet: PairSet | null, utilityId = DEFAULT_UTILITY_ID): AreaReference {
    const refreshedAt = pairSet?.refreshedAt.getTime() ?? 0;
    const geoVersion = getGeoBundleVersion();
    const hit = this.cached.get(utilityId);
    if (hit?.refreshedAt === refreshedAt && hit.geoVersion === geoVersion) {
      return hit.value;
    }
    const value = buildUtilityReference(utilityId, pairSet?.pairs ?? []);
    this.cached.set(utilityId, { refreshedAt, geoVersion, value });
    return value;
  }

  /** One reference covering every active utility, independent of the saved pair set. */
  getAll(pairSet: PairSet | null): AreaReference {
    const refreshedAt = pairSet?.refreshedAt.getTime() ?? 0;
    const geoVersion = getGeoBundleVersion();
    const key = "*";
    const hit = this.cached.get(key);
    if (hit?.refreshedAt === refreshedAt && hit.geoVersion === geoVersion) {
      return hit.value;
    }
    const value = buildAllUtilitiesReference();
    this.cached.set(key, { refreshedAt, geoVersion, value });
    return value;
  }
}

/** The code matcher's reading of an advisory, or null when it is not tried: no area text, or a feeder the utility's mapping does not know. */
export function matchAdvisory(
  reference: AreaReference,
  advisory: Advisory,
): MatchResult | null {
  if (!advisory.area) return null;
  if (reference.mappedFeeders.size > 0) {
    if (!advisory.feeder || !reference.mappedFeeders.has(advisory.feeder)) {
      return null;
    }
    return reference.matcher.match({
      feeder: advisory.feeder,
      text: advisory.area,
    });
  }
  return reference.matcher.match({ feeder: null, text: advisory.area });
}

export function reachOfResolution(
  resolution: AreaResolution,
  barangay: ServedBarangay,
): Reach {
  for (const municipality of resolution.municipalities) {
    const scope = municipality.scope;
    if (scope.kind === "included") {
      const hit = scope.barangays.find(
        (b) => b.pcode !== undefined && b.pcode === barangay.pcode,
      );
      if (hit) return { kind: "named", scope: hit.scope };
      continue;
    }
    const inMunicipality =
      municipality.pcode && barangay.pcode
        ? municipality.pcode === pcodeAtLevel(barangay.pcode, "city")
        : normalizePlace(municipality.name) ===
          normalizePlace(barangay.municipality);
    if (!inMunicipality) continue;
    if ("barangays" in scope) {
      const excluded = scope.barangays.some(
        (b) => b.pcode !== undefined && b.pcode === barangay.pcode,
      );
      return excluded
        ? { kind: "elsewhere" }
        : { kind: "named", scope: { kind: "whole" } };
    }
    return scope.kind === "whole"
      ? { kind: "named", scope: { kind: "whole" } }
      : { kind: "unclear" };
  }
  return { kind: "elsewhere" };
}

export function reachOf(
  reference: AreaReference,
  advisory: Advisory,
  barangay: ServedBarangay,
): Reach {
  if (
    reference.mappedFeeders.size > 0 &&
    (!advisory.feeder || !barangay.feeders.includes(advisory.feeder))
  ) {
    return { kind: "elsewhere" };
  }
  const match = matchAdvisory(reference, advisory);
  if (!match?.complete) return { kind: "unclear" };
  return reachOfResolution(match.resolution, barangay);
}
