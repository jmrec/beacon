import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, parseSettings } from "./settings.ts";

describe("parseSettings", () => {
  it("uses the defaults when nothing is saved or the value is unreadable", () => {
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings("not json")).toEqual(DEFAULT_SETTINGS);
  });

  it("keeps saved values and ignores unknown or mistyped ones", () => {
    expect(
      parseSettings(
        JSON.stringify({
          fitOnAreaHover: true,
          fitOnOutageHover: "yes",
          retired: 1,
        }),
      ),
    ).toEqual({
      fitOnOutageHover: true,
      fitOnAreaHover: true,
      fitOnAreaClick: true,
      fitOnMapOpen: true,
    });
  });
});
