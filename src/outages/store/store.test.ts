import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Advisory } from "../advisory/types.ts";
import { DEFAULT_UTILITY_ID } from "../utilities.ts";
import { D1OutageStore } from "./d1-store.ts";
import { diffAdvisories, pairsEqual } from "./diff.ts";
import { fakeD1 } from "./fake-d1.ts";
import { InMemoryOutageStore } from "./memory-store.ts";
import { SqliteOutageStore } from "./sqlite-store.ts";
import type {
  AdvisoryKey,
  OutageStore,
  SavedPlacement,
  SavedResolution,
} from "./types.ts";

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

function placementFor(key: AdvisoryKey): SavedPlacement {
  return {
    ...key,
    areaKey: `key-${key.utilityId}-${key.kind}-${key.id}`,
    gazetteerVersion: "v1",
    placedBy: "rules",
    affected: { "1401102001": { kind: "whole" } },
    unresolved: [],
    updatedAt: at("2026-12-30T00:00:00Z"),
  };
}

const factories: [string, () => { store: OutageStore; close?: () => void }][] =
  [
    ["in-memory", () => ({ store: new InMemoryOutageStore() })],
    [
      "sqlite",
      () => {
        const store = new SqliteOutageStore(":memory:");
        return { store, close: () => store.close() };
      },
    ],
    [
      "d1",
      () => {
        const fake = fakeD1();
        return {
          store: new D1OutageStore(fake.executor),
          close: () => fake.sqlite.close(),
        };
      },
    ],
  ];

