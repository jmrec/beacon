import { beforeEach, describe, expect, it } from "vitest";
import mappingFixture from "./adms/fixtures/barangay-mapping.json";
import { BenecoMappingClient } from "./adms/mapping-client.ts";
import { mappingResponseSchema } from "./adms/schema.ts";
import type { Advisory } from "./advisory/types.ts";
import { OverlayService } from "./overlay.ts";
import { InMemoryOutageStore } from "./store/memory-store.ts";
import { UptimeService } from "./uptime.ts";

const NOW = new Date("2026-11-28T01:00:00Z");
const clock = { now: () => NOW };
const iso = (value: string) => new Date(value);

function advisory(overrides: Partial<Advisory>): Advisory {
  return {
    id: 1,
    kind: "unscheduled",
    state: "ongoing",
    feederRaw: "Feeder 3",
    feeder: "FEEDER_03",
    area: "Baguio City: Asin",
    reason: "Repair",
    consumers: null,
    startsAt: iso("2026-11-27T20:00:00Z"),
    endsAt: null,
    timesConsistent: true,
    ...overrides,
  };
}

async function seededStore() {
  const store = new InMemoryOutageStore({ clock });
  const mapping = new BenecoMappingClient({
    url: "http://test.invalid/map",
    fetch: async () =>
      Response.json(mappingResponseSchema.parse(mappingFixture)),
  });
  await store.savePairs({
    pairs: await mapping.fetchPairs(),
    refreshedAt: NOW,
  });
  await store.extendCoverage(iso("2026-10-01T00:00:00Z"));
  return store;
}

describe("OverlayService", () => {
  let store: InMemoryOutageStore;
  let overlay: OverlayService;
  beforeEach(async () => {
    store = await seededStore();
    overlay = new OverlayService({ store, clock });
  });

  it("shades the barangays of an ongoing advisory's feeder as partial", async () => {
    await store.upsertAdvisories([advisory({ id: 10 })]);
    const [outage] = await overlay.getOverlay("today");
    expect(outage).toMatchObject({
      key: "unscheduled:10",
      kind: "unscheduled",
      outageId: 10,
      ongoing: true,
      resolvedRecently: false,
    });
    const barangays = outage.municipalities.flatMap((m) =>
      m.scope.kind === "included" ? m.scope.barangays : [],
    );
    expect(barangays.length).toBeGreaterThan(10);
    expect(barangays.every((b) => b.pcode?.length === 12)).toBe(true);
    expect(barangays.every((b) => b.scope.kind === "partial")).toBe(true);
    expect(outage.municipalities.every((m) => m.pcode?.length === 9)).toBe(
      true,
    );
  });

  it("marks a recently restored unscheduled advisory", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 11,
        state: "restored",
        startsAt: iso("2026-11-27T18:00:00Z"),
        endsAt: iso("2026-11-27T19:00:00Z"),
      }),
    ]);
    const [outage] = await overlay.getOverlay("today");
    expect(outage).toMatchObject({ ongoing: false, resolvedRecently: true });
  });

  it("treats scheduled advisories as downtime only inside their window", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 20,
        kind: "scheduled",
        state: "scheduled",
        startsAt: iso("2026-11-27T23:00:00Z"),
        endsAt: iso("2026-11-28T05:00:00Z"),
      }),
      advisory({
        id: 21,
        kind: "scheduled",
        state: "scheduled",
        startsAt: iso("2026-11-28T03:00:00Z"),
        endsAt: iso("2026-11-28T08:00:00Z"),
      }),
      advisory({
        id: 22,
        kind: "scheduled",
        state: "scheduled",
        startsAt: iso("2026-11-27T17:00:00Z"),
        endsAt: iso("2026-11-27T18:00:00Z"),
      }),
      advisory({
        id: 23,
        kind: "scheduled",
        state: "cancelled",
        startsAt: iso("2026-11-27T23:00:00Z"),
        endsAt: iso("2026-11-28T05:00:00Z"),
      }),
    ]);
    const outages = await overlay.getOverlay("today");
    expect(outages.map((o) => o.outageId)).toEqual([20]);
    expect(outages[0].ongoing).toBe(true);
  });

  it("does not shade withdrawn advisories", async () => {
    await store.upsertAdvisories([advisory({ id: 50, state: "withdrawn" })]);
    expect(await overlay.getOverlay("today")).toEqual([]);
  });

  it("keeps last week's advisories out of today's overlay", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 30,
        state: "restored",
        startsAt: iso("2026-11-17T01:00:00Z"),
        endsAt: iso("2026-11-17T02:00:00Z"),
      }),
    ]);
    expect(await overlay.getOverlay("today")).toEqual([]);
    expect(await overlay.getOverlay("this_week")).toEqual([]);
    expect(await overlay.getOverlay("last_week")).toHaveLength(1);
  });

  it("lists unmapped feeders and unmatched barangays as unresolved", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 40,
        feeder: null,
        feederRaw: "Kayapa Line",
        area: "Kayapa",
      }),
    ]);
    const [unmapped] = await overlay.getOverlay("today");
    expect(unmapped.municipalities).toEqual([]);
    expect(unmapped.unresolved).toEqual(["Kayapa"]);

    const suyoc = mappingFixture.find((r) => r.barangayid === 236);
    const feeder = suyoc?.feeder.split(",")[0].trim() ?? "";
    await store.upsertAdvisories([advisory({ id: 41, feeder })]);
    const outages = await overlay.getOverlay("today");
    const outage = outages.find((o) => o.outageId === 41);
    expect(outage?.unresolved).toContain("Suyoc (MANKAYAN)");
  });
});

