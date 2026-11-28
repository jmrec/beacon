import { describe, expect, it } from "vitest";
import type {
  AdmsSnapshot,
  FeederBarangayPair,
  OutageSource,
  PairMappingSource,
} from "./adms/types.ts";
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

class FakeAdms implements OutageSource {
  fail = false;
  constructor(public updatedAt: Date | null) {}
  async fetchSnapshot(): Promise<AdmsSnapshot> {
    if (this.fail) throw new Error("down");
    return {
      fetchedAt: NOW,
      updatedAt: this.updatedAt,
      footprint: null,
      feederIds: [],
      affectedConsumers: 0,
      barangays: [],
    };
  }
}

function setup(
  options: {
    advisories?: FakeAdvisories;
    adms?: FakeAdms;
    store?: InMemoryOutageStore;
    mapping?: FakeMapping;
    owner?: string;
  } = {},
) {
  const clock = { now: () => NOW };
  const store = options.store ?? new InMemoryOutageStore({ clock });
  const advisories =
    options.advisories ??
    new FakeAdvisories({
      this_week: [advisory({ id: 1 }), advisory({ id: 2, state: "restored" })],
      last_week: [advisory({ id: 2, state: "restored" })],
    });
  const mapping = options.mapping ?? new FakeMapping();
  const poller = new OutagePoller({
    advisories,
    mapping,
    store,
    adms: options.adms,
    clock,
    logger: quiet,
    owner: options.owner,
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
      adms: "disabled",
    });
    expect(advisories.calls).toEqual(["this_week", "last_week"]);
    expect(await store.listAdvisories(everything)).toHaveLength(2);
  });

  it("covers everything back to the start of the earliest period fetched", async () => {
    const { poller, store } = setup();
    await poller.runOnce();
    expect(await store.loadCoverageStart()).toEqual(
      new Date("2026-11-15T16:00:00.000Z"),
    );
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

  it("only keeps a fresh ADMS snapshot", async () => {
    const stale = new FakeAdms(new Date("2026-09-02T01:08:09Z"));
    const a = setup({ adms: stale });
    expect((await a.poller.runOnce()).adms).toBe("stale");
    expect(await a.store.loadSnapshot()).toBeNull();
    expect(await a.store.listGaps(everything)).toEqual([]);

    const fresh = new FakeAdms(new Date(NOW.getTime() - 10 * 60_000));
    const b = setup({ adms: fresh });
    expect((await b.poller.runOnce()).adms).toBe("fresh");
    expect(await b.store.loadSnapshot()).not.toBeNull();

    const unknown = new FakeAdms(null);
    expect((await setup({ adms: unknown }).poller.runOnce()).adms).toBe(
      "stale",
    );

    const down = new FakeAdms(null);
    down.fail = true;
    expect((await setup({ adms: down }).poller.runOnce()).adms).toBe(
      "unavailable",
    );
  });

  it("does nothing while another poller holds the lock", async () => {
    const store = new InMemoryOutageStore({ clock: { now: () => NOW } });
    await store.acquireLock("someone-else", 60_000);
    const { poller, advisories } = setup({ store });
    expect((await poller.runOnce()).ran).toBe(false);
    expect(advisories.calls).toEqual([]);
  });

  it("releases the lock after a run, even when the store fails", async () => {
    const { poller, store } = setup();
    await poller.runOnce();
    expect(await store.acquireLock("next", 1_000)).toBe(true);
    await store.releaseLock("next");

    const broken = setup();
    broken.store.upsertAdvisories = async () => {
      throw new Error("store down");
    };
    await expect(broken.poller.runOnce()).rejects.toThrow("store down");
    expect(await broken.store.acquireLock("next", 1_000)).toBe(true);
  });

  it("trims advisories older than the retention window", async () => {
    const old = advisory({
      id: 5,
      state: "restored",
      startsAt: new Date("2026-06-01T00:00:00Z"),
      endsAt: new Date("2026-06-01T02:00:00Z"),
    });
    const advisories = new FakeAdvisories({ this_week: [old] });
    const { poller, store } = setup({ advisories });
    await poller.runOnce();
    expect(await store.listAdvisories(everything)).toEqual([]);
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
});

describe("OutagePoller.start", () => {
  it("polls on start and stops cleanly", async () => {
    const { poller, advisories } = setup();
    poller.start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await poller.stop();
    expect(advisories.calls.length).toBeGreaterThanOrEqual(2);
  });
});
