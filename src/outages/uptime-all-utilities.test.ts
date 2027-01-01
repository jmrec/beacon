import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Advisory } from "./advisory/types.ts";
import { InMemoryOutageStore } from "./store/memory-store.ts";
import { UptimeService } from "./uptime.ts";
import { ALL_UTILITIES_ID } from "./utilities.ts";

const geo = vi.hoisted(() => ({
  full: vi.fn(),
  ensure: vi.fn(),
  slice: vi.fn(),
}));

vi.mock("./geo-bundle.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./geo-bundle.ts")>();
  return {
    ...actual,
    isFullGeoBundleLoaded: () => geo.full(),
    ensureGeoBundleLoaded: async () => {
      await geo.ensure();
    },
    loadUtilityGeoSlice: async (utilityId: string) => geo.slice(utilityId),
  };
});

const NOW = new Date("2026-11-28T01:00:00Z");
const clock = { now: () => NOW };
const H = 3_600_000;
const at = (hours: number) => new Date(NOW.getTime() + hours * H);
const ALOBO = "0500503002";

const advisory = (overrides: Partial<Advisory>): Advisory => ({
  id: 1,
  kind: "unscheduled",
  state: "ongoing",
  feederRaw: "",
  feeder: null,
  area: "Baguio City: Asin Road",
  reason: "Repair",
  consumers: null,
  startsAt: at(-2),
  endsAt: null,
  timesConsistent: true,
  ...overrides,
});

async function seededStore() {
  const store = new InMemoryOutageStore();
  await store.extendCoverage(at(-24 * 27), "beneco");
  await store.extendCoverage(at(-24 * 18), "aleco");
  await store.savePairs({
    pairs: [
      {
        feeder: "FEEDER_03",
        barangayId: 2,
        barangay: "Asin",
        municipality: "BAGUIO CITY",
      },
    ],
    refreshedAt: NOW,
  });
  await store.upsertAdvisories([
    advisory({ id: 1, utilityId: "beneco" }),
    advisory({
      id: 2,
      utilityId: "aleco",
      area: "Daraga: Alobo",
      startsAt: at(-1),
    }),
    advisory({
      id: 3,
      utilityId: "beneco",
      kind: "scheduled",
      state: "scheduled",
      startsAt: at(2),
      endsAt: at(4),
    }),
    advisory({
      id: 4,
      utilityId: "aleco",
      kind: "scheduled",
      state: "scheduled",
      area: "Daraga: Alobo",
      startsAt: at(3),
      endsAt: at(5),
    }),
    advisory({
      id: 5,
      utilityId: "aleco",
      area: "Zzz unknown area",
      startsAt: at(-5),
      endsAt: at(-3),
    }),
  ]);
  return store;
}

beforeEach(() => {
  geo.full.mockReset().mockReturnValue(false);
  geo.ensure.mockReset().mockResolvedValue(undefined);
  geo.slice.mockReset().mockResolvedValue(null);
});

describe("UptimeService all-utilities mode", () => {
  it("ensures the full geo bundle before listing all barangays", async () => {
    const store = await seededStore();
    const barangays = await new UptimeService({ store, clock }).listBarangays(
      ALL_UTILITIES_ID,
    );
    expect(geo.ensure).toHaveBeenCalledTimes(1);
    expect(barangays.some((b) => b.pcode === "1430300002")).toBe(true);
    expect(barangays.some((b) => b.pcode === ALOBO)).toBe(true);
  });

  it("aggregates uptime scope, coverage, and planned advisories across utilities", async () => {
    const store = await seededStore();
    const report = await new UptimeService({ store, clock }).getUptime(
      "24h",
      ALL_UTILITIES_ID,
    );

    expect(geo.ensure).toHaveBeenCalledTimes(1);
    expect(report.pairs).toEqual([]);
    expect(report.feeders).toEqual([]);
    expect(report.unmapped.map((item) => item.id).sort()).toEqual([1, 2, 5]);
    expect(report.coverageStart?.toISOString()).toBe(
      "2026-11-01T01:00:00.000Z",
    );
    expect(
      Object.fromEntries(report.planned.map((p) => [p.id, p.utilityId])),
    ).toEqual({ 3: "beneco", 4: "aleco" });
  });

  it("filters all-utilities barangay notices and leaves possible time out of observed uptime", async () => {
    const store = await seededStore();
    const result = await new UptimeService({ store, clock }).getBarangayUptime(
      "24h",
      ALOBO,
      ALL_UTILITIES_ID,
    );

    expect(geo.ensure).toHaveBeenCalledTimes(1);
    expect(result).not.toBeNull();
    expect(result?.coverageStart?.toISOString()).toBe(
      "2026-11-01T01:00:00.000Z",
    );
    expect(result?.notices.map((notice) => notice.id)).toEqual([2, 5]);
    expect(result?.planned.map((item) => item.id)).toEqual([4]);
    expect(result?.planned[0].utilityId).toBe("aleco");
    expect(result?.downtimeMs).toBe(H);
    expect(result?.possibleOutages).toBe(1);
    expect(result?.outageRecord).toBe("partial");
    expect(result?.uptimePct).toBeNull();
  });

  it.each([
    "aleco",
    ALL_UTILITIES_ID,
  ])("never reports power on for a partial record in scope %s", async (scope) => {
    const store = new InMemoryOutageStore();
    await store.extendCoverage(at(-24 * 90), "aleco");
    const result = await new UptimeService({ store, clock }).getBarangayUptime(
      "24h",
      ALOBO,
      scope,
    );
    expect(result?.outageRecord).toBe("partial");
    expect(result?.uptimePct).toBeNull();
    expect(new Set(result?.bars.map((bar) => bar.state))).toEqual(
      new Set(["no_data"]),
    );
  });

  it("uses BENECO's own report and coverage for its barangays", async () => {
    const store = await seededStore();
    await store.savePairs({
      pairs: [
        {
          feeder: "FEEDER_07",
          barangayId: 137,
          barangay: "West Quirino Hill",
          municipality: "BAGUIO CITY",
        },
      ],
      refreshedAt: NOW,
    });
    // Another utility's longer history must not count as BENECO coverage.
    await store.extendCoverage(at(-24 * 90), "aleco");
    const service = new UptimeService({ store, clock });
    const [barangay] = await service.listBarangays("beneco");
    const pcode = barangay?.pcode;
    if (!pcode) throw new Error("fixture barangay missing");
    const all = await service.getBarangayUptime("90d", pcode, ALL_UTILITIES_ID);
    expect(all).toEqual(
      await service.getBarangayUptime("90d", pcode, "beneco"),
    );
    expect(all?.outageRecord).toBe("complete");
    expect(all?.uptimePct).not.toBeNull();
    expect(all?.coverageStart).toEqual(at(-24 * 27));
  });

  it("leaves out unclear notices from utilities that don't serve the barangay", async () => {
    const store = await seededStore();
    const unclear = {
      area: "Zzz unknown area",
      startsAt: at(-8),
      endsAt: at(-7),
    };
    await store.upsertAdvisories([
      advisory({ id: 6, utilityId: "veco", ...unclear }),
      advisory({ id: 7, utilityId: "aleco", ...unclear }),
    ]);
    const result = await new UptimeService({ store, clock }).getBarangayUptime(
      "24h",
      ALOBO,
      ALL_UTILITIES_ID,
    );
    expect(result?.notices.map((notice) => notice.id)).toEqual([2, 5, 7]);
  });
});
