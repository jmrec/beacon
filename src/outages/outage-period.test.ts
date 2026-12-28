import { describe, expect, it } from "vitest";
import { periodSearchSchema } from "./outage-period.ts";

describe("periodSearchSchema", () => {
  it("defaults to BENECO and today", () => {
    expect(periodSearchSchema.parse({})).toEqual({
      period: "today",
      u: "beneco",
    });
  });

  it("accepts an active utility", () => {
    expect(periodSearchSchema.parse({ u: "aleco" })).toEqual({
      period: "today",
      u: "aleco",
    });
  });

  it("falls back to BENECO for an unknown utility", () => {
    expect(periodSearchSchema.parse({ u: "unknown" }).u).toBe("beneco");
  });
});
