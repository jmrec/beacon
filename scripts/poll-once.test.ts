import { afterEach, describe, expect, it, vi } from "vitest";
import type { UtilityConfig } from "../src/outages/utilities.ts";
import mappingFixture from "../src/outages/adms/fixtures/barangay-mapping.json" with { type: "json" };
import { AreaFallback } from "../src/outages/area-fallback.ts";
import { CauseClassifier } from "../src/outages/cause-classifier.ts";
import { OutagePoller } from "../src/outages/poller.ts";
import { placementKey } from "../src/outages/store/codec.ts";
import { InMemoryOutageStore } from "../src/outages/store/memory-store.ts";
import {
  describe as describeError,
  isUtilityDue,
  runPollOnce,
} from "./poll-once.ts";

vi.mock("../src/resolver/env.ts", () => ({
  llmEnv: {
    LLM_API_KEY: "test-key",
    LLM_MAX_PER_POLL: 5,
    LLM_MAX_CAUSES_PER_POLL: 5,
    LLM_PROVIDER: "openrouter",
  },
}));

const NOW = new Date("2026-11-28T00:00:00Z");
const everything = {
  from: new Date("2026-01-01T00:00:00Z"),
  to: new Date("2026-12-31T00:00:00Z"),
};

const beneco: UtilityConfig = {
  id: "beneco",
  name: "Benguet Electric Cooperative",
  shortName: "BENECO",
  sourceType: "beneco-adms",
  municipalities: ["1401101000"],
  capabilities: { feeders: true, unscheduled: true },
  schedule: "*/5 * * * *",
  active: true,
  provenance: { source: "test", verifiedAt: "2026-01-01" },
};

const alecoEvery15: UtilityConfig = {
  id: "aleco",
  name: "Albay Electric Cooperative",
  shortName: "ALECO",
  sourceType: "brownoutba",
  providerSlug: "aleco",
  municipalities: ["0500501000"],
  capabilities: { feeders: false, unscheduled: true },
  schedule: "*/15 * * * *",
  active: true,
  provenance: { source: "test", verifiedAt: "2026-01-01" },
};

const aleco: UtilityConfig = {
  id: "aleco",
  name: "Albay Electric Cooperative",
  shortName: "ALECO",
  sourceType: "brownoutba",
  providerSlug: "aleco",
  municipalities: ["0500501000"],
  capabilities: { feeders: false, unscheduled: true },
  schedule: "*/5 * * * *",
  active: true,
  provenance: { source: "test", verifiedAt: "2026-01-01" },
};

const unscheduled = [
  {
    id: 70001,
    feeder: "Feeder 3",
    area: "Baguio City: Asin",
    cause: "Repair",
    timeoff: "2026-11-27 20:00:00",
    timerestored: "",
    duration: "",
    status: "Ongoing",
    latest_update: null,
  },
];

