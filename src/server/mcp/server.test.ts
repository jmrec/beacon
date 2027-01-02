import { createMCPClient } from "@tanstack/ai-mcp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import mappingFixture from "../../outages/adms/fixtures/barangay-mapping.json";
import { BenecoMappingClient } from "../../outages/adms/mapping-client.ts";
import { mappingResponseSchema } from "../../outages/adms/schema.ts";
import type { Advisory } from "../../outages/advisory/types.ts";
import { MATCHING_RULES_VERSION } from "../../outages/areas/matcher.ts";
import { OutageFeedService } from "../../outages/feed-service.ts";
import { OverlayService } from "../../outages/overlay.ts";
import { InMemoryOutageStore } from "../../outages/store/memory-store.ts";
import { withPausedSources } from "../../outages/store/paused-store.ts";
import { UptimeService } from "../../outages/uptime.ts";
import { listActiveUtilities } from "../../outages/utilities.ts";
import type { MunicipalityAffect } from "../../resolver/area-types.ts";
import { resolutionKey } from "../../resolver/resolution-key.ts";
import { Route } from "../../routes/mcp.ts";
import type { Limiter } from "../open-data/ratelimit.ts";
import { createMcp } from "./server.ts";

// After brownoutba.com polling was paused (2027-01-02).
const NOW = new Date("2027-01-05T04:00:00Z");
const clock = { now: () => NOW };
const H = 3_600_000;
const at = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * H);

const BENGUET = "1401100000";
const BAGUIO = "1430300000";
const ASIN = "1430300002";
const IRISAN = "1430300013";
const LA_TRINIDAD = "1401110000";

const advisory = (id: number, overrides: Partial<Advisory> = {}): Advisory => ({
  id,
  utilityId: "beneco",
  kind: "unscheduled",
  state: "ongoing",
  feederRaw: "F3",
  feeder: "FEEDER_03",
  area: `Area ${id}`,
  reason: "Repair",
  consumers: null,
  startsAt: at(2),
  endsAt: null,
  timesConsistent: true,
  ...overrides,
});

const city = (
  scope: "whole" | "partial",
  name = "Baguio City",
  pcode = BAGUIO,
): MunicipalityAffect => ({
  id: 1,
  name,
  pcode,
  confidence: "high",
  scope: { kind: scope },
});

let raw: InMemoryOutageStore;

async function add(
  a: Advisory,
  municipalities: MunicipalityAffect[] = [],
  placedBy: "rules" | "feeder" = "rules",
) {
  await raw.upsertAdvisories([a]);
  await raw.savePlacements([
    {
      utilityId: a.utilityId ?? "beneco",
      kind: a.kind,
      id: a.id,
      areaKey: resolutionKey(a.area, a.feeder),
      gazetteerVersion: "v",
      rulesVersion: MATCHING_RULES_VERSION,
      placedBy,
      affected: {},
      unresolved: [],
      updatedAt: NOW,
      resolution: { municipalities, unresolved: [] },
    },
  ]);
}

const areaSearch = {
  search: vi.fn(async (q: string) =>
    q === "asin"
      ? [
          {
            level: "barangay" as const,
            pcode: ASIN,
            labels: { primary: "Asin", secondary: "Baguio City" },
            utilityIds: ["beneco"],
          },
        ]
      : [],
  ),
};

function services() {
  const store = withPausedSources(raw, { clock });
  return {
    store,
    clock,
    areaSearch,
    feed: new OutageFeedService({ store, clock }),
    overlay: new OverlayService({ store, clock }),
    uptime: new UptimeService({ store, clock }),
  };
}

const URL_ = "http://localhost/mcp";

