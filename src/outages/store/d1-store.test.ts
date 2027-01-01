import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Advisory } from "../advisory/types.ts";
import {
  createBindingD1Executor,
  createHttpD1Executor,
  type D1DatabaseLike,
  type D1Executor,
  D1OutageStore,
} from "./d1-store.ts";
import { type FakeD1, fakeD1 } from "./fake-d1.ts";
import type { SavedPlacement, SavedResolution } from "./types.ts";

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

function pair(index: number) {
  return {
    feeder: `FEEDER_${String(index).padStart(3, "0")}`,
    barangayId: index,
    barangay: `Barangay ${index}`,
    municipality: "BAGUIO CITY",
  };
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

describe("D1OutageStore", () => {
  let fake: FakeD1;
  let store: D1OutageStore;

  beforeEach(() => {
    fake = fakeD1();
    store = new D1OutageStore(fake.executor);
  });

  afterEach(() => {
    fake.sqlite.close();
  });

  it("applies migrations cleanly", () => {
    const tables = fake.sqlite
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
      .map((row) => (row as { name: string }).name);
    expect(tables).toEqual([
      "advisories",
      "advisory_placements",
      "area_catalog",
      "area_catalog_fts",
      "area_catalog_fts_config",
      "area_catalog_fts_data",
      "area_catalog_fts_docsize",
      "area_catalog_fts_idx",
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
      "area_catalog_seed_batch",
      "gaps_utility_at",
    ]);
  });

  it("falls back to legacy coverage metadata only for BENECO", async () => {
    const legacy = at("2026-11-20T00:00:00Z");
    fake.sqlite
      .prepare("INSERT INTO meta (key, value) VALUES (?, ?)")
      .run("coverage_start", legacy.toISOString());
    expect(await store.loadCoverageStart("beneco")).toEqual(legacy);
    expect(await store.loadCoverageStart("aleco")).toBeNull();
  });

  it("skips DELETE/INSERT writes when pairs are unchanged", async () => {
    const pairs = [pair(1)];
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
      pairs: pairs.map((item) => ({ ...item })),
      refreshedAt: at("2026-11-29T00:00:00Z"),
    };
    await store.savePairs(same);
    expect(await store.loadPairs()).toEqual(same);
    expect(
      fake.statements.some((s) =>
        /DELETE FROM pairs|INSERT INTO pairs/i.test(s.sql),
      ),
    ).toBe(false);
  });

  it("packs a 431-pair rewrite into one batch under the parameter limit", async () => {
    const pairs = Array.from({ length: 431 }, (_, index) => pair(index));
    await store.savePairs({
      pairs,
      refreshedAt: at("2026-11-28T00:00:00Z"),
    });
    expect(fake.batches).toHaveLength(1);
    expect(fake.batches[0].length).toBeLessThanOrEqual(50);
    expect(
      Math.max(
        ...fake.batches[0].map((statement) => statement.params?.length ?? 0),
      ),
    ).toBeLessThanOrEqual(90);
    expect((await store.loadPairs())?.pairs).toEqual(pairs);
  });

  it("invalidates cached pairs on a mid-write failure instead of exposing partial rows", async () => {
    const first = {
      pairs: [pair(1)],
      refreshedAt: at("2026-11-28T00:00:00Z"),
    };
    await store.savePairs(first);
    expect(await store.loadPairs()).toEqual(first);

    const failingExecutor: D1Executor = {
      query: (stmt) => fake.executor.query(stmt),
      async batch(stmts) {
        for (let index = 0; index < stmts.length; index += 1) {
          if (index === 3) throw new Error("injected mid-write failure");
          await fake.executor.batch([stmts[index]]);
        }
      },
    };
    const failingStore = new D1OutageStore(failingExecutor);
    const nextPairs = Array.from({ length: 21 }, (_, index) =>
      pair(100 + index),
    );
    await expect(
      failingStore.savePairs({
        pairs: nextPairs,
        refreshedAt: at("2026-11-29T00:00:00Z"),
      }),
    ).rejects.toThrow("injected mid-write failure");

    const partial = fake.sqlite
      .prepare("SELECT COUNT(*) AS count FROM pairs")
      .get() as { count: number };
    expect(partial.count).toBe(20);
    expect(await failingStore.loadPairs()).toBeNull();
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

  it("chunks composite-key advisory lookups below the parameter limit", async () => {
    const advisories = Array.from({ length: 31 }, (_, index) =>
      advisory({ id: 4000 + index }),
    );
    await store.upsertAdvisories(advisories);
    fake.statements.length = 0;
    const keys = [
      ...advisories.map((item) => ({
        utilityId: item.utilityId ?? "beneco",
        kind: item.kind,
        id: item.id,
      })),
      ...Array.from({ length: 5 }, (_, index) => ({
        utilityId: "beneco" as const,
        kind: "unscheduled" as const,
        id: 9500 + index,
      })),
    ];
    const loaded = await store.loadAdvisoriesByKeys(keys);
    expect(loaded).toHaveLength(31);
    expect(fake.statements).toHaveLength(2);
    expect(
      Math.max(...fake.statements.map((s) => s.params?.length ?? 0)),
    ).toBeLessThanOrEqual(90);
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
      ...placements.map((item) => ({
        utilityId: item.utilityId,
        kind: item.kind,
        id: item.id,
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
    const ran: { sql: string; params: readonly unknown[] }[] = [];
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
        ran.push({ sql, params });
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
    expect(ran).toEqual([
      { sql: "WRITE 1", params: [1] },
      { sql: "WRITE 2", params: [] },
    ]);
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

  it("createHttpD1Executor throws when a successful response has an invalid result", async () => {
    const fetchMock = (async () =>
      Response.json({
        success: true,
        result: { results: [] },
      })) as typeof fetch;
    const executor = createHttpD1Executor({
      accountId: "acct-1",
      databaseId: "db-1",
      apiToken: "token-1",
      fetch: fetchMock,
    });
    await expect(executor.query({ sql: "SELECT 1" })).rejects.toThrow(
      /D1 HTTP query failed: response result is not an array/,
    );
  });

  it("createHttpD1Executor retries transient fetch failures and succeeds", async () => {
    let calls = 0;
    const fetchMock = (async () => {
      calls += 1;
      if (calls < 3) {
        throw Object.assign(new TypeError("fetch failed"), {
          cause: Object.assign(new Error("socket hang up"), {
            code: "ECONNRESET",
          }),
        });
      }
      return Response.json({
        success: true,
        result: [{ results: [{ id: 11 }] }],
      });
    }) as typeof fetch;
    const executor = createHttpD1Executor({
      accountId: "acct-1",
      databaseId: "db-1",
      apiToken: "token-1",
      fetch: fetchMock,
      retryDelayMs: 0,
    });
    await expect(executor.query({ sql: "SELECT 11" })).resolves.toEqual([
      { id: 11 },
    ]);
    expect(calls).toBe(3);
  });

  it.each([
    429, 502, 503, 504,
  ])("createHttpD1Executor retries HTTP %i responses and succeeds", async (status) => {
    const mock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("busy", { status, statusText: "Transient" }),
      )
      .mockResolvedValueOnce(
        Response.json({
          success: true,
          result: [{ results: [{ id: 12 }] }],
        }),
      );
    const executor = createHttpD1Executor({
      accountId: "acct-1",
      databaseId: "db-1",
      apiToken: "token-1",
      fetch: mock as unknown as typeof fetch,
      retryDelayMs: 0,
    });
    await expect(executor.query({ sql: "SELECT 12" })).resolves.toEqual([
      { id: 12 },
    ]);
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it("createHttpD1Executor retries a 500 without structured JSON errors", async () => {
    const mock = vi
      .fn()
      .mockResolvedValueOnce(new Response("gateway error", { status: 500 }))
      .mockResolvedValueOnce(
        Response.json({ success: true, result: [{ results: [] }] }),
      );
    const executor = createHttpD1Executor({
      accountId: "acct-1",
      databaseId: "db-1",
      apiToken: "token-1",
      fetch: mock as unknown as typeof fetch,
      retryDelayMs: 0,
    });
    await expect(executor.query({ sql: "SELECT 1" })).resolves.toEqual([]);
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it("createHttpD1Executor reports cause details after exhausting retries", async () => {
    const rootCause = Object.assign(
      new Error("getaddrinfo ENOTFOUND api.cloudflare.com"),
      { code: "ENOTFOUND" },
    );
    const fetchError = Object.assign(new TypeError("fetch failed"), {
      cause: rootCause,
    });
    const mock = vi.fn(async () => {
      throw fetchError;
    });
    const executor = createHttpD1Executor({
      accountId: "acct-1",
      databaseId: "db-1",
      apiToken: "token-1",
      fetch: mock as unknown as typeof fetch,
      maxRetries: 2,
      retryDelayMs: 0,
    });
    const caught = await executor.query({ sql: "SELECT 1" }).then(
      () => {
        throw new Error("expected the query to fail");
      },
      (error: unknown) => error,
    );
    expect(mock).toHaveBeenCalledTimes(3);
    expect(caught).toBeInstanceOf(Error);
    const error = caught as Error & { cause?: unknown };
    expect(error.message).toContain("D1 HTTP fetch failed: fetch failed");
    expect(error.message).toContain("ENOTFOUND");
    expect(error.message).toContain("getaddrinfo ENOTFOUND");
    expect(error.cause).toBe(fetchError);
  });

  it.each([
    [400, { success: false, errors: [{ message: "bad request" }] }],
    [500, { success: false, errors: [{ message: "no such table: missing" }] }],
  ])("createHttpD1Executor does not retry HTTP %i with structured JSON errors", async (status, body) => {
    const mock = vi.fn(async () =>
      Response.json(body, { status, statusText: "Permanent" }),
    );
    const executor = createHttpD1Executor({
      accountId: "acct-1",
      databaseId: "db-1",
      apiToken: "token-1",
      fetch: mock as unknown as typeof fetch,
      retryDelayMs: 0,
    });
    await expect(executor.query({ sql: "SELECT 1" })).rejects.toThrow(
      `D1 HTTP query failed (${status} Permanent)`,
    );
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it("createHttpD1Executor retries INSERT ... ON CONFLICT on fetch failure", async () => {
    let calls = 0;
    const fetchMock = (async () => {
      calls += 1;
      if (calls === 1) throw new TypeError("fetch failed");
      return Response.json({ success: true, result: [{ results: [] }] });
    }) as typeof fetch;
    const executor = createHttpD1Executor({
      accountId: "acct-1",
      databaseId: "db-1",
      apiToken: "token-1",
      fetch: fetchMock,
      retryDelayMs: 0,
    });
    await expect(
      executor.query({
        sql: `INSERT INTO advisories (utility_id, kind, id) VALUES (?, ?, ?)
              ON CONFLICT (utility_id, kind, id) DO UPDATE SET id = excluded.id`,
        params: ["beneco", "unscheduled", 1],
      }),
    ).resolves.toEqual([]);
    expect(calls).toBe(2);
  });

  it.each([
    "INSERT OR IGNORE INTO gaps (at) VALUES (?)",
    "INSERT OR REPLACE INTO gaps (at) VALUES (?)",
  ])("createHttpD1Executor retries %s on a 503 response", async (sql) => {
    const mock = vi
      .fn()
      .mockResolvedValueOnce(new Response("busy", { status: 503 }))
      .mockResolvedValueOnce(
        Response.json({ success: true, result: [{ results: [] }] }),
      );
    const executor = createHttpD1Executor({
      accountId: "acct-1",
      databaseId: "db-1",
      apiToken: "token-1",
      fetch: mock as unknown as typeof fetch,
      retryDelayMs: 0,
    });
    await expect(executor.query({ sql })).resolves.toEqual([]);
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it("createHttpD1Executor does not retry a plain INSERT on fetch failure", async () => {
    const mock = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    const executor = createHttpD1Executor({
      accountId: "acct-1",
      databaseId: "db-1",
      apiToken: "token-1",
      fetch: mock as unknown as typeof fetch,
      maxRetries: 2,
      retryDelayMs: 0,
    });
    await expect(
      executor.query({
        sql: "INSERT INTO gaps (at, source, reason, utility_id) VALUES (?, ?, ?, ?)",
        params: [1, "advisories", "timeout", "beneco"],
      }),
    ).rejects.toThrow("D1 HTTP fetch failed: fetch failed");
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it("createHttpD1Executor does not retry a plain INSERT on timeout", async () => {
    const mock = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          );
        }),
    );
    const executor = createHttpD1Executor({
      accountId: "acct-1",
      databaseId: "db-1",
      apiToken: "token-1",
      fetch: mock as unknown as typeof fetch,
      timeoutMs: 5,
      maxRetries: 2,
      retryDelayMs: 0,
    });
    await expect(
      executor.query({
        sql: "INSERT INTO pairs (feeder, barangay_id, barangay, municipality) VALUES (?, ?, ?, ?)",
        params: ["FEEDER_03", 1, "Asin", "BAGUIO CITY"],
      }),
    ).rejects.toThrow(/D1 HTTP fetch failed: .*timeout/i);
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it("createHttpD1Executor does not retry a plain INSERT on a 503 response", async () => {
    const mock = vi.fn(
      async () => new Response("busy", { status: 503, statusText: "Busy" }),
    );
    const executor = createHttpD1Executor({
      accountId: "acct-1",
      databaseId: "db-1",
      apiToken: "token-1",
      fetch: mock as unknown as typeof fetch,
      maxRetries: 2,
      retryDelayMs: 0,
    });
    await expect(
      executor.query({ sql: "INSERT INTO gaps (at) VALUES (?)", params: [1] }),
    ).rejects.toThrow("D1 HTTP query failed (503 Busy)");
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it("createHttpD1Executor aborts requests after timeoutMs", async () => {
    const mock = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          );
        }),
    );
    const executor = createHttpD1Executor({
      accountId: "acct-1",
      databaseId: "db-1",
      apiToken: "token-1",
      fetch: mock as unknown as typeof fetch,
      timeoutMs: 5,
      maxRetries: 0,
    });
    await expect(executor.query({ sql: "SELECT 1" })).rejects.toThrow(
      /D1 HTTP fetch failed: .*timeout/i,
    );
  });
});
