import { describe, expect, it } from "vitest";
import { periodRange, periodSpan } from "./periods.ts";

const SATURDAY_9AM_PHT = new Date("2026-11-28T01:06:00Z");

describe("periodRange", () => {
  it("starts today at midnight Philippine time", () => {
    const range = periodRange("today", SATURDAY_9AM_PHT);
    expect(range.from.toISOString()).toBe("2026-11-27T16:00:00.000Z");
    expect(range.to).toEqual(SATURDAY_9AM_PHT);
  });

  it("starts this week on Monday", () => {
    const range = periodRange("this_week", SATURDAY_9AM_PHT);
    expect(range.from.toISOString()).toBe("2026-11-22T16:00:00.000Z");
  });

  it("covers the whole previous week for last_week", () => {
    const range = periodRange("last_week", SATURDAY_9AM_PHT);
    expect(range.from.toISOString()).toBe("2026-11-15T16:00:00.000Z");
    expect(range.to.toISOString()).toBe("2026-11-22T15:59:59.999Z");
  });

  it("treats Sunday evening as still the same week", () => {
    const sunday = new Date("2026-11-29T14:00:00Z");
    expect(periodRange("this_week", sunday).from.toISOString()).toBe(
      "2026-11-22T16:00:00.000Z",
    );
    const monday = new Date("2026-11-29T16:30:00Z");
    expect(periodRange("this_week", monday).from.toISOString()).toBe(
      "2026-11-29T16:00:00.000Z",
    );
  });
});

describe("periodSpan", () => {
  it("runs to the end of the day or week, including upcoming time", () => {
    expect(periodSpan("today", SATURDAY_9AM_PHT).to.toISOString()).toBe(
      "2026-11-28T15:59:59.999Z",
    );
    expect(periodSpan("this_week", SATURDAY_9AM_PHT).to.toISOString()).toBe(
      "2026-11-29T15:59:59.999Z",
    );
    expect(periodSpan("last_week", SATURDAY_9AM_PHT)).toEqual(
      periodRange("last_week", SATURDAY_9AM_PHT),
    );
  });
});
