import { describe, expect, it } from "vitest";
import type { FeederBarangayPair, PairMappingSource } from "./adms/types.ts";
import type { Advisory, AdvisorySource } from "./advisory/types.ts";
import { OutagePoller, type PollerLogger } from "./poller.ts";
import { InMemoryOutageStore } from "./store/memory-store.ts";
import type { OutagePeriod } from "./types.ts";

const NOW = new Date("2026-11-28T00:00:00Z");
const quiet: PollerLogger = { info() {}, error() {} };
const everything = {
  from: new Date("2026-01-01T00:00:00Z"),
  to: new Date("2026-12-31T00:00:00Z"),
};

function advisory(overrides: Partial<Advisory>): Advisory {
  return {
    id: 1,
    kind: "unscheduled",
    state: "ongoing",
    feederRaw: "Feeder 3",
    feeder: "FEEDER_03",
    area: "Baguio City",
    reason: "Repair",
    consumers: null,
    startsAt: new Date("2026-11-27T20:00:00Z"),
    endsAt: null,
    timesConsistent: true,
    ...overrides,
  };
}

class FakeAdvisories implements AdvisorySource {
  calls: OutagePeriod[] = [];
  failing = new Set<OutagePeriod>();
  constructor(readonly byPeriod: Record<string, Advisory[]>) {}
  async fetchAdvisories(period: OutagePeriod): Promise<Advisory[]> {
    this.calls.push(period);
    if (this.failing.has(period)) throw new Error(`${period} timed out`);
    return this.byPeriod[period] ?? [];
  }
}

class FakeMapping implements PairMappingSource {
  calls = 0;
  fail = false;
  async fetchPairs(): Promise<FeederBarangayPair[]> {
    this.calls += 1;
    if (this.fail) throw new Error("502");
    return [
      {
        feeder: "FEEDER_03",
        barangayId: 1,
        barangay: "Asin",
        municipality: "BAGUIO CITY",
      },
    ];
  }
}

function setup(
  options: {
    advisories?: FakeAdvisories;
    store?: InMemoryOutageStore;
    mapping?: FakeMapping;
  } = {},
) {
  const clock = { now: () => NOW };
  const store = options.store ?? new InMemoryOutageStore();
  const advisories =
    options.advisories ??
    new FakeAdvisories({
      this_week: [
        advisory({ id: 1 }),
        advisory({
          id: 2,
          state: "restored",
          endsAt: new Date("2026-11-27T22:00:00Z"),
        }),
      ],
      last_week: [
        advisory({
          id: 2,
          state: "restored",
          endsAt: new Date("2026-11-27T22:00:00Z"),
        }),
      ],
    });
  const mapping = options.mapping ?? new FakeMapping();
  const poller = new OutagePoller({
    advisories,
    mapping,
    store,
    clock,
    logger: quiet,
  });
  return { poller, store, advisories, mapping };
}

