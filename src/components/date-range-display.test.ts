import { describe, expect, it } from "vitest";
import { rangePresetSearch } from "#/outages/outage-range.ts";
import {
  draftAfterClick,
  draftToSearch,
  formatCustomRangeLabel,
  formatIsoDate,
  isoToLocalDate,
  localDateToIso,
  parseIsoDate,
  rangeDraftError,
  rangeLabel,
} from "./date-range-display.ts";

const NOW = new Date("2026-12-31T12:00:00+08:00");

describe("parseIsoDate", () => {
  it("parses a real YYYY-MM-DD date", () => {
    expect(parseIsoDate("2026-12-01")).toEqual({
      year: 2026,
      monthIndex: 11,
      day: 1,
    });
  });

  it("rejects malformed or impossible dates", () => {
    expect(parseIsoDate("2026-13-01")).toBeNull();
    expect(parseIsoDate("2026-02-30")).toBeNull();
    expect(parseIsoDate("2026-1-1")).toBeNull();
    expect(parseIsoDate("")).toBeNull();
  });

  it("accepts leap day", () => {
    expect(parseIsoDate("2028-02-29")).toEqual({
      year: 2028,
      monthIndex: 1,
      day: 29,
    });
  });
});

describe("calendar date conversion", () => {
  it("round-trips an ISO day through a local Date without shifting it", () => {
    const local = isoToLocalDate("2026-12-31");
    expect(local?.getFullYear()).toBe(2026);
    expect(local?.getMonth()).toBe(11);
    expect(local?.getDate()).toBe(31);
    expect(local && localDateToIso(local)).toBe("2026-12-31");
  });

  it("returns undefined for missing or malformed dates", () => {
    expect(isoToLocalDate(undefined)).toBeUndefined();
    expect(isoToLocalDate("bad")).toBeUndefined();
  });
});

describe("formatting", () => {
  it("formats ISO dates", () => {
    expect(formatIsoDate("2026-12-01")).toBe("Dec 1, 2026");
    expect(formatIsoDate("bad")).toBe("bad");
  });

  it("formats custom range labels", () => {
    expect(formatCustomRangeLabel(undefined, undefined)).toBe("Today");
    expect(formatCustomRangeLabel("2026-12-01", "2026-12-01")).toBe(
      "Dec 1, 2026",
    );
    expect(formatCustomRangeLabel("2026-12-01", "2026-12-10")).toBe(
      "Dec 1 – 10, 2026",
    );
    expect(formatCustomRangeLabel("2026-12-01", "2026-12-31")).toBe(
      "Dec 1 – 31, 2026",
    );
    expect(formatCustomRangeLabel("2025-12-30", "2026-01-02")).toBe(
      "Dec 30, 2025 – Jan 2, 2026",
    );
    expect(formatCustomRangeLabel("2026-12-01", undefined)).toBe(
      "From Dec 1, 2026",
    );
    expect(formatCustomRangeLabel(undefined, "2026-12-15")).toBe(
      "Until Dec 15, 2026",
    );
    expect(formatCustomRangeLabel("junk", undefined)).toBe("From junk");
    expect(formatCustomRangeLabel(undefined, "junk")).toBe("Until junk");
  });

  it("labels presets and custom ranges", () => {
    expect(rangeLabel({}, NOW)).toBe("Today");
    expect(rangeLabel({ range: "all" }, NOW)).toBe("All");
    expect(rangeLabel(rangePresetSearch("last_7_days", NOW), NOW)).toBe(
      "Last 7 days",
    );
    expect(rangeLabel(rangePresetSearch("last_14_days", NOW), NOW)).toBe(
      "Last 14 days",
    );
    expect(rangeLabel(rangePresetSearch("last_month", NOW), NOW)).toBe(
      "Last month",
    );
    expect(rangeLabel(rangePresetSearch("last_year", NOW), NOW)).toBe(
      "Last year",
    );
    expect(rangeLabel(rangePresetSearch("today", NOW), NOW)).toBe("Today");
    expect(rangeLabel({ from: "2026-01-01", to: "2026-01-15" }, NOW)).toBe(
      "Jan 1 – 15, 2026",
    );
  });
});

describe("draftAfterClick", () => {
  it("starts a new range on the first click", () => {
    expect(draftAfterClick({}, "2026-12-10")).toEqual({ from: "2026-12-10" });
  });

  it("replaces a complete range on the next click", () => {
    expect(
      draftAfterClick({ from: "2026-12-01", to: "2026-12-10" }, "2026-12-20"),
    ).toEqual({
      from: "2026-12-20",
    });
  });

  it("closes an open-ended start date, swapping when earlier", () => {
    expect(draftAfterClick({ from: "2026-12-10" }, "2026-12-20")).toEqual({
      from: "2026-12-10",
      to: "2026-12-20",
    });
    expect(draftAfterClick({ from: "2026-12-10" }, "2026-12-01")).toEqual({
      from: "2026-12-01",
      to: "2026-12-10",
    });
    expect(draftAfterClick({ from: "2026-12-10" }, "2026-12-10")).toEqual({
      from: "2026-12-10",
      to: "2026-12-10",
    });
  });

  it("closes an open-ended end date, extending forward when later", () => {
    expect(draftAfterClick({ to: "2026-12-15" }, "2026-12-01")).toEqual({
      from: "2026-12-01",
      to: "2026-12-15",
    });
    expect(draftAfterClick({ to: "2026-12-15" }, "2026-12-20")).toEqual({
      from: "2026-12-15",
      to: "2026-12-20",
    });
  });
});

describe("rangeDraftError", () => {
  it("flags a start after the end", () => {
    expect(rangeDraftError({ from: "2026-12-20", to: "2026-12-10" })).toBe(
      "Start date must be on or before the end date.",
    );
  });

  it("accepts ordered and open-ended drafts", () => {
    expect(
      rangeDraftError({ from: "2026-12-10", to: "2026-12-20" }),
    ).toBeNull();
    expect(
      rangeDraftError({ from: "2026-12-10", to: "2026-12-10" }),
    ).toBeNull();
    expect(rangeDraftError({ from: "2026-12-10" })).toBeNull();
    expect(rangeDraftError({})).toBeNull();
  });
});

describe("draftToSearch", () => {
  it("omits empty bounds and maps the rest", () => {
    expect(draftToSearch({})).toEqual({});
    expect(draftToSearch({ from: "2026-12-10" })).toEqual({
      from: "2026-12-10",
    });
    expect(draftToSearch({ to: "2026-12-20" })).toEqual({ to: "2026-12-20" });
    expect(draftToSearch({ from: "2026-12-10", to: "2026-12-20" })).toEqual({
      from: "2026-12-10",
      to: "2026-12-20",
    });
  });
});
