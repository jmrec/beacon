import { describe, expect, it } from "vitest";
import { pcodeAtLevel, psgcToTileId, tilePsgcFor } from "../lib/psgc.ts";
import { listActiveUtilities } from "../outages/utilities.ts";
import type {
  UtilitiesOverview,
  UtilityOverviewItem,
} from "../outages/utilities-overview.ts";
import {
  allUtilityMunicipalityTileIds,
  allUtilityProvinceTileIds,
  nationalCountGeoJson,
  nationalFillColorExpression,
  resolveNationalUtilityId,
  resolveNationalUtilityIds,
  resolveTileUtilityId,
  utilitiesByMunicipalityTileId,
  utilitiesByProvinceTileId,
  utilityByMunicipalityTileId,
} from "./national-map.ts";

function overview(utilities: UtilityOverviewItem[]): UtilitiesOverview {
  return {
    period: "today",
    generatedAt: "2026-12-29T04:00:00.000Z",
    utilities,
    totals: {
      utilities: utilities.length,
      utilitiesWithNotices: utilities.filter((u) => u.counts.total > 0).length,
      notices: utilities.reduce((sum, u) => sum + u.counts.total, 0),
      ongoing: utilities.reduce((sum, u) => sum + u.counts.ongoing, 0),
    },
  };
}

function item(
  overrides: Partial<UtilityOverviewItem> = {},
): UtilityOverviewItem {
  return {
    id: "utility",
    shortName: "UTIL",
    name: "Utility Cooperative",
    island: "luzon",
    municipalityCount: 1,
    capabilities: { feeders: true, unscheduled: true },
    counts: { total: 0, ongoing: 0, scheduled: 0, unscheduled: 0 },
    center: [120.5, 16.5],
    ...overrides,
  };
}

function overlappingMunicipality(): { pcode: string; utilities: string[] } {
  const byPcode = new Map<string, string[]>();
  for (const utility of listActiveUtilities()) {
    for (const pcode of utility.municipalities) {
      const serving = byPcode.get(pcode) ?? [];
      if (!serving.includes(utility.id)) serving.push(utility.id);
      byPcode.set(pcode, serving);
    }
  }
  const found = [...byPcode].find(([, serving]) => serving.length > 1);
  if (!found) throw new Error("expected a shared municipality in the registry");
  return { pcode: found[0], utilities: found[1] };
}

function overlappingProvince(): { pcode: string; utilities: string[] } {
  const byPcode = new Map<string, string[]>();
  for (const utility of listActiveUtilities()) {
    for (const muni of utility.municipalities) {
      const pcode = pcodeAtLevel(muni, "province");
      if (!pcode) continue;
      const serving = byPcode.get(pcode) ?? [];
      if (!serving.includes(utility.id)) serving.push(utility.id);
      byPcode.set(pcode, serving);
    }
  }
  const found = [...byPcode].find(([, serving]) => serving.length > 1);
  if (!found) throw new Error("expected a shared province in the registry");
  return { pcode: found[0], utilities: found[1] };
}

function countColor(
  expression: ReturnType<typeof nationalFillColorExpression>,
  tileId: number,
): unknown {
  const parts = expression as unknown as unknown[];
  for (let index = 2; index < parts.length - 1; index += 2) {
    if (parts[index] === tileId) return parts[index + 1];
  }
  return parts[parts.length - 1];
}

describe("utilityByMunicipalityTileId", () => {
  it("maps each municipality to the first utility in registry order", () => {
    const utilities = [
      { id: "first", municipalities: ["1401101000", "1401103000"] },
      { id: "second", municipalities: ["1401103000", "1401104000"] },
    ];
    const map = utilityByMunicipalityTileId(utilities);
    expect(map.get(psgcToTileId("1401101000"))).toBe("first");
    expect(map.get(psgcToTileId("1401103000"))).toBe("first");
    expect(map.get(psgcToTileId("1401104000"))).toBe("second");
    expect(map.size).toBe(3);
  });

  it("covers every active utility municipality by default", () => {
    const registry = listActiveUtilities();
    expect(registry.map((u) => u.id)).toContain("beneco");
    expect(registry.map((u) => u.id)).toContain("meralco");
    const map = utilityByMunicipalityTileId();
    for (const utility of registry) {
      for (const pcode of utility.municipalities) {
        expect(map.has(psgcToTileId(tilePsgcFor(pcode)))).toBe(true);
      }
    }
  });
});

