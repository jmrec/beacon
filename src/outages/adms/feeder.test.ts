import { describe, expect, it } from "vitest";
import { normalizeFeederId } from "./feeder.ts";
import mappingFixture from "./fixtures/barangay-mapping.json";

const ADVISORY_FEEDERS = [
  "Circuit 02 ",
  "Circuit 2 ",
  "Circuit 7",
  "Dalicno ",
  "Feeder 03",
  "Feeder 3 ",
  "Feeder 03A ",
  "Feeder 3A ",
  "Feeder 05A ",
  "Feeder 1 ",
  "Feeder 10",
  "Feeder 14",
];

describe("normalizeFeederId", () => {
  it("maps advisory spellings onto mapping feeder ids", () => {
    const known = new Set(
      mappingFixture.flatMap((r) => r.feeder.split(",").map((f) => f.trim())),
    );
    for (const raw of ADVISORY_FEEDERS) {
      const id = normalizeFeederId(raw);
      expect(id, raw).not.toBeNull();
      expect(known.has(id as string), `${raw} -> ${id}`).toBe(true);
    }
  });

  it("pads and upper-cases", () => {
    expect(normalizeFeederId("Feeder 3A ")).toBe("FEEDER_03A");
    expect(normalizeFeederId("circuit 2")).toBe("CIRCUIT_02");
  });

  it("returns null for lines with no mapping", () => {
    expect(normalizeFeederId("HEDCOR - Bakun ")).toBeNull();
    expect(normalizeFeederId("Kayapa Line ")).toBeNull();
  });
});
