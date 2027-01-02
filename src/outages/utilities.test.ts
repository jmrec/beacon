import { describe, expect, it } from "vitest";
import { isPsgc } from "../lib/psgc.ts";
import tiles from "./crosswalk/tile-barangays.json";
import {
  ALL_UTILITIES_ID,
  DEFAULT_UTILITY_ID,
  filterActiveUtilities,
  getUtility,
  listActiveUtilities,
  listPolledUtilities,
  loadUtilities,
  outageRecordOf,
  type UtilityConfig,
  updatesPausedSince,
  utilityConfigSchema,
} from "./utilities.ts";

describe("outageRecordOf", () => {
  it("is complete only for BENECO's direct feed", () => {
    expect(
      listActiveUtilities()
        .filter((u) => outageRecordOf(u.id) === "complete")
        .map((u) => u.id),
    ).toEqual(["beneco"]);
  });

  it("is partial for the all-utilities scope and unknown ids", () => {
    expect(outageRecordOf(ALL_UTILITIES_ID)).toBe("partial");
    expect(outageRecordOf("nope")).toBe("partial");
  });
});

describe("paused sources", () => {
  it("polls only BENECO while keeping every utility listed", () => {
    expect(listPolledUtilities().map((u) => u.id)).toEqual(["beneco"]);
    expect(listActiveUtilities().length).toBeGreaterThan(1);
    expect(updatesPausedSince("beneco")).toBeNull();
    expect(updatesPausedSince("aleco")).toBeInstanceOf(Date);
  });
});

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

  it("loads all 133 active utilities with expected core capabilities and municipality counts", () => {
    const active = listActiveUtilities();
    expect(active).toHaveLength(133);
    const expected = [
      {
        id: "beneco",
        capabilities: { feeders: true, unscheduled: true },
        municipalities: 14,
      },
      {
        id: "aleco",
        capabilities: { feeders: false, unscheduled: true },
        municipalities: 18,
      },
      {
        id: "iseco",
        capabilities: { feeders: false, unscheduled: true },
        municipalities: 34,
      },
      {
        id: "ficelco",
        capabilities: { feeders: false, unscheduled: true },
        municipalities: 11,
      },
      {
        id: "capelco",
        capabilities: { feeders: false, unscheduled: true },
        municipalities: 17,
      },
      {
        id: "guimelco",
        capabilities: { feeders: false, unscheduled: true },
        municipalities: 5,
      },
      {
        id: "veco",
        capabilities: { feeders: false, unscheduled: true },
        municipalities: 8,
      },
      {
        id: "meralco",
        capabilities: { feeders: false, unscheduled: true },
        municipalities: 123,
      },
      {
        id: "penelco",
        capabilities: { feeders: false, unscheduled: true },
        municipalities: 12,
      },
      {
        id: "abreco",
        capabilities: { feeders: false, unscheduled: true },
        municipalities: 27,
      },
      {
        id: "casureco-ii",
        capabilities: { feeders: false, unscheduled: true },
        municipalities: 10,
      },
      {
        id: "dagupan-electric",
        capabilities: { feeders: false, unscheduled: true },
        municipalities: 6,
      },
      {
        id: "leyeco-v",
        capabilities: { feeders: false, unscheduled: true },
        municipalities: 12,
      },
      {
        id: "norsamelco",
        capabilities: { feeders: false, unscheduled: true },
        municipalities: 24,
      },
      {
        id: "pelco-i",
        capabilities: { feeders: false, unscheduled: true },
        municipalities: 6,
      },
      {
        id: "pelco-ii",
        capabilities: { feeders: false, unscheduled: true },
        municipalities: 7,
      },
      {
        id: "quezelco-i",
        capabilities: { feeders: false, unscheduled: true },
        municipalities: 22,
      },
      {
        id: "quezelco-ii",
        capabilities: { feeders: false, unscheduled: true },
        municipalities: 7,
      },
    ];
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

const validUtility: UtilityConfig = {
  id: "sample",
  name: "Sample Electric",
  shortName: "SAMPLE",
  sourceType: "brownoutba",
  providerSlug: "sample",
  municipalities: ["1401101000"],
  capabilities: { feeders: false, unscheduled: true },
  schedule: "*/15 * * * *",
  active: true,
  provenance: { source: "test", verifiedAt: "2026-01-01" },
};

describe("utility catalog helpers", () => {
  it("uses a distinct all-utilities sentinel and loads the whole catalog", () => {
    expect(ALL_UTILITIES_ID).toBe("*");
    expect(loadUtilities()).toHaveLength(133);
    expect(listActiveUtilities()).toHaveLength(133);
  });

  it("filters inactive utilities without exempting BENECO", () => {
    const inactiveBeneco: UtilityConfig = {
      ...validUtility,
      id: "beneco",
      providerSlug: "beneco",
      active: false,
    };
    const activeAleco: UtilityConfig = {
      ...validUtility,
      id: "aleco",
      providerSlug: "aleco",
      active: true,
    };
    expect(filterActiveUtilities([inactiveBeneco, activeAleco])).toEqual([
      activeAleco,
    ]);
  });
});

describe("utility config validation", () => {
  it("accepts a valid configuration and conditional provider slugs", () => {
    expect(utilityConfigSchema.parse(validUtility)).toEqual(validUtility);
    expect(
      utilityConfigSchema.parse({
        ...validUtility,
        sourceType: "beneco-adms",
        providerSlug: undefined,
      }),
    ).toMatchObject({ sourceType: "beneco-adms" });
  });

  it.each([
    ["non-PSGC municipality", { municipalities: ["123"] }],
    ["empty municipalities", { municipalities: [] }],
    ["missing brownoutba provider slug", { providerSlug: undefined }],
  ])("rejects %s", (_label, override) => {
    expect(() =>
      utilityConfigSchema.parse({ ...validUtility, ...override }),
    ).toThrow();
  });
});
