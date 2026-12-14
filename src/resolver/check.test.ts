import { describe, expect, it } from "vitest";
import type { Gazetteer } from "../outages/areas/matcher.ts";
import type { AreaResolution } from "./area-types.ts";
import { checkResolution } from "./check.ts";

const gazetteer: Gazetteer = {
  municipalities: [
    {
      id: 1401102,
      name: "Baguio City",
      pcode: "PH1401102",
      barangays: [
        {
          id: 14,
          name: "Asin Road",
          pcode: "PH1401102002",
          feeders: ["FEEDER_03"],
        },
        {
          id: 15,
          name: "Irisan",
          pcode: "PH1401102050",
          feeders: ["FEEDER_04"],
        },
      ],
    },
  ],
  aliases: {},
};

const baguio = (
  barangays: Array<{ id: number; name: string; pcode?: string }>,
  kind: "included" | "excluded" = "included",
): AreaResolution => ({
  municipalities: [
    {
      id: 1401102,
      name: "baguio",
      pcode: "PH1401102",
      confidence: "high",
      scope: {
        kind,
        barangays: barangays.map((b) => ({
          ...b,
          confidence: "high" as const,
          scope: { kind: "whole" as const },
        })) as never,
      },
    },
  ],
  unresolved: [],
});

describe("checkResolution", () => {
  it("uses the gazetteer's names and keeps known barangays", () => {
    const checked = checkResolution(
      baguio([{ id: 14, name: "asin", pcode: "PH1401102002" }]),
      gazetteer,
      "FEEDER_03",
    );
    const [city] = checked.municipalities;
    expect(city.name).toBe("Baguio City");
    expect(city.scope).toMatchObject({
      kind: "included",
      barangays: [{ name: "Asin Road", confidence: "high" }],
    });
    expect(checked.unresolved).toEqual([]);
  });

  it("moves places the gazetteer does not list to unresolved", () => {
    const checked = checkResolution(
      {
        municipalities: [
          {
            id: 999,
            name: "Atlantis",
            confidence: "high",
            scope: { kind: "whole" },
          },
          ...baguio([{ id: 777, name: "Made Up", pcode: "PH0" }])
            .municipalities,
        ],
        unresolved: ["Zzyzx"],
      },
      gazetteer,
    );
    expect(checked.municipalities).toEqual([]);
    expect(checked.unresolved).toEqual(["Zzyzx", "Atlantis", "Made Up"]);
  });

  it("lowers confidence for barangays off the notice's feeder", () => {
    const checked = checkResolution(
      baguio([{ id: 15, name: "Irisan" }]),
      gazetteer,
      "FEEDER_03",
    );
    expect(checked.municipalities[0].scope).toMatchObject({
      barangays: [{ name: "Irisan", confidence: "low" }],
    });
  });

  it("treats an exclusion list that lost every barangay as the whole city", () => {
    const checked = checkResolution(
      baguio([{ id: 777, name: "Made Up" }], "excluded"),
      gazetteer,
    );
    expect(checked.municipalities[0].scope).toEqual({ kind: "whole" });
  });
});