describe.each(factories)("OutageStore: %s", (_name, create) => {
  let store: OutageStore;
  let close = () => {};
  beforeEach(() => {
    const created = create();
    store = created.store;
    close = created.close ?? close;
  });
  afterEach(() => {
    close();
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

  it("loads advisories by exact keys, including undated ones", async () => {
    await store.upsertAdvisories([
      advisory({ id: 1 }),
      advisory({ id: 1, kind: "scheduled", state: "scheduled" }),
      advisory({
        id: 5,
        kind: "scheduled",
        state: "scheduled",
        startsAt: null,
        endsAt: null,
      }),
      advisory({ id: 2, utilityId: "aleco" }),
    ]);
    const found = await store.loadAdvisoriesByKeys([
      { utilityId: DEFAULT_UTILITY_ID, kind: "unscheduled", id: 1 },
      { utilityId: DEFAULT_UTILITY_ID, kind: "scheduled", id: 1 },
      { utilityId: DEFAULT_UTILITY_ID, kind: "scheduled", id: 5 },
      { utilityId: "aleco", kind: "unscheduled", id: 2 },
      { utilityId: DEFAULT_UTILITY_ID, kind: "unscheduled", id: 2 },
      { utilityId: DEFAULT_UTILITY_ID, kind: "scheduled", id: 99 },
    ]);
    expect(
      found.map((a) => `${a.utilityId}:${a.kind}:${a.id}:${a.state}`).sort(),
    ).toEqual([
      "aleco:unscheduled:2:restored",
      "beneco:scheduled:1:scheduled",
      "beneco:scheduled:5:scheduled",
      "beneco:unscheduled:1:restored",
    ]);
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
    expect(found).toEqual({ ...original, utilityId: DEFAULT_UTILITY_ID });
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
    expect(found).toEqual({ ...original, utilityId: DEFAULT_UTILITY_ID });
    expect(found.restoredAheadAt).toBeInstanceOf(Date);
  });

  it("defaults a missing utilityId to BENECO and keeps it on read", async () => {
    await store.upsertAdvisories([advisory({ id: 11 })]);
    const [found] = await store.listAdvisories(
      {
        from: at("2026-11-01T00:00:00Z"),
        to: at("2026-12-01T00:00:00Z"),
      },
      DEFAULT_UTILITY_ID,
    );
    expect(found.utilityId).toBe(DEFAULT_UTILITY_ID);
  });

  it("keeps the same kind and id for two utilities apart", async () => {
    await store.upsertAdvisories([
      advisory({ id: 1, area: "BENECO area" }),
      advisory({ id: 1, utilityId: "other-coop", area: "Other area" }),
    ]);
    const range = {
      from: at("2026-11-01T00:00:00Z"),
      to: at("2026-12-01T00:00:00Z"),
    };
    const all = await store.listAdvisories(range);
    expect(all).toHaveLength(2);
    expect(all.map((a) => a.utilityId).sort()).toEqual([
      DEFAULT_UTILITY_ID,
      "other-coop",
    ]);

    const beneco = await store.listAdvisories(range, DEFAULT_UTILITY_ID);
    expect(beneco).toHaveLength(1);
    expect(beneco[0].area).toBe("BENECO area");
    const other = await store.listAdvisories(range, "other-coop");
    expect(other).toHaveLength(1);
    expect(other[0].area).toBe("Other area");

    await store.upsertAdvisories([
      advisory({ id: 1, utilityId: "other-coop", area: "Updated other" }),
    ]);
    expect(
      (await store.listAdvisories(range, DEFAULT_UTILITY_ID))[0].area,
    ).toBe("BENECO area");
    expect((await store.listAdvisories(range, "other-coop"))[0].area).toBe(
      "Updated other",
    );
  });

  it("filters open advisories by utility", async () => {
    await store.upsertAdvisories([
      advisory({ id: 1, state: "ongoing", endsAt: null }),
      advisory({
        id: 2,
        utilityId: "other-coop",
        state: "ongoing",
        endsAt: null,
      }),
    ]);
    expect((await store.listOpenAdvisories()).map((a) => a.id).sort()).toEqual([
      1, 2,
    ]);
    expect(
      (await store.listOpenAdvisories(DEFAULT_UTILITY_ID)).map((a) => a.id),
    ).toEqual([1]);
    expect(
      (await store.listOpenAdvisories("other-coop")).map((a) => a.id),
    ).toEqual([2]);
  });

  it("moves coverage only earlier under concurrent calls", async () => {
    await Promise.all([
      store.extendCoverage(at("2026-11-20T00:00:00Z")),
      store.extendCoverage(at("2026-11-25T00:00:00Z")),
      store.extendCoverage(at("2026-11-22T00:00:00Z")),
    ]);
    expect(await store.loadCoverageStart()).toEqual(at("2026-11-20T00:00:00Z"));
  });

  it("tracks coverage starts independently per utility", async () => {
    await store.extendCoverage(at("2026-11-20T00:00:00Z"), "beneco");
    await store.extendCoverage(at("2026-11-25T00:00:00Z"), "aleco");
    expect(await store.loadCoverageStart("beneco")).toEqual(
      at("2026-11-20T00:00:00Z"),
    );
    expect(await store.loadCoverageStart("aleco")).toEqual(
      at("2026-11-25T00:00:00Z"),
    );
    expect(await store.loadCoverageStart("other-coop")).toBeNull();
    await store.extendCoverage(at("2026-11-15T00:00:00Z"), "aleco");
    expect(await store.loadCoverageStart("beneco")).toEqual(
      at("2026-11-20T00:00:00Z"),
    );
    expect(await store.loadCoverageStart("aleco")).toEqual(
      at("2026-11-15T00:00:00Z"),
    );
    expect(await store.loadCoverageStartAll()).toEqual(
      at("2026-11-15T00:00:00Z"),
    );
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
    expect(await store.loadCoverageStartAll()).toBeNull();
    await store.extendCoverage(at("2026-11-23T00:00:00Z"));
    await store.extendCoverage(at("2026-11-25T00:00:00Z"));
    expect(await store.loadCoverageStart()).toEqual(at("2026-11-23T00:00:00Z"));
    await store.extendCoverage(at("2026-11-16T00:00:00Z"));
    expect(await store.loadCoverageStart()).toEqual(at("2026-11-16T00:00:00Z"));
  });

  it("records gaps and lists them in order including range boundaries", async () => {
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
    await store.recordGap({
      at: at("2026-11-23T00:00:00Z"),
      source: "mapping",
      reason: "start-boundary",
    });
    await store.recordGap({
      at: at("2026-11-24T00:00:00Z"),
      source: "mapping",
      reason: "end-boundary",
    });
    const gaps = await store.listGaps({
      from: at("2026-11-23T00:00:00Z"),
      to: at("2026-11-24T00:00:00Z"),
    });
    expect(gaps.map((g) => g.reason)).toEqual([
      "start-boundary",
      "stale",
      "timeout",
      "end-boundary",
    ]);
    expect(gaps[0].at).toBeInstanceOf(Date);
  });

  it("records gaps per utility and filters by utility", async () => {
    const range = {
      from: at("2026-11-23T00:00:00Z"),
      to: at("2026-11-24T00:00:00Z"),
    };
    await store.recordGap({
      at: at("2026-11-23T02:00:00Z"),
      source: "advisories",
      reason: "beneco-default",
    });
    await store.recordGap({
      at: at("2026-11-23T03:00:00Z"),
      source: "advisories",
      reason: "beneco-explicit",
      utilityId: DEFAULT_UTILITY_ID,
    });
    await store.recordGap({
      at: at("2026-11-23T04:00:00Z"),
      source: "mapping",
      reason: "other",
      utilityId: "other-coop",
    });
    const all = await store.listGaps(range);
    expect(all.map((g) => g.reason)).toEqual([
      "beneco-default",
      "beneco-explicit",
      "other",
    ]);
    expect(all.map((g) => g.utilityId)).toEqual([
      DEFAULT_UTILITY_ID,
      DEFAULT_UTILITY_ID,
      "other-coop",
    ]);
    const beneco = await store.listGaps(range, DEFAULT_UTILITY_ID);
    expect(beneco.map((g) => g.reason)).toEqual([
      "beneco-default",
      "beneco-explicit",
    ]);
    expect(
      (await store.listGaps(range, "other-coop")).map((g) => g.reason),
    ).toEqual(["other"]);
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

  it("saves, updates, and loads advisory placements by composite key", async () => {
    const placement: SavedPlacement = {
      utilityId: "beneco",
      kind: "unscheduled",
      id: 101,
      areaKey: "key-1",
      gazetteerVersion: "v1",
      placedBy: "rules",
      affected: { "1401102001": { kind: "whole" } },
      unresolved: [],
      updatedAt: at("2026-12-30T00:00:00Z"),
    };
    await store.savePlacements([placement]);
    const loaded = await store.loadPlacements([
      { utilityId: "beneco", kind: "unscheduled", id: 101 },
      { utilityId: "beneco", kind: "unscheduled", id: 999 },
    ]);
    expect(loaded.size).toBe(1);
    expect(loaded.get("beneco:unscheduled:101")?.affected).toEqual(
      placement.affected,
    );
    expect(loaded.get("beneco:unscheduled:101")?.updatedAt).toBeInstanceOf(
      Date,
    );

    const updated: SavedPlacement = {
      ...placement,
      placedBy: "ai",
      affected: { "1401102002": { kind: "partial" } },
      aiPcodes: ["1401102002"],
      unresolved: ["Somewhere"],
      updatedAt: at("2026-12-31T00:00:00Z"),
    };
    await store.savePlacements([updated]);
    const reloaded = await store.loadPlacements([
      { utilityId: "beneco", kind: "unscheduled", id: 101 },
    ]);
    expect(reloaded.get("beneco:unscheduled:101")).toEqual(updated);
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

  it("deletes only the listed advisories and their placements", async () => {
    const range = {
      from: at("2026-11-01T00:00:00Z"),
      to: at("2026-12-01T00:00:00Z"),
    };
    const target: AdvisoryKey = {
      utilityId: DEFAULT_UTILITY_ID,
      kind: "unscheduled",
      id: 1,
    };
    const kept: AdvisoryKey[] = [
      { utilityId: DEFAULT_UTILITY_ID, kind: "unscheduled", id: 2 },
      { utilityId: DEFAULT_UTILITY_ID, kind: "scheduled", id: 1 },
      { utilityId: "aleco", kind: "unscheduled", id: 1 },
    ];
    const allKeys = [target, ...kept];
    await store.upsertAdvisories([
      advisory({ id: 1 }),
      advisory({ id: 2 }),
      advisory({ id: 1, kind: "scheduled", state: "scheduled" }),
      advisory({ id: 1, utilityId: "aleco" }),
    ]);
    await store.savePlacements(allKeys.map(placementFor));
    expect((await store.loadPlacements(allKeys)).size).toBe(4);

    await store.deleteAdvisories([target]);

    const expected = [
      "aleco:unscheduled:1",
      "beneco:scheduled:1",
      "beneco:unscheduled:2",
    ];
    const remaining = await store.listAdvisories(range);
    expect(
      remaining.map((a) => `${a.utilityId}:${a.kind}:${a.id}`).sort(),
    ).toEqual(expected);
    const loaded = await store.loadAdvisoriesByKeys(allKeys);
    expect(
      loaded.map((a) => `${a.utilityId}:${a.kind}:${a.id}`).sort(),
    ).toEqual(expected);
    expect([...(await store.loadPlacements(allKeys)).keys()].sort()).toEqual(
      expected,
    );
  });

  it("lists the placements of the advisories in a range, and no others", async () => {
    const range = {
      from: at("2026-12-01T00:00:00Z"),
      to: at("2026-12-10T00:00:00Z"),
    };
    const inside = advisory({
      id: 1,
      startsAt: at("2026-12-05T00:00:00Z"),
      endsAt: at("2026-12-05T02:00:00Z"),
    });
    const began = advisory({
      id: 2,
      startsAt: at("2026-11-01T00:00:00Z"),
      endsAt: at("2026-12-02T00:00:00Z"),
    });
    const open = advisory({
      id: 3,
      state: "ongoing",
      startsAt: at("2026-11-20T00:00:00Z"),
      endsAt: null,
    });
    const noStart = advisory({
      id: 4,
      state: "ongoing",
      startsAt: null,
      endsAt: null,
    });
    const before = advisory({
      id: 5,
      startsAt: at("2026-11-01T00:00:00Z"),
      endsAt: at("2026-11-01T02:00:00Z"),
    });
    const after = advisory({
      id: 6,
      startsAt: at("2026-12-20T00:00:00Z"),
      endsAt: at("2026-12-20T02:00:00Z"),
    });
    const unplaced = advisory({
      id: 7,
      startsAt: at("2026-12-06T00:00:00Z"),
      endsAt: at("2026-12-06T02:00:00Z"),
    });
    const other = advisory({
      id: 8,
      utilityId: "aleco",
      startsAt: at("2026-12-05T00:00:00Z"),
      endsAt: at("2026-12-05T02:00:00Z"),
    });
    const all = [inside, began, open, noStart, before, after, unplaced, other];
    await store.upsertAdvisories(all);
    const keyOf = (a: Advisory): AdvisoryKey => ({
      utilityId: a.utilityId ?? DEFAULT_UTILITY_ID,
      kind: a.kind,
      id: a.id,
    });
    await store.savePlacements(
      all.filter((a) => a !== unplaced).map((a) => placementFor(keyOf(a))),
    );

    const scoped = await store.listPlacements(range, DEFAULT_UTILITY_ID);
    expect([...scoped.keys()].sort()).toEqual([
      "beneco:unscheduled:1",
      "beneco:unscheduled:2",
      "beneco:unscheduled:3",
      "beneco:unscheduled:4",
    ]);
    expect(scoped.get("beneco:unscheduled:1")).toEqual(
      placementFor(keyOf(inside)),
    );
    const everyone = await store.listPlacements(range);
    expect([...everyone.keys()]).toContain("aleco:unscheduled:8");
    expect(everyone.size).toBe(5);
    // Same advisories as listAdvisories, so callers can pair the two.
    const listed = await store.listAdvisories(range, DEFAULT_UTILITY_ID);
    expect(listed).toHaveLength(5); // the unplaced one is listed, with no placement
  });

  it("ignores empty and missing keys when deleting", async () => {
    const range = {
      from: at("2026-11-01T00:00:00Z"),
      to: at("2026-12-01T00:00:00Z"),
    };
    const present: AdvisoryKey = {
      utilityId: DEFAULT_UTILITY_ID,
      kind: "unscheduled",
      id: 1,
    };
    await store.upsertAdvisories([advisory({ id: 1 })]);
    await store.savePlacements([placementFor(present)]);

    await store.deleteAdvisories([]);
    await store.deleteAdvisories([
      { utilityId: DEFAULT_UTILITY_ID, kind: "scheduled", id: 1 },
      { utilityId: "aleco", kind: "unscheduled", id: 1 },
      { utilityId: DEFAULT_UTILITY_ID, kind: "unscheduled", id: 99 },
    ]);
    expect(await store.listAdvisories(range)).toHaveLength(1);
    expect((await store.loadPlacements([present])).size).toBe(1);

    const orphan: AdvisoryKey = {
      utilityId: DEFAULT_UTILITY_ID,
      kind: "scheduled",
      id: 5,
    };
    await store.savePlacements([placementFor(orphan)]);
    await store.deleteAdvisories([orphan]);
    expect((await store.loadPlacements([orphan])).size).toBe(0);
    expect(await store.listAdvisories(range)).toHaveLength(1);
  });
});

describe("D1OutageStore deleteAdvisories batching", () => {
  it("chunks targeted deletes within the batch and parameter limits", async () => {
    const fake = fakeD1();
    try {
      const store = new D1OutageStore(fake.executor);
      const advisories = Array.from({ length: 60 }, (_, index) =>
        advisory({ id: 5000 + index }),
      );
      const keys: AdvisoryKey[] = advisories.map((item) => ({
        utilityId: DEFAULT_UTILITY_ID,
        kind: "unscheduled",
        id: item.id,
      }));
      await store.upsertAdvisories(advisories);
      await store.savePlacements(keys.map(placementFor));
      fake.batches.length = 0;
      fake.statements.length = 0;

      await store.deleteAdvisories(keys);

      expect(fake.batches.map((batch) => batch.length)).toEqual([50, 50, 20]);
      const sqls = fake.statements.map((statement) => statement.sql);
      expect(sqls).toHaveLength(120);
      for (let index = 0; index < sqls.length; index += 2) {
        expect(sqls[index]).toContain("DELETE FROM advisory_placements");
        expect(sqls[index + 1]).toContain("DELETE FROM advisories");
      }
      expect(
        Math.max(
          ...fake.statements.map((statement) => statement.params?.length ?? 0),
        ),
      ).toBeLessThanOrEqual(90);
      expect(await store.loadAdvisoriesByKeys(keys)).toEqual([]);
      expect((await store.loadPlacements(keys)).size).toBe(0);
      const advisoriesLeft = fake.sqlite
        .prepare("SELECT COUNT(*) AS count FROM advisories")
        .get() as { count: number };
      const placementsLeft = fake.sqlite
        .prepare("SELECT COUNT(*) AS count FROM advisory_placements")
        .get() as { count: number };
      expect(advisoriesLeft.count).toBe(0);
      expect(placementsLeft.count).toBe(0);
    } finally {
      fake.sqlite.close();
    }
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

it("migrates a legacy SQLite file to utility_id without losing data", async () => {
  const dir = mkdtempSync(join(tmpdir(), "beacon-"));
  const file = join(dir, "legacy.db");
  const legacy = advisory({ id: 42, area: "Legacy area" });
  const legacyData = JSON.stringify({
    ...legacy,
    startsAt: legacy.startsAt?.toISOString() ?? null,
    endsAt: legacy.endsAt?.toISOString() ?? null,
  });
  try {
    const raw = new DatabaseSync(file);
    raw.exec(`
      CREATE TABLE advisories (
        kind TEXT NOT NULL,
        id INTEGER NOT NULL,
        state TEXT NOT NULL,
        starts_at INTEGER,
        ends_at INTEGER,
        data TEXT NOT NULL,
        PRIMARY KEY (kind, id)
      );
      CREATE INDEX advisories_starts_at ON advisories (starts_at);
      CREATE TABLE gaps (
        at INTEGER NOT NULL,
        source TEXT NOT NULL,
        reason TEXT NOT NULL
      );
      CREATE INDEX gaps_at ON gaps (at);
    `);
    raw
      .prepare(
        "INSERT INTO advisories (kind, id, state, starts_at, ends_at, data) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        legacy.kind,
        legacy.id,
        legacy.state,
        legacy.startsAt?.getTime() ?? null,
        legacy.endsAt?.getTime() ?? null,
        legacyData,
      );
    raw
      .prepare("INSERT INTO gaps (at, source, reason) VALUES (?, ?, ?)")
      .run(at("2026-11-23T05:00:00Z").getTime(), "advisories", "legacy gap");
    raw.close();

    const store = new SqliteOutageStore(file);
    const range = {
      from: at("2026-11-01T00:00:00Z"),
      to: at("2026-12-01T00:00:00Z"),
    };
    const legacyRows = await store.listAdvisories(range);
    expect(legacyRows).toHaveLength(1);
    expect(legacyRows[0]).toMatchObject({
      id: 42,
      area: "Legacy area",
      utilityId: DEFAULT_UTILITY_ID,
    });
    expect(legacyRows[0].startsAt).toBeInstanceOf(Date);
    const legacyGaps = await store.listGaps(range);
    expect(legacyGaps).toHaveLength(1);
    expect(legacyGaps[0]).toMatchObject({
      reason: "legacy gap",
      utilityId: DEFAULT_UTILITY_ID,
    });

    await store.upsertAdvisories([
      advisory({ id: 42, utilityId: "other-coop", area: "New area" }),
    ]);
    await store.recordGap({
      at: at("2026-11-23T06:00:00Z"),
      source: "mapping",
      reason: "new gap",
      utilityId: "other-coop",
    });
    expect(await store.listAdvisories(range, DEFAULT_UTILITY_ID)).toHaveLength(
      1,
    );
    expect(await store.listAdvisories(range, "other-coop")).toHaveLength(1);
    expect(await store.listAdvisories(range)).toHaveLength(2);
    expect(
      (await store.listGaps(range, DEFAULT_UTILITY_ID)).map((g) => g.reason),
    ).toEqual(["legacy gap"]);
    expect(
      (await store.listGaps(range, "other-coop")).map((g) => g.reason),
    ).toEqual(["new gap"]);
    expect(await store.listGaps(range)).toHaveLength(2);
    store.close();

    const reopened = new SqliteOutageStore(file);
    expect(await reopened.listAdvisories(range)).toHaveLength(2);
    expect(await reopened.listGaps(range)).toHaveLength(2);
    reopened.close();

    const check = new DatabaseSync(file);
    const advisoryColumns = check
      .prepare("PRAGMA table_info(advisories)")
      .all() as { name: string }[];
    const gapColumns = check.prepare("PRAGMA table_info(gaps)").all() as {
      name: string;
    }[];
    check.close();
    expect(advisoryColumns.map((c) => c.name)).toContain("utility_id");
    expect(gapColumns.map((c) => c.name)).toContain("utility_id");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("diffAdvisories", () => {
  const advA = advisory({ id: 1 });
  const advB = advisory({
    id: 2,
    state: "ongoing",
    area: "Baguio City",
    endsAt: null,
  });
  const advC = advisory({
    id: 3,
    kind: "scheduled",
    state: "scheduled",
    area: "La Trinidad",
  });

  it("diffAdvisories returns only new or changed advisories", () => {
    expect(diffAdvisories([advA, advB], [advA, advB])).toEqual([]);
    const updatedB = { ...advB, state: "restored" as const };
    expect(diffAdvisories([advA, updatedB, advC], [advA, advB])).toEqual([
      updatedB,
      advC,
    ]);
  });

  it("compares advisories by composite key and ignores utility default normalization", () => {
    expect(diffAdvisories([advA], [])).toEqual([advA]);
    expect(diffAdvisories([], [advA])).toEqual([]);
    const same = { ...advA, utilityId: DEFAULT_UTILITY_ID };
    expect(diffAdvisories([same], [advA])).toEqual([]);
    const otherUtility = { ...advA, utilityId: "other-coop" };
    expect(diffAdvisories([otherUtility], [advA])).toEqual([otherUtility]);
  });
});

describe("pairsEqual", () => {
  const pair = {
    feeder: "FEEDER_03",
    barangayId: 1,
    barangay: "Asin",
    municipality: "BAGUIO CITY",
  };

  it("compares pairs field by field", () => {
    expect(pairsEqual([pair], [{ ...pair }])).toBe(true);
    expect(pairsEqual([pair], [])).toBe(false);
    expect(pairsEqual([pair], [{ ...pair, barangay: "Other" }])).toBe(false);
    expect(pairsEqual([pair], [{ ...pair, feeder: "FEEDER_04" }])).toBe(false);
  });
});

it("SQLite falls back to legacy coverage metadata only for BENECO", async () => {
  const dir = mkdtempSync(join(tmpdir(), "beacon-"));
  const file = join(dir, "coverage.db");
  const legacy = at("2026-11-20T00:00:00Z");
  try {
    const store = new SqliteOutageStore(file);
    const raw = new DatabaseSync(file);
    raw
      .prepare("INSERT INTO meta (key, value) VALUES (?, ?)")
      .run("coverage_start", legacy.toISOString());
    raw.close();
    expect(await store.loadCoverageStart("beneco")).toEqual(legacy);
    expect(await store.loadCoverageStart("aleco")).toBeNull();
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
