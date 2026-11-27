import type {
  AdmsBarangay,
  AdmsSnapshot,
  Attribution,
  FeederBarangayPair,
  PairOutage,
} from "./types.ts";

const norm = (value: string) => value.trim().replace(/\s+/g, " ").toUpperCase();

export const barangayKey = (municipality: string, barangay: string) =>
  `${norm(municipality)}|${norm(barangay)}`;

export const pairKey = (pair: FeederBarangayPair) =>
  `${pair.feeder}|${pair.barangayId}`;

export function attributePairs(
  snapshot: Pick<AdmsSnapshot, "feederIds" | "barangays">,
  pairs: readonly FeederBarangayPair[],
): Attribution {
  const feedersOut = new Set(snapshot.feederIds);
  const pairsByBarangay = new Map<string, FeederBarangayPair[]>();
  for (const pair of pairs) {
    const key = barangayKey(pair.municipality, pair.barangay);
    const list = pairsByBarangay.get(key);
    if (list) list.push(pair);
    else pairsByBarangay.set(key, [pair]);
  }

  const out: PairOutage[] = [];
  const feederUnknown: AdmsBarangay[] = [];

  for (const listed of snapshot.barangays) {
    const candidates =
      pairsByBarangay.get(barangayKey(listed.municipality, listed.barangay)) ??
      [];
    const hits = candidates.filter((pair) => feedersOut.has(pair.feeder));
    if (hits.length === 0) {
      feederUnknown.push(listed);
      continue;
    }
    for (const pair of hits) {
      out.push({
        pair,
        affectedConsumers: listed.affectedConsumers,
        overlapAreaM2: listed.overlapAreaM2,
      });
    }
  }

  return { out, feederUnknown };
}
