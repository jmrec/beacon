import { describe, expect, it, vi } from "vitest";
import { pcodeAtLevel } from "../lib/psgc.ts";
import type { MunicipalityAffect } from "../resolver/area-types.ts";
import { resolutionKey } from "../resolver/resolution-key.ts";
import mappingFixture from "./adms/fixtures/barangay-mapping.json";
import { BenecoMappingClient } from "./adms/mapping-client.ts";
import { mappingResponseSchema } from "./adms/schema.ts";
import type { Advisory } from "./advisory/types.ts";
import { AnalyticsService } from "./analytics.ts";
import {
  type AreaCentroids,
  clearGeoBundleCache,
  getAreaBounds,
  loadAreaCentroids,
} from "./geo-bundle.ts";
import { generateMockAdvisories } from "./mock/generate.ts";
import { InMemoryOutageStore } from "./store/memory-store.ts";

// These tests exercise the feeder path; BENECO itself is now a non-feeder source.
vi.mock("./utilities.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utilities.ts")>();
  return {
    ...actual,
    getUtility: (id: string) => {
      const utility = actual.getUtility(id);
      return utility && id === "beneco"
        ? {
            ...utility,
            capabilities: { ...utility.capabilities, feeders: true },
          }
        : utility;
    },
  };
});

// 13:00 PHT on 28 Nov; a 7d window starts at 00:00 PHT on 22 Nov.
const NOW = new Date("2026-11-28T05:00:00Z");
const WINDOW_START = new Date("2026-11-21T16:00:00Z");
const clock = { now: () => NOW };
const H = 3_600_000;
const at = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * H);

const pairs = await new BenecoMappingClient({
  url: "http://test.invalid/map",
  fetch: async () => Response.json(mappingResponseSchema.parse(mappingFixture)),
}).fetchPairs();

function advisory(overrides: Partial<Advisory>): Advisory {
  return {
    id: 1,
    kind: "unscheduled",
    state: "restored",
    feederRaw: "Feeder 3",
    feeder: "FEEDER_03",
    area: "Baguio City: Asin",
    reason: "Lightning strike",
    consumers: null,
    startsAt: at(5),
    endsAt: at(3),
    timesConsistent: true,
    ...overrides,
  };
}

async function serviceWith(
  advisories: Advisory[],
  coverage: Date | string = "2026-10-01",
  causes: Record<string, string> = {},
  centroids:
    | AreaCentroids
    | null
    | (() => Promise<AreaCentroids | null>) = null,
) {
  const store = new InMemoryOutageStore();
  await store.savePairs({ pairs, refreshedAt: NOW });
  await store.extendCoverage(
    typeof coverage === "string" ? new Date(`${coverage}T00:00:00Z`) : coverage,
  );
  await store.upsertAdvisories(advisories);
  await store.saveCauses(
    Object.entries(causes).map(([key, category]) => ({
      key,
      category,
      model: "test",
      classifiedAt: NOW,
    })),
  );
  return {
    store,
    service: new AnalyticsService({ store, clock, centroids }),
  };
}

function saveWholeResolution(
  store: InMemoryOutageStore,
  area: string,
  municipalities: MunicipalityAffect[],
) {
  return store.saveResolution({
    key: resolutionKey(area, "FEEDER_03"),
    resolution: { municipalities, unresolved: [] },
    provider: "test",
    model: "test",
    attempts: 1,
    tokens: 0,
    cost: 0,
    durationMs: 0,
    resolvedAt: NOW,
  });
}

