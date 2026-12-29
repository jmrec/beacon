import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Advisory } from "../advisory/types.ts";
import { DEFAULT_UTILITY_ID } from "../utilities.ts";
import {
  createBindingD1Executor,
  createHttpD1Executor,
  type D1DatabaseLike,
  type D1Executor,
  D1OutageStore,
  type D1Statement,
} from "./d1-store.ts";
import type { SavedPlacement, SavedResolution } from "./types.ts";

const migrationSql = readFileSync(
  new URL("../../../migrations/0001_initial.sql", import.meta.url),
  "utf8",
);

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

type SqlValue = string | number | null | Uint8Array;

interface FakeD1 {
  executor: D1Executor;
  sqlite: DatabaseSync;
  statements: D1Statement[];
  batches: D1Statement[][];
}

function fakeD1(): FakeD1 {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(migrationSql);
  const statements: D1Statement[] = [];
  const batches: D1Statement[][] = [];
  const values = (stmt: D1Statement) => (stmt.params ?? []) as SqlValue[];
  const executor: D1Executor = {
    async query<T>(stmt: D1Statement): Promise<T[]> {
      statements.push(stmt);
      return sqlite.prepare(stmt.sql).all(...values(stmt)) as unknown as T[];
    },
    async batch(stmts: readonly D1Statement[]): Promise<void> {
      batches.push([...stmts]);
      statements.push(...stmts);
      sqlite.exec("BEGIN");
      try {
        for (const stmt of stmts) {
          sqlite.prepare(stmt.sql).run(...values(stmt));
        }
        sqlite.exec("COMMIT");
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return { executor, sqlite, statements, batches };
}

const savedResolution: SavedResolution = {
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

describe("D1OutageStore contract", () => {
  let fake: FakeD1;
  let store: D1OutageStore;

  beforeEach(() => {
    fake = fakeD1();
    store = new D1OutageStore(fake.executor);
  });

  afterEach(() => {
    fake.sqlite.close();
  });

  it("applies migrations/0001_initial.sql cleanly", () => {
    const tables = fake.sqlite
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
      .map((row) => (row as { name: string }).name);
    expect(tables).toEqual([
      "advisories",
      "advisory_placements",
      "area_resolutions",
      "cause_categories",
      "gaps",
      "meta",
      "pairs",
    ]);
    const indexes = fake.sqlite
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
      .map((row) => (row as { name: string }).name);
    expect(indexes).toEqual([
      "advisories_ends_at",
      "advisories_state",
      "advisories_utility_starts_at",
      "gaps_utility_at",
    ]);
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

  it("keeps utilities and advisory kinds apart", async () => {
    await store.upsertAdvisories([
      advisory({ id: 1, area: "BENECO area" }),
      advisory({ id: 1, kind: "scheduled", state: "scheduled" }),
      advisory({ id: 1, utilityId: "other-coop", area: "Other area" }),
    ]);
    const range = {
      from: at("2026-11-01T00:00:00Z"),
      to: at("2026-12-01T00:00:00Z"),
    };
    expect(
      (await store.listAdvisories(range)).map((a) => a.utilityId).sort(),
    ).toEqual([DEFAULT_UTILITY_ID, DEFAULT_UTILITY_ID, "other-coop"]);
    const beneco = await store.listAdvisories(range, DEFAULT_UTILITY_ID);
    expect(beneco.map((a) => a.kind).sort()).toEqual([
      "scheduled",
      "unscheduled",
    ]);
    expect(beneco.every((a) => a.utilityId === DEFAULT_UTILITY_ID)).toBe(true);
    const other = await store.listAdvisories(range, "other-coop");
    expect(other).toHaveLength(1);
    expect(other[0].area).toBe("Other area");
  });

  it("round-trips dates, restoredAheadAt, and utilityId", async () => {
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
    expect(found.startsAt).toBeInstanceOf(Date);
    expect(found.restoredAheadAt).toBeInstanceOf(Date);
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
    await store.upsertAdvisories([advisory({ id: 1 })]);
    expect(
      (await store.listOpenAdvisories(DEFAULT_UTILITY_ID)).map((a) => a.id),
    ).toEqual([]);
  });

  it("saves and loads pairs, skipping DELETE/INSERT when unchanged", async () => {
    const pairs = [
      {
        feeder: "FEEDER_03",
        barangayId: 1,
        barangay: "Asin",
        municipality: "BAGUIO CITY",
      },
    ];
    expect(await store.loadPairs()).toBeNull();
    const first = { pairs, refreshedAt: at("2026-11-28T00:00:00Z") };
    await store.savePairs(first);
    expect(await store.loadPairs()).toEqual(first);
    expect(fake.statements.some((s) => /DELETE FROM pairs/i.test(s.sql))).toBe(
      true,
    );
    expect(fake.statements.some((s) => /INSERT INTO pairs/i.test(s.sql))).toBe(
      true,
    );

    fake.statements.length = 0;
    const same = {
      pairs: pairs.map((pair) => ({ ...pair })),
      refreshedAt: at("2026-11-29T00:00:00Z"),
    };
    await store.savePairs(same);
    expect(await store.loadPairs()).toEqual(same);
    expect(
      fake.statements.some((s) =>
        /DELETE FROM pairs|INSERT INTO pairs/i.test(s.sql),
      ),
    ).toBe(false);

    fake.statements.length = 0;
    const changed = {
      pairs: [{ ...pairs[0], barangay: "Other" }],
      refreshedAt: at("2026-11-30T00:00:00Z"),
    };
    await store.savePairs(changed);
    expect(await store.loadPairs()).toEqual(changed);
    expect(fake.statements.some((s) => /DELETE FROM pairs/i.test(s.sql))).toBe(
      true,
    );
  });

  it("moves coverage earlier per utility under concurrent calls", async () => {
    expect(await store.loadCoverageStart()).toBeNull();
    await Promise.all([
      store.extendCoverage(at("2026-11-20T00:00:00Z")),
      store.extendCoverage(at("2026-11-25T00:00:00Z")),
      store.extendCoverage(at("2026-11-22T00:00:00Z")),
    ]);
    expect(await store.loadCoverageStart()).toEqual(at("2026-11-20T00:00:00Z"));
    await store.extendCoverage(at("2026-11-25T00:00:00Z"), "aleco");
    expect(await store.loadCoverageStart("aleco")).toEqual(
      at("2026-11-25T00:00:00Z"),
    );
    await store.extendCoverage(at("2026-11-15T00:00:00Z"), "aleco");
    expect(await store.loadCoverageStart("beneco")).toEqual(
      at("2026-11-20T00:00:00Z"),
    );
    expect(await store.loadCoverageStart("aleco")).toEqual(
      at("2026-11-15T00:00:00Z"),
    );
    expect(await store.loadCoverageStart("other-coop")).toBeNull();
  });

  it("records gaps and lists them in order per utility", async () => {
    const range = {
      from: at("2026-11-23T00:00:00Z"),
      to: at("2026-11-24T00:00:00Z"),
    };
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
      at: at("2026-11-23T03:00:00Z"),
      source: "advisories",
      reason: "other",
      utilityId: "other-coop",
    });
    const all = await store.listGaps(range);
    expect(all.map((g) => g.reason)).toEqual(["stale", "other", "timeout"]);
    expect(all[0].at).toBeInstanceOf(Date);
    expect(all.map((g) => g.utilityId)).toEqual([
      DEFAULT_UTILITY_ID,
      "other-coop",
      DEFAULT_UTILITY_ID,
    ]);
    expect(
      (await store.listGaps(range, DEFAULT_UTILITY_ID)).map((g) => g.reason),
    ).toEqual(["stale", "timeout"]);
    expect(
      (await store.listGaps(range, "other-coop")).map((g) => g.reason),
    ).toEqual(["other"]);
  });

  it("saves AI answers and loads only the keys that have one", async () => {
    await store.saveResolution(savedResolution);
    const found = await store.loadResolutions(["abc", "missing"]);
    expect([...found.keys()]).toEqual(["abc"]);
    expect(found.get("abc")).toEqual(savedResolution);
    expect(found.get("abc")?.resolvedAt).toBeInstanceOf(Date);
    expect((await store.loadResolutions([])).size).toBe(0);

    const { gazetteerVersion: _, ...older } = savedResolution;
    await store.saveResolution(older);
    expect((await store.loadResolutions(["abc"])).get("abc")).toEqual(older);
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

  it("saves, updates, and loads placements by composite key", async () => {
    const other: SavedPlacement = {
      ...placement,
      utilityId: "other-coop",
      id: 202,
      areaKey: "key-2",
    };
    await store.savePlacements([placement, other]);
    const loaded = await store.loadPlacements([
      { utilityId: "beneco", kind: "unscheduled", id: 101 },
      { utilityId: "other-coop", kind: "unscheduled", id: 202 },
      { utilityId: "beneco", kind: "unscheduled", id: 999 },
    ]);
    expect(loaded.size).toBe(2);
    expect(loaded.get("beneco:unscheduled:101")?.affected).toEqual(
      placement.affected,
    );
    expect(loaded.get("beneco:unscheduled:101")?.updatedAt).toBeInstanceOf(
      Date,
    );
    expect(loaded.get("other-coop:unscheduled:202")?.areaKey).toBe("key-2");

    const updated: SavedPlacement = {
      ...placement,
      placedBy: "ai",
      affected: { "1401102002": { kind: "partial" } },
      aiPcodes: ["1401102002"],
      unresolved: ["Somewhere"],
      updatedAt: at("2026-12-31T00:00:00Z"),
    };
    await store.savePlacements([updated]);
    expect(
      (
        await store.loadPlacements([
          { utilityId: "beneco", kind: "unscheduled", id: 101 },
        ])
      ).get("beneco:unscheduled:101"),
    ).toEqual(updated);
  });
});

describe("D1OutageStore parameter chunking", () => {
  let fake: FakeD1;
  let store: D1OutageStore;

  beforeEach(() => {
    fake = fakeD1();
    store = new D1OutageStore(fake.executor);
  });

  afterEach(() => {
    fake.sqlite.close();
  });

  it("never sends a statement with more than 90 bound parameters", async () => {
    for (const key of ["key-000", "key-100", "key-149"]) {
      await store.saveResolution({ ...savedResolution, key });
    }
    fake.statements.length = 0;
    const keys = Array.from(
      { length: 150 },
      (_, index) => `key-${String(index).padStart(3, "0")}`,
    );
    const loaded = await store.loadResolutions(keys);
    expect(loaded.size).toBe(3);
    expect(fake.statements).toHaveLength(3);
    expect(
      Math.max(...fake.statements.map((s) => s.params?.length ?? 0)),
    ).toBeLessThanOrEqual(90);

    fake.statements.length = 0;
    const advisories = Array.from({ length: 30 }, (_, index) =>
      advisory({ id: 1000 + index, area: `Area ${index}` }),
    );
    await store.upsertAdvisories(advisories);
    expect(
      Math.max(...fake.statements.map((s) => s.params?.length ?? 0)),
    ).toBeLessThanOrEqual(90);
    const found = await store.listAdvisories({
      from: at("2026-11-01T00:00:00Z"),
      to: at("2026-12-01T00:00:00Z"),
    });
    expect(found).toHaveLength(30);
  });

  it("chunks batch writes at 50 statements per batch", async () => {
    const advisories = Array.from({ length: 120 }, (_, index) =>
      advisory({ id: 2000 + index }),
    );
    await store.upsertAdvisories(advisories);
    expect(fake.batches.map((batch) => batch.length)).toEqual([50, 50, 20]);
    expect(
      Math.max(...fake.statements.map((s) => s.params?.length ?? 0)),
    ).toBeLessThanOrEqual(90);
  });

  it("chunks composite-key placement lookups below the parameter limit", async () => {
    const placements = Array.from({ length: 40 }, (_, index) => ({
      ...placement,
      id: 3000 + index,
    }));
    await store.savePlacements(placements);
    fake.statements.length = 0;
    const keys = [
      ...placements.map((p) => ({
        utilityId: p.utilityId,
        kind: p.kind,
        id: p.id,
      })),
      ...Array.from({ length: 5 }, (_, index) => ({
        utilityId: "beneco" as const,
        kind: "unscheduled" as const,
        id: 9000 + index,
      })),
    ];
    const loaded = await store.loadPlacements(keys);
    expect(loaded.size).toBe(40);
    expect(
      Math.max(...fake.statements.map((s) => s.params?.length ?? 0)),
    ).toBeLessThanOrEqual(90);
    expect(fake.statements.length).toBe(2);
  });
});

describe("D1 drivers", () => {
  it("createBindingD1Executor delegates to prepare/bind/all/batch", async () => {
    interface FakePreparedStatement {
      bind(...next: unknown[]): FakePreparedStatement;
      all<T>(): Promise<{ results: T[] }>;
      run(): Promise<{ success: boolean }>;
    }
    const ran: string[] = [];
    const makeStatement = (
      sql: string,
      params: readonly unknown[] = [],
    ): FakePreparedStatement => ({
      bind(...next: unknown[]) {
        return makeStatement(sql, next);
      },
      async all<T>() {
        return { results: [{ sql, params }] as T[] };
      },
      async run() {
        ran.push(sql);
        return { success: true };
      },
    });
    const db: D1DatabaseLike = {
      prepare(sql) {
        return makeStatement(sql);
      },
      async batch(stmts) {
        for (const stmt of stmts) await stmt.run();
        return [];
      },
    };
    const executor = createBindingD1Executor(db);
    const rows = await executor.query<{ sql: string; params: unknown[] }>({
      sql: "SELECT 1",
      params: ["x"],
    });
    expect(rows).toEqual([{ sql: "SELECT 1", params: ["x"] }]);
    await executor.batch([{ sql: "WRITE 1", params: [1] }, { sql: "WRITE 2" }]);
    expect(ran).toEqual(["WRITE 1", "WRITE 2"]);
  });

  it("createHttpD1Executor sends authenticated POST and returns result[0].results", async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return Response.json({
        success: true,
        result: [{ results: [{ id: 7 }] }],
      });
    }) as typeof fetch;
    const executor = createHttpD1Executor({
      accountId: "acct-1",
      databaseId: "db-1",
      apiToken: "token-1",
      fetch: fetchMock,
    });
    const rows = await executor.query<{ id: number }>({
      sql: "SELECT id FROM t WHERE kind = ?",
      params: ["unscheduled"],
    });
    expect(rows).toEqual([{ id: 7 }]);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(
      "https://api.cloudflare.com/client/v4/accounts/acct-1/d1/database/db-1/query",
    );
    expect(calls[0].init?.method).toBe("POST");
    const headers = new Headers(calls[0].init?.headers);
    expect(headers.get("Authorization")).toBe("Bearer token-1");
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      sql: "SELECT id FROM t WHERE kind = ?",
      params: ["unscheduled"],
    });
  });

  it("createHttpD1Executor batch executes statements sequentially", async () => {
    const bodies: unknown[] = [];
    const fetchMock = (async (
      _input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({ success: true, result: [{ results: [] }] });
    }) as typeof fetch;
    const executor = createHttpD1Executor({
      accountId: "acct-1",
      databaseId: "db-1",
      apiToken: "token-1",
      fetch: fetchMock,
    });
    await executor.batch([
      { sql: "INSERT A", params: [1] },
      { sql: "INSERT B", params: [2] },
    ]);
    expect(bodies).toEqual([
      { sql: "INSERT A", params: [1] },
      { sql: "INSERT B", params: [2] },
    ]);
  });

  it("createHttpD1Executor throws descriptive errors on non-2xx responses", async () => {
    const fetchMock = (async () =>
      new Response(
        JSON.stringify({
          success: false,
          errors: [{ message: "no such table: missing" }],
        }),
        {
          status: 500,
          statusText: "Internal Server Error",
          headers: { "Content-Type": "application/json" },
        },
      )) as typeof fetch;
    const executor = createHttpD1Executor({
      accountId: "acct-1",
      databaseId: "db-1",
      apiToken: "token-1",
      fetch: fetchMock,
    });
    await expect(executor.query({ sql: "SELECT 1" })).rejects.toThrow(
      /D1 HTTP query failed \(500 Internal Server Error\): no such table: missing/,
    );
  });

  it("createHttpD1Executor throws descriptive errors when success is false", async () => {
    const fetchMock = (async () =>
      Response.json({
        success: false,
        errors: [{ message: "SQLITE_ERROR: near bad" }],
      })) as typeof fetch;
    const executor = createHttpD1Executor({
      accountId: "acct-1",
      databaseId: "db-1",
      apiToken: "token-1",
      fetch: fetchMock,
    });
    await expect(executor.query({ sql: "BAD" })).rejects.toThrow(
      /D1 HTTP query was not successful: SQLITE_ERROR: near bad/,
    );
  });
});