describe("allUtilityMunicipalityTileIds", () => {
  it("returns unique tile IDs in first-seen order", () => {
    const utilities = [
      { id: "first", municipalities: ["1401101000", "1401103000"] },
      { id: "second", municipalities: ["1401103000", "1401104000"] },
    ];
    expect(allUtilityMunicipalityTileIds(utilities)).toEqual([
      1401101000, 1401103000, 1401104000,
    ]);
  });

  it("has no duplicates across the active registry", () => {
    const ids = allUtilityMunicipalityTileIds();
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThanOrEqual(listActiveUtilities().length);
  });

  it("includes shared municipalities served by multiple active utilities", () => {
    const overlapping = overlappingMunicipality();
    expect(
      utilitiesByMunicipalityTileId().get(psgcToTileId(overlapping.pcode))
        ?.length,
    ).toBeGreaterThan(1);
  });
});

describe("allUtilityProvinceTileIds", () => {
  it("returns unique province tile IDs in first-seen order", () => {
    const utilities = [
      { id: "first", municipalities: ["1401101000", "1401103000"] },
      { id: "second", municipalities: ["1401103000", "1401201000"] },
    ];
    expect(allUtilityProvinceTileIds(utilities)).toEqual([
      1401100000, 1401200000,
    ]);
  });

  it("has no duplicates across the active registry", () => {
    const ids = allUtilityProvinceTileIds();
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([...utilitiesByProvinceTileId().keys()]);
    expect(ids.length).toBeGreaterThan(0);
  });
});

describe("utilitiesByProvinceTileId", () => {
  it("maps each province to every serving utility in registry order, deduped", () => {
    const utilities = [
      { id: "first", municipalities: ["1401101000", "1401103000"] },
      { id: "second", municipalities: ["1401103000", "1401201000"] },
      { id: "third", municipalities: ["1401104000"] },
    ];
    const map = utilitiesByProvinceTileId(utilities);
    expect(map.get(psgcToTileId("1401100000"))).toEqual([
      "first",
      "second",
      "third",
    ]);
    expect(map.get(psgcToTileId("1401200000"))).toEqual(["second"]);
    expect(map.size).toBe(2);
  });

  it("returns multiple utilities for an overlapping province", () => {
    const { pcode, utilities } = overlappingProvince();
    const map = utilitiesByProvinceTileId();
    expect(map.get(psgcToTileId(pcode))).toEqual(utilities);
    expect(utilities.length).toBeGreaterThan(1);
  });

  it("maps NCR districts to Meralco at province level", () => {
    const map = utilitiesByProvinceTileId();
    for (const district of [
      "1303900000",
      "1307400000",
      "1307500000",
      "1307600000",
    ]) {
      expect(map.get(psgcToTileId(district))).toEqual(["meralco"]);
    }
  });

  it("maps Sulu province to Suleco and Siaselco using the tile PSGC", () => {
    const map = utilitiesByProvinceTileId();
    const serving = map.get(psgcToTileId("0906600000"));
    expect(serving).toEqual(expect.arrayContaining(["suleco", "siaselco"]));
    expect(serving).toHaveLength(2);
    expect(map.has(psgcToTileId("1906600000"))).toBe(false);
  });
});

describe("utilitiesByMunicipalityTileId", () => {
  it("maps shared municipalities to every serving utility in registry order", () => {
    const utilities = [
      { id: "first", municipalities: ["1401101000", "1401103000"] },
      { id: "second", municipalities: ["1401103000", "1401104000"] },
      { id: "third", municipalities: ["1401103000"] },
    ];
    const map = utilitiesByMunicipalityTileId(utilities);
    expect(map.get(psgcToTileId("1401101000"))).toEqual(["first"]);
    expect(map.get(psgcToTileId("1401103000"))).toEqual([
      "first",
      "second",
      "third",
    ]);
    expect(map.get(psgcToTileId("1401104000"))).toEqual(["second"]);
  });

  it("returns multiple utilities for an overlapping municipality", () => {
    const { pcode, utilities } = overlappingMunicipality();
    const map = utilitiesByMunicipalityTileId();
    expect(map.get(psgcToTileId(pcode))).toEqual(utilities);
    expect(utilities.length).toBeGreaterThan(1);
  });

  it("normalizes Sulu municipalities to tile PSGCs", () => {
    const byMunicipality = utilitiesByMunicipalityTileId();
    expect(byMunicipality.get(psgcToTileId("0906601000"))).toEqual(["suleco"]);
    expect(byMunicipality.get(psgcToTileId("0906612000"))).toEqual([
      "siaselco",
    ]);
    const primary = utilityByMunicipalityTileId();
    expect(primary.get(psgcToTileId("0906601000"))).toBe("suleco");
    expect(primary.get(psgcToTileId("0906612000"))).toBe("siaselco");
    const ids = allUtilityMunicipalityTileIds();
    expect(ids).toContain(psgcToTileId("0906601000"));
    expect(ids).not.toContain(psgcToTileId("1906601000"));
  });
});