describe("AnalyticsService", () => {
  it("does not double count overlapping notices in an area", async () => {
    const { service } = await serviceWith([
      advisory({ id: 1, startsAt: at(6), endsAt: at(3) }),
      advisory({ id: 2, startsAt: at(5), endsAt: at(2) }),
    ]);
    const report = await service.getAnalytics("7d");
    expect(report.totals.outages).toBe(2);
    // Summed per outage: 3h + 3h.
    expect(report.totals.downtimeHours).toBeCloseTo(6);
    const area = report.barangays.find((b) => b.downtimeHours > 0);
    expect(area?.outages).toBe(2);
    // Merged: 6h ago to 2h ago.
    expect(area?.downtimeHours).toBeCloseTo(4);
    expect(report.byFeeder[0]).toMatchObject({
      feeder: "FEEDER_03",
      outages: 2,
    });
    expect(report.byFeeder[0].downtimeHours).toBeCloseTo(4);
  });

  it("isolates advisories with the same id across utilities", async () => {
    const { service } = await serviceWith([
      advisory({
        id: 1,
        utilityId: "beneco",
        area: "Baguio City: Asin",
        startsAt: at(5),
        endsAt: at(3),
      }),
      advisory({
        id: 1,
        utilityId: "aleco",
        area: "Daraga: Alobo",
        startsAt: at(8),
        endsAt: at(4),
      }),
    ]);

    const beneco = await service.getAnalytics("7d", "beneco");
    expect(beneco.totals).toMatchObject({ outages: 1, unscheduled: 1 });
    expect(beneco.totals.downtimeHours).toBeCloseTo(2);
    expect(beneco.byFeeder).toMatchObject([
      { feeder: "FEEDER_03", outages: 1 },
    ]);
    expect(beneco.barangays).toMatchObject([
      { pcode: "1430300002", outages: 1, downtimeHours: 2 },
    ]);

    const aleco = await service.getAnalytics("7d", "aleco");
    expect(aleco.totals).toMatchObject({ outages: 1, unscheduled: 1 });
    expect(aleco.totals.downtimeHours).toBeCloseTo(4);
    expect(aleco.byFeeder).toMatchObject([{ feeder: "FEEDER_03", outages: 1 }]);
    expect(aleco.barangays).toMatchObject([
      { pcode: "0500503002", outages: 1, downtimeHours: 4 },
    ]);
  });

  it("excludes cancelled scheduled notices from downtime", async () => {
    const { service } = await serviceWith([
      advisory({
        id: 1,
        kind: "scheduled",
        state: "cancelled",
        consumers: 100,
        startsAt: at(8),
        endsAt: at(4),
      }),
      advisory({
        id: 2,
        kind: "scheduled",
        state: "scheduled",
        consumers: 100,
        area: "Baguio City: Irisan",
        startsAt: at(8),
        endsAt: at(4),
      }),
    ]);
    const { totals } = await service.getAnalytics("7d");
    expect(totals).toMatchObject({
      scheduled: 1,
      cancelled: 1,
      outages: 1,
      outagesWithConsumers: 1,
    });
    expect(totals.downtimeHours).toBeCloseTo(4);
    expect(totals.customerOutageHours).toBeCloseTo(400);
  });

  it("clips to the window: carried-in downtime counts, the outage does not", async () => {
    const windowStart = WINDOW_START.getTime();
    const { service } = await serviceWith([
      advisory({
        id: 1,
        startsAt: new Date(windowStart - 2 * H),
        endsAt: new Date(windowStart + 3 * H),
      }),
    ]);
    const report = await service.getAnalytics("7d");
    expect(report.from).toBe("2026-11-22T00:00:00+08:00");
    expect(report.totals.outages).toBe(0);
    expect(report.totals.downtimeHours).toBeCloseTo(3);
    expect(report.daily[0].downtimeHours).toBeCloseTo(3);
  });

  it("buckets by Manila day and hour", async () => {
    // 23:30 PHT on the 26th is 15:30Z, still the 26th in UTC; 00:30 PHT on the
    // 27th is 16:30Z on the 26th.
    const { service } = await serviceWith([
      advisory({
        id: 1,
        startsAt: new Date("2026-11-26T15:30:00Z"),
        endsAt: new Date("2026-11-26T16:00:00Z"),
      }),
      advisory({
        id: 2,
        startsAt: new Date("2026-11-26T16:30:00Z"),
        endsAt: new Date("2026-11-26T17:00:00Z"),
      }),
    ]);
    const report = await service.getAnalytics("7d");
    const day = (d: string) => report.daily.find((x) => x.date === d);
    expect(day("2026-11-26")?.unscheduled).toBe(1);
    expect(day("2026-11-27")?.unscheduled).toBe(1);
    expect(report.hourOfDay[23]).toBe(1);
    expect(report.hourOfDay[0]).toBe(1);
    expect(report.daily).toHaveLength(7);
    expect(report.daily.at(-1)?.date).toBe("2026-11-28");
  });

  it("reports duration percentiles, ongoing, causes and points", async () => {
    const { service } = await serviceWith([
      advisory({
        id: 1,
        startsAt: at(10),
        endsAt: at(9),
        reason: "Vegetation  related.",
      }),
      advisory({
        id: 2,
        startsAt: at(10),
        endsAt: at(8),
        reason: "vegetation related",
      }),
      advisory({
        id: 3,
        startsAt: at(10),
        endsAt: at(7),
        reason: "Transformer failure",
      }),
      advisory({
        id: 4,
        startsAt: at(2),
        endsAt: null,
        state: "ongoing",
        reason: "Transformer failure",
      }),
    ]);
    const report = await service.getAnalytics("7d");
    expect(report.totals.unscheduled).toBe(4);
    expect(report.totals.ongoing).toBe(1);
    // Durations 1, 2, 2, 3 hours.
    expect(report.totals.medianUnscheduledHours).toBeCloseTo(2);
    expect(report.totals.p90UnscheduledHours).toBeCloseTo(3);
    expect(
      Object.fromEntries(report.byCause.map((c) => [c.category, c.outages])),
    ).toEqual({ unsorted: 4 });
    expect(report.byCause[0].wordings).toEqual([
      { text: "Transformer failure", outages: 2 },
      { text: "Vegetation related", outages: 2 },
    ]);
    expect(report.points).toHaveLength(4);
    expect(report.points.every((p) => p.lng > 120 && p.weight > 0)).toBe(true);
  });

  it("uses HRSL centroids when provided and bbox midpoints otherwise", async () => {
    const pcode = "1430300002";
    const box = getAreaBounds()[pcode];
    const centroid = { lon: 120.61, lat: 16.41, method: "hrsl" };
    const centroids: AreaCentroids = {
      censusVintage: 2024,
      hrslVintage: 2020,
      areas: { [pcode]: centroid },
    };

    const direct = await serviceWith(
      [advisory({ id: 1 })],
      undefined,
      {},
      centroids,
    );
    const fromMap = await direct.service.getAnalytics("7d");
    expect(fromMap.points.find((p) => p.pcode === pcode)).toMatchObject({
      lng: centroid.lon,
      lat: centroid.lat,
    });
    expect(fromMap.heatmapMeta).toEqual({
      method: "hrsl",
      censusVintage: 2024,
      hrslVintage: 2020,
    });

    const loaded = await serviceWith(
      [advisory({ id: 1 })],
      undefined,
      {},
      async () => centroids,
    );
    expect(
      (await loaded.service.getAnalytics("7d")).points.find(
        (p) => p.pcode === pcode,
      ),
    ).toMatchObject({ lng: centroid.lon, lat: centroid.lat });

    const fallback = await serviceWith([advisory({ id: 1 })]);
    const fromBbox = await fallback.service.getAnalytics("7d");
    const point = fromBbox.points.find((p) => p.pcode === pcode);
    expect(point?.lng).toBeCloseTo((box[0] + box[2]) / 2);
    expect(point?.lat).toBeCloseTo((box[1] + box[3]) / 2);
    expect(fromBbox.heatmapMeta).toEqual({ method: "bbox" });

    const missing = await serviceWith(
      [advisory({ id: 1 })],
      undefined,
      {},
      { areas: {} },
    );
    const missingPoint = (await missing.service.getAnalytics("7d")).points.find(
      (p) => p.pcode === pcode,
    );
    expect(missingPoint?.lng).toBeCloseTo((box[0] + box[2]) / 2);
    expect(missingPoint?.lat).toBeCloseTo((box[1] + box[3]) / 2);
  });

  it("falls back to bbox midpoints when no centroids option is given in tests", async () => {
    const store = new InMemoryOutageStore();
    await store.savePairs({ pairs, refreshedAt: NOW });
    await store.extendCoverage(new Date("2026-10-01T00:00:00Z"));
    await store.upsertAdvisories([advisory({ id: 1 })]);
    const report = await new AnalyticsService({
      store,
      clock,
    }).getAnalytics("7d");
    expect(loadAreaCentroids).toBeTypeOf("function");
    expect(report.heatmapMeta).toEqual({ method: "bbox" });
    expect(report.points.length).toBeGreaterThan(0);
  });

  it("flags partial coverage and counts gaps", async () => {
    const { store, service } = await serviceWith([], "2026-11-25");
    await store.recordGap({ at: at(5), source: "advisories", reason: "x" });
    const { coverage } = await service.getAnalytics("7d");
    expect(coverage).toMatchObject({
      partial: true,
      gapCount: 1,
      since: "2026-11-25T08:00:00+08:00",
    });
    expect(coverage.gapHours).toBeCloseTo(5 / 60);
  });

  it("keeps totals, daily and areas consistent on mock data", async () => {
    const mock = generateMockAdvisories({ pairs, now: NOW, seed: 3, days: 40 });
    const { service } = await serviceWith(mock);
    const report = await service.getAnalytics("30d");
    const { totals } = report;
    expect(totals.outages).toBeGreaterThan(20);
    expect(totals.unscheduled + totals.scheduled).toBe(totals.outages);
    const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
    expect(sum(report.daily.map((d) => d.unscheduled))).toBe(
      totals.unscheduled,
    );
    expect(sum(report.daily.map((d) => d.scheduled))).toBe(totals.scheduled);
    expect(sum(report.daily.map((d) => d.downtimeHours))).toBeCloseTo(
      totals.downtimeHours,
    );
    expect(sum(report.hourOfDay)).toBe(totals.unscheduled);
    expect(sum(report.byCause.map((c) => c.outages))).toBe(totals.unscheduled);
    // Merging never adds hours, and a barangay sits inside its municipality.
    for (const b of report.barangays) {
      expect(b.pcode).toHaveLength(10);
      const city = report.municipalities.find(
        (m) => m.pcode === pcodeAtLevel(b.pcode, "city"),
      );
      expect(city?.downtimeHours).toBeGreaterThanOrEqual(
        b.downtimeHours - 1e-9,
      );
    }
    expect(report.points.length).toBeGreaterThan(0);
  });

  it("handles an empty store with no coverage", async () => {
    const store = new InMemoryOutageStore();
    const report = await new AnalyticsService({
      store,
      clock,
      centroids: null,
    }).getAnalytics("30d");
    expect(report.coverage).toMatchObject({ since: null, partial: true });
    expect(report.totals).toMatchObject({
      outages: 0,
      downtimeHours: 0,
      ongoing: 0,
      unplaced: 0,
      medianUnscheduledHours: null,
    });
    expect(report.daily).toHaveLength(30);
    expect(report.daily.at(-1)?.date).toBe("2026-11-28");
    expect(report.barangays).toEqual([]);
    expect(report.byCause).toEqual([]);
  });

  it("folds an unscheduled twin into its scheduled notice", async () => {
    const { service } = await serviceWith([
      advisory({
        id: 1,
        kind: "scheduled",
        state: "scheduled",
        startsAt: at(8),
        endsAt: at(4),
      }),
      advisory({ id: 2, startsAt: at(7), endsAt: at(5) }),
    ]);
    const { totals } = await service.getAnalytics("7d");
    expect(totals).toMatchObject({ outages: 1, scheduled: 1, unscheduled: 0 });
    expect(totals.downtimeHours).toBeCloseTo(4);
  });

  it("counts unplaced outages and rolls municipality-only placement up", async () => {
    const area = "Garbled notice text";
    const { store, service } = await serviceWith([
      advisory({ id: 1, feeder: null, feederRaw: "???", area: "Somewhere" }),
      advisory({ id: 2, area }),
    ]);
    await saveWholeResolution(store, area, [
      {
        id: 1,
        name: "Some town",
        pcode: "1430300000",
        confidence: "high",
        scope: { kind: "whole" },
      },
    ]);
    const report = await service.getAnalytics("7d");
    expect(report.totals.unplaced).toBe(1);
    expect(report.barangays).toEqual([]);
    expect(report.municipalities).toEqual([
      expect.objectContaining({
        pcode: "1430300000",
        outages: 1,
        partial: false,
        downtimeHours: 2,
      }),
    ]);
  });

  it("cuts feeders at 10", async () => {
    const feeders = [...new Set(pairs.map((p) => p.feeder))].slice(0, 12);
    expect(feeders).toHaveLength(12);
    const { service } = await serviceWith(
      feeders.map((feeder, i) =>
        advisory({
          id: i + 1,
          feeder,
          feederRaw: feeder,
          startsAt: at(20 + i),
          endsAt: at(10),
        }),
      ),
    );
    const report = await service.getAnalytics("7d");
    expect(report.byFeeder).toHaveLength(10);
    // Longest downtime first.
    expect(report.byFeeder[0].feeder).toBe(feeders[11]);
  });

  it("shares one category between case variants and sorts the rest as unsorted", async () => {
    const { service } = await serviceWith(
      [
        advisory({ id: 1, reason: "Transient fault" }),
        advisory({ id: 2, reason: "TRANSIENT FAULT." }),
        advisory({ id: 3, reason: "transient  fault" }),
        advisory({
          id: 4,
          reason: "Electrocuted bird",
          startsAt: at(8),
          endsAt: at(7),
        }),
        advisory({ id: 5, reason: "" }),
      ],
      "2026-10-01",
      { "transient fault": "transient_fault" },
    );
    const { byCause, totals } = await service.getAnalytics("7d");
    expect(
      byCause.map((c) => [c.category, c.label, c.group, c.outages]),
    ).toEqual([
      ["transient_fault", "Transient fault", "fault", 3],
      ["unsorted", "Not yet sorted", "unsorted", 1],
      ["other", "Other", "fault", 1],
    ]);
    expect(byCause[0].wordings).toEqual([
      { text: "Transient fault", outages: 3 },
    ]);
    expect(byCause.reduce((n, c) => n + c.outages, 0)).toBe(totals.unscheduled);
  });

  it("groups wordings of a category, most frequent first, capped at 5, with downtime summed", async () => {
    const reasons = ["A", "B", "B", "C", "C", "C", "D", "E", "F", "G"];
    const saved = Object.fromEntries(
      reasons.map((r) => [r.toLowerCase(), "vegetation"]),
    );
    const { service } = await serviceWith(
      reasons.map((reason, i) =>
        advisory({ id: i + 1, reason, startsAt: at(20), endsAt: at(19) }),
      ),
      "2026-10-01",
      saved,
    );
    const { byCause } = await service.getAnalytics("7d");
    expect(byCause).toHaveLength(1);
    expect(byCause[0]).toMatchObject({
      category: "vegetation",
      group: "fault",
      outages: 10,
    });
    expect(byCause[0].downtimeHours).toBeCloseTo(10);
    expect(byCause[0].wordings.map((w) => w.text)).toEqual([
      "C",
      "B",
      "A",
      "D",
      "E",
    ]);
  });

  it("treats a category id that is not in the list as unsorted", async () => {
    const { service } = await serviceWith(
      [advisory({ id: 1, reason: "Whatever" })],
      "2026-10-01",
      { whatever: "made_up" },
    );
    const { byCause } = await service.getAnalytics("7d");
    expect(byCause.map((c) => c.category)).toEqual(["unsorted"]);
  });

  it("keeps acronyms and writes all-caps wordings in sentence case", async () => {
    const { service } = await serviceWith([
      advisory({ id: 1, reason: "POWER LINE SAIFI" }),
      advisory({ id: 2, reason: "Power line SAIFI" }),
      advisory({ id: 3, reason: "LINE FAULT" }),
      advisory({ id: 4, reason: "Fault on A line" }),
    ]);
    const { byCause } = await service.getAnalytics("7d");
    expect(byCause[0].wordings.map((w) => w.text)).toEqual([
      "Power line SAIFI",
      "Fault on a line",
      "Line fault",
    ]);
  });

  it("clips gaps to the window", async () => {
    const { store, service } = await serviceWith([]);
    const before = new Date("2026-11-21T16:02:00Z"); // 2 min after window start
    await store.recordGap({ at: before, source: "advisories", reason: "x" });
    await store.recordGap({
      at: new Date("2026-11-10T00:00:00Z"),
      source: "advisories",
      reason: "old",
    });
    const { coverage } = await service.getAnalytics("7d");
    expect(coverage.gapCount).toBe(1);
    expect(coverage.gapHours).toBeCloseTo(2 / 60);
  });

  describe("outages that began before the window", () => {
    const windowStart = WINDOW_START.getTime();
    const carried = {
      startsAt: new Date(windowStart - 2 * H),
      endsAt: new Date(windowStart + 3 * H),
    };

    it("limits consumer, feeder and area counts to outages that started inside", async () => {
      const { service } = await serviceWith([
        advisory({
          id: 1,
          kind: "scheduled",
          state: "scheduled",
          consumers: 100,
          ...carried,
        }),
      ]);
      const report = await service.getAnalytics("7d");
      expect(report.totals.outagesWithConsumers).toBe(0);
      expect(report.totals.customerOutageHours).toBe(0);
      expect(report.totals.downtimeHours).toBeCloseTo(3);
      expect(report.byFeeder[0].outages).toBe(0);
      expect(report.byFeeder[0].downtimeHours).toBeCloseTo(3);
      expect(report.barangays[0].outages).toBe(0);
      expect(report.barangays[0].downtimeHours).toBeCloseTo(3);
    });

    it("leaves carried-in unscheduled outages out of area unscheduled counts", async () => {
      const { service } = await serviceWith([advisory({ id: 1, ...carried })]);
      const report = await service.getAnalytics("7d");
      expect(report.barangays[0].unscheduled).toBe(0);
      expect(report.barangays[0].outages).toBe(0);
      expect(report.barangays[0].downtimeHours).toBeCloseTo(3);
    });

    it("gives a carried-in unscheduled outage no heat point", async () => {
      const { service } = await serviceWith([
        advisory({ id: 1, ...carried }),
        advisory({ id: 2, startsAt: at(5), endsAt: at(3) }),
      ]);
      const { points } = await service.getAnalytics("7d");
      expect(points.length).toBeGreaterThan(0);
      // Only the in-window outage (2h); the carried-in one lasted 5h.
      expect(points.every((p) => p.weight === 2)).toBe(true);
    });

    it("does not count a carried-in unplaceable outage as unplaced", async () => {
      const { service } = await serviceWith([
        advisory({
          id: 1,
          feeder: null,
          feederRaw: "???",
          area: "Somewhere",
          ...carried,
        }),
      ]);
      expect((await service.getAnalytics("7d")).totals.unplaced).toBe(0);
    });
  });

  it("counts an outage that starts exactly at the window start", async () => {
    const start = WINDOW_START;
    const { service } = await serviceWith([
      advisory({
        id: 1,
        startsAt: start,
        endsAt: new Date(start.getTime() + H),
      }),
    ]);
    const report = await service.getAnalytics("7d");
    expect(report.totals.outages).toBe(1);
    expect(report.daily[0].unscheduled).toBe(1);
  });

  it("counts cancelled notices in [window start, now)", async () => {
    const cancelled = (id: number, startsAt: Date, kind: Advisory["kind"]) =>
      advisory({
        id,
        kind,
        state: "cancelled",
        startsAt,
        endsAt: new Date(NOW.getTime() + H),
      });
    const { service } = await serviceWith([
      cancelled(1, WINDOW_START, "scheduled"), // at the window start: counted
      cancelled(2, NOW, "scheduled"), // at the window end: not counted
      cancelled(3, at(4), "unscheduled"), // not a scheduled notice: ignored
    ]);
    expect((await service.getAnalytics("7d")).totals.cancelled).toBe(1);
  });

  it("reports the median of odd and even counts of unscheduled durations", async () => {
    const run = async (durations: number[]) => {
      const { service } = await serviceWith(
        durations.map((d, i) =>
          advisory({ id: i + 1, startsAt: at(20), endsAt: at(20 - d) }),
        ),
      );
      return (await service.getAnalytics("7d")).totals;
    };
    expect((await run([1, 2, 6])).medianUnscheduledHours).toBeCloseTo(2);
    const even = await run([1, 2, 3, 10]);
    expect(even.medianUnscheduledHours).toBeCloseTo(2.5);
    expect(even.p90UnscheduledHours).toBeCloseTo(10);
    const ten = await run([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(ten.p90UnscheduledHours).toBeCloseTo(9);
  });

  it("sorts areas by downtime, most first", async () => {
    const { service } = await serviceWith([
      advisory({ id: 1, startsAt: at(5), endsAt: at(4) }),
      advisory({
        id: 2,
        feeder: "FEEDER_04",
        feederRaw: "Feeder 4",
        area: "Baguio City: Irisan",
        startsAt: at(8),
        endsAt: at(4),
      }),
    ]);
    const report = await service.getAnalytics("7d");
    const hours = report.barangays.map((a) => a.downtimeHours);
    expect(hours.length).toBeGreaterThan(1);
    expect(hours).toEqual([...hours].sort((a, b) => b - a));
    expect(hours[0]).toBeGreaterThan(hours.at(-1) ?? 0);
  });

  it.each([
    { label: "at the window start", start: WINDOW_START, partial: false },
    {
      label: "1ms after the window start",
      start: new Date(WINDOW_START.getTime() + 1),
      partial: true,
    },
  ])("coverage starting $label: partial is $partial", async ({
    start,
    partial,
  }) => {
    const { service } = await serviceWith([], start);
    expect((await service.getAnalytics("7d")).coverage.partial).toBe(partial);
  });

  it("adds a notice's consumers once when its placement lists a barangay twice", async () => {
    const pcode = "1430300001";
    const area = "Garbled notice text";
    const { store, service } = await serviceWith([
      advisory({
        id: 1,
        kind: "scheduled",
        state: "scheduled",
        consumers: 50,
        area,
      }),
    ]);
    const barangay = {
      id: 1,
      name: "Dup",
      pcode,
      confidence: "high" as const,
      scope: { kind: "whole" as const },
    };
    await saveWholeResolution(store, area, [
      {
        id: 1,
        name: "Some town",
        pcode: pcodeAtLevel(pcode, "city"),
        confidence: "high",
        scope: { kind: "included", barangays: [barangay, barangay] },
      },
    ]);
    const report = await service.getAnalytics("7d");
    expect(report.barangays).toHaveLength(1);
    expect(report.barangays[0].consumersAffected).toBe(50);
  });

  it("loads only the utility geo slice in production and degrades on 404", async () => {
    const originalVitest = process.env.VITEST;
    const originalNodeEnv = process.env.NODE_ENV;
    process.env.VITEST = "false";
    process.env.NODE_ENV = "production";
    clearGeoBundleCache();
    const calls: string[] = [];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        calls.push(String(input));
        return new Response("missing", { status: 404 });
      });
    try {
      const report = await new AnalyticsService({
        store: new InMemoryOutageStore(),
        clock,
        centroids: null,
      }).getAnalytics("7d", "aleco");
      expect(report.totals.outages).toBe(0);
      expect(calls).toEqual([
        expect.stringMatching(/\/geo\/utilities\/aleco\.json$/),
      ]);
      expect(
        calls.some((url) => url.includes("beacon-psgc-gazetteer.json")),
      ).toBe(false);
    } finally {
      fetchSpy.mockRestore();
      clearGeoBundleCache();
      if (originalVitest === undefined) delete process.env.VITEST;
      else process.env.VITEST = originalVitest;
      if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalNodeEnv;
    }
  });
});
