import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AreaResolution } from "../resolver/area-types.ts";
import { resolutionKey } from "../resolver/resolution-key.ts";
import type { ResolveSingleResult } from "../resolver/resolver.ts";
import type { FeederBarangayPair } from "./adms/types.ts";
import type { Advisory } from "./advisory/types.ts";
import { ResolverInspector } from "./resolver-inspector.ts";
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

const now = new Date("2026-12-15T04:00:00Z");
const clock = { now: () => now };

const pairs: FeederBarangayPair[] = [
  {
    feeder: "FEEDER_03",
    barangayId: 14,
    barangay: "Asin",
    municipality: "BAGUIO CITY",
  },
];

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
    startsAt: new Date("2026-12-15T01:00:00Z"),
    endsAt: null,
    timesConsistent: true,
    ...overrides,
  };
}

const UNREAD_TEXT = "Baguio City: Asin, Zzyzx Heights";

describe("ResolverInspector", () => {
  let store: InMemoryOutageStore;

  beforeEach(async () => {
    store = new InMemoryOutageStore();
    await store.savePairs({ pairs, refreshedAt: now });
  });

  it("shows how each stored notice is placed", async () => {
    await store.upsertAdvisories([
      advisory({ id: 1 }),
      advisory({ id: 2, area: UNREAD_TEXT }),
      advisory({ id: 3, feeder: "FEEDER_99", feederRaw: "Feeder 99" }),
    ]);
    const inspector = new ResolverInspector({ store, clock });

    const { notices } = await inspector.inspect("today");
    const byId = new Map(notices.map((n) => [n.advisory.id, n]));

    expect(byId.get(1)).toMatchObject({
      placedBy: "rules",
      task: null,
      heldForReview: [],
    });
    expect(byId.get(2)).toMatchObject({
      placedBy: "feeder",
      saved: null,
      rules: { complete: false, unread: ["Zzyzx Heights"] },
      task: { unread: ["Zzyzx Heights"] },
    });
    expect(byId.get(3)).toMatchObject({
      placedBy: "nothing",
      feederMapped: false,
      rules: null,
    });
  });

  it("merges a saved AI answer into the rules' reading", async () => {
    await store.upsertAdvisories([advisory({ id: 2, area: UNREAD_TEXT })]);
    const ai: AreaResolution = {
      municipalities: [
        {
          id: 1,
          name: "Baguio City",
          confidence: "medium",
          scope: { kind: "partial" },
        },
      ],
      unresolved: [],
    };
    await store.saveResolution({
      key: resolutionKey(UNREAD_TEXT, "FEEDER_03"),
      resolution: ai,
      provider: "openrouter",
      model: "test/model",
      attempts: 1,
      tokens: 100,
      cost: 0.001,
      durationMs: 500,
      resolvedAt: now,
    });
    const inspector = new ResolverInspector({ store, clock });

    const [notice] = (await inspector.inspect("today")).notices;

    expect(notice.placedBy).toBe("ai");
    expect(notice.saved).toMatchObject({ model: "test/model", cost: 0.001 });
    expect(notice.merged?.municipalities.length).toBeGreaterThan(0);
    expect(notice.heldForReview).toEqual([]);
  });

  it("normalizes legacy PH14 pcodes in saved AI answers", async () => {
    await store.upsertAdvisories([advisory({ id: 5, area: UNREAD_TEXT })]);
    const ai: AreaResolution = {
      municipalities: [
        {
          id: 1,
          name: "Baguio City",
          pcode: "PH1401102",
          confidence: "high",
          scope: {
            kind: "included",
            barangays: [
              {
                id: 14,
                name: "Asin",
                pcode: "PH1401102002",
                confidence: "high",
                scope: { kind: "whole" },
              },
            ],
          },
        },
      ],
      unresolved: [],
    };
    await store.saveResolution({
      key: resolutionKey(UNREAD_TEXT, "FEEDER_03"),
      resolution: ai,
      provider: "openrouter",
      model: "test/model",
      attempts: 1,
      tokens: 100,
      cost: 0.001,
      durationMs: 500,
      resolvedAt: now,
    });
    const inspector = new ResolverInspector({ store, clock });

    const [notice] = (await inspector.inspect("today")).notices;

    expect(notice.placedBy).toBe("ai");
    expect(notice.merged?.municipalities[0]).toMatchObject({
      pcode: "1430300000",
      scope: {
        kind: "included",
        barangays: [{ pcode: "1430300002" }],
      },
    });
  });

  it("gates low-confidence saved AI answers and reports held names", async () => {
    await store.upsertAdvisories([advisory({ id: 4, area: "Zzyzx Heights" })]);
    await store.saveResolution({
      key: resolutionKey("Zzyzx Heights", "FEEDER_03"),
      resolution: {
        municipalities: [
          {
            id: 1,
            name: "Maybe Town",
            confidence: "low",
            scope: {
              kind: "included",
              barangays: [
                {
                  id: 9,
                  name: "Uncertain",
                  mention: "Zzyzx Heights",
                  confidence: "low",
                  scope: { kind: "whole" },
                },
              ],
            },
          },
        ],
        unresolved: [],
      },
      provider: "openrouter",
      model: "test/model",
      attempts: 1,
      tokens: 100,
      cost: 0.001,
      durationMs: 500,
      resolvedAt: now,
    });
    const inspector = new ResolverInspector({ store, clock });

    const [notice] = (await inspector.inspect("today")).notices;

    expect(notice.heldForReview).toEqual(["Zzyzx Heights"]);
    expect(notice.merged?.municipalities).toEqual([]);
    expect(notice.merged?.unresolved).toEqual(["Zzyzx Heights"]);
    expect(notice.placedBy).toBe("feeder");
  });

  it("runs the rules only, unless asked to call the AI", async () => {
    let calls = 0;
    const inspector = new ResolverInspector({
      store,
      clock,
      resolve: async () => {
        calls += 1;
        throw new Error("should not be called");
      },
    });

    const report = await inspector.try({
      text: UNREAD_TEXT,
      feeder: "Feeder 3",
    });

    expect(calls).toBe(0);
    expect(report.advisory.feeder).toBe("FEEDER_03");
    expect(report.task?.unread).toEqual(["Zzyzx Heights"]);
    expect(report.ai).toBeNull();
  });

  it("passes the model through to the AI and does not save the answer", async () => {
    let usedModel: string | undefined;
    const answer: ResolveSingleResult = {
      resolution: {
        municipalities: [],
        unresolved: ["Atlantis"],
      },
      answered: { municipalities: [], unresolved: ["Atlantis"] },
      failures: [],
      metrics: { attempts: 1, tokens: 10, reasoningTokens: 0, cost: 0 },
      durationMs: 5,
    };
    const inspector = new ResolverInspector({
      store,
      clock,
      resolve: async (_task, _gazetteer, options) => {
        usedModel = options?.model;
        return answer;
      },
    });

    const { ai } = await inspector.try({
      text: UNREAD_TEXT,
      feeder: "FEEDER_03",
      ask: true,
      model: "z-ai/glm-5.3-flash",
    });

    expect(usedModel).toBe("z-ai/glm-5.3-flash");
    expect(ai).toMatchObject({
      ok: true,
      model: "z-ai/glm-5.3-flash",
      checked: { unresolved: ["Atlantis"] },
    });
    expect(
      await store.loadResolutions([resolutionKey(UNREAD_TEXT, "FEEDER_03")]),
    ).toEqual(new Map());
  });

  it("gates a low-confidence AI answer in try with ask", async () => {
    const answer: ResolveSingleResult = {
      resolution: {
        municipalities: [
          {
            id: 1,
            name: "Maybe Town",
            confidence: "low",
            scope: {
              kind: "included",
              barangays: [
                {
                  id: 9,
                  name: "Uncertain",
                  mention: "Zzyzx Heights",
                  confidence: "low",
                  scope: { kind: "whole" },
                },
              ],
            },
          },
        ],
        unresolved: [],
      },
      answered: { municipalities: [], unresolved: [] },
      failures: [],
      metrics: { attempts: 1, tokens: 10, reasoningTokens: 0, cost: 0 },
      durationMs: 5,
    };
    const inspector = new ResolverInspector({
      store,
      clock,
      resolve: async () => answer,
    });

    const { ai } = await inspector.try({
      text: "Zzyzx Heights",
      feeder: "FEEDER_03",
      ask: true,
    });

    expect(ai).toMatchObject({
      ok: true,
      heldForReview: ["Zzyzx Heights"],
    });
    if (!ai || !ai.ok) throw new Error("expected ok AI answer");
    expect(ai.merged.municipalities).toEqual([]);
    expect(ai.merged.unresolved).toContain("Zzyzx Heights");
  });

  it("reports an AI failure instead of throwing", async () => {
    const inspector = new ResolverInspector({
      store,
      clock,
      resolve: async () => {
        throw new Error("rate limited");
      },
    });

    const { ai } = await inspector.try({ text: UNREAD_TEXT, ask: true });

    expect(ai).toMatchObject({ ok: false, error: "rate limited" });
  });
});
