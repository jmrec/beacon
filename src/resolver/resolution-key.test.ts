import { describe, expect, it } from "vitest";
import { resolutionKey } from "./resolution-key.ts";

describe("resolutionKey", () => {
  it("ignores case and spacing changes", () => {
    expect(resolutionKey("  Parts of  Pinsao,\nBaguio City ", "Feeder 3")).toBe(
      resolutionKey("parts of pinsao, baguio city", "Feeder 3"),
    );
  });

  it("changes when the text or the feeder changes", () => {
    const base = resolutionKey("Parts of Pinsao, Baguio City", "Feeder 3");
    expect(resolutionKey("Parts of Irisan, Baguio City", "Feeder 3")).not.toBe(
      base,
    );
    expect(resolutionKey("Parts of Pinsao, Baguio City", "Feeder 4")).not.toBe(
      base,
    );
    expect(resolutionKey("Parts of Pinsao, Baguio City")).not.toBe(base);
  });
});
