import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Advisory } from "./advisory/types.ts";
import { AnalyticsService } from "./analytics.ts";
import { InMemoryOutageStore } from "./store/memory-store.ts";
import { ALL_UTILITIES_ID } from "./utilities.ts";

const geo = vi.hoisted(() => ({
  isFull: vi.fn(),
  ensure: vi.fn(),
  bounds: vi.fn(),
  centroids: vi.fn(),
  slice: vi.fn(),
}));

vi.mock("./geo-bundle.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./geo-bundle.ts")>();
  return {
    ...actual,
    isFullGeoBundleLoaded: () => geo.isFull(),
    ensureGeoBundleLoaded: async () => {
      await geo.ensure();
    },
    getAreaBounds: () => geo.bounds(),
    loadAreaCentroids: async () => geo.centroids(),
    loadUtilityGeoSlice: async (utilityId: string) => geo.slice(utilityId),
  };
});

const NOW = new Date("2026-12-29T04:00:00Z");
const clock = { now: () => NOW };
const ASIN = "1430300002";
const ALOBO = "0500503002";
const fullBounds = {
  [ASIN]: [10, 20, 30, 40],
  [ALOBO]: [50, 60, 70, 80],
};
const fullCentroids = {
  censusVintage: 2020,
  hrslVintage: 2024,
  areas: {
    [ASIN]: { lon: 100, lat: 200, method: "hrsl" },
    [ALOBO]: { lon: 300, lat: 400, method: "hrsl" },
  },
};

const advisory = (utilityId: string, id: number, area: string): Advisory => ({
  id,
  kind: "unscheduled",
  utilityId,
  state: "restored",
  feederRaw: "",
  feeder: null,
  area,
  reason: "repair",
  consumers: null,
  startsAt: new Date("2026-12-28T20:00:00Z"),
  endsAt: new Date("2026-12-28T22:00:00Z"),
  timesConsistent: true,
});

async function storeWith(items: Advisory[]) {
  const store = new InMemoryOutageStore();
  await store.extendCoverage(new Date("2026-12-01T00:00:00Z"), "beneco");
  await store.extendCoverage(new Date("2026-12-20T00:00:00Z"), "aleco");
  await store.upsertAdvisories(items);
  return store;
}

beforeEach(() => {
  geo.isFull.mockReset().mockReturnValue(false);
  geo.ensure.mockReset().mockResolvedValue(undefined);
  geo.bounds.mockReset().mockReturnValue(fullBounds);
  geo.centroids.mockReset().mockResolvedValue(fullCentroids);
  geo.slice.mockReset().mockResolvedValue(null);
});

describe("AnalyticsService all utilities full-geo fallback", () => {
  it("ensures and uses the full bundle and earliest utility coverage", async () => {
    const store = await storeWith([
      advisory("beneco", 1, "Baguio City: Asin Road"),
      advisory("aleco", 2, "Daraga: Alobo, Anislag"),
    ]);
    const report = await new AnalyticsService({ store, clock }).getAnalytics(
      "7d",
      ALL_UTILITIES_ID,
    );

    expect(geo.ensure).toHaveBeenCalledTimes(1);
    expect(geo.slice).not.toHaveBeenCalled();
    expect(geo.centroids).toHaveBeenCalledTimes(1);
    expect(report.coverage).toMatchObject({
      since: "2026-12-01T08:00:00+08:00",
      partial: false,
    });
    expect(report.heatmapMeta).toMatchObject({
      method: "hrsl",
      censusVintage: 2020,
      hrslVintage: 2024,
    });
    expect(report.points.find((point) => point.pcode === ASIN)).toMatchObject({
      lng: 100,
      lat: 200,
    });
    expect(report.barangays.map((area) => area.pcode)).toEqual(
      expect.arrayContaining([ASIN, ALOBO]),
    );
  });

  it("places points from full national bounds when centroids are absent", async () => {
    const store = await storeWith([
      advisory("beneco", 1, "Baguio City: Asin Road"),
    ]);
    const report = await new AnalyticsService({
      store,
      clock,
      centroids: null,
    }).getAnalytics("7d", ALL_UTILITIES_ID);

    expect(geo.bounds).toHaveBeenCalled();
    expect(report.heatmapMeta).toEqual({ method: "bbox" });
    expect(report.points.find((point) => point.pcode === ASIN)).toMatchObject({
      lng: 20,
      lat: 30,
    });
  });
});
