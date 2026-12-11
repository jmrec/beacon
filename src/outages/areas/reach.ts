import type { BarangayScope } from "../../resolver/area-types.ts";
import type { FeederBarangayPair } from "../adms/types.ts";
import type { Advisory } from "../advisory/types.ts";
import { buildCrosswalk, type Crosswalk } from "../crosswalk/crosswalk.ts";
import type { PairSet } from "../store/types.ts";
import { AreaMatcher, type MatchResult } from "./matcher.ts";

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
  return {
    crosswalk,
    matcher: new AreaMatcher({ pairs, crosswalk }),
    barangays,
    mappedFeeders: new Set(pairs.map((p) => p.feeder)),
  };
}

export class ReferenceCache {
  private cached: { refreshedAt: number; value: AreaReference } | null = null;

  get(pairSet: PairSet | null): AreaReference {
    const refreshedAt = pairSet?.refreshedAt.getTime() ?? 0;
    if (this.cached?.refreshedAt === refreshedAt) return this.cached.value;
    const value = buildReference(pairSet?.pairs ?? []);
    this.cached = { refreshedAt, value };
    return value;
  }
}

/** The code matcher's reading of an advisory, or null when it is not tried: no area text, or a feeder BENECO's mapping does not know. */
export function matchAdvisory(
  reference: AreaReference,
  advisory: Advisory,
): MatchResult | null {
  if (!advisory.area || !advisory.feeder) return null;
  if (!reference.mappedFeeders.has(advisory.feeder)) return null;
  return reference.matcher.match({
    feeder: advisory.feeder,
    text: advisory.area,
  });
}

export function reachOf(
  reference: AreaReference,
  advisory: Advisory,
  barangay: ServedBarangay,
): Reach {
  if (!advisory.feeder || !barangay.feeders.includes(advisory.feeder)) {
    return { kind: "elsewhere" };
  }
  const match = matchAdvisory(reference, advisory);
  if (!match?.complete) return { kind: "unclear" };
  for (const municipality of match.resolution.municipalities) {
    if (municipality.scope.kind !== "included") continue;
    const hit = municipality.scope.barangays.find(
      (b) => b.pcode !== undefined && b.pcode === barangay.pcode,
    );
    if (hit) return { kind: "named", scope: hit.scope };
  }
  return { kind: "elsewhere" };
}