describe("OutagePoller.runOnce", () => {
  it("stores advisories once across periods and counts open ones", async () => {
    const { poller, store, advisories } = setup();
    const result = await poller.runOnce();
    expect(result).toMatchObject({
      ran: true,
      advisories: 2,
      open: 1,
      gaps: 0,
      mapping: "refreshed",
    });
    expect(advisories.calls).toEqual(["this_week", "last_week"]);
    expect(await store.listAdvisories(everything)).toHaveLength(2);
  });

  it("does not abort the poll when recording a gap fails", async () => {
    const store = new InMemoryOutageStore();
    store.recordGap = async () => {
      throw new Error("D1 down");
    };
    const errors: string[] = [];
    const advisories = new FakeAdvisories({
      this_week: [advisory({ id: 1 })],
      last_week: [],
    });
    advisories.failing.add("last_week");
    const poller = new OutagePoller({
      advisories,
      mapping: new FakeMapping(),
      store,
      clock: { now: () => NOW },
      logger: {
        info() {},
        error: (message) => errors.push(message),
      },
    });

    const result = await poller.runOnce();

    expect(result).toMatchObject({ ran: true, advisories: 1, gaps: 1 });
    expect(errors).toEqual(["poll: failed to record advisories gap"]);
  });

  it("queries open advisories only once on a fully successful poll", async () => {
    const store = new InMemoryOutageStore();
    let calls = 0;
    const listOpen = store.listOpenAdvisories.bind(store);
    store.listOpenAdvisories = async (utilityId?: string) => {
      calls += 1;
      return listOpen(utilityId);
    };
    const { poller } = setup({ store });

    const result = await poller.runOnce();

    expect(result.open).toBe(1);
    expect(calls).toBe(1);
  });

  it("covers everything back to the start of the earliest period fetched", async () => {
    const { poller, store } = setup();
    await poller.runOnce();
    expect(await store.loadCoverageStart()).toEqual(
      new Date("2026-11-15T16:00:00.000Z"),
    );
  });

  it("does not upsert unchanged advisories on a second identical poll", async () => {
    const { poller, store } = setup();
    const sizes: number[] = [];
    const upsert = store.upsertAdvisories.bind(store);
    store.upsertAdvisories = async (advisories) => {
      sizes.push(advisories.length);
      await upsert(advisories);
    };
    await poller.runOnce();
    await poller.runOnce();
    expect(sizes).toEqual([2]);
  });

  it("does not re-upsert undated or out-of-week advisories on identical polls", async () => {
    const undated = advisory({
      id: 21,
      kind: "scheduled",
      state: "scheduled",
      startsAt: null,
      endsAt: null,
    });
    const outOfWeek = advisory({
      id: 22,
      kind: "scheduled",
      state: "scheduled",
      startsAt: new Date("2026-11-10T01:00:00Z"),
      endsAt: new Date("2026-11-10T09:00:00Z"),
    });
    const advisories = new FakeAdvisories({
      this_week: [undated, outOfWeek],
      last_week: [undated, outOfWeek],
    });
    const { poller, store } = setup({ advisories });
    const sizes: number[] = [];
    const upsert = store.upsertAdvisories.bind(store);
    store.upsertAdvisories = async (items) => {
      sizes.push(items.length);
      await upsert(items);
    };
    await poller.runOnce();
    await poller.runOnce();
    expect(sizes).toEqual([2]);
  });

  it("extends coverage later when a failed period succeeds", async () => {
    const advisories = new FakeAdvisories({});
    advisories.failing.add("last_week");
    const { poller, store } = setup({ advisories });
    await poller.runOnce();
    expect(await store.loadCoverageStart()).toEqual(
      new Date("2026-11-22T16:00:00.000Z"),
    );
    advisories.failing.clear();
    await poller.runOnce();
    expect(await store.loadCoverageStart()).toEqual(
      new Date("2026-11-15T16:00:00.000Z"),
    );
  });

  it("records a gap and keeps the other period when one fetch fails", async () => {
    const advisories = new FakeAdvisories({
      this_week: [advisory({ id: 1 })],
      last_week: [advisory({ id: 9 })],
    });
    advisories.failing.add("last_week");
    const { poller, store } = setup({ advisories });
    const result = await poller.runOnce();
    expect(result.gaps).toBe(1);
    expect(result.advisories).toBe(1);
    const gaps = await store.listGaps(everything);
    expect(gaps).toEqual([
      {
        at: NOW,
        source: "advisories",
        reason: "last_week: last_week timed out",
        utilityId: "beneco",
      },
    ]);
  });

  it("refreshes the mapping daily and keeps the old pairs on failure", async () => {
    const mapping = new FakeMapping();
    const { poller, store } = setup({ mapping });
    expect((await poller.runOnce()).mapping).toBe("refreshed");
    expect((await poller.runOnce()).mapping).toBe("cached");
    expect(mapping.calls).toBe(1);

    await store.savePairs({
      pairs: [],
      refreshedAt: new Date(NOW.getTime() - 2 * 24 * 60 * 60 * 1000),
    });
    mapping.fail = true;
    const result = await poller.runOnce();
    expect(result).toMatchObject({ mapping: "failed", gaps: 1 });
    expect((await store.loadPairs())?.pairs).toEqual([]);
    expect((await store.listGaps(everything))[0].source).toBe("mapping");
  });

  it("skips a poll while the previous one is still running", async () => {
    const { poller, advisories } = setup();
    const first = poller.runOnce();
    expect((await poller.runOnce()).ran).toBe(false);
    expect((await first).ran).toBe(true);
    expect(advisories.calls).toEqual(["this_week", "last_week"]);
    expect((await poller.runOnce()).ran).toBe(true);
  });

  it("polls again after a run fails", async () => {
    const { poller, store } = setup();
    const upsert = store.upsertAdvisories.bind(store);
    store.upsertAdvisories = async () => {
      throw new Error("store down");
    };
    await expect(poller.runOnce()).rejects.toThrow("store down");
    store.upsertAdvisories = upsert;
    expect((await poller.runOnce()).ran).toBe(true);
  });

  it("keeps old advisories and gaps across polls", async () => {
    const old = advisory({
      id: 5,
      state: "restored",
      startsAt: new Date("2026-06-01T00:00:00Z"),
      endsAt: new Date("2026-06-01T02:00:00Z"),
    });
    const { poller, store } = setup();
    await store.upsertAdvisories([old]);
    await store.recordGap({
      at: new Date("2026-06-01T00:00:00Z"),
      source: "advisories",
      reason: "old",
    });
    await poller.runOnce();
    await poller.runOnce();
    expect((await store.listAdvisories(everything)).map((a) => a.id)).toContain(
      5,
    );
    expect((await store.listGaps(everything)).map((g) => g.reason)).toContain(
      "old",
    );
  });
});

