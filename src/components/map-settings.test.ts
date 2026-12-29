import { describe, expect, it } from "vitest";
import { DEFAULT_MAP_SETTINGS, parseMapSettings } from "./map-settings.ts";

describe("parseMapSettings", () => {
  it("defaults showBaseMap to true when nothing is saved or JSON is invalid", () => {
    expect(DEFAULT_MAP_SETTINGS.showBaseMap).toBe(true);
    expect(parseMapSettings(null)).toEqual(DEFAULT_MAP_SETTINGS);
    expect(parseMapSettings("not json")).toEqual(DEFAULT_MAP_SETTINGS);
  });

  it("keeps valid saved overrides and ignores invalid values", () => {
    expect(
      parseMapSettings(
        JSON.stringify({
          showBaseMap: false,
          activeLevel: "city",
          nationalLevel: "province",
          legendOpen: "yes",
          retired: 1,
        }),
      ),
    ).toEqual({
      ...DEFAULT_MAP_SETTINGS,
      showBaseMap: false,
      activeLevel: "city",
      nationalLevel: "province",
    });
  });

  it("falls back to default levels for unknown level values", () => {
    const parsed = parseMapSettings(
      JSON.stringify({ activeLevel: "region", nationalLevel: "island" }),
    );
    expect(parsed.activeLevel).toBe("barangay");
    expect(parsed.nationalLevel).toBe("city");
  });
});
