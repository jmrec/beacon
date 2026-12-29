import { describe, expect, it, vi } from "vitest";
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
    for (const pcode of aleco?.municipalities ?? []) {
      expect(cityNameFor(pcode)).toBeTruthy();
    }
    expect(provinceNameFor("0500501000")).toBe("Albay");
    expect(provinceNameFor("1401101000")).toBe("Benguet");
  });

  it("resolves city names across utilities without the full gazetteer", () => {
    expect(cityNameFor("1430300001")).toBe("Baguio City");
    expect(cityNameFor("0730600028")).toBeTruthy();
    expect(cityNameFor("1381300001")).toBe("Quezon City");
    expect(cityNameFor("0300803001")).toBeTruthy();
  });

  it("computes utility bounds from area bounds", () => {
    expect(boundsForUtility("aleco")).toEqual([
      [123.280548, 12.986185],
      [124.220111, 13.523255],
    ]);
  });

  it("falls back to Benguet for an unknown utility", () => {
    expect(boundsForUtility("unknown")).toEqual(BENGUET_BOUNDS);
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
    for (const level of ["barangay", "city"] as const) {
      expect(utilityFilterForLevel("beneco", level)).toEqual([
        "in",
        ["get", "adm3_psgc"],
        ["literal", expectedBeneco],
      ]);
    }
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
      ["literal", [1401100000]],
    ]);
    expect(utilityFilterForLevel("aleco", "province")).toEqual([
      "in",
      ["get", "adm2_psgc"],
      ["literal", [500500000]],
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
