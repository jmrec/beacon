import RedisMock from "ioredis-mock";
import Valkey from "iovalkey";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { Advisory } from "../advisory/types.ts";
import { InMemoryOutageStore } from "./memory-store.ts";
import type { OutageStore, SavedResolution } from "./types.ts";
import { ValkeyOutageStore } from "./valkey-store.ts";

const at = (iso: string) => new Date(iso);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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

const createdClients: Valkey[] = [];
const realUrl = process.env.VALKEY_URL;

const factories: [string, () => Promise<OutageStore>][] = [
  ["in-memory", async () => new InMemoryOutageStore()],
  [
    "valkey (mock client)",
    async () => {
      const client = new RedisMock() as unknown as Valkey;
      await client.flushall();
      return new ValkeyOutageStore({ client });
    },
  ],
];
if (realUrl) {
  factories.push([
    "valkey (VALKEY_URL)",
    async () => {
      const client = new Valkey(realUrl);
      createdClients.push(client);
      return new ValkeyOutageStore({
        client,
        prefix: `beacon-test:${crypto.randomUUID()}:`,
      });
    },
  ]);
}

afterAll(async () => {
  await Promise.all(createdClients.map((client) => client.quit()));
});

describe.each(factories)("OutageStore: %s", (_name, create) => {
  let store: OutageStore;
  beforeEach(async () => {
    store = await create();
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
    ]);
    const found = await store.listAdvisories({
      from: at("2026-11-23T00:00:00Z"),
      to: at("2026-11-24T00:00:00Z"),
    });
    expect(found.map((a) => a.id).sort()).toEqual([1, 3]);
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

  it("lets one owner hold the lock until release or expiry", async () => {
    expect(await store.acquireLock("a", 5_000)).toBe(true);
    expect(await store.acquireLock("b", 5_000)).toBe(false);
    await store.releaseLock("b");
    expect(await store.acquireLock("b", 5_000)).toBe(false);
    await store.releaseLock("a");
    expect(await store.acquireLock("b", 5_000)).toBe(true);
    await store.releaseLock("b");

    expect(await store.acquireLock("a", 30)).toBe(true);
    await sleep(80);
    expect(await store.acquireLock("b", 5_000)).toBe(true);
  });

  it("saves AI answers and loads only the keys that have one", async () => {
    const saved: SavedResolution = {
      key: "abc",
      resolution: {
        municipalities: [
          {
            id: 1401102,
            name: "Baguio City",
            pcode: "PH1401102",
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
    };
    await store.saveResolution(saved);

    const found = await store.loadResolutions(["abc", "missing"]);
    expect([...found.keys()]).toEqual(["abc"]);
    expect(found.get("abc")).toEqual(saved);
    expect(found.get("abc")?.resolvedAt).toBeInstanceOf(Date);
    expect((await store.loadResolutions([])).size).toBe(0);
  });

  it("trims old completed advisories and gaps but keeps open ones", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 1,
        startsAt: at("2026-10-01T01:00:00Z"),
        endsAt: at("2026-10-01T02:00:00Z"),
      }),
      advisory({ id: 2 }),
      advisory({
        id: 3,
        state: "ongoing",
        startsAt: at("2026-09-01T00:00:00Z"),
        endsAt: null,
      }),
      advisory({ id: 4, startsAt: null, endsAt: null }),
    ]);
    await store.recordGap({
      at: at("2026-10-01T00:00:00Z"),
      source: "advisories",
      reason: "old",
    });
    await store.recordGap({
      at: at("2026-11-23T00:00:00Z"),
      source: "advisories",
      reason: "recent",
    });
    await store.trim(at("2026-11-01T00:00:00Z"));

    const all = await store.listAdvisories({
      from: at("2026-01-01T00:00:00Z"),
      to: at("2026-12-31T00:00:00Z"),
    });
    expect(all.map((a) => a.id).sort()).toEqual([2, 3]);
    expect((await store.listOpenAdvisories()).map((a) => a.id)).toEqual([3]);
    const gaps = await store.listGaps({
      from: at("2026-01-01T00:00:00Z"),
      to: at("2026-12-31T00:00:00Z"),
    });
    expect(gaps.map((g) => g.reason)).toEqual(["recent"]);
  });
});
