import { describe, expect, it } from "vitest";
import type { Advisory } from "../src/outages/advisory/types.ts";
import { InMemoryOutageStore } from "../src/outages/store/memory-store.ts";
import {
  BENECO_CUTOVER_REASON,
  cutoverBenecoSource,
  planBenecoCutover,
} from "./cutover-beneco-source.ts";

const boundary = new Date("2027-01-01T12:00:00.000Z");
const ALL_TIME = {
  from: new Date(0),
  to: new Date(8640000000000000),
};
const hours = (n: number) => new Date(boundary.getTime() + n * 3_600_000);

function advisory(
  id: number,
  overrides: Partial<Advisory> = {},
): Advisory {
  return {
    id,
    kind: "unscheduled",
    utilityId: "beneco",
    state: "ongoing",
    feederRaw: "",
    feeder: null,
    area: "Baguio City: Irisan",
    reason: "maintenance",
    consumers: null,
    startsAt: hours(-2),
    endsAt: null,
    timesConsistent: true,
    ...overrides,
  };
}

describe("BENECO source cutover", () => {
  it("closes live records while preserving past downtime", () => {
    const changes = planBenecoCutover(
      [
        advisory(1),
        advisory(2, {
          kind: "scheduled",
          state: "scheduled",
          startsAt: hours(-1),
          endsAt: hours(2),
        }),
        advisory(3, {
          kind: "scheduled",
          state: "scheduled",
          startsAt: hours(2),
          endsAt: hours(4),
        }),
        advisory(4, {
          state: "restored",
          startsAt: hours(-5),
          endsAt: hours(-4),
        }),
      ],
      boundary,
    );

    expect(changes.map((item) => [item.id, item.state])).toEqual([
      [1, "restored"],
      [2, "scheduled"],
      [3, "cancelled"],
    ]);
    expect(changes[0].endsAt).toEqual(boundary);
    expect(changes[1].endsAt).toEqual(boundary);
  });

  it("does not move an ongoing notice whose known end was earlier", () => {
    const earlier = hours(-1);
    const [change] = planBenecoCutover(
      [advisory(1, { endsAt: earlier })],
      boundary,
    );
    expect(change.endsAt).toEqual(earlier);
  });

  it("dry-runs without changing records or adding a gap", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([advisory(1)]);

    const summary = await cutoverBenecoSource(store, {
      at: boundary,
      apply: false,
    });

    expect(summary.changes).toHaveLength(1);
    expect(summary.changes[0].state).toBe("restored");
    expect(summary.gapRecorded).toBe(false);
    expect((await store.listAdvisories(ALL_TIME, "beneco"))[0].state).toBe(
      "ongoing",
    );
    expect(await store.listGaps(ALL_TIME, "beneco")).toEqual([]);
  });

  it("skips already-ended schedules and keeps a schedule starting exactly at the boundary", () => {
    const changes = planBenecoCutover(
      [
        advisory(1, {
          kind: "scheduled",
          state: "scheduled",
          startsAt: hours(-4),
          endsAt: hours(-1),
        }),
        advisory(2, {
          kind: "scheduled",
          state: "scheduled",
          startsAt: boundary,
          endsAt: hours(2),
        }),
      ],
      boundary,
    );
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      id: 2,
      state: "scheduled",
      endsAt: boundary,
    });
  });

  it("summarizes changed states with their resulting state", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([
      advisory(1),
      advisory(2, {
        kind: "scheduled",
        state: "scheduled",
        startsAt: hours(-1),
        endsAt: hours(2),
      }),
    ]);
    const summary = await cutoverBenecoSource(store, {
      at: boundary,
      apply: false,
    });
    expect(summary.changes.map((change) => [change.id, change.state])).toEqual(
      [
        [1, "restored"],
        [2, "scheduled"],
      ],
    );
  });

  it("closes old records once and adds one cutover gap", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([
      advisory(1),
      advisory(2, {
        kind: "scheduled",
        state: "scheduled",
        startsAt: hours(2),
        endsAt: hours(4),
      }),
      advisory(3, {
        utilityId: "aleco",
      }),
    ]);

    const first = await cutoverBenecoSource(store, {
      at: boundary,
      apply: true,
    });
    expect(first.alreadyCutOver).toBe(false);
    expect(first.changes).toHaveLength(2);
    expect(first.gapRecorded).toBe(true);

    const beneco = await store.listAdvisories(ALL_TIME, "beneco");
    expect(beneco.find((item) => item.id === 1)).toMatchObject({
      state: "restored",
      endsAt: boundary,
    });
    expect(beneco.find((item) => item.id === 2)?.state).toBe("cancelled");
    expect(
      (await store.listAdvisories(ALL_TIME, "aleco")).find(
        (item) => item.id === 3,
      )?.state,
    ).toBe("ongoing");
    expect(await store.listOpenAdvisories("beneco")).toEqual([]);

    const gaps = await store.listGaps(ALL_TIME, "beneco");
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toMatchObject({
      at: boundary,
      source: "advisories",
      reason: BENECO_CUTOVER_REASON,
      utilityId: "beneco",
    });

    const second = await cutoverBenecoSource(store, {
      at: hours(1),
      apply: true,
    });
    expect(second.alreadyCutOver).toBe(true);
    expect(second.changes).toEqual([]);
    expect(second.gapRecorded).toBe(false);
    expect(await store.listGaps(ALL_TIME, "beneco")).toHaveLength(1);
  });
});
