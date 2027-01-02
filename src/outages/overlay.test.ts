import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Advisory } from "./advisory/types.ts";
import { OverlayService } from "./overlay.ts";
import { InMemoryOutageStore } from "./store/memory-store.ts";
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

const NOW = new Date("2026-12-29T04:00:00Z");
const clock = { now: () => NOW };
const H = 3_600_000;
const at = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * H);

const advisory = (overrides: Partial<Advisory>): Advisory => ({
  id: 1,
  kind: "unscheduled",
  state: "ongoing",
  feederRaw: "",
  feeder: null,
  area: "Various areas",
  reason: "repair",
  consumers: null,
  startsAt: at(2),
  endsAt: null,
  timesConsistent: true,
  ...overrides,
});

beforeEach(() => {
  geo.full.mockReset().mockReturnValue(false);
  geo.ensure.mockReset().mockResolvedValue(undefined);
  geo.slice.mockReset().mockResolvedValue(null);
});

describe("OverlayService all-utilities behavior", () => {
  it("loads the full geo bundle rather than the default utility slice", async () => {
    const store = new InMemoryOutageStore();
    const overlay = new OverlayService({ store, clock });
    expect(await overlay.getOverlay("today", ALL_UTILITIES_ID)).toEqual([]);
    expect(geo.ensure).toHaveBeenCalledTimes(1);
    expect(geo.slice).not.toHaveBeenCalled();
  });

  it("does not pass feeder pairs to the all-utilities reference", async () => {
    const store = new InMemoryOutageStore();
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
      advisory({
        id: 1,
        feeder: "FEEDER_03",
        feederRaw: "Feeder 3",
        area: "Zzz unknown area",
      }),
    ]);
    const overlay = new OverlayService({ store, clock });
    const [outage] = await overlay.getOverlay("today", ALL_UTILITIES_ID);
    expect(outage.municipalities).toEqual([]);
    expect(outage.unresolved).toEqual(["Zzz unknown area"]);
  });

  it("omits withdrawn advisories from upcoming and recently restored lists", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([
      advisory({
        id: 1,
        kind: "scheduled",
        state: "withdrawn",
        startsAt: at(-1),
        endsAt: at(-2),
      }),
      advisory({
        id: 2,
        kind: "scheduled",
        state: "withdrawn",
        startsAt: at(3),
        endsAt: at(2),
      }),
    ]);
    const overlay = new OverlayService({ store, clock });
    expect(await overlay.getOverlay("today", ALL_UTILITIES_ID)).toEqual([]);
  });

  it("omits scheduled advisories with inconsistent times", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([
      advisory({
        id: 1,
        kind: "scheduled",
        state: "scheduled",
        startsAt: at(-1),
        endsAt: at(-2),
        timesConsistent: false,
      }),
    ]);
    const overlay = new OverlayService({ store, clock });
    expect(await overlay.getOverlay("today", ALL_UTILITIES_ID)).toEqual([]);
  });

  it("does not treat a scheduled advisory starting exactly now without an end as upcoming", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([
      advisory({
        id: 1,
        kind: "scheduled",
        state: "scheduled",
        startsAt: NOW,
        endsAt: null,
      }),
    ]);
    const overlay = new OverlayService({ store, clock });
    expect(await overlay.getOverlay("today", ALL_UTILITIES_ID)).toEqual([]);
  });

  it("does not mark a future start restored just because its end is past", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([
      advisory({
        id: 1,
        state: "restored",
        startsAt: at(-1),
        endsAt: at(2),
      }),
    ]);
    const overlay = new OverlayService({ store, clock });
    expect(await overlay.getOverlay("today", ALL_UTILITIES_ID)).toEqual([]);
  });

  it("shows a restored unscheduled advisory ending exactly now as recently resolved", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([
      advisory({
        id: 1,
        state: "restored",
        startsAt: at(2),
        endsAt: NOW,
      }),
    ]);
    const overlay = new OverlayService({ store, clock });
    const [outage] = await overlay.getOverlay("today", ALL_UTILITIES_ID);
    expect(outage).toMatchObject({
      ongoing: false,
      resolvedRecently: true,
    });
  });
});

describe("OverlayService order", () => {
  it("lists newest start first, then kind and id, whatever the store returns", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([
      advisory({ id: 1, startsAt: at(3) }),
      advisory({ id: 2, startsAt: at(1) }),
      advisory({ id: 3, startsAt: at(2) }),
      advisory({
        id: 4,
        kind: "scheduled",
        state: "scheduled",
        startsAt: at(2),
        endsAt: at(-1),
      }),
      advisory({ id: 5, startsAt: at(2) }),
    ]);
    const overlay = new OverlayService({ store, clock });
    const outages = await overlay.getOverlay("today", ALL_UTILITIES_ID);
    expect(outages.map((o) => o.outageId)).toEqual([2, 4, 5, 3, 1]);
  });
});
