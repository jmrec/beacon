import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Advisory } from "../../outages/advisory/types.ts";
import { MATCHING_RULES_VERSION } from "../../outages/areas/matcher.ts";
import { InMemoryOutageStore } from "../../outages/store/memory-store.ts";
import { withPausedSources } from "../../outages/store/paused-store.ts";
import type { OutageStore } from "../../outages/store/types.ts";
import type { MunicipalityAffect } from "../../resolver/area-types.ts";
import { resolutionKey } from "../../resolver/resolution-key.ts";
import { ApiError } from "./errors.ts";
import { getHistory, type HistoryInput, historyCsv } from "./history.ts";

vi.mock("../../outages/geo-bundle.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../outages/geo-bundle.ts")>()),
  isFullGeoBundleLoaded: () => false,
  loadUtilityGeoSlice: async () => null,
}));

const NOW = new Date("2026-12-29T04:00:00Z");
const clock = { now: () => NOW };
const H = 3_600_000;
const at = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * H);

// Real Q2_2024 codes: Benguet province, Baguio City, Asin and Irisan in Baguio,
// Buguias municipality, Bangao in Buguias.
const BENGUET = "1401100000";
const BAGUIO = "1430300000";
const ASIN = "1430300002";
const IRISAN = "1430300013";
const BUGUIAS = "1401105000";
const BANGAO = "1401105006";

const advisory = (id: number, overrides: Partial<Advisory> = {}): Advisory => ({
  id,
  utilityId: "beneco",
  kind: "unscheduled",
  state: "restored",
  feederRaw: "F3",
  feeder: "FEEDER_03",
  area: `Area ${id}`,
  reason: "Repair",
  consumers: null,
  startsAt: at(10),
  endsAt: at(9),
  timesConsistent: true,
  ...overrides,
});

const barangay = (name: string, pcode: string, whole = true) => ({
  id: 1,
  name,
  pcode,
  confidence: "high" as const,
  scope: { kind: whole ? ("whole" as const) : ("partial" as const) },
});

const whole = (name: string, pcode: string): MunicipalityAffect => ({
  id: 1,
  name,
  pcode,
  confidence: "high",
  scope: { kind: "whole" },
});

const included = (
  name: string,
  pcode: string,
  barangays: ReturnType<typeof barangay>[],
): MunicipalityAffect => ({
  id: 1,
  name,
  pcode,
  confidence: "high",
  scope: {
    kind: "included",
    barangays: barangays as [(typeof barangays)[0], ...typeof barangays],
  },
});

let raw: InMemoryOutageStore;
let store: OutageStore;

beforeEach(() => {
  raw = new InMemoryOutageStore();
  store = withPausedSources(raw, { clock, pausedSince: () => null });
});

/** Saves an advisory together with how Beacon placed it. */
async function add(
  a: Advisory,
  municipalities: MunicipalityAffect[] = [],
  unresolved: string[] = [],
) {
  await raw.upsertAdvisories([a]);
  await raw.savePlacements([
    {
      utilityId: "beneco",
      kind: a.kind,
      id: a.id,
      areaKey: resolutionKey(a.area, a.feeder),
      gazetteerVersion: "test",
      rulesVersion: MATCHING_RULES_VERSION,
      placedBy: "rules",
      affected: {},
      unresolved,
      updatedAt: NOW,
      resolution: { municipalities, unresolved },
    },
  ]);
}

const history = (input: Partial<HistoryInput> = {}) =>
  getHistory({ utilityId: "beneco", ...input }, { store, clock });

const ids = (page: { outages: { id: number }[] }) =>
  page.outages.map((o) => o.id);

const refusal = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error("expected a refusal");
    },
    (error: unknown) => {
      expect(error).toBeInstanceOf(ApiError);
      return error as ApiError;
    },
  );

