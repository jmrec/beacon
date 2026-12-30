import { describe, expect, it } from "vitest";
import { buildAreaSearchIndex, searchAreaCatalog } from "./area-search.ts";

describe("searchAreaCatalog", () => {
  it("returns nothing for a blank query", async () => {
    await expect(searchAreaCatalog("")).resolves.toEqual([]);
    await expect(searchAreaCatalog("   ")).resolves.toEqual([]);
  });

  it("finds a province with the utility that serves it", async () => {
    const results = await searchAreaCatalog("Benguet");
    expect(results[0]).toEqual({
      level: "province",
      pcode: "1401100000",
      labels: { primary: "Benguet" },
      utilityIds: ["beneco"],
    });
  });

  it("finds a city with its province as secondary", async () => {
    expect((await searchAreaCatalog("Bakun"))[0]).toEqual({
      level: "city",
      pcode: "1401103000",
      labels: { primary: "Bakun", secondary: "Benguet" },
      utilityIds: ["beneco"],
    });
  });

  it("finds a barangay with its city and province", async () => {
    expect((await searchAreaCatalog("Gambang"))[0]).toEqual({
      level: "barangay",
      pcode: "1401103005",
      labels: { primary: "Gambang", secondary: "Bakun", tertiary: "Benguet" },
      utilityIds: ["beneco"],
    });
  });

  it("finds areas served by other utilities", async () => {
    expect((await searchAreaCatalog("Baclayon"))[0]).toEqual({
      level: "barangay",
      pcode: "0500501001",
      labels: { primary: "Baclayon", secondary: "Bacacay", tertiary: "Albay" },
      utilityIds: ["aleco"],
    });
    expect((await searchAreaCatalog("Quezon City"))[0]).toEqual({
      level: "city",
      pcode: "1381300000",
      labels: { primary: "Quezon City" },
      utilityIds: ["meralco"],
    });
    expect((await searchAreaCatalog("Cabangahan"))[0]).toEqual({
      level: "barangay",
      pcode: "0702219001",
      labels: {
        primary: "Cabangahan",
        secondary: "Consolacion",
        tertiary: "Cebu",
      },
      utilityIds: ["veco"],
    });
  });

  it("ranks a city ahead of the barangays in its place", async () => {
    const results = await searchAreaCatalog("bakun");
    expect(results.map((r) => r.pcode)).toEqual([
      "1401103000",
      "1401103001",
      "1401103002",
      "1401103004",
      "1401103005",
      "1401103007",
      "1401103009",
      "1401103010",
    ]);
  });

  it("respects the limit and returns unique pcodes", async () => {
    const all = await searchAreaCatalog("a", 25);
    expect(all.length).toBeGreaterThan(3);
    expect(await searchAreaCatalog("a", 3)).toEqual(all.slice(0, 3));
    expect(await searchAreaCatalog("a")).toHaveLength(10);
    const pcodes = all.map((r) => r.pcode);
    expect(new Set(pcodes).size).toBe(pcodes.length);
  });
});

describe("buildAreaSearchIndex", () => {
  const gazetteer = {
    psgcVersion: "test",
    provinces: { "0305400000": "Pampanga" },
    cities: { "0305405000": "Candaba" },
    barangays: [
      {
        pcode: "0305405001",
        barangay: "Test",
        cityPcode: "0305405000",
        city: "Candaba",
      },
    ],
  };
  const utilities = [
    { id: "meralco", municipalities: ["0305405000"], active: true },
    { id: "pelco-i", municipalities: ["0305405000"], active: true },
    { id: "inactive", municipalities: ["0305405000"], active: false },
  ];

  it("lists every active utility serving the area and skips inactive ones", () => {
    const index = buildAreaSearchIndex(gazetteer, utilities);
    expect(index.search("Candaba")).toEqual([
      {
        level: "city",
        pcode: "0305405000",
        labels: { primary: "Candaba", secondary: "Pampanga" },
        utilityIds: ["meralco", "pelco-i"],
      },
      {
        level: "barangay",
        pcode: "0305405001",
        labels: {
          primary: "Test",
          secondary: "Candaba",
          tertiary: "Pampanga",
        },
        utilityIds: ["meralco", "pelco-i"],
      },
    ]);
    expect(index.search("Pampanga")).toEqual([
      {
        level: "province",
        pcode: "0305400000",
        labels: { primary: "Pampanga" },
        utilityIds: ["meralco", "pelco-i"],
      },
      {
        level: "city",
        pcode: "0305405000",
        labels: { primary: "Candaba", secondary: "Pampanga" },
        utilityIds: ["meralco", "pelco-i"],
      },
    ]);
    expect(index.search("Candaba").some((r) => r.level === "province")).toBe(
      false,
    );
  });

  it("lists utilities in the order they are given", () => {
    const index = buildAreaSearchIndex(gazetteer, [utilities[1], utilities[0]]);
    expect(index.search("Candaba")[0].utilityIds).toEqual([
      "pelco-i",
      "meralco",
    ]);
  });

  it("folds case and diacritics in queries and names", () => {
    const index = buildAreaSearchIndex(
      {
        psgcVersion: "test",
        provinces: { "0305400000": "Pampanga" },
        cities: { "0305405000": "Candaba" },
        barangays: [
          {
            pcode: "0305405001",
            barangay: "Peña",
            cityPcode: "0305405000",
            city: "Candaba",
          },
        ],
      },
      [{ id: "meralco", municipalities: ["0305405000"], active: true }],
    );
    expect(index.search("pena")[0]).toEqual({
      level: "barangay",
      pcode: "0305405001",
      labels: { primary: "Peña", secondary: "Candaba", tertiary: "Pampanga" },
      utilityIds: ["meralco"],
    });
  });
});