describe("resolveTileUtilityId", () => {
  const utilities = [
    { id: "first", municipalities: ["1401101000", "1401103000"] },
    { id: "second", municipalities: ["1401103000"] },
  ];
  const tileId = psgcToTileId("1401103000");
  const map = utilitiesByMunicipalityTileId(utilities);

  it("picks the serving utility with active notices", () => {
    const data = overview([
      item({
        id: "first",
        counts: { total: 0, ongoing: 0, scheduled: 0, unscheduled: 0 },
      }),
      item({
        id: "second",
        counts: { total: 4, ongoing: 1, scheduled: 3, unscheduled: 1 },
      }),
    ]);
    expect(resolveTileUtilityId(tileId, data, map)).toBe("second");
  });

  it("picks the highest notice count when several utilities have notices", () => {
    const data = overview([
      item({
        id: "first",
        counts: { total: 2, ongoing: 0, scheduled: 2, unscheduled: 0 },
      }),
      item({
        id: "second",
        counts: { total: 5, ongoing: 1, scheduled: 4, unscheduled: 1 },
      }),
    ]);
    expect(resolveTileUtilityId(tileId, data, map)).toBe("second");
  });

  it("falls back to the first serving utility when none has notices", () => {
    const data = overview([
      item({
        id: "first",
        counts: { total: 0, ongoing: 0, scheduled: 0, unscheduled: 0 },
      }),
      item({
        id: "second",
        counts: { total: 0, ongoing: 0, scheduled: 0, unscheduled: 0 },
      }),
    ]);
    expect(resolveTileUtilityId(tileId, data, map)).toBe("first");
    expect(resolveTileUtilityId(tileId, undefined, map)).toBe("first");
  });
});

describe("resolveNationalUtilityId", () => {
  it("resolves a shared province by notices, else the first serving utility", () => {
    const { pcode, utilities: serving } = overlappingProvince();
    const [primary, secondary] = serving;
    if (!primary || !secondary) throw new Error("expected two utilities");
    const tileId = psgcToTileId(pcode);
    const counts = (total: number) => ({
      total,
      ongoing: 0,
      scheduled: total,
      unscheduled: 0,
    });
    const active = overview([
      item({ id: primary, counts: counts(0) }),
      item({ id: secondary, counts: counts(4) }),
    ]);
    expect(
      resolveNationalUtilityId({ adm2_psgc: tileId }, "province", active),
    ).toBe(secondary);
    const quiet = overview([
      item({ id: primary, counts: counts(0) }),
      item({ id: secondary, counts: counts(0) }),
    ]);
    expect(
      resolveNationalUtilityId({ adm2_psgc: tileId }, "province", quiet),
    ).toBe(primary);
    expect(
      resolveNationalUtilityId({ adm2_psgc: tileId }, "province", undefined),
    ).toBe(primary);
    expect(
      resolveNationalUtilityId({ adm3_psgc: tileId }, "province", active),
    ).toBeUndefined();
  });

  it.each([
    "city",
    "barangay",
  ] as const)("resolves %s areas from adm3_psgc", (level) => {
    const { pcode, utilities: serving } = overlappingMunicipality();
    const [primary, secondary] = serving;
    if (!primary || !secondary) throw new Error("expected two utilities");
    const tileId = psgcToTileId(pcode);
    const counts = (total: number) => ({
      total,
      ongoing: 0,
      scheduled: total,
      unscheduled: 0,
    });
    const data = overview([
      item({ id: primary, counts: counts(0) }),
      item({ id: secondary, counts: counts(4) }),
    ]);
    const props =
      level === "barangay"
        ? { adm4_psgc: 1401101001, adm3_psgc: tileId }
        : { adm3_psgc: tileId };
    expect(resolveNationalUtilityId(props, level, data)).toBe(secondary);
    expect(resolveNationalUtilityId(props, level, undefined)).toBe(primary);
  });
});