describe("OutagePoller duplicate reconciliation", () => {
  it("deletes a stored legacy duplicate when the current new id is polled", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([advisory({ id: 100 })]);
    const advisories = new FakeAdvisories({
      this_week: [advisory({ id: 1 })],
      last_week: [advisory({ id: 1 })],
    });
    const { poller } = setup({ store, advisories });

    const result = await poller.runOnce();

    expect(result.fetched.map((a) => a.id)).toEqual([1]);
    expect(result.changed.map((a) => a.id)).toEqual([1]);
    expect((await store.listAdvisories(everything)).map((a) => a.id)).toEqual([
      1,
    ]);
  });

  it("collapses duplicate incoming content to the id already in the store", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([advisory({ id: 2 })]);
    const advisories = new FakeAdvisories({
      this_week: [advisory({ id: 1 }), advisory({ id: 2 })],
      last_week: [advisory({ id: 1 }), advisory({ id: 2 })],
    });
    const { poller } = setup({ store, advisories });

    const result = await poller.runOnce();

    expect(result.fetched.map((a) => a.id)).toEqual([2]);
    expect((await store.listAdvisories(everything)).map((a) => a.id)).toEqual([
      2,
    ]);
  });

  it("keeps same-area rows with a different window or different reason", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([
      advisory({
        id: 50,
        state: "restored",
        startsAt: new Date("2026-11-27T20:00:00Z"),
        endsAt: new Date("2026-11-27T22:00:00Z"),
      }),
      advisory({
        id: 51,
        state: "restored",
        reason: "Vegetation clearing",
        endsAt: new Date("2026-11-27T23:00:00Z"),
      }),
    ]);
    const advisories = new FakeAdvisories({
      this_week: [advisory({ id: 1 })],
      last_week: [],
    });
    const { poller } = setup({ store, advisories });

    await poller.runOnce();

    const ids = (await store.listAdvisories(everything))
      .map((a) => a.id)
      .sort((a, b) => a - b);
    expect(ids).toEqual([1, 50, 51]);
  });

  it("keeps unmatched pre-existing history rows", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([
      advisory({
        id: 5,
        state: "restored",
        startsAt: new Date("2026-06-01T00:00:00Z"),
        endsAt: new Date("2026-06-01T02:00:00Z"),
      }),
    ]);
    const advisories = new FakeAdvisories({
      this_week: [advisory({ id: 1 })],
      last_week: [],
    });
    const { poller } = setup({ store, advisories });

    await poller.runOnce();

    const ids = (await store.listAdvisories(everything))
      .map((a) => a.id)
      .sort((a, b) => a - b);
    expect(ids).toEqual([1, 5]);
  });

  it("removes the stale duplicate's placements and keeps coverage and withdrawal working", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([advisory({ id: 100 })]);
    await store.savePlacements([
      {
        utilityId: "beneco",
        kind: "unscheduled",
        id: 100,
        areaKey: "legacy",
        gazetteerVersion: "v1",
        placedBy: "rules",
        affected: { "1401102002": { kind: "whole" } },
        unresolved: [],
        updatedAt: NOW,
      },
    ]);
    const advisories = new FakeAdvisories({
      this_week: [advisory({ id: 1 })],
      last_week: [advisory({ id: 1 })],
    });
    const { poller } = setup({ store, advisories });

    const first = await poller.runOnce();

    expect(first).toMatchObject({ advisories: 1, withdrawn: 0 });
    expect(await store.loadCoverageStart()).toEqual(
      new Date("2026-11-15T16:00:00.000Z"),
    );
    expect(
      (
        await store.loadPlacements([
          { utilityId: "beneco", kind: "unscheduled", id: 100 },
        ])
      ).size,
    ).toBe(0);

    advisories.byPeriod.this_week = [];
    advisories.byPeriod.last_week = [];
    const second = await poller.runOnce();

    expect(second).toMatchObject({ withdrawn: 1, open: 0 });
    const [stored] = await store.listAdvisories(everything);
    expect(stored).toMatchObject({ id: 1, state: "withdrawn" });
  });

  it("keeps the canonical row when deleting the stale duplicate fails", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([advisory({ id: 100 })]);
    const deleteAdvisories = store.deleteAdvisories.bind(store);
    store.deleteAdvisories = async () => {
      throw new Error("delete failed");
    };
    const advisories = new FakeAdvisories({
      this_week: [advisory({ id: 1 })],
      last_week: [],
    });
    const { poller } = setup({ store, advisories });

    await expect(poller.runOnce()).rejects.toThrow("delete failed");
    expect((await store.listAdvisories(everything)).map((a) => a.id)).toContain(
      1,
    );

    store.deleteAdvisories = deleteAdvisories;
    const result = await poller.runOnce();
    expect(result.fetched.map((a) => a.id)).toEqual([1]);
    expect((await store.listAdvisories(everything)).map((a) => a.id)).toEqual([
      1,
    ]);
  });
});