describe("history range", () => {
  it("allows 90 days and refuses 91", async () => {
    const ok = await history({ from: "2026-10-01", to: "2026-12-29" });
    expect(ok.range).toEqual({ from: "2026-10-01", to: "2026-12-29" });
    const tooLong = await refusal(
      history({ from: "2026-09-30", to: "2026-12-29" }),
    );
    expect(tooLong).toMatchObject({ status: 400, code: "RANGE_TOO_LARGE" });
  });

  it("refuses a reversed range and dates that do not exist", async () => {
    expect(
      await refusal(history({ from: "2026-12-10", to: "2026-12-09" })),
    ).toMatchObject({ code: "INVALID_RANGE" });
    expect(await refusal(history({ from: "2026-02-30" }))).toMatchObject({
      code: "INVALID_DATE",
    });
    expect(await refusal(history({ to: "12/28/2026" }))).toMatchObject({
      code: "INVALID_DATE",
    });
  });

  it("defaults to the last 7 Philippine days", async () => {
    const page = await history();
    expect(page.range).toEqual({ from: "2026-12-23", to: "2026-12-29" });
  });

  it("uses Philippine days and keeps outages that start inside them", async () => {
    await add(advisory(1, { startsAt: new Date("2026-12-27T16:00:00Z") })); // 28 Dec 00:00 PHT
    await add(advisory(2, { startsAt: new Date("2026-12-27T15:59:00Z") })); // 27 Dec 23:59 PHT
    await add(advisory(3, { startsAt: new Date("2026-12-28T15:59:00Z") })); // 28 Dec 23:59 PHT
    await add(advisory(4, { startsAt: new Date("2026-12-28T16:00:00Z") })); // 29 Dec 00:00 PHT
    const page = await history({ from: "2026-12-28", to: "2026-12-28" });
    expect(ids(page).sort()).toEqual([1, 3]);
  });

  it("leaves out outages with no start time", async () => {
    await add(advisory(1, { startsAt: null, state: "ongoing", endsAt: null }));
    expect((await history()).total).toBe(0);
  });
});

