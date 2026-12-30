import { describe, expect, it } from "vitest";
import { buildAreaCatalogSeedSql } from "../../scripts/seed-area-catalog.ts";
import {
  buildAreaCatalogRows,
  buildAreaSearchIndex,
  buildFtsQuery,
  createD1AreaSearch,
  searchAreaCatalog,
} from "./area-search.ts";
import { loadPsgcGazetteer } from "./geo-bundle.ts";
import { fakeD1 } from "./store/fake-d1.ts";
import { listActiveUtilities } from "./utilities.ts";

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

describe("buildAreaCatalogRows", () => {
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

  it("builds deduplicated folded rows with rank bonuses", () => {
    expect(buildAreaCatalogRows(gazetteer, utilities)).toEqual([
      {
        pcode: "0305400000",
        level: "province",
        labels: { primary: "Pampanga" },
        foldedPrimary: "pampanga",
        foldedPlace: "",
        utilityIds: ["meralco", "pelco-i"],
        rankBonus: 0,
      },
      {
        pcode: "0305405000",
        level: "city",
        labels: { primary: "Candaba", secondary: "Pampanga" },
        foldedPrimary: "candaba",
        foldedPlace: "pampanga",
        utilityIds: ["meralco", "pelco-i"],
        rankBonus: 0,
      },
      {
        pcode: "0305405001",
        level: "barangay",
        labels: {
          primary: "Test",
          secondary: "Candaba",
          tertiary: "Pampanga",
        },
        foldedPrimary: "test",
        foldedPlace: "candaba",
        utilityIds: ["meralco", "pelco-i"],
        rankBonus: 0.5,
      },
    ]);
  });
});

describe("buildFtsQuery", () => {
  it("quotes each folded token as a prefix term", () => {
    expect(buildFtsQuery("quezon city")).toBe('"quezon"* "city"*');
    expect(buildFtsQuery("or and not near")).toBe(
      '"or"* "and"* "not"* "near"*',
    );
  });

  it("strips punctuation and returns empty for no tokens", () => {
    expect(buildFtsQuery('a"b (c)!')).toBe('"a"* "b"* "c"*');
    expect(buildFtsQuery("   ")).toBe("");
  });
});

async function seededD1(
  gazetteer?: Parameters<typeof buildAreaCatalogRows>[0],
  utilities?: Parameters<typeof buildAreaCatalogRows>[1],
) {
  const fake = fakeD1();
  const resolvedGazetteer = gazetteer ?? (await loadPsgcGazetteer());
  if (!resolvedGazetteer) throw new Error("test gazetteer not loaded");
  const rows = buildAreaCatalogRows(
    resolvedGazetteer,
    utilities ?? listActiveUtilities(),
  );
  fake.sqlite.exec(buildAreaCatalogSeedSql(rows));
  return { fake, rows, search: createD1AreaSearch(fake.executor) };
}

async function paritySetup() {
  const fake = fakeD1();
  const gazetteer = await loadPsgcGazetteer();
  if (!gazetteer) throw new Error("test gazetteer not loaded");
  const utilities = listActiveUtilities();
  const rows = buildAreaCatalogRows(gazetteer, utilities);
  fake.sqlite.exec(buildAreaCatalogSeedSql(rows));
  return {
    fake,
    d1: createD1AreaSearch(fake.executor),
    memory: buildAreaSearchIndex(gazetteer, utilities),
  };
}

