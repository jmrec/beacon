import type { Gazetteer } from "../outages/areas/matcher.ts";
import type { AreaResolution, MunicipalityAffect } from "./area-types.ts";

const findIn = <T extends { id: number; pcode?: string }>(
  list: readonly T[],
  ref: { id: number; pcode?: string },
): T | undefined =>
  (ref.pcode ? list.find((item) => item.pcode === ref.pcode) : undefined) ??
  list.find((item) => item.id === ref.id);

const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

export interface CheckFailure {
  name: string;
  reason: string;
}

/**
 * Check a model's answer against the gazetteer and the notice. Places it does
 * not list, and barangays that fail a check, move to `unresolved`; the passing
 * parts are kept with the gazetteer's names and pcodes. `failures` says which
 * name failed which check, for a retry hint.
 */
export function checkResolution(
  resolution: AreaResolution,
  gazetteer: Gazetteer,
  task: { text: string; feeder?: string | null },
): { resolution: AreaResolution; failures: CheckFailure[] } {
  const unresolved = [...resolution.unresolved];
  const failures: CheckFailure[] = [];
  const municipalities: MunicipalityAffect[] = [];
  const text = normalize(task.text);
  // An unmapped feeder says nothing about which barangays it serves.
  const feederMapped =
    !!task.feeder &&
    gazetteer.municipalities.some((m) =>
      m.barangays.some((b) => b.feeders.includes(task.feeder as string)),
    );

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
      const reason = !match
        ? gazetteer.municipalities.some((m) => findIn(m.barangays, barangay))
          ? `is not in ${known.name}`
          : "is not in the gazetteer"
        : barangay.mention !== undefined &&
            !text.includes(normalize(barangay.mention))
          ? `"${barangay.mention}" does not appear in the notice text`
          : feederMapped && !match.feeders.includes(task.feeder as string)
            ? `is not served by feeder ${task.feeder}`
            : null;
      if (!match || reason) {
        failures.push({ name: barangay.name, reason: reason as string });
        unresolved.push(barangay.name);
        return [];
      }
      return [
        { ...barangay, id: match.id, name: match.name, pcode: match.pcode },
      ];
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

  return {
    resolution: { municipalities, unresolved: [...new Set(unresolved)] },
    failures,
  };
}
