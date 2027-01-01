import { describe, expect, it } from "vitest";
import { getPeriodLabel, periodSearchSchema } from "./outage-period.ts";

describe("getPeriodLabel", () => {
  it("returns the display label and falls back to the raw period", () => {
    expect(getPeriodLabel("today")).toBe("Today");
    expect(getPeriodLabel("this_week")).toBe("This Week");
    expect(getPeriodLabel("last_week")).toBe("Last Week");
    expect(getPeriodLabel("future" as never)).toBe("future");
  });
});

describe("periodSearchSchema", () => {
  it("leaves the utility unset with no range selected", () => {
    expect(periodSearchSchema.parse({})).toEqual({ u: "" });
  });

  it("accepts an active utility", () => {
    expect(periodSearchSchema.parse({ u: "aleco" })).toEqual({ u: "aleco" });
  });

  it("leaves the utility unset for an unknown utility", () => {
    expect(periodSearchSchema.parse({ u: "unknown" }).u).toBe("");
  });

  it("accepts valid from and to calendar dates", () => {
    expect(periodSearchSchema.parse({ from: "2026-11-01" })).toEqual({
      from: "2026-11-01",
      u: "",
    });
    expect(
      periodSearchSchema.parse({ from: "2024-02-29", to: "2026-11-30" }),
    ).toEqual({
      from: "2024-02-29",
      to: "2026-11-30",
      u: "",
    });
  });

  it("accepts range=all and national scope", () => {
    expect(
      periodSearchSchema.parse({ range: "all", scope: "national", u: "veco" }),
    ).toEqual({ range: "all", u: "veco", scope: "national" });
  });

  it("catches invalid calendar dates and formats to undefined", () => {
    for (const bad of [
      "2026-02-30",
      "2025-02-29",
      "2026-13-01",
      "2026-00-10",
      "2026-04-31",
      "2026-1-1",
      "not-a-date",
    ]) {
      const parsed = periodSearchSchema.parse({ from: bad, to: bad });
      expect(parsed.from).toBeUndefined();
      expect(parsed.to).toBeUndefined();
      expect(parsed.u).toBe("");
    }
  });

  it("keeps a valid date when the other endpoint is invalid", () => {
    const parsed = periodSearchSchema.parse({
      from: "2026-02-30",
      to: "2026-03-01",
    });
    expect(parsed.from).toBeUndefined();
    expect(parsed.to).toBe("2026-03-01");
  });

  it("catches an unknown range value", () => {
    expect(periodSearchSchema.parse({ range: "week" }).range).toBeUndefined();
  });

  it("catches an unknown scope", () => {
    expect(
      periodSearchSchema.parse({ scope: "regional" }).scope,
    ).toBeUndefined();
  });

  it("strips the legacy period field", () => {
    const parsed = periodSearchSchema.parse({ period: "this_week" });
    expect(parsed).toEqual({ u: "" });
    expect("period" in parsed).toBe(false);
  });
});