describe("UptimeService", () => {
  let store: InMemoryOutageStore;
  let uptime: UptimeService;
  beforeEach(async () => {
    store = await seededStore();
    uptime = new UptimeService({ store, clock });
  });

  const feeder = (
    report: Awaited<ReturnType<UptimeService["getUptime"]>>,
    id: string,
  ) => {
    const row = report.feeders.find((f) => f.feeder === id);
    if (!row) throw new Error(`no row for ${id}`);
    return row;
  };

  it("gives every mapped feeder a full row of bars", async () => {
    const report = await uptime.getUptime("24h");
    expect(report.feeders.length).toBe(25);
    expect(report.pairs).toHaveLength(431);
    for (const row of report.feeders) {
      expect(row.bars).toHaveLength(24);
      expect(row.uptimePct).toBe(100);
    }
    expect(report.bucketMs).toBe(3_600_000);
    expect(report.to).toEqual(NOW);
  });

  it("marks outage bars and computes uptime from downtime", async () => {
    await store.upsertAdvisories([advisory({ id: 1 })]);
    const row = feeder(await uptime.getUptime("24h"), "FEEDER_03");
    expect(row.bars.filter((b) => b.state === "outage")).toHaveLength(5);
    expect(row.downtimeMs).toBe(5 * 3_600_000);
    expect(row.uptimePct).toBeCloseTo((19 / 24) * 100, 5);
    expect(row.outages).toBe(1);
    expect(feeder(await uptime.getUptime("24h"), "FEEDER_01").uptimePct).toBe(
      100,
    );
  });

  it("counts scheduled advisories only inside their window", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 2,
        kind: "scheduled",
        state: "scheduled",
        startsAt: iso("2026-11-27T23:00:00Z"),
        endsAt: iso("2026-11-28T05:00:00Z"),
      }),
      advisory({
        id: 3,
        kind: "scheduled",
        state: "cancelled",
        feeder: "FEEDER_04",
        startsAt: iso("2026-11-27T10:00:00Z"),
        endsAt: iso("2026-11-27T12:00:00Z"),
      }),
    ]);
    const report = await uptime.getUptime("24h");
    expect(feeder(report, "FEEDER_03").downtimeMs).toBe(2 * 3_600_000);
    expect(feeder(report, "FEEDER_04").downtimeMs).toBe(0);
  });

  it("lists upcoming planned advisories apart from downtime", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 4,
        kind: "scheduled",
        state: "scheduled",
        consumers: 12,
        startsAt: iso("2026-11-29T01:00:00Z"),
        endsAt: iso("2026-11-29T09:00:00Z"),
      }),
    ]);
    const report = await uptime.getUptime("24h");
    expect(report.planned.map((p) => p.id)).toEqual([4]);
    expect(report.planned[0].consumers).toBe(12);
    expect(feeder(report, "FEEDER_03").downtimeMs).toBe(0);
  });

  it("treats time before coverage as no data and excludes it from uptime", async () => {
    const fresh = new InMemoryOutageStore({ clock });
    await fresh.savePairs({
      pairs: (await store.loadPairs())?.pairs ?? [],
      refreshedAt: NOW,
    });
    await fresh.extendCoverage(iso("2026-11-27T13:00:00Z"));
    const row = feeder(
      await new UptimeService({ store: fresh, clock }).getUptime("24h"),
      "FEEDER_03",
    );
    expect(row.bars.filter((b) => b.state === "no_data")).toHaveLength(12);
    expect(row.bars.filter((b) => b.state === "powered")).toHaveLength(12);
    expect(row.uptimePct).toBe(100);
  });

  it("keeps a known outage visible before coverage began", async () => {
    const fresh = new InMemoryOutageStore({ clock });
    await fresh.extendCoverage(iso("2026-11-27T13:00:00Z"));
    await fresh.upsertAdvisories([
      advisory({
        id: 5,
        state: "restored",
        startsAt: iso("2026-11-27T05:00:00Z"),
        endsAt: iso("2026-11-27T07:00:00Z"),
      }),
    ]);
    const row = feeder(
      await new UptimeService({ store: fresh, clock }).getUptime("24h"),
      "FEEDER_03",
    );
    expect(row.bars.some((b) => b.state === "outage")).toBe(true);
    expect(row.uptimePct).not.toBeNull();
  });

  it("reports no data and no percentage before any poll", async () => {
    const empty = new InMemoryOutageStore({ clock });
    await empty.savePairs({
      pairs: (await store.loadPairs())?.pairs ?? [],
      refreshedAt: NOW,
    });
    const row = feeder(
      await new UptimeService({ store: empty, clock }).getUptime("24h"),
      "FEEDER_03",
    );
    expect(row.bars.every((b) => b.state === "no_data")).toBe(true);
    expect(row.uptimePct).toBeNull();
  });

  it("flips a bar to no data only when gaps cover half of it", async () => {
    const at = (m: number) => new Date(NOW.getTime() - m * 60_000);
    await store.recordGap({ at: at(95), source: "advisories", reason: "a" });
    let row = feeder(await uptime.getUptime("24h"), "FEEDER_01");
    expect(row.bars.every((b) => b.state === "powered")).toBe(true);

    for (const minutes of [80, 85, 90, 100, 105, 110, 115]) {
      await store.recordGap({
        at: at(minutes),
        source: "advisories",
        reason: String(minutes),
      });
    }
    row = feeder(await uptime.getUptime("24h"), "FEEDER_01");
    expect(row.bars.filter((b) => b.state === "no_data")).toHaveLength(1);
  });

  it("lists outages on unmapped feeders separately", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 6,
        feeder: null,
        feederRaw: "Kayapa Line",
        area: "Kayapa",
      }),
    ]);
    const report = await uptime.getUptime("24h");
    expect(report.unmapped).toMatchObject([
      { id: 6, feederRaw: "Kayapa Line", area: "Kayapa" },
    ]);
    expect(report.feeders.every((f) => f.downtimeMs === 0)).toBe(true);
  });

  it("does not count withdrawn advisories as downtime", async () => {
    await store.upsertAdvisories([advisory({ id: 8, state: "withdrawn" })]);
    const report = await uptime.getUptime("24h");
    expect(feeder(report, "FEEDER_03")).toMatchObject({
      downtimeMs: 0,
      uptimePct: 100,
    });
  });

  it("skips advisories whose times contradict each other", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 7,
        state: "restored",
        startsAt: iso("2026-11-27T12:00:00Z"),
        endsAt: iso("2026-11-27T03:00:00Z"),
        timesConsistent: false,
      }),
    ]);
    const report = await uptime.getUptime("24h");
    expect(feeder(report, "FEEDER_03").downtimeMs).toBe(0);
  });
});
