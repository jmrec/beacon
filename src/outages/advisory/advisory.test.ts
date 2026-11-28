import { describe, expect, it } from "vitest";
import { AdvisoryClient, fromScheduled } from "./advisory-client.ts";
import scheduledFixture from "./fixtures/scheduled.json";
import unscheduledFixture from "./fixtures/unscheduled.json";
import { parseClockTime, parseDateTime, parseScheduleWindow } from "./time.ts";

const NOW = new Date("2026-11-28T01:00:00Z");

function client(
  unscheduled: unknown = unscheduledFixture,
  scheduled: unknown = scheduledFixture,
  seen: string[] = [],
) {
  return new AdvisoryClient({
    unscheduledUrl: "http://test.invalid/un",
    scheduledUrl: "http://test.invalid/sc",
    clock: { now: () => NOW },
    fetch: async (input) => {
      const url = input instanceof Request ? input.url : String(input);
      seen.push(url);
      return Response.json(url.includes("/un") ? unscheduled : scheduled);
    },
  });
}

describe("time parsing", () => {
  it("reads advisory timestamps as Philippine time", () => {
    expect(parseDateTime("2026-11-28 02:54:43")?.toISOString()).toBe(
      "2026-11-27T18:54:43.000Z",
    );
    expect(parseDateTime("")).toBeNull();
  });

  it("reads 12-hour clock strings", () => {
    expect(parseClockTime("9:00AM")).toBe("09:00:00");
    expect(parseClockTime("12:30AM")).toBe("00:30:00");
    expect(parseClockTime("12:00PM")).toBe("12:00:00");
    expect(parseClockTime("5:00PM")).toBe("17:00:00");
    expect(parseClockTime("soon")).toBeNull();
  });

  it("builds a schedule window and rolls past midnight", () => {
    const day = parseScheduleWindow("Nov 23, 2026", "9:00AM", "5:00PM");
    expect(day.startsAt?.toISOString()).toBe("2026-11-23T01:00:00.000Z");
    expect(day.endsAt?.toISOString()).toBe("2026-11-23T09:00:00.000Z");
    const night = parseScheduleWindow("Nov 23, 2026", "10:00PM", "2:00AM");
    expect(night.endsAt?.toISOString()).toBe("2026-11-23T18:00:00.000Z");
    expect(parseScheduleWindow("someday", "9:00AM", "5:00PM")).toEqual({
      startsAt: null,
      endsAt: null,
    });
  });
});

describe("AdvisoryClient", () => {
  it("normalizes the live feeds", async () => {
    const advisories = await client().fetchAdvisories("this_week");
    const unscheduled = advisories.filter((a) => a.kind === "unscheduled");
    const scheduled = advisories.filter((a) => a.kind === "scheduled");
    expect(unscheduled).toHaveLength(61);
    expect(scheduled).toHaveLength(20);
    expect(unscheduled.every((a) => a.state === "restored")).toBe(true);
    expect(unscheduled.every((a) => a.startsAt && a.endsAt)).toBe(true);
    expect(
      unscheduled.filter((a) => !a.timesConsistent).map((a) => a.id),
    ).toEqual([69256, 69255, 69232]);
    expect(scheduled.every((a) => a.timesConsistent)).toBe(true);
    expect(advisories.every((a) => !a.area.includes("<br"))).toBe(true);
    expect([
      ...new Set(
        advisories.filter((a) => a.feeder === null).map((a) => a.feederRaw),
      ),
    ]).toEqual(["Kayapa Line"]);
    const first = scheduled[0];
    expect(first.consumers).toBe(172);
    expect(first.feeder).toBe("FEEDER_03");
  });

  it("sends period and a cache-busting timestamp", async () => {
    const seen: string[] = [];
    await client(undefined, undefined, seen).fetchAdvisories("last_week");
    expect(seen).toHaveLength(2);
    for (const url of seen) {
      expect(url).toContain("period=last_week");
      expect(url).toContain(`_t=${NOW.getTime()}`);
    }
  });

  it("treats the error object on empty days as no advisories", async () => {
    const advisories = await client(
      { error: "No outages found" },
      [],
    ).fetchAdvisories("today");
    expect(advisories).toEqual([]);
  });

  it("keeps ongoing advisories open and flags unmapped feeders", async () => {
    const row = {
      ...(unscheduledFixture[0] as object),
      id: 1,
      feeder: "Kayapa Line ",
      status: "Ongoing",
      timerestored: null,
    };
    const [advisory] = await client([row], []).fetchAdvisories("today");
    expect(advisory).toMatchObject({
      state: "ongoing",
      endsAt: null,
      feeder: null,
      feederRaw: "Kayapa Line",
    });
  });
});

describe("fromScheduled", () => {
  it("marks cancelled advisories", () => {
    const row = { ...(scheduledFixture[0] as object), cancelled: 1 };
    const advisory = fromScheduled(row as Parameters<typeof fromScheduled>[0]);
    expect(advisory.state).toBe("cancelled");
  });
});