describe("OutagePoller withdrawal", () => {
  const ongoing = advisory({ id: 7 });

  it("withdraws an ongoing advisory that dropped out of the feeds", async () => {
    const advisories = new FakeAdvisories({ this_week: [ongoing] });
    const { poller, store } = setup({ advisories });
    expect((await poller.runOnce()).open).toBe(1);

    advisories.byPeriod.this_week = [];
    const result = await poller.runOnce();
    expect(result).toMatchObject({ open: 0, withdrawn: 1 });
    expect(await store.listOpenAdvisories()).toEqual([]);
    const [stored] = await store.listAdvisories(everything);
    expect(stored.state).toBe("withdrawn");
  });

  it("keeps it open when a period failed, since the feed is incomplete", async () => {
    const advisories = new FakeAdvisories({ this_week: [ongoing] });
    const { poller, store } = setup({ advisories });
    await poller.runOnce();

    advisories.byPeriod.this_week = [];
    advisories.failing.add("last_week");
    const result = await poller.runOnce();
    expect(result.withdrawn).toBe(0);
    expect((await store.listOpenAdvisories()).map((a) => a.id)).toEqual([7]);
  });

  it("restores normally when the advisory is still in the feed", async () => {
    const advisories = new FakeAdvisories({ this_week: [ongoing] });
    const { poller, store } = setup({ advisories });
    await poller.runOnce();

    advisories.byPeriod.this_week = [
      advisory({
        id: 7,
        state: "restored",
        endsAt: new Date("2026-11-27T23:00:00Z"),
      }),
    ];
    const result = await poller.runOnce();
    expect(result.withdrawn).toBe(0);
    const [stored] = await store.listAdvisories(everything);
    expect(stored.state).toBe("restored");
  });

  it("does not touch restored advisories that age out of the feeds", async () => {
    const advisories = new FakeAdvisories({
      this_week: [
        advisory({
          id: 8,
          state: "restored",
          endsAt: new Date("2026-11-27T22:00:00Z"),
        }),
      ],
    });
    const { poller, store } = setup({ advisories });
    await poller.runOnce();
    advisories.byPeriod.this_week = [];
    expect((await poller.runOnce()).withdrawn).toBe(0);
    expect((await store.listAdvisories(everything))[0].state).toBe("restored");
  });

  it("finds a stored duplicate of a future null-end advisory alongside a past advisory", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([
      advisory({
        id: 200,
        kind: "scheduled",
        state: "scheduled",
        startsAt: new Date("2026-12-05T01:00:00Z"),
        endsAt: null,
      }),
    ]);
    const past = advisory({ id: 1 });
    const future = advisory({
      id: 5,
      kind: "scheduled",
      state: "scheduled",
      startsAt: new Date("2026-12-05T01:00:00Z"),
      endsAt: null,
    });
    const advisories = new FakeAdvisories({
      this_week: [past, future],
      last_week: [past, future],
    });
    const { poller } = setup({ store, advisories });

    const result = await poller.runOnce();

    expect(result.fetched.map((a) => a.id).sort((a, b) => a - b)).toEqual([
      1, 5,
    ]);
    const stored = await store.listAdvisories(everything);
    expect(stored.map((a) => a.id).sort((a, b) => a - b)).toEqual([1, 5]);
  });
});

