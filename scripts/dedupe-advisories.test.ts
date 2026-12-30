import { describe, expect, it } from "vitest";
import type { Advisory } from "../src/outages/advisory/types.ts";
import { InMemoryOutageStore } from "../src/outages/store/memory-store.ts";
import { SqliteOutageStore } from "../src/outages/store/sqlite-store.ts";
import { dedupeStoredAdvisories } from "./dedupe-advisories.ts";

const ALL_TIME = {
  from: new Date(0),
  to: new Date(8640000000000000),
};

function advisory(overrides: Partial<Advisory>): Advisory {
  return {
    id: 1,
    kind: "scheduled",
    state: "scheduled",
    feederRaw: "Feeder 3",
    feeder: "FEEDER_03",
    area: "Baguio City",
    reason: "Maintenance",
    consumers: null,
    startsAt: new Date("2026-11-28T01:00:00Z"),
    endsAt: new Date("2026-11-28T05:00:00Z"),
    timesConsistent: true,
    ...overrides,
  };
}

describe("dedupeStoredAdvisories", () => {
  it("reports duplicates in dry-run mode without deleting anything", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([
      advisory({ id: 1 }),
      advisory({ id: 100 }),
      advisory({ id: 2, area: "La Trinidad", reason: "Repair" }),
    ]);

    const summary = await dedupeStoredAdvisories(store, { apply: false });

    expect(summary).toMatchObject({
      mode: "dry-run",
      total: 3,
      duplicates: 1,
      removed: 0,
    });
    expect(summary.rows).toHaveLength(1);
    expect(summary.rows[0]).toMatchObject({
      key: "beneco:scheduled:100",
      keptKey: "beneco:scheduled:1",
      utilityId: "beneco",
      kind: "scheduled",
      id: 100,
      area: "Baguio City",
      reason: "Maintenance",
      startsAt: "2026-11-28T01:00:00.000Z",
      endsAt: "2026-11-28T05:00:00.000Z",
    });
    expect(await store.listAdvisories(ALL_TIME)).toHaveLength(3);
  });

  it("removes duplicates and their placements when applied", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([advisory({ id: 1 }), advisory({ id: 100 })]);
    await store.savePlacements([
      {
        utilityId: "beneco",
        kind: "scheduled",
        id: 100,
        areaKey: "legacy",
        gazetteerVersion: "v1",
        placedBy: "rules",
        affected: { "1401102002": { kind: "whole" } },
        unresolved: [],
        updatedAt: new Date("2026-11-28T00:00:00Z"),
      },
    ]);

    const summary = await dedupeStoredAdvisories(store, { apply: true });

    expect(summary).toMatchObject({
      mode: "apply",
      total: 2,
      duplicates: 1,
      removed: 1,
    });
    const remaining = await store.listAdvisories(ALL_TIME);
    expect(remaining.map((a) => a.id)).toEqual([1]);
    expect(
      (
        await store.loadPlacements([
          { utilityId: "beneco", kind: "scheduled", id: 100 },
        ])
      ).size,
    ).toBe(0);
  });

  it("keeps content-equivalent rows in different utilities", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([
      advisory({ id: 1, utilityId: "beneco" }),
      advisory({ id: 2, utilityId: "aleco" }),
    ]);

    const summary = await dedupeStoredAdvisories(store, { apply: true });

    expect(summary).toMatchObject({
      total: 2,
      duplicates: 0,
      removed: 0,
      rows: [],
    });
    const ids = (await store.listAdvisories(ALL_TIME))
      .map((a) => a.id)
      .sort((a, b) => a - b);
    expect(ids).toEqual([1, 2]);
  });

  it("dedupes rows through the SQLite list path", async () => {
    const store = new SqliteOutageStore(":memory:");
    try {
      await store.upsertAdvisories([
        advisory({ id: 1 }),
        advisory({ id: 100 }),
        advisory({ id: 2, area: "La Trinidad", reason: "Repair" }),
      ]);

      const dry = await dedupeStoredAdvisories(store, { apply: false });
      expect(dry).toMatchObject({
        mode: "dry-run",
        total: 3,
        duplicates: 1,
        removed: 0,
      });
      expect(dry.rows[0]).toMatchObject({
        key: "beneco:scheduled:100",
        keptKey: "beneco:scheduled:1",
      });

      const applied = await dedupeStoredAdvisories(store, { apply: true });
      expect(applied).toMatchObject({
        mode: "apply",
        total: 3,
        duplicates: 1,
        removed: 1,
      });
      const remaining = await store.listAdvisories(ALL_TIME);
      expect(remaining.map((a) => a.id).sort((a, b) => a - b)).toEqual([1, 2]);
    } finally {
      store.close();
    }
  });
});
