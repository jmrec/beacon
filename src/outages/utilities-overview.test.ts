import { describe, expect, it, vi } from "vitest";
import type { Advisory } from "./advisory/types.ts";
import { clearGeoBundleCache } from "./geo-bundle.ts";
import { InMemoryOutageStore } from "./store/memory-store.ts";
import { listActiveUtilities } from "./utilities.ts";
import {
  centerForUtility,
  islandForMunicipalities,
  UtilitiesOverviewService,
} from "./utilities-overview.ts";

const NOW = new Date("2026-12-29T04:00:00Z");
const clock = { now: () => NOW };
const iso = (value: string) => new Date(value);

const advisory = (overrides: Partial<Advisory> = {}): Advisory => ({
  id: 1,
  kind: "unscheduled",
  state: "ongoing",
  feederRaw: "F",
  feeder: "F",
  area: "Area",
  reason: "Repair",
  consumers: null,
  startsAt: iso("2026-12-29T00:00:00Z"),
  endsAt: null,
  timesConsistent: true,
  ...overrides,
});

describe("islandForMunicipalities", () => {
  it("maps Luzon region prefixes to luzon", () => {
    for (const prefix of ["01", "02", "03", "04", "05", "13", "14", "17"]) {
      expect(islandForMunicipalities([`${prefix}00000000`])).toBe("luzon");
    }
  });

  it("maps Visayas region prefixes, including NIR 18, to visayas", () => {
    for (const prefix of ["06", "07", "08", "18"]) {
      expect(islandForMunicipalities([`${prefix}00000000`])).toBe("visayas");
    }
  });

  it("maps Mindanao region prefixes, including BARMM 19, to mindanao", () => {
    for (const prefix of ["09", "10", "11", "12", "16", "19"]) {
      expect(islandForMunicipalities([`${prefix}00000000`])).toBe("mindanao");
    }
  });

  it("falls back to luzon for empty or unknown prefixes", () => {
    expect(islandForMunicipalities([])).toBe("luzon");
    expect(islandForMunicipalities(["9900000000"])).toBe("luzon");
  });
});

describe("centerForUtility", () => {
  it("returns the rounded midpoint of the union of present bounds", () => {
    const bounds = {
      a: [120.1, 16.2, 120.5, 16.8],
      b: [120.9, 16.1, 121.3, 16.4],
      c: [130, 20, 131, 21],
    };
    expect(centerForUtility(["a", "missing", "b"], bounds)).toEqual([
      120.7, 16.45,
    ]);
  });

  it("rounds the midpoint to five decimal places", () => {
    const bounds = {
      r: [120.1234567, 16.1234567, 120.1234577, 16.1234577],
    };
    expect(centerForUtility(["r"], bounds)).toEqual([120.12346, 16.12346]);
  });

  it("returns null when no municipality has bounds", () => {
    expect(centerForUtility(["missing"], { a: [1, 2, 3, 4] })).toBeNull();
    expect(centerForUtility([], {})).toBeNull();
  });
});

