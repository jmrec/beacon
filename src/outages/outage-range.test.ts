import { describe, expect, it } from "vitest";
import {
  getPhtDateString,
  isValidDateString,
  querySpan,
  RANGE_PRESETS,
  rangePresetFor,
  rangePresetSearch,
  rangeSpan,
} from "./outage-range.ts";
import { periodSpan } from "./periods.ts";

const NOW = new Date("2026-11-28T01:06:00Z"); // Saturday 9:06 AM PHT

describe("getPhtDateString", () => {
  it("uses the Philippine calendar day, not UTC", () => {
    expect(getPhtDateString(new Date("2026-11-27T15:59:59.999Z"))).toBe(
      "2026-11-27",
    );
    expect(getPhtDateString(new Date("2026-11-27T16:00:00.000Z"))).toBe(
      "2026-11-28",
    );
    expect(getPhtDateString(NOW)).toBe("2026-11-28");
  });
});

describe("RANGE_PRESETS", () => {
  it("exposes the preset ids and labels in display order", () => {
    expect(RANGE_PRESETS.map((preset) => preset.id)).toEqual([
      "today",
      "last_7_days",
      "last_14_days",
      "last_month",
      "last_year",
      "all",
    ]);
    expect(RANGE_PRESETS.map((preset) => preset.label)).toEqual([
      "Today",
      "Last 7 days",
      "Last 14 days",
      "Last month",
      "Last year",
      "All",
    ]);
  });
});

describe("rangePresetSearch", () => {
  it("returns PHT calendar days for each preset", () => {
    expect(rangePresetSearch("today", NOW)).toEqual({});
    expect(rangePresetSearch("last_7_days", NOW)).toEqual({
      from: "2026-11-22",
      to: "2026-11-28",
    });
    expect(rangePresetSearch("last_14_days", NOW)).toEqual({
      from: "2026-11-15",
      to: "2026-11-28",
    });
    expect(rangePresetSearch("last_month", NOW)).toEqual({
      from: "2026-10-01",
      to: "2026-10-31",
    });
    expect(rangePresetSearch("last_year", NOW)).toEqual({
      from: "2025-01-01",
      to: "2025-12-31",
    });
    expect(rangePresetSearch("all", NOW)).toEqual({ range: "all" });
  });

  it("moves the day window at PHT midnight", () => {
    const justBefore = new Date("2026-11-27T15:59:59.999Z");
    const justAfter = new Date("2026-11-27T16:00:00.000Z");
    expect(rangePresetSearch("today", justBefore)).toEqual({});
    expect(rangePresetSearch("last_7_days", justBefore)).toEqual({
      from: "2026-11-21",
      to: "2026-11-27",
    });
    expect(rangePresetSearch("last_7_days", justAfter)).toEqual({
      from: "2026-11-22",
      to: "2026-11-28",
    });
  });

  it("handles month, year, and leap-year boundaries", () => {
    expect(
      rangePresetSearch("last_month", new Date("2026-03-01T00:00:00Z")),
    ).toEqual({
      from: "2026-02-01",
      to: "2026-02-28",
    });
    expect(
      rangePresetSearch("last_month", new Date("2028-03-01T00:00:00Z")),
    ).toEqual({
      from: "2028-02-01",
      to: "2028-02-29",
    });
    expect(
      rangePresetSearch("last_month", new Date("2026-01-15T00:00:00Z")),
    ).toEqual({
      from: "2025-12-01",
      to: "2025-12-31",
    });
    expect(
      rangePresetSearch("last_year", new Date("2026-01-15T00:00:00Z")),
    ).toEqual({
      from: "2025-01-01",
      to: "2025-12-31",
    });
  });
});

describe("rangePresetFor", () => {
  it("recognizes every preset back from its search", () => {
    for (const preset of RANGE_PRESETS) {
      expect(rangePresetFor(rangePresetSearch(preset.id, NOW), NOW)).toBe(
        preset.id,
      );
    }
  });

  it("maps an empty search to today", () => {
    expect(rangePresetFor({}, NOW)).toBe("today");
  });

  it("maps an explicit today range to today", () => {
    expect(rangePresetFor({ from: "2026-11-28", to: "2026-11-28" }, NOW)).toBe(
      "today",
    );
  });

  it("returns null for custom and open-ended ranges", () => {
    expect(
      rangePresetFor({ from: "2026-01-01", to: "2026-01-31" }, NOW),
    ).toBeNull();
    expect(rangePresetFor({ from: "2026-11-01" }, NOW)).toBeNull();
    expect(rangePresetFor({ to: "2026-11-01" }, NOW)).toBeNull();
  });
});

