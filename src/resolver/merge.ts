import type {
  AreaResolution,
  BarangayAffect,
  MunicipalityAffect,
} from "./area-types.ts";

const sameArea = (
  a: { id: number; pcode?: string },
  b: { id: number; pcode?: string },
) => (a.pcode && b.pcode ? a.pcode === b.pcode : a.id === b.id);

/**
 * The rules' reading of a notice plus the AI's answer for the names the rules
 * could not read. Places both name keep the rules' reading; the AI only adds
 * barangays, or widens a municipality to whole, partial or "all except".
 */
export function mergeResolutions(
  rules: AreaResolution,
  ai: AreaResolution,
): AreaResolution {
  const municipalities = rules.municipalities.map((m) => ({ ...m }));
  for (const extra of ai.municipalities) {
    const index = municipalities.findIndex((m) => sameArea(m, extra));
    if (index === -1) {
      municipalities.push(extra);
      continue;
    }
    municipalities[index] = mergeMunicipality(municipalities[index], extra);
  }
  return {
    municipalities,
    unresolved: [...new Set([...rules.unresolved, ...ai.unresolved])],
  };
}

function mergeMunicipality(
  known: MunicipalityAffect,
  extra: MunicipalityAffect,
): MunicipalityAffect {
  if (extra.scope.kind !== "included") {
    return known.scope.kind === "included"
      ? { ...known, scope: extra.scope }
      : known;
  }
  if (known.scope.kind !== "included") return known;
  const barangays: BarangayAffect[] = [...known.scope.barangays];
  for (const barangay of extra.scope.barangays) {
    if (!barangays.some((b) => sameArea(b, barangay))) barangays.push(barangay);
  }
  return {
    ...known,
    scope: {
      kind: "included",
      barangays: barangays as [BarangayAffect, ...BarangayAffect[]],
    },
  };
}
