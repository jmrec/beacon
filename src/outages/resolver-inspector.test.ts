import { beforeEach, describe, expect, it } from "vitest";
import type { AreaResolution } from "../resolver/area-types.ts";
import { resolutionKey } from "../resolver/resolution-key.ts";
import type { ResolveSingleResult } from "../resolver/resolver.ts";
import type { FeederBarangayPair } from "./adms/types.ts";
import type { Advisory } from "./advisory/types.ts";
import { ResolverInspector } from "./resolver-inspector.ts";
import { InMemoryOutageStore } from "./store/memory-store.ts";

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
    store = new InMemoryOutageStore({ clock });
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

    expect(byId.get(1)).toMatchObject({ placedBy: "rules", task: null });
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

  it("checks the AI answer and passes the model through without saving", async () => {
    let usedModel: string | undefined;
    const answer: ResolveSingleResult = {
      resolution: {
        municipalities: [
          {
            id: 999,
            name: "Atlantis",
            confidence: "high",
            scope: { kind: "whole" },
          },
        ],
        unresolved: [],
      },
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
