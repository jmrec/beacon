import { describe, expect, it } from "vitest";
import { advisoryPhase, isDowntimeAt } from "./downtime.ts";
import type { Advisory } from "./types.ts";

const at = (iso: string) => new Date(iso);

const scheduled: Advisory = {
  id: 1,
  kind: "scheduled",
  state: "scheduled",
  feederRaw: "Feeder 3",
  feeder: "FEEDER_03",
  area: "",
  reason: "",
  consumers: 10,
  startsAt: at("2026-11-23T01:00:00Z"),
  endsAt: at("2026-11-23T09:00:00Z"),
  timesConsistent: true,
};

const unscheduled: Advisory = {
  ...scheduled,
  id: 2,
  kind: "unscheduled",
  state: "ongoing",
  consumers: null,
  endsAt: null,
};

describe("scheduled advisories", () => {
  it("are planned, not downtime, before the window", () => {
    const now = at("2026-11-22T12:00:00Z");
    expect(isDowntimeAt(scheduled, now)).toBe(false);
    expect(advisoryPhase(scheduled, now)).toBe("planned");
  });

  it("are downtime inside the window, edges included", () => {
    for (const iso of [
      "2026-11-23T01:00:00Z",
      "2026-11-23T05:00:00Z",
      "2026-11-23T09:00:00Z",
    ]) {
      expect(isDowntimeAt(scheduled, at(iso))).toBe(true);
      expect(advisoryPhase(scheduled, at(iso))).toBe("downtime");
    }
  });

  it("are completed, not downtime, after the window", () => {
    const now = at("2026-11-23T09:00:01Z");
    expect(isDowntimeAt(scheduled, now)).toBe(false);
    expect(advisoryPhase(scheduled, now)).toBe("completed");
  });

  it("are never downtime when cancelled", () => {
    const cancelled = { ...scheduled, state: "cancelled" as const };
    const now = at("2026-11-23T05:00:00Z");
    expect(isDowntimeAt(cancelled, now)).toBe(false);
    expect(advisoryPhase(cancelled, now)).toBe("cancelled");
  });

  it("are never downtime without a full window", () => {
    const open = { ...scheduled, endsAt: null };
    expect(isDowntimeAt(open, at("2026-11-23T05:00:00Z"))).toBe(false);
    const unknown = { ...scheduled, startsAt: null, endsAt: null };
    expect(advisoryPhase(unknown, at("2026-11-23T05:00:00Z"))).toBe("planned");
  });
});

describe("withdrawn advisories", () => {
  it("are never downtime, even while their window or start has passed", () => {
    const now = at("2026-11-23T05:00:00Z");
    for (const base of [scheduled, unscheduled]) {
      const withdrawn = { ...base, state: "withdrawn" as const };
      expect(isDowntimeAt(withdrawn, now)).toBe(false);
      expect(advisoryPhase(withdrawn, now)).toBe("withdrawn");
    }
  });
});

describe("unscheduled advisories", () => {
  it("are downtime from the start until restored", () => {
    expect(isDowntimeAt(unscheduled, at("2026-11-23T00:59:59Z"))).toBe(false);
    expect(isDowntimeAt(unscheduled, at("2030-01-01T00:00:00Z"))).toBe(true);
    const restored = {
      ...unscheduled,
      state: "restored" as const,
      endsAt: at("2026-11-23T03:00:00Z"),
    };
    expect(isDowntimeAt(restored, at("2026-11-23T02:00:00Z"))).toBe(true);
    expect(isDowntimeAt(restored, at("2026-11-23T03:00:01Z"))).toBe(false);
    expect(advisoryPhase(restored, at("2026-11-23T04:00:00Z"))).toBe(
      "restored",
    );
  });

  it("are not counted when their times contradict each other", () => {
    const bad = {
      ...unscheduled,
      state: "restored" as const,
      endsAt: at("2026-11-22T00:00:00Z"),
      timesConsistent: false,
    };
    expect(isDowntimeAt(bad, at("2026-11-23T02:00:00Z"))).toBe(false);
  });
});
