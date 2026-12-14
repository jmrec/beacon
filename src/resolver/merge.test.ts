import { describe, expect, it } from "vitest";
import type { AreaResolution, MunicipalityAffect } from "./area-types.ts";
import { mergeResolutions } from "./merge.ts";

const city = (
  id: number,
  scope: MunicipalityAffect["scope"],
): MunicipalityAffect => ({
  id,
  name: `City ${id}`,
  pcode: `PH${id}`,
  confidence: "high",
  scope,
});

const barangay = (id: number) => ({
  id,
  name: `Barangay ${id}`,
  pcode: `PH${id}`,
  confidence: "high" as const,
  scope: { kind: "whole" as const },
});

const included = (...ids: number[]): MunicipalityAffect["scope"] => ({
  kind: "included",
  barangays: ids.map(barangay) as never,
});

const names = (resolution: AreaResolution) =>
  resolution.municipalities.map((m) =>
    m.scope.kind === "included"
      ? [m.id, m.scope.barangays.map((b) => b.id)]
      : [m.id, m.scope.kind],
  );

describe("mergeResolutions", () => {
  it("adds the AI's barangays to the rules' and keeps the rules' on overlap", () => {
    const merged = mergeResolutions(
      { municipalities: [city(1, included(10, 11))], unresolved: [] },
      {
        municipalities: [city(1, included(11, 12)), city(2, included(20))],
        unresolved: ["Zzyzx"],
      },
    );
    expect(names(merged)).toEqual([
      [1, [10, 11, 12]],
      [2, [20]],
    ]);
    expect(merged.unresolved).toEqual(["Zzyzx"]);
  });

  it("lets the AI widen a municipality the rules only listed barangays for", () => {
    const merged = mergeResolutions(
      { municipalities: [city(1, included(10))], unresolved: [] },
      { municipalities: [city(1, { kind: "whole" })], unresolved: [] },
    );
    expect(names(merged)).toEqual([[1, "whole"]]);
  });

  it("uses the AI's answer alone when the rules read nothing", () => {
    const ai = { municipalities: [city(2, included(20))], unresolved: [] };
    expect(
      mergeResolutions({ municipalities: [], unresolved: [] }, ai),
    ).toEqual(ai);
  });
});
