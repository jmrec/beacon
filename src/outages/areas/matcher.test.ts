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

function bareMunicipalityMatcher() {
  const bareTiles: TileBarangay[] = [
    {
      pcode: "0500502001",
      barangay: "Anoling",
      cityPcode: "0500502000",
      city: "Camalig",
    },
    {
      pcode: "0500516001",
      barangay: "Alimsog",
      cityPcode: "0500516000",
      city: "Santo Domingo",
    },
  ];
  return new AreaMatcher({
    pairs: [],
    crosswalk: buildCrosswalk([], bareTiles),
    tiles: bareTiles,
    municipalities: ["0500502000", "0500516000"],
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

describe("AreaMatcher parenthetical names", () => {
  const liloyTiles: TileBarangay[] = [
    {
      pcode: "0907206031",
      barangay: "Tapican",
      cityPcode: "0907206000",
      city: "Liloy",
    },
    {
      pcode: "0907206002",
      barangay: "Baybay",
      cityPcode: "0907206000",
      city: "Liloy",
    },
  ];
  const liloy = new AreaMatcher({
    pairs: [],
    crosswalk: buildCrosswalk([], liloyTiles),
    tiles: liloyTiles,
    municipalities: ["0907206000"],
  });

  it("treats (Pob.) as a barangay name qualifier, not a sub-area", () => {
    const result = liloy.match({
      feeder: null,
      text: "Liloy: Tapican, Baybay (Pob.)",
    });
    expect(result.complete).toBe(true);
    expect(result.resolution.municipalities).toEqual([
      {
        id: 907206000,
        name: "Liloy",
        pcode: "0907206000",
        confidence: "high",
        scope: {
          kind: "included",
          barangays: [
            {
              id: 907206031,
              name: "Tapican",
              pcode: "0907206031",
              confidence: "high",
              scope: { kind: "whole" },
            },
            {
              id: 907206002,
              name: "Baybay",
              pcode: "0907206002",
              confidence: "high",
              scope: { kind: "whole" },
            },
          ],
        },
      },
    ]);
  });

  it("keeps sitio lists in parentheses as included sub-areas", () => {
    const result = liloy.match({
      feeder: null,
      text: "Liloy: Baybay (Purok 2, Purok 3)",
    });
    expect(result.complete).toBe(true);
    expect(result.resolution.municipalities[0]).toMatchObject({
      name: "Liloy",
      scope: {
        kind: "included",
        barangays: [
          {
            name: "Baybay",
            scope: { kind: "included", areas: ["Purok 2", "Purok 3"] },
          },
        ],
      },
    });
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

  it("rejects an isolated candidate just below the 0.92 threshold", () => {
    const result = syntheticMatcher(["Bakakeng North"]).match({
      feeder: null,
      text: "Bakakeng",
    });
    expect(result.complete).toBe(false);
    expect(result.unexplained).toEqual(["Bakakeng"]);
    expect(result.resolution.municipalities).toEqual([]);
  });

  it("marks a municipality medium when exact and fuzzy barangays mix", () => {
    const result = baguio.match({
      feeder: null,
      text: "Baguio City: Irisan, Bakakeng Northe",
    });
    expect(result.complete).toBe(true);
    expect(result.resolution.municipalities[0]).toMatchObject({
      name: "Baguio City",
      confidence: "medium",
      scope: {
        kind: "included",
        barangays: [
          { name: "Irisan", confidence: "high" },
          { name: "Bakakeng North", confidence: "medium" },
        ],
      },
    });
  });

  it("marks a headerless exact match medium confidence", () => {
    const result = baguio.match({ feeder: null, text: "Irisan" });
    expect(result.complete).toBe(true);
    expect(result.resolution.municipalities).toMatchObject([
      {
        name: "Baguio City",
        confidence: "medium",
        scope: {
          kind: "included",
          barangays: [{ name: "Irisan", confidence: "medium" }],
        },
      },
    ]);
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
    expect(alone.complete).toBe(true);
    expect(alone.unexplained).toEqual([]);
    expect(alone.resolution.municipalities).toEqual([
      {
        id: 1430300000,
        name: "Baguio City",
        pcode: "1430300000",
        confidence: "high",
        scope: { kind: "partial" },
      },
    ]);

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

  it("resolves bare municipality names as partial municipalities", () => {
    const matcher = bareMunicipalityMatcher();
    const camalig = matcher.match({ feeder: null, text: "Camalig" });
    expect(camalig).toEqual({
      resolution: {
        municipalities: [
          {
            id: 500502000,
            name: "Camalig",
            pcode: "0500502000",
            confidence: "high",
            scope: { kind: "partial" },
          },
        ],
        unresolved: [],
      },
      unexplained: [],
      complete: true,
    });

    const whole = matcher.match({ feeder: null, text: "Whole of Camalig" });
    expect(whole.complete).toBe(true);
    expect(whole.unexplained).toEqual([]);
    expect(whole.resolution.municipalities).toEqual([
      {
        id: 500502000,
        name: "Camalig",
        pcode: "0500502000",
        confidence: "high",
        scope: { kind: "whole" },
      },
    ]);

    const parts = matcher.match({
      feeder: null,
      text: "Parts of Santo Domingo",
    });
    expect(parts.complete).toBe(true);
    expect(parts.unexplained).toEqual([]);
    expect(parts.resolution.municipalities).toEqual([
      {
        id: 500516000,
        name: "Santo Domingo",
        pcode: "0500516000",
        confidence: "high",
        scope: { kind: "partial" },
      },
    ]);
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

describe("AreaMatcher feeders and aliases", () => {
  it("disambiguates duplicate barangay names by feeder", () => {
    const pairs = [
      {
        feeder: "FEEDER_01",
        barangayId: 900001,
        barangay: "Poblacion",
        municipality: "Atok",
      },
      {
        feeder: "FEEDER_02",
        barangayId: 900002,
        barangay: "Poblacion",
        municipality: "Atok",
      },
    ];
    const crosswalk = buildCrosswalk(
      pairs.map(({ barangayId, barangay, municipality }) => ({
        barangayId,
        barangay,
        municipality,
      })),
    );
    const scoped = new AreaMatcher({
      pairs,
      crosswalk,
      municipalities: ["1401101000"],
    });
    const result = scoped.match({
      feeder: "FEEDER_02",
      text: "Atok: Poblacion",
    });
    expect(result.complete).toBe(true);
    expect(result.resolution.municipalities[0]).toMatchObject({
      name: "Atok",
      confidence: "high",
      scope: {
        kind: "included",
        barangays: [{ id: 900002, name: "Poblacion" }],
      },
    });
  });

  it("resolves an alias to its barangay", () => {
    const syntheticTiles: TileBarangay[] = [
      {
        pcode: "1401101001",
        barangay: "Bakakeng North",
        cityPcode: "1401101000",
        city: "Atok",
      },
    ];
    const aliased = new AreaMatcher({
      pairs: [],
      crosswalk: buildCrosswalk([], syntheticTiles),
      tiles: syntheticTiles,
      municipalities: ["1401101000"],
      aliases: { "atok|old north": "1401101001" },
    });
    const result = aliased.match({ feeder: null, text: "Atok: Old North" });
    expect(result.complete).toBe(true);
    expect(result.resolution.municipalities[0]).toMatchObject({
      name: "Atok",
      scope: {
        kind: "included",
        barangays: [{ pcode: "1401101001", name: "Bakakeng North" }],
      },
    });
  });

  it("preserves multiple feeders for a pair in the gazetteer", () => {
    const pairs = [
      {
        feeder: "FEEDER_01",
        barangayId: 900001,
        barangay: "Bagu",
        municipality: "Bakun",
      },
      {
        feeder: "FEEDER_02",
        barangayId: 900001,
        barangay: "Bagu",
        municipality: "Bakun",
      },
    ];
    const crosswalk = buildCrosswalk([
      { barangayId: 900001, barangay: "Bagu", municipality: "Bakun" },
    ]);
    const multi = new AreaMatcher({ pairs, crosswalk });
    const municipality = multi
      .gazetteer()
      .municipalities.find((entry) => entry.name === "Bakun");
    expect(
      municipality?.barangays.find((barangay) => barangay.id === 900001)
        ?.feeders,
    ).toEqual(["FEEDER_01", "FEEDER_02"]);
  });
});
