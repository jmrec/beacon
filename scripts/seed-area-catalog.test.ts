import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AreaCatalogRow } from "../src/outages/area-search.ts";
import { fakeD1 } from "../src/outages/store/fake-d1.ts";
import {
  argValue,
  buildAreaCatalogSeedSql,
  main,
  validateGazetteer,
} from "./seed-area-catalog.ts";

function row(index: number): AreaCatalogRow {
  return {
    pcode: `p-${index}`,
    level: index === 0 ? "city" : "barangay",
    labels:
      index === 0
        ? { primary: "O'Donnell", secondary: "Pampanga" }
        : {
            primary: `Barangay ${index}`,
            secondary: "O'Donnell",
            tertiary: "Pampanga",
          },
    foldedPrimary: index === 0 ? "o donnell" : `barangay ${index}`,
    foldedPlace: index === 0 ? "pampanga" : "o donnell",
    utilityIds: index % 2 === 0 ? ["meralco", "pelco-i"] : ["meralco"],
    rankBonus: index === 0 ? 0 : 0.5,
  };
}

describe("buildAreaCatalogSeedSql", () => {
  it("emits chunked upserts followed by a prune for the seed batch", () => {
    const rows = Array.from({ length: 11 }, (_, index) => row(index));
    const sql = buildAreaCatalogSeedSql(rows, "batch-1");

    expect(sql.startsWith("INSERT INTO area_catalog")).toBe(true);
    const inserts = sql.match(/INSERT INTO area_catalog[\s\S]*?;/g) ?? [];
    expect(inserts).toHaveLength(2);
    expect((inserts[0]?.match(/\('p-/g) ?? []).length).toBe(9);
    expect((inserts[1]?.match(/\('p-/g) ?? []).length).toBe(2);
    expect(sql).toContain("ON CONFLICT(pcode) DO UPDATE SET");
    expect(sql).toContain("'O''Donnell'");
    expect(sql).toContain("NULL");
    expect(sql).toContain(`'["meralco","pelco-i"]'`);
    expect(sql).toContain(", 0.5, 'batch-1')");
    expect(
      sql
        .trimEnd()
        .endsWith(
          "DELETE FROM area_catalog WHERE seed_batch != 'batch-1';",
        ),
    ).toBe(true);
  });

  it("upserts existing rows, prunes removed pcodes, and keeps FTS in sync", () => {
    const fake = fakeD1();
    try {
      fake.sqlite.exec(
        buildAreaCatalogSeedSql(
          [row(0), row(1), row(2)],
          "batch-1",
        ),
      );
      const updated: AreaCatalogRow = {
        ...row(0),
        labels: { primary: "Updated City", secondary: "Pampanga" },
        foldedPrimary: "updated city",
      };
      fake.sqlite.exec(
        buildAreaCatalogSeedSql([updated, row(1)], "batch-2"),
      );

      const rows = fake.sqlite
        .prepare(
          "SELECT pcode, primary_label, seed_batch FROM area_catalog ORDER BY pcode",
        )
        .all() as { pcode: string; primary_label: string; seed_batch: string }[];
      expect(rows).toEqual([
        { pcode: "p-0", primary_label: "Updated City", seed_batch: "batch-2" },
        { pcode: "p-1", primary_label: "Barangay 1", seed_batch: "batch-2" },
      ]);

      const matches = (query: string) =>
        (
          fake.sqlite
            .prepare(
              "SELECT a.pcode FROM area_catalog_fts JOIN area_catalog a ON a.rowid = area_catalog_fts.rowid WHERE area_catalog_fts MATCH ?",
            )
            .all(query) as { pcode: string }[]
        ).map((item) => item.pcode);
      expect(matches('"updated"*')).toEqual(["p-0"]);
      expect(matches('"barangay"*')).toEqual(["p-1"]);
    } finally {
      fake.sqlite.close();
    }
  });

  it("preserves old rows if interrupted before the prune", () => {
    const fake = fakeD1();
    try {
      fake.sqlite.exec(buildAreaCatalogSeedSql([row(0), row(1)], "batch-1"));
      const nextSql = buildAreaCatalogSeedSql([row(3)], "batch-2");
      const pruneAt = nextSql.lastIndexOf(
        "DELETE FROM area_catalog WHERE seed_batch != ",
      );
      expect(pruneAt).toBeGreaterThan(0);

      fake.sqlite.exec(nextSql.slice(0, pruneAt));
      const afterInterrupt = fake.sqlite
        .prepare("SELECT pcode FROM area_catalog ORDER BY pcode")
        .all() as { pcode: string }[];
      expect(afterInterrupt.map((item) => item.pcode)).toEqual([
        "p-0",
        "p-1",
        "p-3",
      ]);

      fake.sqlite.exec(nextSql);
      const afterPrune = fake.sqlite
        .prepare("SELECT pcode FROM area_catalog ORDER BY pcode")
        .all() as { pcode: string }[];
      expect(afterPrune.map((item) => item.pcode)).toEqual(["p-3"]);
    } finally {
      fake.sqlite.close();
    }
  });

  it("refuses to emit SQL for an empty catalog", () => {
    expect(() => buildAreaCatalogSeedSql([])).toThrow(/empty/i);
  });
});

describe("seed-area-catalog CLI validation", () => {
  it("rejects missing flag values and values that are another flag", () => {
    expect(() => argValue(["--sql-out"], "--sql-out")).toThrow(
      /--sql-out needs a value/,
    );
    expect(() =>
      argValue(["--source", "--sql-out", "out.sql"], "--source"),
    ).toThrow(/--source needs a value/);
    expect(argValue([], "--source")).toBeUndefined();
    expect(argValue(["--source", "geo"], "--source")).toBe("geo");
  });

  it("rejects a gazetteer that is not an object with a non-empty barangays array", () => {
    expect(() => validateGazetteer(null)).toThrow(/JSON object/);
    expect(() => validateGazetteer([])).toThrow(/JSON object/);
    expect(() => validateGazetteer({})).toThrow(/barangays array/);
    expect(() => validateGazetteer({ barangays: [] })).toThrow(
      /barangays array/,
    );
  });

  it("refuses to seed from an empty or all-unserved gazetteer", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "beacon-areas-"));
    const out = path.join(dir, "areas.sql");
    try {
      await expect(main(["--sql-out"])).rejects.toThrow(
        /--sql-out needs a value/,
      );

      await writeFile(
        path.join(dir, "beacon-psgc-gazetteer.json"),
        JSON.stringify({ psgcVersion: "test", barangays: [] }),
        "utf8",
      );
      await expect(
        main(["--source", dir, "--sql-out", out]),
      ).rejects.toThrow(/barangays array/);

      await writeFile(
        path.join(dir, "beacon-psgc-gazetteer.json"),
        JSON.stringify({
          psgcVersion: "test",
          provinces: {},
          cities: {},
          barangays: [
            {
              pcode: "0000000001",
              barangay: "Nowhere",
              cityPcode: "0000000000",
              city: "Nowhere",
            },
          ],
        }),
        "utf8",
      );
      await expect(
        main(["--source", dir, "--sql-out", out]),
      ).rejects.toThrow(/Area catalog is empty/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