describe("OutagePoller.start", () => {
  it("polls on start and stops cleanly", async () => {
    const { poller, advisories } = setup();
    poller.start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await poller.stop();
    expect(advisories.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("never polls or runs the area AI when frozen", async () => {
    const advisories = new FakeAdvisories({ this_week: [advisory({})] });
    const mapping = new FakeMapping();
    let areaRuns = 0;
    const poller = new OutagePoller({
      advisories,
      mapping,
      store: new InMemoryOutageStore(),
      clock: { now: () => NOW },
      logger: quiet,
      frozen: true,
      intervalMs: 5,
      areas: {
        async run() {
          areaRuns += 1;
          return { unread: 0, saved: 0, resolved: 0, failed: 0 };
        },
      },
    });
    await poller.start();
    await new Promise((resolve) => setTimeout(resolve, 30));
    await poller.stop();
    expect(advisories.calls).toEqual([]);
    expect(mapping.calls).toBe(0);
    expect(areaRuns).toBe(0);
  });
});

describe("OutagePoller area step", () => {
  it("runs after the poll on the fetched advisories and logs failures", async () => {
    const clock = { now: () => NOW };
    const errors: string[] = [];
    const store = new InMemoryOutageStore();
    const seen: number[] = [];
    const poller = new OutagePoller({
      advisories: new FakeAdvisories({ this_week: [advisory({ id: 7 })] }),
      mapping: new FakeMapping(),
      store,
      clock,
      logger: { info() {}, error: (message) => errors.push(message) },
      areas: {
        async run(advisories, pairSet) {
          seen.push(...advisories.map((a) => a.id), pairSet?.pairs.length ?? 0);
          throw new Error("model down");
        },
      },
    });
    const result = await poller.runOnce();
    expect(result).toMatchObject({ ran: true, advisories: 1 });
    await poller.areasSettled();
    expect(seen).toEqual([7, 1]);
    expect(errors).toEqual(["area AI failed"]);
  });
});

describe("OutagePoller cause step", () => {
  it("runs after the poll, logs a summary and never fails the poll", async () => {
    const info: string[] = [];
    const errors: string[] = [];
    const logger = {
      info: (m: string) => info.push(m),
      error: (m: string) => errors.push(m),
    };
    const make = (
      run: () => Promise<{ pending: number; sorted: number; failed: number }>,
    ) =>
      new OutagePoller({
        advisories: new FakeAdvisories({ this_week: [advisory({ id: 7 })] }),
        mapping: new FakeMapping(),
        store: new InMemoryOutageStore(),
        clock: { now: () => NOW },
        logger,
        causes: { run },
      });

    const ok = make(async () => ({ pending: 3, sorted: 2, failed: 1 }));
    expect(await ok.runOnce()).toMatchObject({ ran: true });
    await ok.causesSettled();
    expect(info).toContain(
      "cause AI: 3 unsorted wordings, 2 sorted now, 1 failed",
    );

    const bad = make(async () => {
      throw new Error("down");
    });
    expect(await bad.runOnce()).toMatchObject({ ran: true });
    await bad.causesSettled();
    expect(errors).toEqual(["cause AI failed"]);
  });
});

describe("OutagePoller multi-utility scoping", () => {
  it("never withdraws another utility's open advisories, even with the same id", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([
      advisory({ id: 7, utilityId: "beneco", area: "Baguio City: Asin" }),
    ]);
    const advisories = new FakeAdvisories({
      this_week: [
        advisory({
          id: 7,
          utilityId: "aleco",
          area: "Daraga: Alobo",
        }),
      ],
      last_week: [],
    });
    const poller = new OutagePoller({
      advisories,
      store,
      utilityId: "aleco",
      schedule: "*/15 * * * *",
      clock: { now: () => NOW },
      logger: quiet,
    });

    const first = await poller.runOnce();
    expect(first).toMatchObject({
      ran: true,
      advisories: 1,
      open: 1,
      gaps: 0,
      mapping: "cached",
      withdrawn: 0,
    });
    const stored = await store.listAdvisories(everything, "aleco");
    expect(stored).toHaveLength(1);
    expect(stored[0].utilityId).toBe("aleco");
    expect(await store.listOpenAdvisories("beneco")).toHaveLength(1);

    advisories.byPeriod.this_week = [];
    const second = await poller.runOnce();
    expect(second.withdrawn).toBe(1);
    expect(await store.listOpenAdvisories("beneco")).toHaveLength(1);
    expect(await store.listOpenAdvisories("aleco")).toEqual([]);
  });

  it("tags fetched advisories and gaps with its utility", async () => {
    const store = new InMemoryOutageStore();
    const advisories = new FakeAdvisories({
      this_week: [advisory({ id: 11 })],
      last_week: [],
    });
    advisories.failing.add("last_week");
    const poller = new OutagePoller({
      advisories,
      store,
      utilityId: "aleco",
      clock: { now: () => NOW },
      logger: quiet,
    });
    const result = await poller.runOnce();
    expect(result).toMatchObject({ gaps: 1 });
    const [stored] = await store.listAdvisories(everything, "aleco");
    expect(stored.utilityId).toBe("aleco");
    const [gap] = await store.listGaps(everything, "aleco");
    expect(gap).toMatchObject({
      source: "advisories",
      utilityId: "aleco",
    });
  });

  it("starts immediately under a cron schedule and stops cleanly", async () => {
    const advisories = new FakeAdvisories({
      this_week: [advisory({ id: 1 })],
      last_week: [],
    });
    const poller = new OutagePoller({
      advisories,
      store: new InMemoryOutageStore(),
      utilityId: "aleco",
      schedule: "*/15 * * * *",
      clock: { now: () => NOW },
      logger: quiet,
    });
    await poller.start();
    expect(advisories.calls).toEqual(["this_week", "last_week"]);
    await poller.stop();
  });
});