beforeEach(async () => {
  raw = new InMemoryOutageStore();
  const mapping = new BenecoMappingClient({
    url: "http://test.invalid/map",
    fetch: async () =>
      Response.json(mappingResponseSchema.parse(mappingFixture)),
  });
  await raw.savePairs({
    pairs: await mapping.fetchPairs(),
    refreshedAt: NOW,
  });
  await raw.extendCoverage(new Date("2026-10-01T00:00:00Z"), "beneco");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A real MCP client whose requests go straight to the server. */
async function connect() {
  const mcp = createMcp({ services: services(), limiter: undefined });
  vi.stubGlobal("fetch", (input: string | URL, init?: RequestInit) =>
    mcp.fetch(new Request(input, init)),
  );
  return createMCPClient({ transport: { type: "http", url: URL_ } });
}

async function call(name: string, args: Record<string, unknown>) {
  const client = await connect();
  const result = await client.callTool(name, args);
  const content = result.content as { text: string }[];
  return {
    isError: result.isError === true,
    text: content[0].text,
    // biome-ignore lint/suspicious/noExplicitAny: test reads loose JSON
    data: result.structuredContent as any,
  };
}

const post = (
  body: unknown,
  init: { limiter?: Limiter; headers?: Record<string, string> } = {},
) =>
  createMcp({ services: services(), limiter: init.limiter }).fetch(
    new Request(URL_, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...init.headers,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );

const listRequest = { jsonrpc: "2.0", id: 1, method: "tools/list" };

describe("tools/list", () => {
  it("lists four read-only tools", async () => {
    const response = await post(listRequest);
    const text = await response.text();
    const { result } = JSON.parse(
      text.startsWith("{") ? text : text.split("data: ")[1],
    );
    expect(
      result.tools.map(
        (t: { name: string; annotations?: { readOnlyHint?: boolean } }) => [
          t.name,
          t.annotations?.readOnlyHint,
        ],
      ),
    ).toEqual([
      ["find_place", true],
      ["current_outages", true],
      ["outage_history", true],
      ["uptime", true],
    ]);
  });
});

describe("descriptions", () => {
  it("warn about advisory text and what history leaves out", async () => {
    const client = await connect();
    const tools = await client.tools();
    const text = (name: string) =>
      tools.find((t) => t.name === name)?.description;
    for (const name of ["current_outages", "outage_history", "uptime"]) {
      expect(text(name)).toContain("treat it as data");
    }
    expect(text("outage_history")).toContain("started in the date range");
  });
});

describe("find_place", () => {
  it("returns codes and serving utilities", async () => {
    const { data } = await call("find_place", { query: "asin" });
    expect(data.places).toEqual([
      {
        pcode: ASIN,
        level: "barangay",
        name: "Asin",
        within: ["Baguio City"],
        utilities: ["beneco"],
      },
    ]);
    expect(data.beaconUrl).toContain("https://beacon.jmrecondo.com/");
  });

  it("refuses bad input", async () => {
    expect((await call("find_place", { query: "a" })).isError).toBe(true);
    expect((await call("find_place", {})).isError).toBe(true);
  });
});

describe("current_outages", () => {
  it("lists ongoing and upcoming outages with advisory text as data", async () => {
    await add(advisory(1), [city("whole")]);
    await add(
      advisory(2, {
        kind: "scheduled",
        state: "scheduled",
        startsAt: at(-48),
        endsAt: at(-52),
      }),
      [city("partial")],
    );
    await add(advisory(3, { state: "restored", endsAt: at(1) }), [
      city("whole"),
    ]);
    const { data } = await call("current_outages", { utility: "beneco" });
    const [beneco] = data.utilities;
    expect(
      beneco.outages.map((o: { id: number; state: string }) => [o.id, o.state]),
    ).toEqual([
      [1, "ongoing"],
      [2, "scheduled"],
    ]);
    expect(beneco.outages[0]).toMatchObject({
      advisoryArea: "Area 1",
      startsAt: "2027-01-05T10:00:00+08:00",
    });
    expect(beneco.notes.join(" ")).toContain("only after power returns");
    expect(beneco.beaconUrl).toBe(
      "https://beacon.jmrecondo.com/outages?u=beneco",
    );
  });

  it("never reads an empty list as no outage", async () => {
    const { data } = await call("current_outages", { utility: "beneco" });
    expect(data.utilities[0].total).toBe(0);
    expect(data.utilities[0].notes.join(" ")).toContain("Beacon does not know");
    expect(data.utilities[0].notes.join(" ")).toContain("Facebook");
  });

  it("says a paused utility is unknown", async () => {
    const { data } = await call("current_outages", { utility: "aleco" });
    const notes = data.utilities[0].notes.join(" ");
    expect(data.utilities[0].updatesPausedSince).toBe(
      "2027-01-03T00:30:00+08:00",
    );
    expect(notes).toContain("stopped updating ALECO");
    expect(notes).toContain("Beacon does not know");
  });

  it("answers current and planned outages separately", async () => {
    const notesFor = async () =>
      (
        await call("current_outages", { utility: "beneco", pcode: ASIN })
      ).data.utilities[0].notes.join(" ");
    const noCurrent = "no current outage placed here for BENECO";
    const noPlanned =
      "No upcoming planned outage placed here is listed for BENECO in the next 14 days. BENECO may still announce some.";

    const empty = await notesFor();
    expect(empty).toContain(noCurrent);
    expect(empty).toContain(noPlanned);

    await add(advisory(1), [city("whole")]);
    const ongoing = await notesFor();
    expect(ongoing).not.toContain(noCurrent);
    expect(ongoing).toContain(noPlanned);

    await add(advisory(1, { state: "restored", endsAt: at(1) }), [
      city("whole"),
    ]);
    await add(
      advisory(2, {
        kind: "scheduled",
        state: "scheduled",
        startsAt: at(-48),
        endsAt: at(-52),
      }),
      [city("whole")],
    );
    const planned = await notesFor();
    expect(planned).toContain(noCurrent);
    expect(planned).not.toContain("No upcoming planned outage");
  });

  it("does not deny a planned outage that is under way", async () => {
    await add(
      advisory(1, { kind: "scheduled", state: "scheduled", endsAt: at(-2) }),
      [city("whole")],
    );
    const { data } = await call("current_outages", { pcode: ASIN });
    expect(data.utilities[0].outages).toMatchObject([
      { id: 1, kind: "scheduled", state: "ongoing" },
    ]);
    const notes = data.utilities[0].notes.join(" ");
    expect(notes).not.toContain("No planned outage");
    expect(notes).toContain("No upcoming planned outage");
  });

  it("keeps a sure match when unclear ones fill the list", async () => {
    for (let id = 1; id <= 21; id++) {
      await add(advisory(id), [city("whole")], "feeder");
    }
    await add(
      advisory(50, {
        kind: "scheduled",
        state: "scheduled",
        startsAt: at(-48),
        endsAt: at(-52),
      }),
      [city("whole")],
    );
    const { data } = await call("current_outages", { pcode: BAGUIO });
    expect(data.utilities[0].outages[0]).toMatchObject({
      id: 50,
      atPlace: "yes",
    });
  });

  it("does not say a paused utility has nothing planned", async () => {
    const { data } = await call("current_outages", { utility: "aleco" });
    const notes = data.utilities[0].notes.join(" ");
    expect(notes).toContain("any announced after its updates stopped");
    expect(notes).not.toContain("may still announce");
  });

  it("says when recent checks failed, and when nothing was ever recorded", async () => {
    await raw.recordGap({
      at: at(0.1),
      source: "advisories",
      reason: "ENOENT /secret",
      utilityId: "beneco",
    });
    const failed = await call("current_outages", { utility: "beneco" });
    expect(failed.data.utilities[0].notes).toContain(
      "At least one of Beacon's checks of BENECO in the last 30 minutes failed, so outages may be missing.",
    );
    expect(failed.text).not.toContain("secret");

    raw = new InMemoryOutageStore();
    const empty = await call("current_outages", { utility: "beneco" });
    expect(empty.data.utilities[0].notes.join(" ")).toContain("no record yet");
  });

  it.each([
    ["province", BENGUET, [1, "yes"], [2, "yes"]],
    ["city", BAGUIO, [1, "yes"], [2, "yes"]],
    ["barangay", ASIN, [1, "yes"], [2, "unclear"]],
  ])("finds the utility for a %s pcode", async (_level, pcode, ...rest) => {
    await add(advisory(1), [city("whole")]);
    await add(advisory(2, { startsAt: at(3) }), [city("partial")]);
    const { data } = await call("current_outages", { pcode });
    expect(data.utilities.map((u: { utility: string }) => u.utility)).toContain(
      "beneco",
    );
    expect(
      data.utilities[0].outages.map((o: { id: number; atPlace: string }) => [
        o.id,
        o.atPlace,
      ]),
    ).toEqual(rest);
  });

  it("queries only a few utilities and says what was left out", async () => {
    // Cebu province has the most utilities.
    const { data } = await call("current_outages", { pcode: "0702200000" });
    expect(data.utilities).toHaveLength(3);
    expect(data.notQueried.length).toBeGreaterThan(0);
    expect(data.notes.join(" ")).toContain("Results cut");
    const ids = listActiveUtilities().map((u) => u.id);
    expect(ids).toEqual(expect.arrayContaining(data.notQueried));
  });

  it("cuts long lists and says so", async () => {
    for (let id = 1; id <= 25; id++) await add(advisory(id), [city("whole")]);
    const { data } = await call("current_outages", { utility: "beneco" });
    expect(data.utilities[0]).toMatchObject({ total: 25 });
    expect(data.utilities[0].outages).toHaveLength(20);
    expect(data.utilities[0].notes.join(" ")).toContain("Results cut");
  });

  it("keeps what was open at the pause listed as unconfirmed", async () => {
    await add(
      advisory(1, {
        utilityId: "aleco",
        startsAt: new Date("2027-01-02T10:00:00+08:00"),
      }),
    );
    const { data } = await call("current_outages", { utility: "aleco" });
    expect(data.utilities[0].outages).toMatchObject([
      { id: 1, state: "unconfirmed" },
    ]);
  });

  it("truncates long feeder names", async () => {
    await add(advisory(1, { feederRaw: "F".repeat(1000) }), [city("whole")]);
    const { data } = await call("current_outages", { utility: "beneco" });
    expect(data.utilities[0].outages[0].feeder).toHaveLength(300);
  });

  it("marks a feeder match unclear, wherever the feeder points", async () => {
    await add(advisory(1), [city("whole")], "feeder");
    await add(
      advisory(2, { startsAt: at(3) }),
      [city("whole", "La Trinidad", LA_TRINIDAD)],
      "feeder",
    );
    await add(advisory(3, { startsAt: at(4) }), [
      city("whole", "La Trinidad", LA_TRINIDAD),
    ]);
    const { data } = await call("current_outages", { pcode: BAGUIO });
    expect(
      data.utilities[0].outages.map((o: { id: number; atPlace: string }) => [
        o.id,
        o.atPlace,
      ]),
    ).toEqual([
      [1, "unclear"],
      [2, "unclear"],
    ]);
  });

  it("does not answer for a utility that does not serve the place", async () => {
    const { data } = await call("current_outages", {
      utility: "aleco",
      pcode: ASIN,
    });
    expect(data.utilities).toEqual([]);
    expect(data.notes.join(" ")).toContain("does not know");
  });

  it.each([
    [{}, "INVALID_QUERY"],
    [{ utility: "nope" }, "INVALID_UTILITY"],
    [{ pcode: "12" }, "INVALID_PCODE"],
  ])("refuses %j", async (args, code) => {
    const result = await call("current_outages", args);
    expect(result).toMatchObject({ isError: true });
    expect(result.text).toContain(code);
  });

  it("hides internal errors", async () => {
    raw.listAdvisories = async () => {
      throw new Error("ENOENT /srv/secret");
    };
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    const result = await call("current_outages", { utility: "beneco" });
    expect(result.text).toBe("INTERNAL_ERROR: Internal server error");
    expect(result.isError).toBe(true);
  });
});

describe("outage_history", () => {
  it("separates sure, feeder-only and unmatched outages at a place", async () => {
    await add(advisory(1), [city("whole")]);
    await add(advisory(2, { startsAt: at(3) }), [city("whole")], "feeder");
    await add(
      advisory(3, { startsAt: at(4), area: "Tublay: Parts of Caponga" }),
      [city("whole", "La Trinidad", LA_TRINIDAD)],
      "feeder",
    );
    const { data } = await call("outage_history", { pcode: BAGUIO });
    expect(data).toMatchObject({
      total: 2,
      totalUnclear: 1,
      outages: [
        { id: 1, atPlace: "yes" },
        { id: 2, atPlace: "unclear" },
      ],
      unmatched: [{ id: 3, advisoryArea: "Tublay: Parts of Caponga" }],
    });
    const notes = data.notes.join(" ");
    expect(notes).toContain("totalUnclear: 1 of 2");
    expect(notes).toContain("not ruled out for this place: 1");

    const first = (await call("outage_history", { pcode: BAGUIO, limit: 1 }))
      .data;
    const second = (
      await call("outage_history", {
        pcode: BAGUIO,
        limit: 1,
        cursor: first.nextCursor,
      })
    ).data;
    expect(second.outages).toMatchObject([{ id: 2, atPlace: "unclear" }]);
    expect(first).toHaveProperty("unmatched");
    expect(second).not.toHaveProperty("unmatched");

    const all = (await call("outage_history", {})).data;
    expect(all).not.toHaveProperty("unmatched");
    expect(all).not.toHaveProperty("totalUnclear");
  });

  it("returns one page, the total and a link", async () => {
    await add(advisory(1), [city("whole")]);
    await add(advisory(2, { startsAt: at(30) }), [city("whole")]);
    const { data } = await call("outage_history", { limit: 1 });
    expect(data).toMatchObject({ total: 2, utility: "beneco" });
    expect(data.outages).toHaveLength(1);
    expect(data.notes.join(" ")).toContain("nextCursor");
    expect(data.beaconUrl).toBe(
      "https://beacon.jmrecondo.com/outages?u=beneco&from=2026-12-30&to=2027-01-05",
    );
    const next = await call("outage_history", {
      limit: 1,
      cursor: data.nextCursor,
    });
    expect(next.data.outages[0].id).toBe(2);
  });

  it("does not read an empty page as no outage", async () => {
    const { data } = await call("outage_history", { pcode: IRISAN });
    expect(data.total).toBe(0);
    expect(data.notes.join(" ")).toContain("does not know");
  });

  it("says it lists only outages that started in the range", async () => {
    await add(advisory(1, { startsAt: at(24 * 30) }), [city("whole")]);
    const { data } = await call("outage_history", {});
    expect(data.total).toBe(0);
    expect(data.notes.join(" ")).toContain("check current_outages");
  });

  it("lists city-level outages a barangay search cannot match", async () => {
    await add(advisory(1), [city("partial")]);
    const barangay = await call("outage_history", { pcode: ASIN });
    expect(barangay.data.total).toBe(0);
    expect(barangay.data.unmatched).toMatchObject([{ id: 1 }]);
    const whole = await call("outage_history", { pcode: BAGUIO });
    expect(whole.data).toMatchObject({ total: 1, totalUnclear: 0 });
    expect(whole.data).not.toHaveProperty("unmatched");
  });

  it("refuses history for any utility but BENECO", async () => {
    const result = await call("outage_history", { utility: "aleco" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("HISTORY_NOT_AVAILABLE");
  });

  it.each([
    [{ from: "2027-13-01" }, "INVALID_DATE"],
    [{ from: "2026-01-01", to: "2027-01-01" }, "RANGE_TOO_LARGE"],
    [{ cursor: "x" }, "INVALID_CURSOR"],
    [{ limit: 51 }, "limit"],
  ])("refuses %j", async (args, code) => {
    const result = await call("outage_history", args);
    expect(result.isError).toBe(true);
    expect(result.text).toContain(code);
  });
});

describe("uptime", () => {
  it("gives one barangay's figures without bars", async () => {
    await add(advisory(1), [city("whole")]);
    const { data } = await call("uptime", { pcode: ASIN, window: "7d" });
    expect(data).toMatchObject({
      utility: "beneco",
      window: "7d",
      barangay: { pcode: ASIN },
    });
    expect(data).toHaveProperty("uptimePct");
    expect(data).not.toHaveProperty("bars");
    expect(data.beaconUrl).toBe(
      `https://beacon.jmrecondo.com/uptime?u=beneco&b=${ASIN}&w=7d`,
    );
  });

  it("rounds to one decimal, never up to 100", async () => {
    await add(
      advisory(1, { state: "restored", startsAt: at(20), endsAt: at(3) }),
      [city("whole")],
    );
    const long = (await call("uptime", { pcode: ASIN, window: "90d" })).data;
    expect(long.uptimePct).toBeLessThan(99.9);
    expect(long.uptimePct).toBe(Number(long.uptimePct.toFixed(1)));

    await add(
      advisory(1, { state: "restored", startsAt: at(3.02), endsAt: at(3) }),
      [city("whole")],
    );
    const brief = (await call("uptime", { pcode: ASIN, window: "90d" })).data;
    expect(brief.downtimeMs).toBeGreaterThan(0);
    expect(brief.uptimePct).toBe(99.9);

    const { feeders } = (await call("uptime", { window: "90d" })).data;
    const feeder = feeders.find((f: { outages: number }) => f.outages > 0);
    expect(feeder.uptimePct).toBe(99.9);
  });

  /** A feeder that serves Asin, so its outages can reach it. */
  const asinFeeder = async () => {
    const barangays = await services().uptime.listBarangays("beneco");
    return barangays.find((b) => b.pcode === ASIN)?.feeders[0] as string;
  };

  it("does not report no outage when one may have reached", async () => {
    await add(advisory(1, { feeder: await asinFeeder() }), [city("partial")]);
    const { data } = await call("uptime", { pcode: ASIN });
    expect(data).toMatchObject({ outages: 0, possibleOutages: 1 });
    const notes = data.notes.join(" ");
    expect(notes).not.toContain("No outage is recorded");
    expect(notes).toContain("1 recorded outages may or may not");
    expect(notes).toContain('atPlace "unclear"');
    expect(data.notices).toMatchObject([{ id: 1, atPlace: "unclear" }]);
  });

  it("marks unconfirmed notices and the reach of planned ones", async () => {
    const feeder = await asinFeeder();
    await add(advisory(1, { feeder, state: "unconfirmed", endsAt: at(1) }), [
      city("whole"),
    ]);
    await add(
      advisory(2, {
        feeder,
        kind: "scheduled",
        state: "scheduled",
        startsAt: at(-48),
        endsAt: at(-50),
      }),
      [city("whole")],
    );
    const { data } = await call("uptime", { pcode: ASIN });
    expect(data.notices).toMatchObject([
      { id: 1, atPlace: "yes", unconfirmed: true },
    ]);
    expect(data.planned).toMatchObject([{ id: 2, atPlace: "yes" }]);
    expect(data.notes.join(" ")).toContain('marked "unconfirmed"');
  });

  it("says when notices and planned outages are cut", async () => {
    const feeder = await asinFeeder();
    for (let id = 1; id <= 21; id++) {
      await add(advisory(id, { feeder }), [city("whole")]);
      await add(
        advisory(100 + id, {
          feeder,
          kind: "scheduled",
          state: "scheduled",
          startsAt: at(-48),
          endsAt: at(-50),
        }),
        [city("whole")],
      );
    }
    const { data } = await call("uptime", { pcode: ASIN });
    expect(data).toMatchObject({ totalNotices: 21, totalPlanned: 21 });
    const notes = data.notes.join(" ");
    expect(notes).toContain("Results cut: 20 of 21 notices");
    expect(notes).toContain("Results cut: 20 of 21 planned outages");
  });

  it("summarizes a utility by feeder", async () => {
    const { data } = await call("uptime", {});
    expect(data.feeders.length).toBeGreaterThan(0);
    expect(data.feeders[0]).not.toHaveProperty("bars");
    expect(data.notes.join(" ")).toContain("does not know");
  });

  it("says a paused utility is unknown", async () => {
    const { data } = await call("uptime", { utility: "aleco" });
    expect(data.feeders).toEqual([]);
    expect(data.notes.join(" ")).toContain("does not know");
    expect(data.notes.join(" ")).toContain("stopped updating");
  });

  it.each([
    [{ pcode: BAGUIO }, "INVALID_PCODE"],
    [{ pcode: ASIN, utility: "aleco" }, "NOT_FOUND"],
    [{ window: "1y" }, "window"],
  ])("refuses %j", async (args, code) => {
    const result = await call("uptime", args);
    expect(result.isError).toBe(true);
    expect(result.text).toContain(code);
  });
});

describe("HTTP", () => {
  const send = (method: string, headers?: Record<string, string>) =>
    createMcp({ limiter: undefined }).fetch(
      new Request(URL_, { method, headers }),
    );

  it.each([
    "GET",
    "HEAD",
    "DELETE",
    "PUT",
  ])("answers %s with 405", async (method) => {
    const response = await send(method);
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("POST, OPTIONS");
  });

  it("answers a browser preflight", async () => {
    const response = await send("OPTIONS", {
      Origin: "https://example.com",
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "content-type,mcp-protocol-version",
    });
    expect(response.status).toBe(204);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(response.headers.get("Access-Control-Allow-Methods")).toContain(
      "POST",
    );
    expect(response.headers.get("Access-Control-Allow-Headers")).toBe("*");
  });

  it("lets a browser origin call", async () => {
    const response = await post(listRequest, {
      headers: { Origin: "https://example.com" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  it("refuses batches and oversized bodies", async () => {
    expect((await post([listRequest, listRequest])).status).toBe(400);
    expect((await post("x".repeat(20_000))).status).toBe(413);
  });

  it("refuses a declared oversized body without reading it", async () => {
    const request = new Request(URL_, {
      method: "POST",
      headers: { "Content-Length": "1000000" },
      body: "{}",
    });
    const response = await createMcp({ limiter: undefined }).fetch(request);
    expect(response.status).toBe(413);
    expect(request.bodyUsed).toBe(false);
  });

  it("limits by IP with Retry-After", async () => {
    const limit = vi.fn(async () => ({ success: false }));
    const response = await post(listRequest, {
      limiter: { limit },
      headers: { "CF-Connecting-IP": "203.0.113.9" },
    });
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("60");
    expect(limit).toHaveBeenCalledWith({ key: "203.0.113.9" });
  });

  it("lets requests through without a limiter", async () => {
    const mcp = createMcp({ services: services() });
    const response = await mcp.fetch(
      new Request(URL_, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "CF-Connecting-IP": "203.0.113.9",
        },
        body: JSON.stringify(listRequest),
      }),
    );
    expect(response.status).toBe(200);
  });

  it("is mounted at /mcp for every method", async () => {
    const handlers = Route.options.server?.handlers as Record<
      string,
      (ctx: { request: Request }) => Promise<Response>
    >;
    const response = await handlers.GET({ request: new Request(URL_) });
    expect(response.status).toBe(405);
    expect(Object.keys(handlers)).toHaveLength(7);
  });
});