describe("resolveNationalUtilityIds", () => {
  const counts = (total: number, ongoing = 0) => ({
    total,
    ongoing,
    scheduled: total - ongoing,
    unscheduled: ongoing,
  });

  it("returns every serving utility for Quezon, sorted by notices", () => {
    const props = { adm2_psgc: psgcToTileId("0405600000") };
    const active = overview([
      item({ id: "meralco", counts: counts(1, 1) }),
      item({ id: "quezelco-i", counts: counts(0) }),
      item({ id: "quezelco-ii", counts: counts(3) }),
    ]);
    expect(resolveNationalUtilityIds(props, "province", active)).toEqual([
      "quezelco-ii",
      "meralco",
      "quezelco-i",
    ]);
    expect(resolveNationalUtilityIds(props, "province", undefined)).toEqual([
      "meralco",
      "quezelco-i",
      "quezelco-ii",
    ]);
    const tied = overview([
      item({ id: "meralco", counts: counts(2, 0) }),
      item({ id: "quezelco-i", counts: counts(2, 2) }),
      item({ id: "quezelco-ii", counts: counts(2, 1) }),
    ]);
    expect(resolveNationalUtilityIds(props, "province", tied)).toEqual([
      "quezelco-i",
      "quezelco-ii",
      "meralco",
    ]);
  });

  it("returns every serving utility for a shared municipality, sorted by notices", () => {
    const { pcode, utilities } = overlappingMunicipality();
    const tileId = psgcToTileId(pcode);
    const data = overview(
      utilities.map((id, index) => item({ id, counts: counts(index + 1) })),
    );
    expect(
      resolveNationalUtilityIds({ adm3_psgc: tileId }, "city", data),
    ).toEqual([...utilities].reverse());
    expect(
      resolveNationalUtilityIds({ adm3_psgc: tileId }, "city", undefined),
    ).toEqual(utilities);
  });

  it("returns no utilities for a missing tile", () => {
    expect(resolveNationalUtilityIds({}, "city", undefined)).toEqual([]);
    expect(
      resolveNationalUtilityIds({ adm3_psgc: 0 }, "barangay", undefined),
    ).toEqual([]);
  });

  it("resolves NCR districts to Meralco at province level", () => {
    for (const district of [
      "1303900000",
      "1307400000",
      "1307500000",
      "1307600000",
    ]) {
      expect(
        resolveNationalUtilityIds(
          { adm2_psgc: psgcToTileId(district) },
          "province",
          undefined,
        ),
      ).toEqual(["meralco"]);
    }
  });

  it("resolves Sulu municipalities and province to Suleco and Siaselco", () => {
    expect(
      resolveNationalUtilityIds(
        { adm3_psgc: psgcToTileId("0906601000") },
        "city",
        undefined,
      ),
    ).toEqual(["suleco"]);
    expect(
      resolveNationalUtilityIds(
        { adm3_psgc: psgcToTileId("0906612000") },
        "city",
        undefined,
      ),
    ).toEqual(["siaselco"]);
    const province = resolveNationalUtilityIds(
      { adm2_psgc: psgcToTileId("0906600000") },
      "province",
      undefined,
    );
    expect(province).toEqual(expect.arrayContaining(["suleco", "siaselco"]));
  });
});

