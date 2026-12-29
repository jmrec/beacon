import { describe, expect, it } from "vitest";
import type {
  PsgcGazetteer,
  UtilityGeoSlice,
} from "../src/outages/geo-bundle.ts";
import type { UtilityConfig } from "../src/outages/utilities.ts";
import { buildGeoSlices } from "./slice-geo-bundle.ts";

const gazetteer: PsgcGazetteer = {
  psgcVersion: "Q2_2024",
  provinces: { "1401100000": "Benguet", "0500500000": "Albay" },
  cities: { "1430300000": "Baguio City", "0500503000": "Daraga" },
  barangays: [
    {
      pcode: "1430300002",
      barangay: "Asin",
      cityPcode: "1430300000",
      city: "Baguio City",
    },
    {
      pcode: "0500503002",
      barangay: "Alobo",
      cityPcode: "0500503000",
      city: "Daraga",
    },
  ],
};

const bounds = {
  "1430300000": [120.5, 16.3, 120.7, 16.5],
  "1430300002": [120.55, 16.39, 120.58, 16.41],
  "0500503000": [123.1, 13.1, 123.2, 13.2],
  "0500503002": [123.11, 13.11, 123.12, 13.12],
};

const centroids = {
  censusVintage: 2024,
  hrslVintage: 2020,
  areas: {
    "1430300002": { lon: 120.565, lat: 16.4, method: "hrsl", pop: 10 },
    "0500503002": { lon: 123.115, lat: 13.115, method: "hrsl", pop: 20 },
  },
};

const utility = (
  id: string,
  municipalities: string[],
  active = true,
): UtilityConfig => ({
  id,
  name: id.toUpperCase(),
  shortName: id.toUpperCase(),
  sourceType: "brownoutba",
  providerSlug: id,
  municipalities,
  capabilities: { feeders: false, unscheduled: false },
  schedule: "*/10 * * * *",
  active,
  provenance: { source: "test", verifiedAt: "2026-12-30" },
});

describe("buildGeoSlices", () => {
  it("emits a national index with centers for active utilities", () => {
    const { nationalIndex } = buildGeoSlices({
      gazetteer,
      bounds,
      centroids,
      utilities: [
        utility("beneco", ["1430300000"]),
        utility("aleco", ["0500503000"]),
        utility("inactive", ["0500503000"], false),
      ],
    });

    expect(nationalIndex).toEqual({
      psgcVersion: "Q2_2024",
      cities: gazetteer.cities,
      provinces: gazetteer.provinces,
      utilityCenters: {
        beneco: [120.6, 16.4],
        aleco: [123.15, 13.15],
      },
    });
  });

  it("slices each utility to only its own barangays, bounds, names, and centroids", () => {
    const { utilities } = buildGeoSlices({
      gazetteer,
      bounds,
      centroids,
      utilities: [
        utility("beneco", ["1430300000"]),
        utility("aleco", ["0500503000"]),
      ],
    });

    const beneco = utilities.beneco;
    expect(beneco).toMatchObject({
      utilityId: "beneco",
      psgcVersion: "Q2_2024",
      cityNames: { "1430300000": "Baguio City" },
      provinceNames: { "1401100000": "Benguet" },
      barangays: [gazetteer.barangays[0]],
      bounds: {
        "1430300000": [120.5, 16.3, 120.7, 16.5],
        "1430300002": [120.55, 16.39, 120.58, 16.41],
      },
    });
    expect(beneco.bounds).not.toHaveProperty("0500503002");
    expect(beneco.centroids).toEqual({
      censusVintage: 2024,
      hrslVintage: 2020,
      areas: { "1430300002": centroids.areas["1430300002"] },
    });

    const aleco: UtilityGeoSlice = utilities.aleco;
    expect(aleco.barangays).toEqual([gazetteer.barangays[1]]);
    expect(aleco.cityNames).toEqual({ "0500503000": "Daraga" });
    expect(aleco.provinceNames).toEqual({ "0500500000": "Albay" });
    expect(aleco.bounds).not.toHaveProperty("1430300002");
    expect(Object.keys(aleco.centroids?.areas ?? {})).toEqual(["0500503002"]);
  });

  it("omits centroids when none are provided", () => {
    const { utilities } = buildGeoSlices({
      gazetteer,
      bounds,
      utilities: [utility("beneco", ["1430300000"])],
    });
    expect(utilities.beneco).not.toHaveProperty("centroids");
  });
});