describe("D1 FTS5 area search", () => {
  it("matches the in-memory index semantics across query shapes", async () => {
    const { fake, d1, memory } = await paritySetup();
    try {
      const queries = [
        "Quezon City",
        "city quezon",
        "akun",
        "pena",
        "or",
        "and",
        "not",
        "near",
        "a",
      ];
      for (const query of queries) {
        expect(await d1.search(query, 25)).toEqual(memory.search(query, 25));
      }
      expect(await d1.search("akun")).toEqual([]);
      expect(memory.search("akun")).toEqual([]);
      expect((await d1.search("city quezon")).length).toBeGreaterThan(0);
      expect((await d1.search("pena")).length).toBeGreaterThan(0);
      expect((await d1.search("a")).length).toBeGreaterThan(0);
    } finally {
      fake.sqlite.close();
    }
  });

  it("finds provinces, cities, barangays, and multi-word places", async () => {
    const { fake, search } = await seededD1();
    try {
      await expect(search.search("Benguet")).resolves.toContainEqual({
        level: "province",
        pcode: "1401100000",
        labels: { primary: "Benguet" },
        utilityIds: ["beneco"],
      });
      expect((await search.search("Bakun"))[0]).toEqual({
        level: "city",
        pcode: "1401103000",
        labels: { primary: "Bakun", secondary: "Benguet" },
        utilityIds: ["beneco"],
      });
      expect((await search.search("Gambang"))[0]).toEqual({
        level: "barangay",
        pcode: "1401103005",
        labels: { primary: "Gambang", secondary: "Bakun", tertiary: "Benguet" },
        utilityIds: ["beneco"],
      });
      expect((await search.search("Quezon City"))[0]).toEqual({
        level: "city",
        pcode: "1381300000",
        labels: { primary: "Quezon City" },
        utilityIds: ["meralco"],
      });
    } finally {
      fake.sqlite.close();
    }
  });

  it("folds diacritics in D1 queries", async () => {
    const { fake, search } = await seededD1(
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
    try {
      expect(await search.search("pena")).toEqual([
        {
          level: "barangay",
          pcode: "0305405001",
          labels: {
            primary: "Peña",
            secondary: "Candaba",
            tertiary: "Pampanga",
          },
          utilityIds: ["meralco"],
        },
      ]);
    } finally {
      fake.sqlite.close();
    }
  });

  it("treats FTS5 reserved keywords as quoted prefix terms", async () => {
    const { fake, search } = await seededD1();
    try {
      for (const keyword of ["or", "and", "not", "near"]) {
        await expect(search.search(keyword)).resolves.toBeInstanceOf(Array);
      }
    } finally {
      fake.sqlite.close();
    }
  });

  it("ranks a city ahead of the barangays in its place", async () => {
    const { fake, search } = await seededD1();
    try {
      const results = await search.search("bakun");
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
    } finally {
      fake.sqlite.close();
    }
  });

  it("is deterministic across limits", async () => {
    const { fake, search } = await seededD1();
    try {
      const all = await search.search("a", 25);
      expect(all.length).toBeGreaterThan(3);
      expect(await search.search("a", 3)).toEqual(all.slice(0, 3));
      expect(await search.search("a")).toHaveLength(10);
    } finally {
      fake.sqlite.close();
    }
  });

  it("keeps multiple serving utilities in order", async () => {
    const { fake, search } = await seededD1(
      {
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
      },
      [
        { id: "pelco-i", municipalities: ["0305405000"], active: true },
        { id: "meralco", municipalities: ["0305405000"], active: true },
      ],
    );
    try {
      const results = await search.search("Candaba");
      expect(results.map((r) => r.utilityIds)).toEqual([
        ["pelco-i", "meralco"],
        ["pelco-i", "meralco"],
      ]);
    } finally {
      fake.sqlite.close();
    }
  });

  it("returns an empty list for a genuine 0-match on populated D1 without falling back", async () => {
    const { fake, search } = await seededD1();
    try {
      await search.search("Benguet");
      fake.statements.length = 0;
      await expect(search.search("zzzzz")).resolves.toEqual([]);
      expect(fake.statements).toHaveLength(2);
      expect(fake.statements[0]?.sql).toContain("area_catalog_fts MATCH");
      expect(fake.statements[1]?.sql).toContain("SELECT 1 FROM area_catalog");
    } finally {
      fake.sqlite.close();
    }
  });

  it("falls back to the in-memory catalog after previously populated rows are removed", async () => {
    const { fake, search } = await seededD1();
    try {
      expect(await search.search("Benguet")).toEqual(
        await searchAreaCatalog("Benguet"),
      );
      fake.sqlite.exec("DELETE FROM area_catalog");
      fake.statements.length = 0;
      const results = await search.search("Benguet");
      expect(results).toEqual(await searchAreaCatalog("Benguet"));
      expect(results.length).toBeGreaterThan(0);
      expect(fake.statements).toHaveLength(2);
      expect(fake.statements[0]?.sql).toContain("area_catalog_fts MATCH");
      expect(fake.statements[1]?.sql).toContain("SELECT 1 FROM area_catalog");
    } finally {
      fake.sqlite.close();
    }
  });

  it("falls back to the in-memory catalog when D1 is empty or missing the table", async () => {
    const fake = fakeD1();
    try {
      const expected = await searchAreaCatalog("Benguet");
      expect(
        await searchAreaCatalog("Benguet", 10, { d1: fake.executor }),
      ).toEqual(expected);
      expect(fake.statements).toHaveLength(2);
      expect(fake.statements[0]?.sql).toContain("area_catalog_fts MATCH");
      expect(fake.statements[1]?.sql).toContain("SELECT 1 FROM area_catalog");

      fake.statements.length = 0;
      await expect(
        searchAreaCatalog(" ", 10, { d1: fake.executor }),
      ).resolves.toEqual([]);
      expect(fake.statements).toHaveLength(0);
    } finally {
      fake.sqlite.close();
    }

    const missingTable = {
      async query<T>(): Promise<T[]> {
        throw new Error("no such table: area_catalog");
      },
      async batch(): Promise<void> {},
    };
    await expect(
      searchAreaCatalog("Benguet", 10, { d1: missingTable }),
    ).resolves.toEqual(await searchAreaCatalog("Benguet"));
  });
});
