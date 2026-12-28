import { describe, expect, it } from "vitest";
import { buildCrosswalk, type TileBarangay } from "../crosswalk/crosswalk.ts";
import tiles from "../crosswalk/tile-barangays.json";
import { AreaMatcher } from "./matcher.ts";

const emptyCrosswalk = () => buildCrosswalk([]);

function matcher(municipalities: readonly string[]) {
  return new AreaMatcher({
    pairs: [],
    crosswalk: emptyCrosswalk(),
    municipalities,
  });
}

function syntheticMatcher(barangays: readonly string[]) {
  const syntheticTiles: TileBarangay[] = barangays.map((barangay, index) => ({
    pcode: `1401101${String(index + 1).padStart(3, "0")}`,
    barangay,
    cityPcode: "1401101000",
    city: "Atok",
  }));
  return new AreaMatcher({
    pairs: [],
    crosswalk: buildCrosswalk([], syntheticTiles),
    tiles: syntheticTiles,
    municipalities: ["1401101000"],
  });
}

describe("AreaMatcher utility scoping", () => {
  it("resolves Poblacion unambiguously in a single-municipality franchise", () => {
    const result = matcher(["1401101000"]).match({
      feeder: null,
      text: "Poblacion",
    });
    expect(result.complete).toBe(true);
    expect(result.unexplained).toEqual([]);
    expect(result.resolution.municipalities).toMatchObject([
      {
        pcode: "1401101000",
        name: "Atok",
        scope: {
          kind: "included",
          barangays: [{ name: "Poblacion", pcode: "1401101007" }],
        },
      },
    ]);
  });

  it("leaves Poblacion unexplained when two franchise municipalities both have one", () => {
    const result = matcher(["1401101000", "1401104000"]).match({
      feeder: null,
      text: "Poblacion",
    });
    expect(result.complete).toBe(false);
    expect(result.unexplained).toEqual(["Poblacion"]);
    expect(result.resolution.municipalities).toEqual([]);
  });

  it("still disambiguates Poblacion when the municipality is named", () => {
    const result = matcher(["1401101000", "1401104000"]).match({
      feeder: null,
      text: "Bokod: Poblacion",
    });
    expect(result.complete).toBe(true);
    expect(result.resolution.municipalities).toMatchObject([
      { pcode: "1401104000", name: "Bokod" },
    ]);
  });

  it("excludes out-of-franchise pairs when municipalities are scoped", () => {
    const pair = {
      feeder: "FEEDER_01",
      barangayId: 900001,
      barangay: "Bagu",
      municipality: "Bakun",
    };
    const crosswalk = buildCrosswalk([
      {
        barangayId: pair.barangayId,
        barangay: pair.barangay,
        municipality: pair.municipality,
      },
    ]);
    const scoped = new AreaMatcher({
      pairs: [pair],
      crosswalk,
      municipalities: ["1401101000"],
    });

    const result = scoped.match({ feeder: "FEEDER_01", text: "Bagu" });
    expect(result.complete).toBe(false);
    expect(result.unexplained).toEqual(["Bagu"]);
    expect(result.resolution.municipalities).toEqual([]);
    expect(
      scoped
        .gazetteer()
        .municipalities.map((municipality) => municipality.name),
    ).not.toContain("Bakun");
  });
});

describe("AreaMatcher fuzzy fallback", () => {
  const baguio = matcher(["1430300000"]);

  it("matches realistic one-character typos with medium confidence", () => {
    const irisann = baguio.match({
      feeder: null,
      text: "Baguio City: Irisann",
    });
    expect(irisann.complete).toBe(true);
    expect(irisann.resolution.municipalities[0]).toMatchObject({
      name: "Baguio City",
      confidence: "medium",
      scope: {
        kind: "included",
        barangays: [
          { name: "Irisan", confidence: "medium", scope: { kind: "whole" } },
        ],
      },
    });

    const northe = baguio.match({
      feeder: null,
      text: "Baguio City: Bakakeng Northe",
    });
    expect(northe.complete).toBe(true);
    expect(northe.resolution.municipalities[0]).toMatchObject({
      confidence: "medium",
      scope: {
        kind: "included",
        barangays: [{ name: "Bakakeng North", confidence: "medium" }],
      },
    });
  });

  it("keeps exact matches high confidence", () => {
    const exact = baguio.match({ feeder: null, text: "Baguio City: Irisan" });
    expect(exact.resolution.municipalities[0]).toMatchObject({
      confidence: "high",
      scope: {
        kind: "included",
        barangays: [{ name: "Irisan", confidence: "high" }],
      },
    });
  });

  it("rejects common tokens shorter than five characters", () => {
    const result = syntheticMatcher(["Tubao"]).match({
      feeder: null,
      text: "Tuba",
    });
    expect(result.complete).toBe(false);
    expect(result.unexplained).toEqual(["Tuba"]);
  });

  it("rejects candidates below the Jaro-Winkler threshold", () => {
    const result = baguio.match({
      feeder: null,
      text: "Baguio City: Bakakeng",
    });
    expect(result.complete).toBe(false);
    expect(result.unexplained).toEqual(["Bakakeng"]);
    expect(result.resolution.municipalities).toEqual([]);
  });

  it("rejects ambiguous near-ties", () => {
    const result = syntheticMatcher(["Irisan", "Irisang"]).match({
      feeder: null,
      text: "Irisann",
    });
    expect(result.complete).toBe(false);
    expect(result.unexplained).toEqual(["Irisann"]);
    expect(result.resolution.municipalities).toEqual([]);
  });

  it("never fuzzy-matches an outside province", () => {
    const result = matcher(tiles.map((tile) => tile.cityPcode)).match({
      feeder: null,
      text: "La Union: Irisann",
    });
    expect(result.resolution).toEqual({
      municipalities: [],
      unresolved: ["La Union: Irisann"],
    });
    expect(result.unexplained).toEqual([]);
  });

  it("never fuzzy-matches a municipality name to a barangay", () => {
    const all = new AreaMatcher({
      pairs: [],
      crosswalk: emptyCrosswalk(),
    });

    const alone = all.match({ feeder: null, text: "Baguio City" });
    expect(alone.complete).toBe(false);
    expect(alone.unexplained).toEqual(["Baguio City"]);
    expect(alone.resolution.municipalities).toEqual([]);

    const combined = all.match({
      feeder: null,
      text: "Baguio City, Irisan",
    });
    expect(combined.complete).toBe(false);
    expect(combined.unexplained).toEqual(["Baguio City"]);
    const names = combined.resolution.municipalities.flatMap((municipality) =>
      municipality.scope.kind === "included"
        ? municipality.scope.barangays.map((barangay) => barangay.name)
        : [],
    );
    expect(names).not.toContain("Bagu");
    expect(names).toContain("Irisan");
  });

  it("never fuzzy-matches bare Bataan to Batan", () => {
    const all = new AreaMatcher({
      pairs: [],
      crosswalk: emptyCrosswalk(),
    });
    const result = all.match({ feeder: null, text: "Bataan" });
    expect(result.complete).toBe(false);
    expect(result.unexplained).toEqual(["Bataan"]);
    expect(result.resolution.municipalities).toEqual([]);
  });
});
