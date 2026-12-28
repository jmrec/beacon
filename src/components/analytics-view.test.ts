import { describe, expect, it } from "vitest";
import {
  binOf,
  busiestDay,
  choroplethExpression,
  classBreaks,
  dayLabel,
  groupCauses,
  hourFromPayload,
  hourLabel,
  hoursLabel,
  legendLabels,
  peakHour,
} from "./analytics-view.ts";

const stat = (pcode: string, downtimeHours: number) => ({
  pcode,
  outages: 1,
  unscheduled: 1,
  downtimeHours,
  consumersAffected: 0,
  partial: false,
});

describe("class breaks", () => {
  it("ignores zeros and collapses repeated values", () => {
    expect(classBreaks([0, 2, 2, 2, 2, 2])).toEqual([2]);
    expect(classBreaks([])).toEqual([]);
  });

  it("splits by quantile", () => {
    expect(classBreaks([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).toEqual([
      1, 3, 5, 7, 9,
    ]);
  });

  it("bins a value by the highest lower bound it reaches", () => {
    expect(binOf(0.5, [1, 3])).toBe(-1);
    expect(binOf(1, [1, 3])).toBe(0);
    expect(binOf(10, [1, 3])).toBe(1);
  });
});

describe("choroplethExpression", () => {
  it("groups numeric tile ids by colour and leaves others transparent", () => {
    const expr = choroplethExpression(
      [
        stat("1401101001", 1),
        stat("1401101002", 1.5),
        stat("1430300001", 9),
        stat("1401101003", 0),
      ],
      [1, 5],
      ["#111", "#222"],
      "adm4_psgc",
    );
    expect(expr).toEqual([
      "match",
      ["get", "adm4_psgc"],
      [1401101001, 1401101002],
      "#111",
      [1430300001],
      "#222",
      "rgba(0,0,0,0)",
    ]);
  });

  it("is a plain transparent colour with nothing to paint", () => {
    expect(choroplethExpression([], [], ["#111"], "k")).toBe("rgba(0,0,0,0)");
  });
});

describe("labels", () => {
  it("formats hours", () => {
    expect(hoursLabel(0)).toBe("0 h");
    expect(hoursLabel(0.25)).toBe("15 min");
    expect(hoursLabel(12)).toBe("12 h");
    expect(hoursLabel(12.34)).toBe("12.3 h");
    expect(hoursLabel(1234.4)).toBe("1,234 h");
  });

  it("words legend classes", () => {
    expect(legendLabels([1, 5])).toEqual(["1 h to under 5 h", "5 h or more"]);
  });

  it("formats Manila dates and hours", () => {
    expect(dayLabel("2026-12-03")).toBe("Dec 3");
    expect(hourLabel(0)).toBe("12 am");
    expect(hourLabel(13)).toBe("1 pm");
  });
});

describe("summaries", () => {
  it("finds the peak hour, or none when empty", () => {
    expect(peakHour([0, 0, 3, 1, ...new Array(20).fill(0)])).toBe(2);
    expect(peakHour(new Array(24).fill(0))).toBeNull();
  });

  it("finds the busiest day", () => {
    const day = (date: string, unscheduled: number, scheduled: number) => ({
      date,
      unscheduled,
      scheduled,
      downtimeHours: 0,
    });
    expect(busiestDay([day("a", 1, 0), day("b", 1, 2)])?.date).toBe("b");
    expect(busiestDay([day("a", 0, 0)])).toBeNull();
  });
});

describe("groupCauses", () => {
  const cause = (category: string, group: "fault" | "work" | "unsorted") => ({
    category,
    label: category,
    group,
    outages: 1,
    downtimeHours: 1,
    wordings: [],
  });

  it("splits categories into sections and keeps their order", () => {
    const grouped = groupCauses([
      cause("a", "fault"),
      cause("b", "work"),
      cause("c", "fault"),
      cause("unsorted", "unsorted"),
    ]);
    expect(grouped.faults.map((c) => c.category)).toEqual(["a", "c"]);
    expect(grouped.work.map((c) => c.category)).toEqual(["b"]);
    expect(grouped.unsorted.map((c) => c.category)).toEqual(["unsorted"]);
  });

  it("leaves sections empty when nothing falls in them", () => {
    expect(groupCauses([])).toEqual({ faults: [], work: [], unsorted: [] });
  });
});

describe("hourLabel safety", () => {
  it("formats midday and afternoon", () => {
    expect(hourLabel(0)).toBe("12 am");
    expect(hourLabel(12)).toBe("12 pm");
    expect(hourLabel(15)).toBe("3 pm");
  });

  it("never outputs NaN", () => {
    for (const bad of [Number.NaN, -1, 24, 1.5]) {
      expect(hourLabel(bad)).toBe("");
    }
  });
});

describe("hourFromPayload", () => {
  it("reads the hour from a recharts payload", () => {
    expect(hourFromPayload([{ payload: { hour: 15, starts: 2 } }])).toBe(15);
  });

  it("returns NaN for an empty or missing payload", () => {
    expect(hourFromPayload([])).toBeNaN();
    expect(hourFromPayload(undefined)).toBeNaN();
  });
});
