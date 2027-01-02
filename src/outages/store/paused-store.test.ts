import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Advisory } from "../advisory/types.ts";
import { OutageFeedService } from "../feed-service.ts";
import { OverlayService } from "../overlay.ts";
import { downtimeInterval } from "../uptime.ts";
import { InMemoryOutageStore } from "./memory-store.ts";
import { withPausedSources } from "./paused-store.ts";

vi.mock("../geo-bundle.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../geo-bundle.ts")>()),
  loadUtilityGeoSlice: async () => null,
}));

const PAUSED = new Date("2026-12-28T04:00:00Z");
const NOW = new Date("2026-12-30T04:00:00Z");
const H = 3_600_000;
const fromPause = (hours: number) => new Date(PAUSED.getTime() + hours * H);
const clock = { now: () => NOW };
const wide = { from: fromPause(-240), to: NOW };

const advisory = (overrides: Partial<Advisory>): Advisory => ({
  id: 1,
  kind: "unscheduled",
  utilityId: "aleco",
  state: "ongoing",
  feederRaw: "",
  feeder: null,
  area: "Tabaco City",
  reason: "",
  consumers: null,
  startsAt: fromPause(-3),
  endsAt: null,
  timesConsistent: true,
  ...overrides,
});

let saved: InMemoryOutageStore;
let store: ReturnType<typeof withPausedSources>;
const list = (range = wide) => store.listAdvisories(range, "aleco");

beforeEach(() => {
  saved = new InMemoryOutageStore();
  store = withPausedSources(saved, {
    clock,
    pausedSince: (id) => (id === "aleco" ? PAUSED : null),
  });
});

describe("withPausedSources", () => {
  it("stops an open outage gaining downtime after the pause", async () => {
    await saved.upsertAdvisories([advisory({})]);
    const [settled] = await list();
    expect(settled.state).toBe("unconfirmed");
    expect(downtimeInterval(settled, NOW)).toEqual({
      start: fromPause(-3).getTime(),
      end: PAUSED.getTime(),
    });
  });

  it("leaves an open outage out of ranges after the pause", async () => {
    await saved.upsertAdvisories([advisory({})]);
    expect(await list({ from: fromPause(24), to: NOW })).toEqual([]);
  });

  it("keeps outages that were already over", async () => {
    const restored = advisory({ state: "restored", endsAt: fromPause(-1) });
    await saved.upsertAdvisories([restored]);
    expect(await list()).toEqual([restored]);
  });

  it("does not confirm a planned outage that ran past the pause", async () => {
    const planned = { kind: "scheduled", state: "scheduled" } as const;
    await saved.upsertAdvisories([
      advisory({
        ...planned,
        id: 1,
        startsAt: fromPause(-9),
        endsAt: fromPause(-5),
      }),
      advisory({
        ...planned,
        id: 2,
        startsAt: fromPause(5),
        endsAt: fromPause(9),
      }),
      advisory({
        ...planned,
        id: 3,
        startsAt: fromPause(47),
        endsAt: fromPause(49),
      }),
    ]);
    const states = new Map((await list()).map((a) => [a.id, a.state]));
    expect(states).toEqual(
      new Map([
        [1, "scheduled"],
        [2, "unconfirmed"],
        [3, "unconfirmed"],
      ]),
    );
  });

  it("leaves utilities that are still polled alone", async () => {
    const live = advisory({ utilityId: "beneco" });
    await saved.upsertAdvisories([live]);
    expect(await store.listAdvisories(wide, "beneco")).toEqual([live]);
  });

  it("shows no ongoing or restored outage in the feed or on the map", async () => {
    await saved.upsertAdvisories([advisory({ startsAt: fromPause(-3) })]);
    const [outage] = (
      await new OutageFeedService({ store, clock }).getFeed(
        "this_week",
        "aleco",
      )
    ).unscheduled;
    expect(outage.status.state).toBe("unconfirmed");
    expect(outage.endsAt).toBeNull();
    const [placed] = await new OverlayService({ store, clock }).getOverlay(
      "this_week",
      "aleco",
    );
    expect(placed).toMatchObject({
      ongoing: false,
      resolvedRecently: false,
      unconfirmed: true,
    });
  });
});
