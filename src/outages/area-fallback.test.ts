import { beforeEach, describe, expect, it } from "vitest";
import type { AreaTask } from "../resolver/area-types.ts";
import { resolutionKey } from "../resolver/resolution-key.ts";
import type { ResolveSingleResult } from "../resolver/resolver.ts";
import type { FeederBarangayPair } from "./adms/types.ts";
import type { Advisory } from "./advisory/types.ts";
import { AreaFallback, fallbackTask } from "./area-fallback.ts";
import { InMemoryOutageStore } from "./store/memory-store.ts";
import type { PairSet, SavedResolution } from "./store/types.ts";

let now = new Date("2026-12-15T01:00:00Z");
const clock = { now: () => now };
const quiet = { info() {}, error() {} };

const pairs: FeederBarangayPair[] = [
  {
    feeder: "FEEDER_03",
    barangayId: 14,
    barangay: "Asin",
    municipality: "BAGUIO CITY",
  },
];
const pairSet: PairSet = { pairs, refreshedAt: now };

function advisory(overrides: Partial<Advisory>): Advisory {
  return {
    id: 1,
    kind: "unscheduled",
    state: "ongoing",
    feederRaw: "Feeder 3",
    feeder: "FEEDER_03",
    area: "Baguio City: Asin, Zzyzx Heights",
    reason: "Repair",
    consumers: null,
    startsAt: new Date("2026-12-15T00:00:00Z"),
    endsAt: null,
    timesConsistent: true,
    ...overrides,
  };
}

const answer: ResolveSingleResult = {
  resolution: { municipalities: [], unresolved: ["Zzyzx Heights"] },
  metrics: { attempts: 1, tokens: 900, reasoningTokens: 0, cost: 0.0001 },
  durationMs: 1200,
};

describe("fallbackTask", () => {
  it("skips notices the rules read completely", () => {
    expect(
      fallbackTask(advisory({ area: "Baguio City: Asin" }), pairSet),
    ).toBeNull();
  });

  it("asks only about the names the rules could not read", () => {
    expect(fallbackTask(advisory({}), pairSet)).toMatchObject({
      key: resolutionKey("Baguio City: Asin, Zzyzx Heights", "FEEDER_03"),
      unread: ["Zzyzx Heights"],
    });
  });

  it("asks about the whole text when the feeder is unknown", () => {
    const task = fallbackTask(advisory({ feeder: "FEEDER_99" }), pairSet);
    expect(task?.text).toBe("Baguio City: Asin, Zzyzx Heights");
    expect(task?.unread).toBeUndefined();
  });
});

describe("AreaFallback.run", () => {
  let store: InMemoryOutageStore;
  let asked: AreaTask[];
  let fail: boolean;
  const create = (maxPerRun?: number) =>
    new AreaFallback({
      store,
      clock,
      logger: quiet,
      provider: "openrouter",
      model: "openai/gpt-6-luna",
      maxPerRun,
      resolve: async (task) => {
        asked.push(task);
        if (fail) throw new Error("model down");
        return answer;
      },
    });

  beforeEach(() => {
    now = new Date("2026-12-15T01:00:00Z");
    store = new InMemoryOutageStore();
    asked = [];
    fail = false;
  });

  it("saves the answer and does not ask about the same text again", async () => {
    const fallback = create();
    const twins = [advisory({ id: 1 }), advisory({ id: 2 })];
    expect(await fallback.run(twins, pairSet)).toEqual({
      unread: 1,
      saved: 0,
      resolved: 1,
      failed: 0,
    });
    const key = resolutionKey(twins[0].area, "FEEDER_03");
    const saved = (await store.loadResolutions([key])).get(key);
    expect(saved).toMatchObject({
      model: "openai/gpt-6-luna",
      tokens: 900,
      durationMs: 1200,
      resolution: { unresolved: ["Zzyzx Heights"] },
    });

    expect(await fallback.run(twins, pairSet)).toMatchObject({
      saved: 1,
      resolved: 0,
    });
    expect(asked).toHaveLength(1);
  });

  it("asks about the newest notices first, up to the limit", async () => {
    await create(1).run(
      [
        advisory({ id: 1, area: "Baguio City: Asin, Old Place" }),
        advisory({
          id: 2,
          area: "Baguio City: Asin, New Place",
          startsAt: new Date("2026-12-15T00:30:00Z"),
        }),
      ],
      pairSet,
    );
    expect(asked.map((task) => task.outageId)).toEqual([2]);
  });

  it("waits an hour before retrying a notice that failed", async () => {
    const fallback = create();
    fail = true;
    expect(await fallback.run([advisory({})], pairSet)).toMatchObject({
      failed: 1,
    });
    await fallback.run([advisory({})], pairSet);
    expect(asked).toHaveLength(1);

    fail = false;
    now = new Date(now.getTime() + 3_600_000);
    expect(await fallback.run([advisory({})], pairSet)).toMatchObject({
      resolved: 1,
    });
  });

  describe("after the gazetteer changes", () => {
    const key = resolutionKey("Baguio City: Asin, Zzyzx Heights", "FEEDER_03");
    // BENECO adds Zzyzx Heights to its mapping.
    const grown: PairSet = {
      pairs: [
        ...pairs,
        {
          feeder: "FEEDER_03",
          barangayId: 9001,
          barangay: "Zzyzx Heights",
          municipality: "BAGUIO CITY",
        },
      ],
      refreshedAt: now,
    };

    it("drops names the matcher now reads without asking the AI", async () => {
      const fallback = create();
      await fallback.run([advisory({})], pairSet);
      const first = (await store.loadResolutions([key])).get(key);
      expect(first?.gazetteerVersion).toMatch(/^[0-9a-f]{12}$/);
      expect(first?.resolution.unresolved).toEqual(["Zzyzx Heights"]);

      await create().run([advisory({})], grown);
      const next = (await store.loadResolutions([key])).get(key);
      expect(next?.resolution.unresolved).toEqual([]);
      expect(next?.gazetteerVersion).not.toBe(first?.gazetteerVersion);
      expect(asked).toHaveLength(1);
    });

    it("re-matches rows saved before versions existed, keeping unread names", async () => {
      await store.saveResolution({
        key,
        resolution: {
          municipalities: [],
          unresolved: ["Zzyzx Heights", "Nowhere Hill"],
        },
        provider: "openrouter",
        model: "m",
        attempts: 1,
        tokens: 1,
        cost: 0,
        durationMs: 1,
        resolvedAt: now,
      });
      const text = "Baguio City: Asin, Zzyzx Heights, Nowhere Hill";
      const old = (await store.loadResolutions([key])).get(key);
      await store.saveResolution({
        ...(old as SavedResolution),
        key: resolutionKey(text, "FEEDER_03"),
      });
      await create().run([advisory({ area: text })], grown);
      const saved = (
        await store.loadResolutions([resolutionKey(text, "FEEDER_03")])
      ).get(resolutionKey(text, "FEEDER_03"));
      expect(saved?.resolution.unresolved).toEqual(["Nowhere Hill"]);
      expect(saved?.gazetteerVersion).toBeDefined();
    });

    it("leaves rows alone when the version has not changed", async () => {
      const fallback = create();
      await fallback.run([advisory({})], pairSet);
      const before = (await store.loadResolutions([key])).get(key);
      now = new Date(now.getTime() + 60_000);
      await fallback.run([advisory({})], pairSet);
      expect((await store.loadResolutions([key])).get(key)).toEqual(before);
    });
  });
});