describe("nationalFillColorExpression", () => {
  const first = listActiveUtilities()[0];
  const tileId = psgcToTileId(first.municipalities[0] ?? "1401101000");
  const utilityId = utilityByMunicipalityTileId().get(tileId) ?? first.id;

  it.each([
    [0, "#cbd5e1", "#334155"],
    [1, "#f59e0b", "#fbbf24"],
    [3, "#ea580c", "#fb923c"],
    [6, "#dc2626", "#f87171"],
  ])("colors %i notices in light and dark", (total, light, dark) => {
    const data = overview([
      item({
        id: utilityId,
        counts: { total, ongoing: 0, scheduled: total, unscheduled: 0 },
      }),
    ]);
    expect(countColor(nationalFillColorExpression(data, false), tileId)).toBe(
      light,
    );
    expect(countColor(nationalFillColorExpression(data, true), tileId)).toBe(
      dark,
    );
  });

  it("uses the max notice count across overlapping utilities", () => {
    const { pcode, utilities } = overlappingMunicipality();
    const [primary, secondary] = utilities;
    if (!primary || !secondary) throw new Error("expected two utilities");
    const tile = psgcToTileId(pcode);
    const counts = (total: number) => ({
      total,
      ongoing: 0,
      scheduled: total,
      unscheduled: 0,
    });
    const data = overview([
      item({ id: primary, counts: counts(2) }),
      item({ id: secondary, counts: counts(6) }),
    ]);
    expect(countColor(nationalFillColorExpression(data, false), tile)).toBe(
      "#dc2626",
    );
    // And the secondary's lower count still wins over a primary with none.
    const lower = overview([
      item({ id: primary, counts: counts(0) }),
      item({ id: secondary, counts: counts(3) }),
    ]);
    expect(countColor(nationalFillColorExpression(lower, false), tile)).toBe(
      "#ea580c",
    );
  });

  it("matches province tile IDs on adm2_psgc at province level", () => {
    const { pcode, utilities: serving } = overlappingProvince();
    const [primary, secondary] = serving;
    if (!primary || !secondary) throw new Error("expected two utilities");
    const tile = psgcToTileId(pcode);
    const counts = (total: number) => ({
      total,
      ongoing: 0,
      scheduled: total,
      unscheduled: 0,
    });
    const data = overview([
      item({ id: primary, counts: counts(2) }),
      item({ id: secondary, counts: counts(6) }),
    ]);
    const expression = nationalFillColorExpression(data, false, "province");
    expect((expression as unknown as unknown[])[1]).toEqual([
      "get",
      "adm2_psgc",
    ]);
    expect(countColor(expression, tile)).toBe("#dc2626");
    const lower = overview([
      item({ id: primary, counts: counts(0) }),
      item({ id: secondary, counts: counts(3) }),
    ]);
    expect(
      countColor(nationalFillColorExpression(lower, false, "province"), tile),
    ).toBe("#ea580c");
  });

  it.each([
    "city",
    "barangay",
  ] as const)("matches municipality tile IDs on adm3_psgc at %s level", (level) => {
    const expression = nationalFillColorExpression(undefined, false, level);
    expect((expression as unknown as unknown[])[1]).toEqual([
      "get",
      "adm3_psgc",
    ]);
  });

  it("uses the neutral fallback when no overview is loaded", () => {
    const expression = nationalFillColorExpression(undefined, false);
    const parts = expression as unknown as unknown[];
    expect(parts[0]).toBe("match");
    expect(parts[1]).toEqual(["get", "adm3_psgc"]);
    expect(
      countColor(expression, psgcToTileId(first.municipalities[0] ?? "")),
    ).toBe("#cbd5e1");
  });

  it("uses a quieter fallback for areas without a tracked utility", () => {
    const uncovered = psgcToTileId("1130700000");
    expect(
      countColor(nationalFillColorExpression(undefined, false), uncovered),
    ).toBe("#f1f5f9");
    expect(
      countColor(nationalFillColorExpression(undefined, true), uncovered),
    ).toBe("#1e293b");
    const tracked = psgcToTileId(first.municipalities[0] ?? "");
    expect(
      countColor(nationalFillColorExpression(undefined, false), tracked),
    ).toBe("#cbd5e1");
    expect(
      countColor(nationalFillColorExpression(undefined, true), tracked),
    ).toBe("#334155");
  });
});

describe("nationalCountGeoJson", () => {
  it("keeps only utilities with notices and a center", () => {
    const data = overview([
      item({
        id: "active",
        shortName: "ACT",
        name: "Active Electric Cooperative",
        counts: { total: 3, ongoing: 1, scheduled: 2, unscheduled: 1 },
        center: [120.5, 16.4],
      }),
      item({
        id: "quiet",
        counts: { total: 0, ongoing: 0, scheduled: 0, unscheduled: 0 },
        center: [121, 17],
      }),
      item({
        id: "offmap",
        counts: { total: 2, ongoing: 1, scheduled: 1, unscheduled: 1 },
        center: null,
      }),
    ]);
    const collection = nationalCountGeoJson(data);
    expect(collection.type).toBe("FeatureCollection");
    expect(collection.features).toHaveLength(1);
    expect(collection.features[0]?.geometry).toEqual({
      type: "Point",
      coordinates: [120.5, 16.4],
    });
    expect(collection.features[0]?.properties).toEqual({
      utilityId: "active",
      shortName: "ACT",
      name: "Active Electric Cooperative",
      total: 3,
      ongoing: 1,
      scheduled: 2,
      unscheduled: 1,
    });
  });

  it("returns an empty collection without an overview", () => {
    expect(nationalCountGeoJson(undefined)).toEqual({
      type: "FeatureCollection",
      features: [],
    });
  });
});
