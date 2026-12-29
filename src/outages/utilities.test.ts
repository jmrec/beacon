import { describe, expect, it } from "vitest";
import { isPsgc } from "../lib/psgc.ts";
import tiles from "./crosswalk/tile-barangays.json";
import {
  DEFAULT_UTILITY_ID,
  getUtility,
  listActiveUtilities,
  loadUtilities,
} from "./utilities.ts";

describe("utility franchise registry", () => {
  it("loads valid configs with 10-digit PSGC municipalities", () => {
    const utilities = loadUtilities();
    expect(utilities.length).toBeGreaterThan(0);
    expect(new Set(utilities.map((u) => u.id)).size).toBe(utilities.length);
    for (const utility of utilities) {
      expect(utility.municipalities.length).toBeGreaterThan(0);
      for (const code of utility.municipalities) {
        expect(isPsgc(code)).toBe(true);
      }
    }
  });

  it("seeds BENECO as the default active utility", () => {
    expect(DEFAULT_UTILITY_ID).toBe("beneco");
    const beneco = getUtility("beneco");
    expect(beneco).toMatchObject({
      id: "beneco",
      shortName: "BENECO",
      sourceType: "beneco-adms",
      capabilities: { feeders: true, unscheduled: true },
      schedule: "*/5 * * * *",
      active: true,
    });
    expect(listActiveUtilities().map((u) => u.id)).toContain("beneco");
    expect(getUtility("missing")).toBeUndefined();
  });

  it("loads all seven active utilities with expected capabilities and municipality counts", () => {
    const expected = [
      {
        id: "beneco",
        capabilities: { feeders: true, unscheduled: true },
        municipalities: 14,
      },
      {
        id: "aleco",
        capabilities: { feeders: false, unscheduled: false },
        municipalities: 18,
      },
      {
        id: "iseco",
        capabilities: { feeders: false, unscheduled: false },
        municipalities: 34,
      },
      {
        id: "ficelco",
        capabilities: { feeders: false, unscheduled: false },
        municipalities: 11,
      },
      {
        id: "capelco",
        capabilities: { feeders: false, unscheduled: false },
        municipalities: 17,
      },
      {
        id: "guimelco",
        capabilities: { feeders: false, unscheduled: false },
        municipalities: 5,
      },
      {
        id: "veco",
        capabilities: { feeders: false, unscheduled: false },
        municipalities: 8,
      },
      {
        id: "meralco",
        capabilities: { feeders: false, unscheduled: false },
        municipalities: 123,
      },
      {
        id: "penelco",
        capabilities: { feeders: false, unscheduled: false },
        municipalities: 12,
      },
    ];
    expect(listActiveUtilities().map((utility) => utility.id)).toEqual(
      expected.map((utility) => utility.id),
    );
    for (const item of expected) {
      const utility = getUtility(item.id);
      expect(utility).toMatchObject({
        id: item.id,
        active: true,
        capabilities: item.capabilities,
      });
      expect(utility?.municipalities).toHaveLength(item.municipalities);
    }
  });

  it("covers all 14 Benguet and Baguio municipalities from the boundary tiles", () => {
    const beneco = getUtility("beneco");
    expect(beneco).toBeDefined();
    const tileMunicipalities = [
      ...new Set(tiles.map((tile) => tile.cityPcode)),
    ].sort();
    expect(tileMunicipalities).toHaveLength(14);
    expect([...(beneco?.municipalities ?? [])].sort()).toEqual(
      tileMunicipalities,
    );
  });
});
