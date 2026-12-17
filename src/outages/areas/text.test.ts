import { describe, expect, it } from "vitest";
import { separateRunOns, splitList } from "./text.ts";

describe("separateRunOns", () => {
  it("splits an item that follows a closing parenthesis without a comma", () => {
    expect(
      separateRunOns(
        "Parts of Camp 7 (a, Carantes Cmpd.) Parts of Bakakeng Norte/Sur (b)",
      ),
    ).toBe(
      "Parts of Camp 7 (a, Carantes Cmpd.), Parts of Bakakeng Norte/Sur (b)",
    );
  });

  it("leaves nested and already separated parentheses alone", () => {
    expect(separateRunOns("A (b (c) d), E (f) - Baguio City")).toBe(
      "A (b (c) d), E (f) - Baguio City",
    );
  });
});

describe("splitList", () => {
  it("keeps a phase range together", () => {
    expect(splitList("Ciudad Grande Phase 1 and 2, Goshen Land")).toEqual([
      "Ciudad Grande Phase 1 and 2",
      "Goshen Land",
    ]);
  });

  it("still splits two named places", () => {
    expect(splitList("Hillside and Camp 8, Poliwes & San Vicente")).toEqual([
      "Hillside",
      "Camp 8",
      "Poliwes",
      "San Vicente",
    ]);
  });
});
