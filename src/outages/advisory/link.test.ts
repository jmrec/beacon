import { describe, expect, it } from "vitest";
import { isTwin, linkTwins } from "./link.ts";
import type { Advisory } from "./types.ts";

const at = (iso: string) => new Date(iso);
const NOW = at("2026-11-28T05:00:00Z");

const plan: Advisory = {
  id: 55385,
  kind: "scheduled",
  state: "scheduled",
  feederRaw: "Circuit 3",
  feeder: "CIRCUIT_03",
  area: "Kapangan: Parts of Poblacion Central",
  reason: "Line maintenance",
  consumers: 186,
  startsAt: at("2026-11-28T01:00:00Z"),
  endsAt: at("2026-11-28T09:00:00Z"),
  timesConsistent: true,
};

const report: Advisory = {
  ...plan,
  id: 69295,
  kind: "unscheduled",
  state: "ongoing",
  consumers: null,
  startsAt: at("2026-11-28T02:05:31Z"),
  endsAt: null,
};

describe("linkTwins", () => {
  it("hides the unscheduled twin and records it on the scheduled advisory", () => {
    const linked = linkTwins([plan, report], NOW);
    expect(linked).toHaveLength(1);
    expect(linked[0]).toMatchObject({ id: 55385, twinIds: [69295] });
  });

  it("matches despite spacing, case, and punctuation in the area text", () => {
    const messy = {
      ...report,
      area: "  kapangan:  parts of poblacion central. ",
    };
    expect(isTwin(plan, messy, NOW)).toBe(true);
  });

  it("keeps unrelated outages on the same feeder", () => {
    const other = { ...report, id: 2, area: "Tublay: Daclan" };
    expect(linkTwins([plan, other], NOW)).toHaveLength(2);
  });

  it("does not link a different feeder with the same text", () => {
    const other = { ...report, feeder: "CIRCUIT_02" };
    expect(isTwin(plan, other, NOW)).toBe(false);
  });

  it("does not link a report that started long before the window", () => {
    const early = { ...report, startsAt: at("2026-11-27T20:00:00Z") };
    expect(isTwin(plan, early, NOW)).toBe(false);
  });

  it("splits them when the outage runs on past the scheduled window", () => {
    const later = at("2026-11-28T12:00:00Z");
    expect(isTwin(plan, report, later)).toBe(false);
    const restoredLate = {
      ...report,
      state: "restored" as const,
      endsAt: at("2026-11-28T14:00:00Z"),
    };
    expect(isTwin(plan, restoredLate, later)).toBe(false);
    const restoredOnTime = {
      ...report,
      state: "restored" as const,
      endsAt: at("2026-11-28T09:20:00Z"),
    };
    expect(isTwin(plan, restoredOnTime, later)).toBe(true);
  });

  it("ignores cancelled plans and withdrawn reports", () => {
    expect(isTwin({ ...plan, state: "cancelled" }, report, NOW)).toBe(false);
    expect(isTwin(plan, { ...report, state: "withdrawn" }, NOW)).toBe(false);
  });

  it("never links two scheduled or two unscheduled advisories", () => {
    expect(isTwin(plan, { ...plan, id: 3 }, NOW)).toBe(false);
    expect(isTwin(report, { ...report, id: 3 }, NOW)).toBe(false);
  });

  it("does not link a plan without a complete window", () => {
    expect(isTwin({ ...plan, endsAt: null }, report, NOW)).toBe(false);
  });

  it("does not link identical outages from different utilities", () => {
    const otherPlan = { ...plan, utilityId: "aleco" };
    const otherReport = { ...report, utilityId: "aleco" };
    expect(isTwin(otherPlan, report, NOW)).toBe(false);
    expect(isTwin(plan, otherReport, NOW)).toBe(false);
    expect(linkTwins([otherPlan, report], NOW)).toHaveLength(2);
    expect(linkTwins([plan, otherReport], NOW)).toHaveLength(2);
    const linked = linkTwins(
      [
        { ...plan, utilityId: "beneco" },
        { ...report, utilityId: "beneco" },
        { ...plan, utilityId: "aleco", area: "Other Area" },
        { ...report, utilityId: "aleco", area: "Other Area" },
      ],
      NOW,
    );
    expect(linked).toHaveLength(2);
    expect(linked.map((a) => a.kind).sort()).toEqual([
      "scheduled",
      "scheduled",
    ]);
    expect(linked.every((a) => (a.twinIds ?? []).length === 1)).toBe(true);
  });
});