function stubFetch(): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof Request
          ? input.url
          : input.toString();
    if (url.includes("wballoutages")) return Response.json(unscheduled);
    if (url.includes("wbscheduledoutages")) return Response.json([]);
    if (url.includes("barangay.php")) return Response.json(mappingFixture);
    return new Response("not found", { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("runPollOnce", () => {
  it("performs zero fetches and returns the frozen summary", async () => {
    const fetchMock = stubFetch();
    const store = new InMemoryOutageStore();
    const summary = await runPollOnce({
      store,
      utilities: [beneco],
      frozen: true,
      now: NOW,
    });
    expect(summary).toEqual({ frozen: true, utilitiesPolled: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await store.listAdvisories(everything)).toEqual([]);
  });

  it("polls utilities, awaits the AI steps, saves placements, and survives one failing utility", async () => {
    const store = new InMemoryOutageStore();
    const events: string[] = [];
    vi.spyOn(AreaFallback.prototype, "run").mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      events.push("area");
      return { unread: 0, saved: 0, resolved: 0, failed: 0 };
    });
    vi.spyOn(CauseClassifier.prototype, "run").mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      events.push("cause");
      return { pending: 0, sorted: 0, failed: 0 };
    });
    const save = store.savePlacements.bind(store);
    const saved: number[] = [];
    vi.spyOn(store, "savePlacements").mockImplementation(async (placements) => {
      events.push("save");
      saved.push(placements.length);
      await save(placements);
    });
    stubFetch();

    const summary = await runPollOnce({
      store,
      utilities: [beneco, aleco],
      now: NOW,
    });

    expect(summary).toMatchObject({
      frozen: false,
      utilitiesPolled: 2,
    });
    expect(saved).toEqual([1]);
    expect(events.indexOf("save")).toBeGreaterThan(events.indexOf("area"));
    expect(events.indexOf("save")).toBeGreaterThan(events.indexOf("cause"));
    expect(summary.placements).toBe(1);

    const stored = await store.listAdvisories(everything, "beneco");
    expect(stored).toHaveLength(1);
    const placements = await store.loadPlacements([
      { utilityId: "beneco", kind: "unscheduled", id: 70001 },
    ]);
    expect(placements.has(placementKey("beneco", "unscheduled", 70001))).toBe(
      true,
    );

    const gaps = await store.listGaps(everything, "aleco");
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toMatchObject({
      source: "advisories",
      utilityId: "aleco",
    });
  });

  it("writes no placements on a steady-state repeat poll", async () => {
    vi.spyOn(AreaFallback.prototype, "run").mockResolvedValue({
      unread: 0,
      saved: 0,
      resolved: 0,
      failed: 0,
    });
    vi.spyOn(CauseClassifier.prototype, "run").mockResolvedValue({
      pending: 0,
      sorted: 0,
      failed: 0,
    });
    const store = new InMemoryOutageStore();
    const save = vi.spyOn(store, "savePlacements");
    stubFetch();

    const first = await runPollOnce({
      store,
      utilities: [beneco],
      now: NOW,
    });
    expect(first.placements).toBe(1);
    expect(save).toHaveBeenCalledTimes(1);

    const second = await runPollOnce({
      store,
      utilities: [beneco],
      now: NOW,
    });
    expect(second).toMatchObject({ utilitiesPolled: 1, placements: 0 });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("rewrites a saved placement missing rulesVersion even when gazetteerVersion matches", async () => {
    vi.spyOn(AreaFallback.prototype, "run").mockResolvedValue({
      unread: 0,
      saved: 0,
      resolved: 0,
      failed: 0,
    });
    vi.spyOn(CauseClassifier.prototype, "run").mockResolvedValue({
      pending: 0,
      sorted: 0,
      failed: 0,
    });
    const store = new InMemoryOutageStore();
    stubFetch();

    await runPollOnce({ store, utilities: [beneco], now: NOW });
    const key = {
      utilityId: "beneco",
      kind: "unscheduled" as const,
      id: 70001,
    };
    const [existing] = (await store.loadPlacements([key])).values();
    expect(existing?.rulesVersion).toBeTruthy();
    const { rulesVersion: _, ...withoutRulesVersion } = existing;
    await store.savePlacements([withoutRulesVersion]);

    const summary = await runPollOnce({
      store,
      utilities: [beneco],
      now: NOW,
    });
    expect(summary.placements).toBe(1);
    const [repaired] = (await store.loadPlacements([key])).values();
    expect(repaired?.rulesVersion).toBe(existing.rulesVersion);
  });
});

describe("isUtilityDue", () => {
  it("is due for a 5-minute schedule inside the 5-minute window", () => {
    expect(
      isUtilityDue("*/5 * * * *", new Date("2026-11-28T01:01:30Z")),
    ).toBe(true);
    expect(
      isUtilityDue("*/5 * * * *", new Date("2026-11-28T01:05:00Z")),
    ).toBe(true);
    expect(
      isUtilityDue("*/5 * * * *", new Date("2026-11-28T01:04:59Z")),
    ).toBe(true);
  });

  it("gates a 15-minute schedule at boundaries and jitter", () => {
    expect(
      isUtilityDue("*/15 * * * *", new Date("2026-11-28T01:01:30Z")),
    ).toBe(true);
    expect(
      isUtilityDue("*/15 * * * *", new Date("2026-11-28T01:05:00Z")),
    ).toBe(false);
    expect(
      isUtilityDue("*/15 * * * *", new Date("2026-11-28T01:14:59Z")),
    ).toBe(false);
    expect(
      isUtilityDue("*/15 * * * *", new Date("2026-11-28T01:15:00Z")),
    ).toBe(true);
  });

  it("polls with a warning when the cron expression is invalid", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(isUtilityDue("bad", new Date("2026-11-28T01:05:00Z"))).toBe(true);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('invalid schedule "bad"'),
    );
  });
});

