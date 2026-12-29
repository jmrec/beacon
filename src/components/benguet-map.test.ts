import { describe, expect, it, vi } from "vitest";
import { tilePsgcFor } from "../lib/psgc.ts";
import { getUtilityGeoData } from "../outages/geo-bundle.ts";
import { getUtility } from "../outages/utilities.ts";
import {
  addBenguetSource,
  BENGUET_BOUNDS,
  boundsForUtility,
  cityNameFor,
  PHILIPPINES_BOUNDS,
  provinceNameFor,
  utilityFilterForLevel,
} from "./benguet-map.ts";

describe("benguet-map", () => {
  it("resolves every ALECO municipality and province", () => {
    const aleco = getUtility("aleco");
    expect(aleco).toBeDefined();
    const geo = getUtilityGeoData("aleco");
    for (const pcode of aleco?.municipalities ?? []) {
      expect(cityNameFor(pcode, geo.cityNames)).toBeTruthy();
    }
    expect(provinceNameFor("0500501000", geo.provinceNames)).toBe("Albay");
    expect(
      provinceNameFor("1401101000", getUtilityGeoData("beneco").provinceNames),
    ).toBe("Benguet");
  });

  it("resolves city names across utilities without the full gazetteer", () => {
    const cityNames = {
      ...getUtilityGeoData("beneco").cityNames,
      ...getUtilityGeoData("veco").cityNames,
      ...getUtilityGeoData("meralco").cityNames,
      ...getUtilityGeoData("penelco").cityNames,
    };
    expect(cityNameFor("1430300001", cityNames)).toBe("Baguio City");
    expect(cityNameFor("0730600028", cityNames)).toBeTruthy();
    expect(cityNameFor("1381300001", cityNames)).toBe("Quezon City");
    expect(cityNameFor("0300803001", cityNames)).toBeTruthy();
  });

  it("computes utility bounds from area bounds", () => {
    expect(
      boundsForUtility("aleco", getUtilityGeoData("aleco").bounds),
    ).toEqual([
      [123.280548, 12.986185],
      [124.220111, 13.523255],
    ]);
  });

  it("falls back to Benguet when bounds are missing or unknown", () => {
    expect(boundsForUtility("unknown")).toEqual(BENGUET_BOUNDS);
    expect(boundsForUtility("unknown", {})).toEqual(BENGUET_BOUNDS);
    expect(boundsForUtility("aleco")).toEqual(BENGUET_BOUNDS);
    expect(boundsForUtility("aleco", { "0500500000": [1, 2, 3, 4] })).toEqual(
      BENGUET_BOUNDS,
    );
  });

  it("looks up bounds for tile-normalized Sulu PSGCs", () => {
    expect(
      boundsForUtility("suleco", { "0906601000": [120, 5, 121, 6] }),
    ).toEqual([
      [120, 5],
      [121, 6],
    ]);
  });

  it("unlocks the whole Philippines", () => {
    expect(PHILIPPINES_BOUNDS).toEqual([
      [116.5, 4.5],
      [127.0, 21.5],
    ]);
  });

  it("filters barangay and city levels to the utility's municipalities", () => {
    const expectedBeneco = [
      1401101000, 1401103000, 1401104000, 1401105000, 1401106000, 1401107000,
      1401108000, 1401109000, 1401110000, 1401111000, 1401112000, 1401113000,
      1401114000, 1430300000,
    ];
    expect(utilityFilterForLevel("beneco", "city")).toEqual([
      "in",
      ["get", "adm3_psgc"],
      ["literal", expectedBeneco],
    ]);
    expect(utilityFilterForLevel("beneco", "barangay")).toEqual([
      "all",
      ["in", ["get", "adm3_psgc"], ["literal", expectedBeneco]],
      ["!=", ["get", "geo_level"], "SubMun"],
    ]);
    const aleco = getUtility("aleco")?.municipalities ?? [];
    expect(utilityFilterForLevel("aleco", "city")).toEqual([
      "in",
      ["get", "adm3_psgc"],
      ["literal", aleco.map(Number)],
    ]);
  });

  it("filters province level to the utility's unique provinces", () => {
    expect(utilityFilterForLevel("beneco", "province")).toEqual([
      "in",
      ["get", "adm2_psgc"],
      ["literal", [1401100000, 1430300000]],
    ]);
    expect(utilityFilterForLevel("aleco", "province")).toEqual([
      "in",
      ["get", "adm2_psgc"],
      ["literal", [500500000]],
    ]);
  });

  it("includes NCR districts for Meralco at province level", () => {
    const filter = utilityFilterForLevel("meralco", "province");
    const literal = (filter as unknown as unknown[])[2] as [string, number[]];
    const ids = literal[1];
    for (const district of [1303900000, 1307400000, 1307500000, 1307600000]) {
      expect(ids).toContain(district);
    }
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("uses tile-normalized Sulu PSGCs for city and barangay filters", () => {
    const suleco = getUtility("suleco")?.municipalities ?? [];
    const expected = suleco.map((pcode) => Number(tilePsgcFor(pcode)));
    expect(expected.length).toBeGreaterThan(0);
    expect(
      expected.every((id) => String(id).padStart(10, "0").startsWith("09066")),
    ).toBe(true);
    expect(utilityFilterForLevel("suleco", "city")).toEqual([
      "in",
      ["get", "adm3_psgc"],
      ["literal", expected],
    ]);
    expect(utilityFilterForLevel("suleco", "barangay")).toEqual([
      "all",
      ["in", ["get", "adm3_psgc"], ["literal", expected]],
      ["!=", ["get", "geo_level"], "SubMun"],
    ]);
  });

  it("skips adding the source when it already exists", () => {
    const map = {
      getSource: vi.fn(() => ({ type: "vector" })),
      addSource: vi.fn(),
    };
    addBenguetSource(map as never);
    expect(map.addSource).not.toHaveBeenCalled();
  });

  it("matches nothing for an unknown utility", () => {
    expect(utilityFilterForLevel("unknown", "barangay")).toEqual([
      "==",
      ["get", "adm3_psgc"],
      -1,
    ]);
    expect(utilityFilterForLevel("unknown", "province")).toEqual([
      "==",
      ["get", "adm2_psgc"],
      -1,
    ]);
  });
});
