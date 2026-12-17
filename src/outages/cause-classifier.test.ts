import { describe, expect, it } from "vitest";
import type { Advisory } from "./advisory/types.ts";
import { CauseClassifier } from "./cause-classifier.ts";
import { InMemoryOutageStore } from "./store/memory-store.ts";

let now = new Date("2026-12-15T01:00:00Z");
const quiet = { error() {} };

const advisory = (
  id: number,
  reason: string,
  kind: Advisory["kind"] = "unscheduled",
): Advisory => ({
  id,
  kind,
  state: "restored",
  feederRaw: "Feeder 3",
  feeder: "FEEDER_03",
  area: "Baguio City",
  reason,
  consumers: null,
  startsAt: new Date(now.getTime() - id * 3_600_000),
  endsAt: new Date(now.getTime() - id * 3_600_000 + 1_800_000),
  timesConsistent: true,
});

async function setup(advisories: Advisory[]) {
  const store = new InMemoryOutageStore();
  await store.upsertAdvisories(advisories);
  return store;
}

const make = (
  store: InMemoryOutageStore,
  classify: (texts: readonly string[]) => Promise<string[]>,
  extra: { maxPerRun?: number; batchSize?: number } = {},
) =>
  new CauseClassifier({
    store,
    classify,
    model: "fake",
    clock: { now: () => now },
    logger: quiet,
    maxPerRun: 10,
    ...extra,
  });

describe("CauseClassifier", () => {
  it("sorts each distinct wording once, ignoring case, and skips scheduled and blank ones", async () => {
    const store = await setup([
      advisory(1, "Vegetation related"),
      advisory(2, "VEGETATION RELATED."),
      advisory(3, "Electrocuted bird"),
      advisory(4, "  "),
      advisory(5, "Line extension", "scheduled"),
    ]);
    const asked: string[][] = [];
    const result = await make(store, async (texts) => {
      asked.push([...texts]);
      return texts.map((t) =>
        t.startsWith("Veg") ? "vegetation" : "animal_contact",
      );
    }).run();
    expect(asked).toEqual([["Vegetation related", "Electrocuted bird"]]);
    expect(result).toEqual({ pending: 2, sorted: 2, failed: 0 });
    const saved = await store.loadCauses();
    expect(saved.get("vegetation related")).toMatchObject({
      category: "vegetation",
      model: "fake",
      classifiedAt: now,
    });
    expect(saved.get("electrocuted bird")?.category).toBe("animal_contact");
  });

  it("does not ask again about wordings that are already saved", async () => {
    const store = await setup([advisory(1, "Bumped pole")]);
    await store.saveCauses([
      {
        key: "bumped pole",
        category: "other",
        model: "person",
        classifiedAt: now,
      },
    ]);
    let calls = 0;
    const result = await make(store, async () => {
      calls++;
      return [];
    }).run();
    expect(calls).toBe(0);
    expect(result.pending).toBe(0);
    expect((await store.loadCauses()).get("bumped pole")?.model).toBe("person");
  });

  it("does not save a category outside the list or a missing answer, and retries later", async () => {
    const store = await setup([
      advisory(1, "One"),
      advisory(2, "Two"),
      advisory(3, "Three"),
    ]);
    const result = await make(store, async () => [
      "made_up",
      "",
      "vegetation",
    ]).run();
    expect(result).toEqual({ pending: 3, sorted: 1, failed: 2 });
    expect([...(await store.loadCauses()).keys()]).toEqual(["three"]);

    const again = await make(store, async (texts) =>
      texts.map(() => "other"),
    ).run();
    expect(again).toEqual({ pending: 2, sorted: 2, failed: 0 });
  });

  it("leaves a batch unsaved when the call throws and still runs the next batch", async () => {
    const store = await setup([
      advisory(1, "One"),
      advisory(2, "Two"),
      advisory(3, "Three"),
    ]);
    let call = 0;
    const result = await make(
      store,
      async (texts) => {
        if (call++ === 0) throw new Error("boom");
        return texts.map(() => "other");
      },
      { batchSize: 2 },
    ).run();
    // Newest first: One and Two are in the first batch.
    expect(result).toEqual({ pending: 3, sorted: 1, failed: 2 });
    expect([...(await store.loadCauses()).keys()]).toEqual(["three"]);
  });

  it("sends at most maxPerRun wordings, newest first", async () => {
    const store = await setup([
      advisory(1, "New"),
      advisory(2, "Middle"),
      advisory(3, "Old"),
    ]);
    const asked: string[] = [];
    await make(
      store,
      async (texts) => {
        asked.push(...texts);
        return texts.map(() => "other");
      },
      { maxPerRun: 2 },
    ).run();
    expect(asked).toEqual(["New", "Middle"]);
  });

  it("backs off failed wordings for an hour so older ones get their turn", async () => {
    const start = now;
    const store = await setup([
      advisory(1, "New one"),
      advisory(2, "New two"),
      advisory(3, "Older"),
    ]);
    const asked: string[][] = [];
    let answer = "";
    const classifier = make(
      store,
      async (texts) => {
        asked.push([...texts]);
        return texts.map(() => answer);
      },
      { maxPerRun: 2 },
    );
    try {
      await classifier.run();
      await classifier.run();
      expect(asked).toEqual([["New one", "New two"], ["Older"]]);

      asked.length = 0;
      now = new Date(start.getTime() + 61 * 60_000);
      answer = "other";
      await classifier.run();
      expect(asked).toEqual([["New one", "New two"]]);
    } finally {
      now = start;
    }
  });
});