describe("history paging", () => {
  it("lists newest first and breaks ties by kind then id", async () => {
    const tie = at(5);
    await add(advisory(1, { startsAt: tie }));
    await add(advisory(2, { startsAt: tie }));
    await add(
      advisory(3, { startsAt: tie, kind: "scheduled", state: "restored" }),
    );
    await add(advisory(4, { startsAt: at(2) }));
    const page = await history();
    expect(page.outages.map((o) => `${o.kind}:${o.id}`)).toEqual([
      "unscheduled:4",
      "scheduled:3",
      "unscheduled:2",
      "unscheduled:1",
    ]);
  });

  it("never skips or repeats an outage that shares a start time with the page edge", async () => {
    const tie = at(5);
    for (let id = 1; id <= 5; id++) await add(advisory(id, { startsAt: tie }));
    const seen: number[] = [];
    let cursor: string | undefined;
    do {
      const page = await history({ limit: 2, cursor });
      seen.push(...ids(page));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual([5, 4, 3, 2, 1]);
  });

  it("keeps paging correct when outages are added between pages", async () => {
    for (let id = 1; id <= 4; id++)
      await add(advisory(id, { startsAt: at(10 - id) }));
    // order: 4, 3, 2, 1
    const first = await history({ limit: 2 });
    expect(ids(first)).toEqual([4, 3]);
    await add(advisory(5, { startsAt: at(1) })); // newer than everything
    await add(advisory(6, { startsAt: at(20) })); // older than everything
    const second = await history({ limit: 2, cursor: first.nextCursor ?? "" });
    expect(ids(second)).toEqual([2, 1]);
    const third = await history({ limit: 2, cursor: second.nextCursor ?? "" });
    expect(ids(third)).toEqual([6]);
    expect(third.nextCursor).toBeNull();
  });

  it("reports the total and no next page on the last page", async () => {
    for (let id = 1; id <= 3; id++)
      await add(advisory(id, { startsAt: at(id) }));
    const page = await history({ limit: 3 });
    expect(page.total).toBe(3);
    expect(page.nextCursor).toBeNull();
  });

  it("refuses a cursor it did not issue", async () => {
    for (const cursor of ["nonsense", btoa("1.bad.2")]) {
      expect(await refusal(history({ cursor }))).toMatchObject({
        code: "INVALID_CURSOR",
      });
    }
  });

  it("returns every outage when asked for all (CSV)", async () => {
    for (let id = 1; id <= 60; id++)
      await add(advisory(id, { startsAt: at(id / 10) }));
    const page = await history({ limit: "all" });
    expect(page.outages).toHaveLength(60);
    expect(page.nextCursor).toBeNull();
  });
});

describe("history filters", () => {
  it("filters by kind and state", async () => {
    await add(advisory(1));
    await add(advisory(2, { kind: "scheduled", state: "cancelled" }));
    await add(advisory(3, { state: "ongoing", endsAt: null }));
    expect(ids(await history({ kind: "scheduled" }))).toEqual([2]);
    expect(ids(await history({ state: "ongoing" }))).toEqual([3]);
    expect(ids(await history({ state: "cancelled" }))).toEqual([2]);
  });

  it("shows an outage whose updates stopped as unconfirmed, with no end", async () => {
    store = withPausedSources(raw, {
      clock,
      pausedSince: () => at(5),
    });
    await add(advisory(1, { state: "ongoing", endsAt: null, startsAt: at(8) }));
    const page = await history({ state: "unconfirmed" });
    expect(page.outages).toHaveLength(1);
    expect(page.outages[0]).toMatchObject({
      state: "unconfirmed",
      endsAt: null,
    });
    expect(ids(await history({ state: "ongoing" }))).toEqual([]);
  });
});

describe("history twins", () => {
  const plan = (id: number, startsAt: string, endsAt: string) =>
    advisory(id, {
      kind: "scheduled",
      state: "scheduled",
      area: "Asin",
      startsAt: new Date(startsAt),
      endsAt: new Date(endsAt),
    });
  const report = (id: number, startsAt: string, endsAt: string) =>
    advisory(id, {
      area: "Asin",
      startsAt: new Date(startsAt),
      endsAt: new Date(endsAt),
    });
  const DAY = { from: "2026-12-28", to: "2026-12-28" };

  it("lists a planned outage and its report once, as the planned one", async () => {
    await add(plan(1, "2026-12-28T00:00:00Z", "2026-12-28T04:00:00Z"));
    await add(report(2, "2026-12-28T00:10:00Z", "2026-12-28T03:00:00Z"));
    await add(advisory(3, { startsAt: new Date("2026-12-27T20:00:00Z") }));
    const first = await history({ ...DAY, limit: 1 });
    expect(first.total).toBe(2);
    expect(ids(first)).toEqual([1]);
    const second = await history({
      ...DAY,
      limit: 1,
      cursor: first.nextCursor ?? "",
    });
    expect(ids(second)).toEqual([3]);
    expect(second.nextCursor).toBeNull();
    expect((await history({ ...DAY, kind: "unscheduled" })).total).toBe(1);
  });

  it("hides a report whose plan ended just before the range", async () => {
    // Range starts 28 Dec 00:00 PHT, which is 27 Dec 16:00 UTC.
    await add(plan(1, "2026-12-27T14:00:00Z", "2026-12-27T15:30:00Z"));
    await add(report(2, "2026-12-27T16:05:00Z", "2026-12-27T16:20:00Z"));
    expect((await history(DAY)).total).toBe(0);
    expect(
      ids(await history({ from: "2026-12-27", to: "2026-12-28" })),
    ).toEqual([1]);
  });

  it("hides a report whose plan starts just after the range", async () => {
    await add(plan(1, "2026-12-28T16:10:00Z", "2026-12-28T20:00:00Z"));
    await add(report(2, "2026-12-28T15:30:00Z", "2026-12-28T17:00:00Z"));
    expect((await history(DAY)).total).toBe(0);
  });
});

describe("history placements read", () => {
  it("reads every placement in the range with one call, through the paused store", async () => {
    store = withPausedSources(raw, { clock, pausedSince: () => at(5) });
    await add(
      advisory(1, { state: "ongoing", endsAt: null, startsAt: at(8) }),
      [whole("Baguio City", BAGUIO)],
    );
    await add(advisory(2, { startsAt: at(7) }), [
      included("Buguias", BUGUIAS, [barangay("Bangao", BANGAO)]),
    ]);
    const list = vi.spyOn(store, "listPlacements");
    const load = vi.spyOn(store, "loadPlacements");
    const page = await history({ pcode: BENGUET });
    expect(ids(page)).toEqual([2, 1]);
    expect(page.outages.find((o) => o.id === 1)).toMatchObject({
      state: "unconfirmed",
      areas: [{ pcode: BAGUIO, scope: "whole" }],
    });
    expect(list).toHaveBeenCalledTimes(1);
    expect(load).not.toHaveBeenCalled();
  });
});

describe("history status words", () => {
  it("uses the same words as /outages, with completed and no withdrawn notices", async () => {
    await add(
      advisory(1, {
        kind: "scheduled",
        state: "scheduled",
        startsAt: at(6),
        endsAt: at(4),
      }),
    ); // planned, end time passed
    await add(
      advisory(2, {
        kind: "scheduled",
        state: "scheduled",
        startsAt: at(-1),
        endsAt: at(-3),
      }),
    ); // planned, later today
    await add(advisory(3, { state: "withdrawn" }));
    await add(advisory(4, { kind: "scheduled", state: "cancelled" }));
    await add(advisory(5));
    const page = await history({ to: "2026-12-30" });
    expect(
      Object.fromEntries(page.outages.map((o) => [o.id, o.state])),
    ).toEqual({
      1: "completed",
      2: "scheduled",
      4: "cancelled",
      5: "restored",
    });
    expect(ids(await history({ state: "completed" }))).toEqual([1]);
    expect(ids(await history({ state: "restored" }))).toEqual([5]);
    expect(page.total).toBe(4);
  });
});

describe("history places", () => {
  beforeEach(async () => {
    await add(advisory(1, { startsAt: at(1) }), [whole("Baguio City", BAGUIO)]);
    await add(advisory(2, { startsAt: at(2) }), [
      included("Baguio City", BAGUIO, [barangay("Asin", ASIN)]),
    ]);
    await add(advisory(3, { startsAt: at(3) }), [
      included("Buguias", BUGUIAS, [barangay("Bangao", BANGAO, false)]),
    ]);
    await add(advisory(4, { startsAt: at(4) }), [
      {
        id: 1,
        name: "Baguio City",
        pcode: BAGUIO,
        confidence: "high",
        scope: { kind: "excluded", barangays: [barangay("Asin", ASIN)] },
      },
    ]);
    await add(advisory(5, { startsAt: at(5) }), [
      { ...whole("Baguio City", BAGUIO), scope: { kind: "partial" } },
    ]);
    await add(advisory(6, { startsAt: at(6) }), [], ["Somewhere unknown"]);
  });

  it("matches a province, including cities inside it", async () => {
    expect(ids(await history({ pcode: BENGUET }))).toEqual([1, 2, 3, 4, 5]);
  });

  it("matches a city", async () => {
    expect(ids(await history({ pcode: BAGUIO }))).toEqual([1, 2, 4, 5]);
    expect(ids(await history({ pcode: BUGUIAS }))).toEqual([3]);
  });

  it("matches a barangay named, inside a whole city, or inside an excluded city", async () => {
    expect(ids(await history({ pcode: ASIN }))).toEqual([1, 2]); // not 4: Asin is the excluded one
    expect(ids(await history({ pcode: IRISAN }))).toEqual([1, 4]);
    expect(ids(await history({ pcode: BANGAO }))).toEqual([3]);
  });

  it("does not guess a barangay for a partly affected city", async () => {
    expect(ids(await history({ pcode: IRISAN }))).not.toContain(5);
  });

  it("counts outages it could not place instead of hiding them", async () => {
    const page = await history({ pcode: IRISAN });
    expect(page.unplacedOutages).toBe(1);
  });

  it("marks feeder matches unclear and lists what it could not rule out", async () => {
    const byFeeder = async (id: number) => {
      const placed = await store.loadPlacements([
        { utilityId: "beneco", kind: "unscheduled", id },
      ]);
      const [saved] = placed.values();
      await store.savePlacements([{ ...saved, placedBy: "feeder" }]);
    };
    await byFeeder(2); // placed in Asin only through its feeder
    await byFeeder(3); // placed in Buguias only through its feeder

    const asin = await history({ pcode: ASIN });
    expect(asin.outages.map((o) => [o.id, o.atPlace])).toEqual([
      [1, "yes"],
      [2, "unclear"],
    ]);
    expect(asin.unclearOutages).toBe(1);
    // 3: a feeder guess elsewhere. 5: part of the city. 6: place unknown.
    expect(asin.unmatched).toMatchObject({
      total: 3,
      outages: [{ id: 5 }, { id: 3 }, { id: 6, area: "Area 6" }],
    });
    // 4 spares Asin by name, so it is ruled out.
    expect(asin.unmatched?.outages.map((o) => o.id)).not.toContain(4);

    const all = await history();
    expect(all.outages[0]).not.toHaveProperty("atPlace");
    expect(all.unmatched).toBeUndefined();
  });

  it("lists at most 20 unmatched outages and counts them all", async () => {
    for (let id = 100; id < 125; id++) {
      await add(advisory(id, { startsAt: at(1) }), [], ["Somewhere"]);
    }
    const { unmatched } = await history({ pcode: IRISAN });
    expect(unmatched?.outages).toHaveLength(20);
    expect(unmatched?.total).toBeGreaterThanOrEqual(25);
    expect(unmatched?.outages[0].id).toBe(5); // same city, though older
  });

  it("keeps unresolved outages in unfiltered results with their names", async () => {
    const page = await history();
    const unresolved = page.outages.find((o) => o.id === 6);
    expect(unresolved).toMatchObject({
      areas: [],
      unresolved: ["Somewhere unknown"],
    });
    expect(page.unplacedOutages).toBeUndefined();
  });

  it("accepts a legacy code and refuses a malformed one", async () => {
    expect(ids(await history({ pcode: "PH1401102" }))).toEqual([1, 2, 4, 5]);
    expect(await refusal(history({ pcode: "abc" }))).toMatchObject({
      code: "INVALID_PCODE",
    });
  });

  it("pages a place filter with a cursor", async () => {
    const first = await history({ pcode: BENGUET, limit: 2 });
    expect(ids(first)).toEqual([1, 2]);
    const next = await history({
      pcode: BENGUET,
      limit: 2,
      cursor: first.nextCursor ?? "",
    });
    expect(ids(next)).toEqual([3, 4]);
    expect(next.total).toBe(5);
  });
});

describe("history access", () => {
  it("refuses a utility whose source has not agreed, without reading the store", async () => {
    const spy = vi.spyOn(store, "listAdvisories");
    const error = await refusal(
      getHistory({ utilityId: "aleco" }, { store, clock }),
    );
    expect(error).toMatchObject({ status: 403, code: "HISTORY_NOT_AVAILABLE" });
    expect(spy).not.toHaveBeenCalled();
  });

  it("refuses an unknown utility", async () => {
    expect(
      await refusal(getHistory({ utilityId: "nope" }, { store, clock })),
    ).toMatchObject({ status: 400, code: "INVALID_UTILITY" });
  });
});

describe("history CSV", () => {
  it("writes one row per outage with parallel area columns", async () => {
    await add(advisory(1, { area: "Baguio: Asin, Irisan" }), [
      included("Baguio City", BAGUIO, [
        barangay("Asin", ASIN),
        barangay("Irisan", IRISAN, false),
      ]),
    ]);
    const csv = historyCsv((await history()).outages);
    const lines = csv.replace("\uFEFF", "").trimEnd().split("\r\n");
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("areaPcodes,areaNames,areaScopes");
    expect(lines[1]).toContain(`"Baguio: Asin, Irisan"`);
    expect(lines[1]).toContain(`${ASIN};${IRISAN},Asin;Irisan,whole;partial`);
    expect(lines[1]).toContain(",rules,");
  });

  it("makes spreadsheet formulas safe", async () => {
    await add(
      advisory(1, {
        area: `=HYPERLINK("http://x")`,
        reason: "+1+1",
        feeder: "@SUM(1)",
      }),
      [],
      ["-2+3"],
    );
    const csv = historyCsv((await history()).outages);
    expect(csv).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(csv).toContain(",'+1+1,");
    expect(csv).toContain(",'@SUM(1),");
    expect(csv).toContain(",'-2+3");
    expect(csv).not.toMatch(/,[=+\-@]/);
  });
});
