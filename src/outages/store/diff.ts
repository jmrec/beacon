import type { FeederBarangayPair } from "../adms/types.ts";
import type { Advisory } from "../advisory/types.ts";
import { DEFAULT_UTILITY_ID } from "../utilities.ts";
import { encodeAdvisory } from "./codec.ts";

function advisoryKey(advisory: Advisory): string {
  return `${advisory.utilityId ?? DEFAULT_UTILITY_ID}:${advisory.kind}:${advisory.id}`;
}

export function diffAdvisories(
  incoming: readonly Advisory[],
  existing: readonly Advisory[],
): Advisory[] {
  const stored = new Map(
    existing.map((advisory) => [
      advisoryKey(advisory),
      encodeAdvisory(advisory),
    ]),
  );
  return incoming.filter(
    (advisory) =>
      stored.get(advisoryKey(advisory)) !== encodeAdvisory(advisory),
  );
}

export function pairsEqual(
  a: readonly FeederBarangayPair[],
  b: readonly FeederBarangayPair[],
): boolean {
  if (a.length !== b.length) return false;
  return a.every((pair, index) => {
    const other = b[index];
    return (
      pair.feeder === other.feeder &&
      pair.barangayId === other.barangayId &&
      pair.barangay === other.barangay &&
      pair.municipality === other.municipality
    );
  });
}
