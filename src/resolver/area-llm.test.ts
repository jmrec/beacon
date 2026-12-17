import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AreaResolutionWireSchema } from "./area-llm.ts";

describe("AreaResolutionWireSchema limits", () => {
  it("rejects oversized strings and arrays", () => {
    expect(
      AreaResolutionWireSchema.safeParse({
        municipalities: [],
        unresolved: ["x".repeat(10000)],
      }).success,
    ).toBe(false);
    expect(
      AreaResolutionWireSchema.safeParse({
        municipalities: [],
        unresolved: Array(5000).fill("x"),
      }).success,
    ).toBe(false);
  });

  it("accepts a normal answer", () => {
    expect(
      AreaResolutionWireSchema.safeParse({
        municipalities: [],
        unresolved: ["x"],
      }).success,
    ).toBe(true);
  });

  it("leaves length and count limits out of the schema sent to the provider", () => {
    const json = JSON.stringify(z.toJSONSchema(AreaResolutionWireSchema));
    expect(json).not.toMatch(/maxLength|maxItems/);
  });
});
