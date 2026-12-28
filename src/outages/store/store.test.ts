import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Advisory } from "../advisory/types.ts";
import { InMemoryOutageStore } from "./memory-store.ts";
import { SqliteOutageStore } from "./sqlite-store.ts";
import type { OutageStore, SavedResolution } from "./types.ts";

const at = (iso: string) => new Date(iso);

function advisory(overrides: Partial<Advisory>): Advisory {
  return {
    id: 1,
    kind: "unscheduled",
    state: "restored",
    feederRaw: "Feeder 3 ",
    feeder: "FEEDER_03",
    area: "Baguio City",
    reason: "Repair",
    consumers: null,
    startsAt: at("2026-11-23T01:00:00Z"),
    endsAt: at("2026-11-23T03:00:00Z"),
    timesConsistent: true,
    ...overrides,
  };
}

const factories: [string, () => OutageStore][] = [
  ["in-memory", () => new InMemoryOutageStore()],
  ["sqlite", () => new SqliteOutageStore(":memory:")],
];

describe.each(factories)("OutageStore: %s", (_name, create) => {
  let store: OutageStore;
  beforeEach(() => {
    store = create();
  });
  afterEach(() => {
    if (store instanceof SqliteOutageStore) store.close();
  });

  it("lists advisories that overlap a range", async () => {
    await store.upsertAdvisories([
      advisory({ id: 1 }),
      advisory({
        id: 2,
        startsAt: at("2026-11-20T01:00:00Z"),
        endsAt: at("2026-11-20T02:00:00Z"),
      }),
      advisory({
        id: 3,
        state: "ongoing",
        startsAt: at("2026-11-22T00:00:00Z"),
        endsAt: null,
      }),
      advisory({
        id: 4,
        kind: "scheduled",
        state: "scheduled",
        startsAt: at("2026-12-01T01:00:00Z"),
        endsAt: at("2026-12-01T09:00:00Z"),
      }),
      advisory({ id: 5, startsAt: null, endsAt: null }),
      advisory({
        id: 6,
        startsAt: at("2026-11-22T00:00:00Z"),
        endsAt: at("2026-11-25T00:00:00Z"),
      }),
      advisory({ id: 7, state: "ongoing", startsAt: null, endsAt: null }),
    ]);
    const found = await store.listAdvisories({
      from: at("2026-11-23T00:00:00Z"),
      to: at("2026-11-24T00:00:00Z"),
    });
    expect(found.map((a) => a.id).sort()).toEqual([1, 3, 6, 7]);
  });

  it("keeps unscheduled and scheduled ids apart", async () => {
    await store.upsertAdvisories([
      advisory({ id: 7 }),
      advisory({ id: 7, kind: "scheduled", state: "scheduled" }),
    ]);
    const found = await store.listAdvisories({
      from: at("2026-11-23T00:00:00Z"),
      to: at("2026-11-24T00:00:00Z"),
    });
    expect(found.map((a) => a.kind).sort()).toEqual([
      "scheduled",
      "unscheduled",
    ]);
  });

  it("round-trips dates", async () => {
    const original = advisory({ id: 1 });
    await store.upsertAdvisories([original]);
    const [found] = await store.listAdvisories({
      from: at("2026-11-01T00:00:00Z"),
      to: at("2026-12-01T00:00:00Z"),
    });
    expect(found).toEqual(original);
    expect(found.startsAt).toBeInstanceOf(Date);
  });

  it("round-trips restoredAheadAt", async () => {
    const original = advisory({
      id: 1,
      restoredAheadAt: at("2026-11-23T02:00:00Z"),
    });
    await store.upsertAdvisories([original]);
    const [found] = await store.listAdvisories({
      from: at("2026-11-01T00:00:00Z"),
      to: at("2026-12-01T00:00:00Z"),
    });
    expect(found).toEqual(original);
    expect(found.restoredAheadAt).toBeInstanceOf(Date);
  });

  it("moves coverage only earlier under concurrent calls", async () => {
    await Promise.all([
      store.extendCoverage(at("2026-11-20T00:00:00Z")),
      store.extendCoverage(at("2026-11-25T00:00:00Z")),
      store.extendCoverage(at("2026-11-22T00:00:00Z")),
    ]);
    expect(await store.loadCoverageStart()).toEqual(at("2026-11-20T00:00:00Z"));
  });

  it("tracks open advisories and updates them when restored", async () => {
    await store.upsertAdvisories([
      advisory({ id: 1, state: "ongoing", endsAt: null }),
    ]);
    expect((await store.listOpenAdvisories()).map((a) => a.id)).toEqual([1]);
    await store.upsertAdvisories([advisory({ id: 1 })]);
    expect(await store.listOpenAdvisories()).toEqual([]);
    const all = await store.listAdvisories({
      from: at("2026-11-01T00:00:00Z"),
      to: at("2026-12-01T00:00:00Z"),
    });
    expect(all).toHaveLength(1);
    expect(all[0].state).toBe("restored");
  });

  it("stores the pair set", async () => {
    expect(await store.loadPairs()).toBeNull();
    const set = {
      refreshedAt: at("2026-11-28T00:00:00Z"),
      pairs: [
        {
          feeder: "FEEDER_03",
          barangayId: 1,
          barangay: "Asin",
          municipality: "BAGUIO CITY",
        },
      ],
    };
    await store.savePairs(set);
    expect(await store.loadPairs()).toEqual(set);
  });

  it("only ever moves the coverage start earlier", async () => {
    expect(await store.loadCoverageStart()).toBeNull();
    await store.extendCoverage(at("2026-11-23T00:00:00Z"));
    await store.extendCoverage(at("2026-11-25T00:00:00Z"));
    expect(await store.loadCoverageStart()).toEqual(at("2026-11-23T00:00:00Z"));
    await store.extendCoverage(at("2026-11-16T00:00:00Z"));
    expect(await store.loadCoverageStart()).toEqual(at("2026-11-16T00:00:00Z"));
  });

  it("records gaps and lists them in order", async () => {
    await store.recordGap({
      at: at("2026-11-23T05:00:00Z"),
      source: "advisories",
      reason: "timeout",
    });
    await store.recordGap({
      at: at("2026-11-23T02:00:00Z"),
      source: "mapping",
      reason: "stale",
    });
    await store.recordGap({
      at: at("2026-11-25T00:00:00Z"),
      source: "mapping",
      reason: "502",
    });
    const gaps = await store.listGaps({
      from: at("2026-11-23T00:00:00Z"),
      to: at("2026-11-24T00:00:00Z"),
    });
    expect(gaps.map((g) => g.reason)).toEqual(["stale", "timeout"]);
    expect(gaps[0].at).toBeInstanceOf(Date);
  });

  it("saves AI answers and loads only the keys that have one", async () => {
    const saved: SavedResolution = {
      key: "abc",
      resolution: {
        municipalities: [
          {
            id: 1401102,
            name: "Baguio City",
            pcode: "1430300000",
            confidence: "high",
            scope: { kind: "whole" },
          },
        ],
        unresolved: ["Somewhere"],
      },
      provider: "openrouter",
      model: "openai/gpt-6-luna",
      attempts: 1,
      tokens: 1200,
      cost: 0.0002,
      durationMs: 850,
      resolvedAt: at("2026-12-15T01:00:00Z"),
      gazetteerVersion: "a1b2c3d4e5f6",
    };
    await store.saveResolution(saved);

    const found = await store.loadResolutions(["abc", "missing"]);
    expect([...found.keys()]).toEqual(["abc"]);
    expect(found.get("abc")).toEqual(saved);
    expect(found.get("abc")?.resolvedAt).toBeInstanceOf(Date);
    expect((await store.loadResolutions([])).size).toBe(0);
  });

  it("saves cause categories and overwrites a key on a second save", async () => {
    expect((await store.loadCauses()).size).toBe(0);
    await store.saveCauses([
      {
        key: "vegetation related",
        category: "vegetation",
        model: "m",
        classifiedAt: at("2026-12-15T01:00:00Z"),
      },
      {
        key: "bumped pole",
        category: "external_damage",
        model: "m",
        classifiedAt: at("2026-12-15T01:00:00Z"),
      },
    ]);
    await store.saveCauses([
      {
        key: "bumped pole",
        category: "other",
        model: "m2",
        classifiedAt: at("2026-12-16T01:00:00Z"),
      },
    ]);
    const found = await store.loadCauses();
    expect(found.size).toBe(2);
    expect(found.get("vegetation related")).toEqual({
      key: "vegetation related",
      category: "vegetation",
      model: "m",
      classifiedAt: at("2026-12-15T01:00:00Z"),
    });
    expect(found.get("bumped pole")).toMatchObject({
      category: "other",
      model: "m2",
    });
  });

  it("loads a saved answer that has no gazetteer version", async () => {
    const { gazetteerVersion: _, ...older } = {
      key: "old",
      resolution: { municipalities: [], unresolved: ["Somewhere"] },
      provider: "openrouter",
      model: "m",
      attempts: 1,
      tokens: 1,
      cost: 0,
      durationMs: 1,
      resolvedAt: at("2026-12-01T01:00:00Z"),
      gazetteerVersion: "x",
    };
    await store.saveResolution(older);
    const found = (await store.loadResolutions(["old"])).get("old");
    expect(found?.gazetteerVersion).toBeUndefined();
    await store.saveResolution({ ...older, gazetteerVersion: "new" });
    expect(
      (await store.loadResolutions(["old"])).get("old")?.gazetteerVersion,
    ).toBe("new");
  });

  it("never deletes old advisories or gaps", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 1,
        startsAt: at("2020-10-01T01:00:00Z"),
        endsAt: at("2020-10-01T02:00:00Z"),
      }),
      advisory({ id: 2 }),
    ]);
    await store.recordGap({
      at: at("2020-10-01T00:00:00Z"),
      source: "advisories",
      reason: "old",
    });
    await store.upsertAdvisories([advisory({ id: 2 })]);
    const everything = {
      from: at("2019-01-01T00:00:00Z"),
      to: at("2030-01-01T00:00:00Z"),
    };
    expect((await store.listAdvisories(everything)).map((a) => a.id)).toEqual(
      expect.arrayContaining([1, 2]),
    );
    expect(await store.listGaps(everything)).toHaveLength(1);
  });
});

it("fails clearly when the file cannot be opened", () => {
  expect(() => new SqliteOutageStore("/no/such/dir/beacon.db")).toThrow(
    '"/no/such/dir/beacon.db"',
  );
});

it("keeps data in a file across opens, in WAL mode", async () => {
  const dir = mkdtempSync(join(tmpdir(), "beacon-"));
  const file = join(dir, "beacon.db");
  try {
    const first = new SqliteOutageStore(file);
    await first.upsertAdvisories([advisory({ id: 9 })]);
    first.close();
    const second = new SqliteOutageStore(file);
    const found = await second.listOpenAdvisories();
    const all = await second.listAdvisories({
      from: at("2026-01-01T00:00:00Z"),
      to: at("2026-12-31T00:00:00Z"),
    });
    second.close();
    expect(found).toEqual([]);
    expect(all.map((a) => a.id)).toEqual([9]);
    const check = new DatabaseSync(file);
    expect(check.prepare("PRAGMA journal_mode").get()).toMatchObject({
      journal_mode: "wal",
    });
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
