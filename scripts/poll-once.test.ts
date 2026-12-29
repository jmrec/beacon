import { afterEach, describe, expect, it, vi } from "vitest";
import type { UtilityConfig } from "../src/outages/utilities.ts";
import mappingFixture from "../src/outages/adms/fixtures/barangay-mapping.json" with { type: "json" };
import { AreaFallback } from "../src/outages/area-fallback.ts";
import { CauseClassifier } from "../src/outages/cause-classifier.ts";
import { placementKey } from "../src/outages/store/codec.ts";
import { InMemoryOutageStore } from "../src/outages/store/memory-store.ts";
import { runPollOnce } from "./poll-once.ts";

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
});
