import { describe, expect, it } from "vitest";
import type { Advisory } from "./advisory/types.ts";
import { OutageFeedService, toOutage } from "./feed-service.ts";
import { InMemoryOutageStore } from "./store/memory-store.ts";

const NOW = new Date("2026-11-28T01:00:00Z");
const clock = { now: () => NOW };

const advisory = (overrides: Partial<Advisory>): Advisory => ({
  id: 1,
  kind: "unscheduled",
  state: "ongoing",
  feederRaw: "Feeder 3",
  feeder: "FEEDER_03",
  area: "Baguio City: Asin Road",
  reason: "Repair",
  consumers: null,
  startsAt: new Date("2026-11-28T00:00:00Z"),
  endsAt: null,
  timesConsistent: true,
  ...overrides,
});

describe("feed service", () => {
  it("exposes the raw feeder label rather than the mapped feeder id", () => {
    const outage = toOutage(advisory({}), NOW);
    expect(outage?.feeder).toBe("Feeder 3");
    expect(outage?.feeder).not.toBe("FEEDER_03");
  });

  it("orders outages by newest start and then highest id", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([
      advisory({ id: 1 }),
      advisory({ id: 2 }),
      advisory({
        id: 3,
        startsAt: new Date("2026-11-27T20:00:00Z"),
      }),
    ]);
    const feed = await new OutageFeedService({ store, clock }).getFeed({
      range: "all",
    });
    expect(feed.unscheduled.map((outage) => outage.id)).toEqual([2, 1, 3]);
  });
});