describe("runPollOnce schedule gating", () => {
  it("skips a 15-minute utility at :05:00 but still polls a 5-minute one", async () => {
    vi.spyOn(AreaFallback.prototype, "run").mockResolvedValue({
      unread: 0,
      saved: 0,
      resolved: 0,
      failed: 0,
    });
    vi.spyOn(CauseClassifier.prototype, "run").mockResolvedValue({
      pending: 0,
      sorted: 0,
      failed: 0,
    });
    const store = new InMemoryOutageStore();
    const fetchMock = stubFetch();

    const summary = await runPollOnce({
      store,
      utilities: [beneco, alecoEvery15],
      now: new Date("2026-11-28T01:05:00Z"),
    });

    expect(summary).toMatchObject({
      frozen: false,
      utilitiesPolled: 1,
      utilitiesSkipped: 1,
    });
    const urls = fetchMock.mock.calls.map(([input]) =>
      input instanceof Request ? input.url : String(input),
    );
    expect(urls.some((url) => url.includes("wballoutages"))).toBe(true);
    expect(urls.some((url) => url.includes("brownoutba"))).toBe(false);
  });

  it("polls both utilities when respectSchedule is false", async () => {
    vi.spyOn(AreaFallback.prototype, "run").mockResolvedValue({
      unread: 0,
      saved: 0,
      resolved: 0,
      failed: 0,
    });
    vi.spyOn(CauseClassifier.prototype, "run").mockResolvedValue({
      pending: 0,
      sorted: 0,
      failed: 0,
    });
    const store = new InMemoryOutageStore();
    const fetchMock = stubFetch();

    const summary = await runPollOnce({
      store,
      utilities: [beneco, alecoEvery15],
      now: new Date("2026-11-28T01:05:00Z"),
      respectSchedule: false,
    });

    expect(summary).toMatchObject({
      frozen: false,
      utilitiesPolled: 2,
      utilitiesSkipped: 0,
    });
    const urls = fetchMock.mock.calls.map(([input]) =>
      input instanceof Request ? input.url : String(input),
    );
    expect(urls.some((url) => url.includes("brownoutba"))).toBe(true);
  });
});

describe("runPollOnce concurrency and failures", () => {
  it("bounds utility polling to the configured concurrency", async () => {
    const utilities = Array.from({ length: 8 }, (_, index): UtilityConfig => ({
      ...aleco,
      id: `aleco-${index}`,
      name: `ALECO ${index}`,
      providerSlug: `aleco-${index}`,
    }));
    let active = 0;
    let maxActive = 0;
    vi.spyOn(OutagePoller.prototype, "runOnce").mockImplementation(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return {
        ran: true,
        advisories: 0,
        open: 0,
        gaps: 0,
        withdrawn: 0,
        mapping: "cached",
        fetched: [],
        changed: [],
      };
    });
    const store = new InMemoryOutageStore();
    const summary = await runPollOnce({
      store,
      utilities,
      now: NOW,
      concurrency: 2,
    });
    expect(summary.utilitiesPolled).toBe(8);
    expect(maxActive).toBe(2);
  });

  it("survives a recordGap failure without aborting the run", async () => {
    const cause = Object.assign(new Error("socket hang up"), {
      code: "ECONNRESET",
    });
    vi.spyOn(OutagePoller.prototype, "runOnce").mockRejectedValue(
      new TypeError("fetch failed", { cause }),
    );
    const store = new InMemoryOutageStore();
    vi.spyOn(store, "recordGap").mockRejectedValue(
      new Error("D1 HTTP fetch failed"),
    );
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const summary = await runPollOnce({
      store,
      utilities: [beneco, aleco],
      now: NOW,
    });
    expect(summary).toMatchObject({
      frozen: false,
      utilitiesPolled: 2,
      gaps: 2,
    });
    expect(errorLog).toHaveBeenCalledWith(
      expect.stringContaining("recordGap failed"),
    );
    expect(errorLog).toHaveBeenCalledWith(
      expect.stringContaining(
        "poll failed: fetch failed (ECONNRESET socket hang up)",
      ),
    );
  });

  it("formats an error with its cause code and message", () => {
    const cause = Object.assign(new Error("socket hang up"), {
      code: "ECONNRESET",
    });
    const fetchError = new TypeError("fetch failed", { cause });
    expect(describeError(fetchError)).toBe(
      "fetch failed (ECONNRESET socket hang up)",
    );
    expect(describeError(new Error("plain failure"))).toBe("plain failure");
    expect(describeError(new Error("null cause", { cause: null }))).toBe(
      "null cause",
    );
    const wrapped = new Error(`D1 HTTP fetch failed: ${describeError(fetchError)}`, {
      cause: fetchError,
    });
    expect(describeError(wrapped)).toBe(wrapped.message);
  });
});