describe("UtilitiesOverviewService", () => {
  async function seededStore() {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([
      advisory({ id: 1 }),
      advisory({
        id: 2,
        kind: "scheduled",
        state: "scheduled",
        startsAt: iso("2026-12-30T00:00:00Z"),
        endsAt: iso("2026-12-30T08:00:00Z"),
      }),
      advisory({
        id: 3,
        kind: "scheduled",
        state: "scheduled",
        startsAt: iso("2026-12-28T00:00:00Z"),
        endsAt: iso("2026-12-28T02:00:00Z"),
      }),
      advisory({
        id: 4,
        state: "restored",
        startsAt: iso("2026-12-29T00:00:00Z"),
        endsAt: iso("2026-12-29T01:00:00Z"),
      }),
      advisory({
        id: 5,
        kind: "scheduled",
        state: "cancelled",
        startsAt: iso("2026-12-29T00:00:00Z"),
        endsAt: iso("2026-12-29T08:00:00Z"),
      }),
      advisory({
        id: 6,
        state: "withdrawn",
        startsAt: iso("2026-12-29T00:00:00Z"),
      }),
      advisory({
        id: 10,
        kind: "scheduled",
        utilityId: "veco",
        state: "scheduled",
        startsAt: iso("2026-12-29T00:00:00Z"),
        endsAt: iso("2026-12-29T08:00:00Z"),
      }),
      advisory({
        id: 11,
        utilityId: "veco",
        startsAt: iso("2026-12-29T00:30:00Z"),
      }),
      advisory({
        id: 12,
        kind: "scheduled",
        utilityId: "veco",
        feeder: "F2",
        area: "Cebu: Lahug",
        state: "scheduled",
        startsAt: iso("2026-12-30T00:00:00Z"),
        endsAt: iso("2026-12-30T08:00:00Z"),
      }),
      advisory({
        id: 13,
        kind: "scheduled",
        utilityId: "veco",
        feeder: "F3",
        area: "Cebu: Talisay",
        state: "scheduled",
        startsAt: iso("2026-12-29T02:00:00Z"),
        endsAt: iso("2026-12-29T06:00:00Z"),
      }),
      advisory({
        id: 14,
        kind: "scheduled",
        utilityId: "veco",
        feeder: "F4",
        area: "Cebu: Naga",
        state: "scheduled",
        startsAt: iso("2026-12-30T00:00:00Z"),
        endsAt: iso("2026-12-30T08:00:00Z"),
      }),
      advisory({
        id: 20,
        kind: "scheduled",
        utilityId: "aleco",
        state: "scheduled",
        startsAt: iso("2026-12-30T00:00:00Z"),
        endsAt: iso("2026-12-30T08:00:00Z"),
      }),
      advisory({
        id: 21,
        kind: "scheduled",
        utilityId: "aleco",
        feeder: "F2",
        state: "scheduled",
        startsAt: iso("2026-12-30T00:00:00Z"),
        endsAt: iso("2026-12-30T08:00:00Z"),
      }),
      advisory({
        id: 22,
        kind: "scheduled",
        utilityId: "aleco",
        feeder: "F3",
        state: "scheduled",
        startsAt: iso("2026-12-30T00:00:00Z"),
        endsAt: iso("2026-12-30T08:00:00Z"),
      }),
    ]);
    return store;
  }

  it("reads the store once with no utility filter", async () => {
    const store = await seededStore();
    const spy = vi.spyOn(store, "listAdvisories");
    const service = new UtilitiesOverviewService({ store, clock });

    await service.getOverview("this_week");

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({
      from: expect.any(Date),
      to: expect.any(Date),
    });
    expect(spy.mock.calls[0]).toHaveLength(1);
  });

  it("counts notices, folds twins, and excludes cancelled and withdrawn", async () => {
    const store = await seededStore();
    const service = new UtilitiesOverviewService({ store, clock });
    const overview = await service.getOverview("this_week");
    const byId = (id: string) =>
      overview.utilities.find((utility) => utility.id === id);

    expect(byId("beneco")?.counts).toEqual({
      total: 4,
      ongoing: 1,
      scheduled: 2,
      unscheduled: 2,
    });
    expect(byId("veco")?.counts).toEqual({
      total: 4,
      ongoing: 2,
      scheduled: 4,
      unscheduled: 0,
    });
    expect(byId("aleco")?.counts).toEqual({
      total: 3,
      ongoing: 0,
      scheduled: 3,
      unscheduled: 0,
    });
  });

  it("sorts by total, then ongoing, then shortName", async () => {
    const store = await seededStore();
    const service = new UtilitiesOverviewService({ store, clock });
    const overview = await service.getOverview("this_week");

    expect(overview.utilities.slice(0, 3).map((u) => u.id)).toEqual([
      "veco",
      "beneco",
      "aleco",
    ]);

    const rest = overview.utilities.slice(3);
    expect(rest.every((u) => u.counts.total === 0)).toBe(true);
    const names = rest.map((u) => u.shortName);
    expect(names).toEqual(
      [...names].sort((a, b) =>
        a.localeCompare(b, undefined, { sensitivity: "base" }),
      ),
    );
  });

  it("returns every active utility with metadata and totals", async () => {
    const store = await seededStore();
    const service = new UtilitiesOverviewService({ store, clock });
    const overview = await service.getOverview("this_week");
    const active = listActiveUtilities();

    expect(overview.period).toBe("this_week");
    expect(overview.generatedAt).toBe(NOW.toISOString());
    expect(overview.utilities).toHaveLength(active.length);
    expect(new Set(overview.utilities.map((u) => u.id))).toEqual(
      new Set(active.map((u) => u.id)),
    );
    expect(overview.totals).toEqual({
      utilities: active.length,
      utilitiesWithNotices: 3,
      notices: 11,
      ongoing: 3,
    });
    expect(overview.utilities.find((u) => u.id === "beneco")).toMatchObject({
      id: "beneco",
      shortName: "BENECO",
      name: "Benguet Electric Cooperative",
      island: "luzon",
      municipalityCount: 14,
      capabilities: { feeders: true, unscheduled: true },
    });
    const beneco = overview.utilities.find((u) => u.id === "beneco");
    expect(beneco?.center).toHaveLength(2);
  });

  it("fetches only geo/national-index.json in production", async () => {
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
        return Response.json({
          psgcVersion: "Q2_2024",
          cities: {},
          provinces: {},
          utilityCenters: {},
        });
      });
    try {
      const store = await seededStore();
      const service = new UtilitiesOverviewService({ store, clock });
      const overview = await service.getOverview("this_week");
      expect(overview.utilities).toHaveLength(listActiveUtilities().length);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatch(/\/geo\/national-index\.json$/);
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
