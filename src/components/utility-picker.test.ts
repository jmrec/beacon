import { describe, expect, it } from "vitest";
import { loadUtilities } from "#/outages/utilities.ts";
import { filterUtilities, nextUtilitySearch } from "./utility-picker.ts";

const utilities = loadUtilities();

describe("filterUtilities", () => {
  it("returns every utility in original order for an empty query", () => {
    expect(filterUtilities(utilities, "")).toEqual(utilities);
    expect(filterUtilities(utilities, "   ")).toEqual(utilities);
  });

  it("matches shortName, name, and id case-insensitively", () => {
    expect(filterUtilities(utilities, "  bEnEcO ").map((u) => u.id)).toEqual([
      "beneco",
    ]);
    expect(filterUtilities(utilities, "albay").map((u) => u.id)).toEqual([
      "aleco",
    ]);
    expect(
      filterUtilities(utilities, "dagupan-electric").map((u) => u.id),
    ).toEqual(["dagupan-electric"]);
  });

  it("ranks exact and prefix shortName matches before substring matches", () => {
    const fixture = [
      {
        id: "sample",
        shortName: "SAMPLE COOP",
        name: "Sample Cooperative",
      },
      {
        id: "coop",
        shortName: "COOP",
        name: "Coop Electric",
      },
      {
        id: "co",
        shortName: "CORDILLERA",
        name: "Cordillera Electric",
      },
    ];

    expect(filterUtilities(fixture, "coop").map((u) => u.id)).toEqual([
      "coop",
      "sample",
    ]);
    expect(filterUtilities(fixture, "co").map((u) => u.id)).toEqual([
      "coop",
      "co",
      "sample",
    ]);
  });

  it("puts BENECO and MERALCO first when typed", () => {
    expect(filterUtilities(utilities, "BENECO")[0]?.id).toBe("beneco");
    expect(filterUtilities(utilities, "MERALCO")[0]?.id).toBe("meralco");
  });

  it("returns an empty list when nothing matches", () => {
    expect(filterUtilities(utilities, "zzzz-no-such-utility")).toEqual([]);
  });
});

describe("nextUtilitySearch", () => {
  it("clears utility-scoped params and sets the next utility", () => {
    expect(
      nextUtilitySearch(
        {
          from: "2026-12-01",
          to: "2026-12-07",
          range: undefined,
          u: "beneco",
          scope: "national",
          v: "foo",
          f: "FEEDER_01",
          b: "1430300001",
        },
        "aleco",
      ),
    ).toEqual({
      from: "2026-12-01",
      to: "2026-12-07",
      range: undefined,
      u: "aleco",
      scope: undefined,
    });
  });

  it("keeps an all-time range when switching utilities", () => {
    expect(nextUtilitySearch({ range: "all", u: "beneco" }, "aleco")).toEqual({
      range: "all",
      u: "aleco",
      scope: undefined,
    });
  });
});
