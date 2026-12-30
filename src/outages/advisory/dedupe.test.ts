import { describe, expect, it } from "vitest";
import { advisoryKey } from "../store/rules.ts";
import { advisoryContentKey, dedupeAdvisories } from "./dedupe.ts";
import type { Advisory } from "./types.ts";

const at = (iso: string) => new Date(iso);

function advisory(overrides: Partial<Advisory> = {}): Advisory {
  return {
    id: 1,
    kind: "scheduled",
    state: "scheduled",
    feederRaw: "Feeder 3",
    feeder: "FEEDER_03",
    area: "Jordan: Espinosa, Santa Teresa",
    reason: "Tree trimming",
    consumers: 120,
    startsAt: at("2026-12-01T01:00:00Z"),
    endsAt: at("2026-12-01T09:00:00Z"),
    timesConsistent: true,
    ...overrides,
  };
}

describe("advisoryContentKey", () => {
  it("normalizes area, reason, and feeder case, punctuation, and whitespace", () => {
    const clean = advisory();
    const messy = advisory({
      id: 2,
      consumers: 999,
      timesConsistent: false,
      restoredAheadAt: at("2026-12-01T05:00:00Z"),
      twinIds: [7],
      area: "  JORDAN -- espinosa, santa   teresa ",
      reason: "tree_trimming",
      feeder: null,
      feederRaw: "feeder 03",
    });
    expect(advisoryContentKey(messy)).toBe(advisoryContentKey(clean));
  });

  it("matches the documented area and reason examples", () => {
    expect(advisoryContentKey(advisory({ reason: "Tree trimming" }))).toBe(
      advisoryContentKey(advisory({ reason: "tree_trimming" })),
    );
    const first = advisory({ area: "Jordan: Espinosa, Santa Teresa" });
    const second = advisory({ area: "jordan espinosa santa teresa" });
    expect(advisoryContentKey(first)).toBe(advisoryContentKey(second));
  });

  it("uses advisory.feeder when present, else feederRaw", () => {
    const byFeeder = advisory({ feeder: "FEEDER_03", feederRaw: "ignored" });
    const byRaw = advisory({ feeder: null, feederRaw: "feeder_03" });
    expect(advisoryContentKey(byFeeder)).toBe(advisoryContentKey(byRaw));
  });

  it("treats a missing utility as BENECO and includes the utility", () => {
    expect(advisoryContentKey(advisory())).toBe(
      advisoryContentKey(advisory({ utilityId: "beneco" })),
    );
    expect(advisoryContentKey(advisory({ utilityId: "aleco" }))).not.toBe(
      advisoryContentKey(advisory()),
    );
  });

  it("treats null, undefined, and empty reasons as empty", () => {
    const empty = advisory({ reason: "" });
    expect(
      advisoryContentKey(advisory({ reason: undefined as unknown as string })),
    ).toBe(advisoryContentKey(empty));
    expect(
      advisoryContentKey(advisory({ reason: null as unknown as string })),
    ).toBe(advisoryContentKey(empty));
  });

  it("includes state so rows with different states do not collide", () => {
    const base = advisory();
    for (const state of [
      "ongoing",
      "restored",
      "cancelled",
      "withdrawn",
    ] as const) {
      const other = advisory({ id: 2, state });
      expect(advisoryContentKey(other)).not.toBe(advisoryContentKey(base));
      expect(dedupeAdvisories([base, other])).toHaveLength(2);
    }
  });

  it("still matches legacy and current scheduled rows", () => {
    const legacy = advisory({
      id: 12,
      consumers: 999,
      timesConsistent: false,
      area: "JORDAN ESPINOSA, SANTA TERESA",
      reason: "TREE_TRIMMING",
      feeder: null,
      feederRaw: "feeder 03",
    });
    const current = advisory({
      id: 3,
      area: "Jordan: Espinosa, Santa Teresa",
      reason: "Tree trimming",
      feeder: "FEEDER_03",
    });
    expect(legacy.state).toBe("scheduled");
    expect(current.state).toBe("scheduled");
    expect(advisoryContentKey(legacy)).toBe(advisoryContentKey(current));
    expect(dedupeAdvisories([legacy, current])).toEqual([current]);
  });
});