describe("isValidDateString", () => {
  it("accepts strict real calendar dates", () => {
    for (const date of [
      "2026-11-28",
      "2024-02-29",
      "2026-01-01",
      "9999-12-31",
      "0001-01-01",
    ]) {
      expect(isValidDateString(date)).toBe(true);
    }
  });

  it("rejects malformed or impossible dates", () => {
    for (const date of [
      "2026-02-29",
      "2026-02-30",
      "2026-13-01",
      "2026-00-10",
      "2026-04-31",
      "2026-1-1",
      "26-01-01",
      "2026/01/01",
      "2026-01-01T00:00:00Z",
      "2026-01-00",
      "2026-01-32",
      "",
      " 2026-01-01",
    ]) {
      expect(isValidDateString(date)).toBe(false);
    }
  });
});

describe("rangeSpan", () => {
  it("covers both PHT days inclusively", () => {
    const span = rangeSpan({ from: "2026-11-27", to: "2026-11-28" }, NOW);
    expect(span.from.toISOString()).toBe("2026-11-26T16:00:00.000Z");
    expect(span.to.toISOString()).toBe("2026-11-28T15:59:59.999Z");
  });

  it("covers a single day from midnight to end of day PHT", () => {
    const span = rangeSpan({ from: "2026-11-28", to: "2026-11-28" }, NOW);
    expect(span.from.toISOString()).toBe("2026-11-27T16:00:00.000Z");
    expect(span.to.toISOString()).toBe("2026-11-28T15:59:59.999Z");
  });

  it("normalizes reversed endpoints", () => {
    const span = rangeSpan({ from: "2026-11-28", to: "2026-11-27" }, NOW);
    expect(span.from.toISOString()).toBe("2026-11-26T16:00:00.000Z");
    expect(span.to.toISOString()).toBe("2026-11-28T15:59:59.999Z");
  });

  it("leaves the future open when only from is set", () => {
    const span = rangeSpan({ from: "2026-11-28" }, NOW);
    expect(span.from.toISOString()).toBe("2026-11-27T16:00:00.000Z");
    expect(span.to.getTime()).toBe(253402300799999);
  });

  it("leaves the past open when only to is set", () => {
    const span = rangeSpan({ to: "2026-11-27" }, NOW);
    expect(span.from.getTime()).toBe(0);
    expect(span.to.toISOString()).toBe("2026-11-27T15:59:59.999Z");
  });

  it("falls back to today PHT when neither endpoint nor all is set", () => {
    const span = rangeSpan({}, NOW);
    expect(span.from.toISOString()).toBe("2026-11-27T16:00:00.000Z");
    expect(span.to.toISOString()).toBe("2026-11-28T15:59:59.999Z");
  });

  it("uses the PHT day at the midnight boundary", () => {
    const before = rangeSpan({}, new Date("2026-11-27T15:59:59.999Z"));
    expect(before.from.toISOString()).toBe("2026-11-26T16:00:00.000Z");
    expect(before.to.toISOString()).toBe("2026-11-27T15:59:59.999Z");
    const after = rangeSpan({}, new Date("2026-11-27T16:00:00.000Z"));
    expect(after.from.toISOString()).toBe("2026-11-27T16:00:00.000Z");
    expect(after.to.toISOString()).toBe("2026-11-28T15:59:59.999Z");
  });

  it("spans the safe store bounds for all", () => {
    const span = rangeSpan({ range: "all" }, NOW);
    expect(span.from.getTime()).toBe(0);
    expect(span.to.getTime()).toBe(253402300799999);
  });
});

describe("querySpan", () => {
  it("delegates legacy period strings to periodSpan", () => {
    for (const period of ["today", "this_week", "last_week"] as const) {
      expect(querySpan(period, NOW)).toEqual(periodSpan(period, NOW));
    }
  });

  it("delegates range objects to rangeSpan", () => {
    const search = { from: "2026-11-01", to: "2026-11-15" };
    expect(querySpan(search, NOW)).toEqual(rangeSpan(search, NOW));
  });
});
