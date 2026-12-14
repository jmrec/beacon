import type { Gazetteer, GazetteerBarangay } from "../outages/areas/matcher.ts";
import type {
  AreaResolution,
  BarangayAffect,
  MunicipalityAffect,
} from "./area-types.ts";

const findIn = <T extends { id: number; pcode?: string }>(
  list: readonly T[],
  ref: { id: number; pcode?: string },
): T | undefined =>
  (ref.pcode ? list.find((item) => item.pcode === ref.pcode) : undefined) ??
  list.find((item) => item.id === ref.id);

/**
 * Check a model's answer against the gazetteer: places it does not list move
 * to `unresolved`, names and pcodes are replaced by the gazetteer's, and
 * barangays not served by the notice's feeder drop to low confidence.
 */
export function checkResolution(
  resolution: AreaResolution,
  gazetteer: Gazetteer,
  feeder?: string | null,
): AreaResolution {
  const unresolved = [...resolution.unresolved];
  const municipalities: MunicipalityAffect[] = [];

  for (const affect of resolution.municipalities) {
    const known = findIn(gazetteer.municipalities, affect);
    if (!known) {
      unresolved.push(affect.name);
      continue;
    }
    const base = {
      id: known.id,
      name: known.name,
      pcode: known.pcode,
      confidence: affect.confidence,
    };
    const { scope } = affect;
    if (!("barangays" in scope)) {
      municipalities.push({ ...base, scope });
      continue;
    }
    const barangays = scope.barangays.flatMap((barangay) => {
      const match = findIn(known.barangays, barangay);
      if (!match) {
        unresolved.push(barangay.name);
        return [];
      }
      return [toKnown(barangay, match, feeder)];
    });
    const [first, ...rest] = barangays;
    if (first) {
      municipalities.push({
        ...base,
        scope: { kind: scope.kind, barangays: [first, ...rest] },
      });
    } else if (scope.kind === "excluded") {
      municipalities.push({ ...base, scope: { kind: "whole" } });
    }
  }

  return { municipalities, unresolved: [...new Set(unresolved)] };
}

function toKnown(
  barangay: BarangayAffect,
  known: GazetteerBarangay,
  feeder?: string | null,
): BarangayAffect {
  const offFeeder = !!feeder && !known.feeders.includes(feeder);
  return {
    ...barangay,
    id: known.id,
    name: known.name,
    pcode: known.pcode,
    confidence: offFeeder ? "low" : barangay.confidence,
  };
}