describe("dedupeAdvisories", () => {
  it("returns no advisories for an empty input", () => {
    expect(dedupeAdvisories([])).toEqual([]);
  });

  it("only merges advisories whose content key matches", () => {
    const base = advisory();
    const variants = [
      advisory({ utilityId: "aleco" }),
      advisory({ kind: "unscheduled" }),
      advisory({ state: "ongoing" }),
      advisory({ state: "restored" }),
      advisory({ state: "cancelled" }),
      advisory({ state: "withdrawn" }),
      advisory({ startsAt: at("2026-12-01T02:00:00Z") }),
      advisory({ startsAt: null }),
      advisory({ endsAt: at("2026-12-01T10:00:00Z") }),
      advisory({ endsAt: null }),
      advisory({ feeder: "FEEDER_04", feederRaw: "Feeder 4" }),
      advisory({ area: "Baguio City" }),
      advisory({ reason: "Line maintenance" }),
    ];
    for (const variant of variants) {
      expect(advisoryContentKey(variant)).not.toBe(advisoryContentKey(base));
      expect(dedupeAdvisories([base, variant])).toHaveLength(2);
    }
  });

  it("collapses same-content rows to one winner", () => {
    const rows = [
      advisory({ id: 9 }),
      advisory({ id: 4, consumers: 80 }),
      advisory({ id: 7 }),
    ];
    expect(dedupeAdvisories(rows)).toEqual([rows[1]]);
  });

  it("prefers a key in preferredKeys over lower ids", () => {
    const low = advisory({ id: 1, state: "scheduled" });
    const preferred = advisory({ id: 5, state: "scheduled" });
    const preferredSet = new Set([advisoryKey(preferred)]);
    expect(dedupeAdvisories([low, preferred], preferredSet)).toEqual([
      preferred,
    ]);
    expect(dedupeAdvisories([preferred, low], preferredSet)).toEqual([
      preferred,
    ]);

    const lowWithdrawn = advisory({ id: 2, state: "withdrawn" });
    const preferredWithdrawn = advisory({ id: 8, state: "withdrawn" });
    expect(
      dedupeAdvisories(
        [lowWithdrawn, preferredWithdrawn],
        new Set([advisoryKey(preferredWithdrawn)]),
      ),
    ).toEqual([preferredWithdrawn]);
  });

  it("keeps the lowest id among equal candidates", () => {
    const high = advisory({ id: 7 });
    const low = advisory({ id: 3 });
    expect(dedupeAdvisories([high, low])).toEqual([low]);
    expect(dedupeAdvisories([low, high])).toEqual([low]);
  });

  it("breaks ties by lowest id", () => {
    const rows = [7, 3, 5].map((id) => advisory({ id }));
    expect(dedupeAdvisories(rows).map((a) => a.id)).toEqual([3]);
  });

  it("breaks exact ties deterministically regardless of input order", () => {
    const fewer = advisory({ id: 1, state: "ongoing", consumers: 120 });
    const more = advisory({ id: 1, state: "ongoing", consumers: 999 });
    expect(dedupeAdvisories([fewer, more])).toEqual([fewer]);
    expect(dedupeAdvisories([more, fewer])).toEqual([fewer]);
  });

  it("keeps distinct rows and returns winners in input order", () => {
    const duplicateHigh = advisory({ id: 3 });
    const other = advisory({ id: 10, area: "Baguio City" });
    const duplicateLow = advisory({ id: 1 });
    const deduped = dedupeAdvisories([duplicateHigh, other, duplicateLow]);
    expect(deduped).toEqual([other, duplicateLow]);
    expect(deduped[1]).toBe(duplicateLow);
  });
});
