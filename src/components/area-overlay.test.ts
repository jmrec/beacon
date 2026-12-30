import { describe, expect, it } from "vitest";
import type { BarangaysByCity } from "#/outages/geo-bundle.ts";
import type { MunicipalityScope } from "#/resolver/area-types.ts";
import { type AreaOverlayOutage, aggregateOverlay } from "./area-overlay.ts";

const BAGUIO = "1430300000";
const ASIN = "1430300002";
const IRISAN = "1430300050";

const barangays: BarangaysByCity = {
  [BAGUIO]: [
    { pcode: ASIN, name: "Asin" },
    { pcode: IRISAN, name: "Irisan" },
  ],
};

function outage(scope: MunicipalityScope): AreaOverlayOutage {
  return {
    key: "unscheduled:1",
    kind: "unscheduled",
    outageId: 1,
    ongoing: true,
    resolvedRecently: false,
    placedBy: "rules",
    unresolved: [],
    municipalities: [
      {
        id: 1,
        name: "Baguio City",
        pcode: BAGUIO,
        confidence: "high",
        scope,
      },
    ],
  };
}

const shape = (id: number, name: string, pcode: string) => ({
  id,
  name,
  pcode,
  confidence: "high" as const,
  scope: { kind: "whole" as const },
});

describe("aggregateOverlay", () => {
  it("fills the barangays of a whole municipality when given its barangays", () => {
    const { counts, partial } = aggregateOverlay(
      [outage({ kind: "whole" })],
      barangays,
    );
    expect([...counts.barangay.keys()].sort()).toEqual([ASIN, IRISAN].sort());
    expect(counts.barangay.get(ASIN)?.ongoing).toBe(1);
    expect(partial.barangay.size).toBe(0);
    expect(counts.city.get(BAGUIO)?.ongoing).toBe(1);
    expect(partial.city.has(BAGUIO)).toBe(false);
  });

  it("leaves barangays empty for a whole municipality without the map", () => {
    const { counts } = aggregateOverlay([outage({ kind: "whole" })]);
    expect(counts.barangay.size).toBe(0);
    expect(counts.city.get(BAGUIO)?.ongoing).toBe(1);
  });

  it("fills only the barangays an excluded municipality leaves in", () => {
    const { counts, partial } = aggregateOverlay(
      [
        outage({
          kind: "excluded",
          barangays: [shape(2, "Asin", ASIN)],
        }),
      ],
      barangays,
    );
    expect([...counts.barangay.keys()]).toEqual([IRISAN]);
    expect(partial.barangay.size).toBe(0);
    expect(partial.city.has(BAGUIO)).toBe(true);
  });

  it("does not guess barangays for a partial municipality", () => {
    const { counts, partial } = aggregateOverlay(
      [outage({ kind: "partial" })],
      barangays,
    );
    expect(counts.barangay.size).toBe(0);
    expect(partial.city.has(BAGUIO)).toBe(true);
  });
});
