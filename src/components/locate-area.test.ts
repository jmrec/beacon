import { describe, expect, it } from "vitest";
import {
  findFeatureAtPoint,
  pointInGeometry,
  resolveLocatedArea,
} from "./locate-area.ts";

const SQUARE = [
  [
    [120.5, 16.4],
    [120.6, 16.4],
    [120.6, 16.5],
    [120.5, 16.5],
    [120.5, 16.4],
  ],
];

describe("pointInGeometry", () => {
  it("matches points inside a polygon and excludes points outside or in holes", () => {
    const polyWithHole = {
      type: "Polygon",
      coordinates: [
        SQUARE[0],
        [
          [120.54, 16.44],
          [120.56, 16.44],
          [120.56, 16.46],
          [120.54, 16.46],
          [120.54, 16.44],
        ],
      ],
    };
    expect(
      pointInGeometry({ longitude: 120.52, latitude: 16.42 }, polyWithHole),
    ).toBe(true);
    expect(
      pointInGeometry({ longitude: 120.55, latitude: 16.45 }, polyWithHole),
    ).toBe(false);
    expect(
      pointInGeometry({ longitude: 121.0, latitude: 14.5 }, polyWithHole),
    ).toBe(false);
    // Point directly left of the polygon at the same latitude (even crossings)
    // and point on the top horizontal edge stay outside.
    expect(
      pointInGeometry({ longitude: 120.4, latitude: 16.45 }, polyWithHole),
    ).toBe(false);
    expect(
      pointInGeometry({ longitude: 120.55, latitude: 16.5 }, polyWithHole),
    ).toBe(false);
  });

  it("supports MultiPolygon geometries across non-first islands", () => {
    const island = [
      [
        [121.0, 14.4],
        [121.1, 14.4],
        [121.1, 14.5],
        [121.0, 14.5],
        [121.0, 14.4],
      ],
    ];
    const multi = {
      type: "MultiPolygon",
      coordinates: [SQUARE, island],
    };
    expect(pointInGeometry({ longitude: 120.55, latitude: 16.45 }, multi)).toBe(
      true,
    );
    expect(pointInGeometry({ longitude: 121.05, latitude: 14.45 }, multi)).toBe(
      true,
    );
  });
});

describe("findFeatureAtPoint", () => {
  it("skips Manila SubMun polygons when excludeSubMun is true", () => {
    const features = [
      {
        geometry: { type: "Polygon", coordinates: SQUARE },
        properties: { geo_level: "SubMun", adm4_en: "Sampaloc" },
      },
      {
        geometry: { type: "Polygon", coordinates: SQUARE },
        properties: { geo_level: "Bgy", adm4_en: "Barangay 395" },
      },
    ];
    expect(
      findFeatureAtPoint({ longitude: 120.55, latitude: 16.45 }, features, true)
        ?.properties?.adm4_en,
    ).toBe("Barangay 395");
  });
});

describe("resolveLocatedArea", () => {
  it("resolves barangay, labels, and switches utility from coordinates", () => {
    const result = resolveLocatedArea({
      coords: { longitude: 120.55, latitude: 16.45 },
      barangayFeatures: [
        {
          geometry: { type: "Polygon", coordinates: SQUARE },
          properties: {
            adm4_psgc: 1430300001,
            adm4_en: "Session Road Area",
            adm3_psgc: 1430300000,
          },
        },
      ],
      cityFeatures: [
        {
          geometry: { type: "Polygon", coordinates: SQUARE },
          properties: {
            adm3_psgc: 1430300000,
            adm3_en: "City of Baguio",
            adm2_en: "Benguet",
          },
        },
      ],
      currentUtilityId: "aleco",
    });

    expect(result).toEqual({
      homeArea: {
        pcode: "1430300001",
        labels: {
          primary: "Session Road Area",
          secondary: "City of Baguio, Benguet",
        },
        utilityId: "beneco",
      },
      utilityId: "beneco",
    });
  });

  it("falls back to city when no barangay matches", () => {
    const result = resolveLocatedArea({
      coords: { longitude: 120.55, latitude: 16.45 },
      barangayFeatures: [],
      cityFeatures: [
        {
          geometry: { type: "Polygon", coordinates: SQUARE },
          properties: {
            adm3_psgc: 1430300000,
            adm3_en: "City of Baguio",
            adm2_en: "Benguet",
          },
        },
      ],
      currentUtilityId: "aleco",
    });

    expect(result).toEqual({
      homeArea: {
        pcode: "1430300000",
        labels: {
          primary: "City of Baguio",
          secondary: "Benguet",
        },
        utilityId: "beneco",
      },
      utilityId: "beneco",
    });
  });

  it("returns null when point is outside all features", () => {
    expect(
      resolveLocatedArea({
        coords: { longitude: 0, latitude: 0 },
        barangayFeatures: [
          {
            geometry: { type: "Polygon", coordinates: SQUARE },
            properties: { adm4_psgc: 1430300001, adm4_en: "Session Road Area" },
          },
        ],
        cityFeatures: [],
        currentUtilityId: "beneco",
      }),
    ).toBeNull();
  });

  it("retains currentUtilityId when a municipality is shared by multiple utilities", () => {
    // 0305405000 (Candaba) is served by both meralco and pelco-i.
    const result = resolveLocatedArea({
      coords: { longitude: 120.55, latitude: 16.45 },
      barangayFeatures: [],
      cityFeatures: [
        {
          geometry: { type: "Polygon", coordinates: SQUARE },
          properties: { adm3_psgc: 305405000, adm3_en: "Candaba" },
        },
      ],
      currentUtilityId: "pelco-i",
    });
    expect(result?.utilityId).toBe("pelco-i");
    expect(result?.homeArea.utilityId).toBe("pelco-i");
  });

  it("skips Manila SubMun polygons inside resolveLocatedArea", () => {
    const result = resolveLocatedArea({
      coords: { longitude: 120.55, latitude: 16.45 },
      barangayFeatures: [
        {
          geometry: { type: "Polygon", coordinates: SQUARE },
          properties: {
            geo_level: "SubMun",
            adm4_psgc: 1380601001,
            adm4_en: "Sampaloc",
          },
        },
        {
          geometry: { type: "Polygon", coordinates: SQUARE },
          properties: {
            geo_level: "Bgy",
            adm4_psgc: 1380601395,
            adm4_en: "Barangay 395",
          },
        },
      ],
      cityFeatures: [],
      currentUtilityId: "meralco",
    });
    expect(result?.homeArea.pcode).toBe("1380601395");
    expect(result?.homeArea.labels.primary).toBe("Barangay 395");
  });

  it("zero-pads leading-zero numeric PSGCs and falls back to barangay adm3_psgc for names", () => {
    const result = resolveLocatedArea({
      coords: { longitude: 120.55, latitude: 16.45 },
      barangayFeatures: [
        {
          geometry: { type: "Polygon", coordinates: SQUARE },
          properties: {
            adm4_psgc: 500503002,
            adm4_en: "Alobo",
            adm3_psgc: 500503000,
          },
        },
      ],
      cityFeatures: [],
      cityNames: { "0500503000": "Daraga" },
      provinceNames: { "0500500000": "Albay" },
      currentUtilityId: "beneco",
    });
    expect(result).toEqual({
      homeArea: {
        pcode: "0500503002",
        labels: {
          primary: "Alobo",
          secondary: "Daraga, Albay",
        },
        utilityId: "aleco",
      },
      utilityId: "aleco",
    });
  });
});
