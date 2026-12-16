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
    {
      id: 1401103,
      name: "La Trinidad",
      pcode: "PH1401103",
      barangays: [
        {
          id: 20,
          name: "Poblacion",
          pcode: "PH1401103001",
          feeders: ["FEEDER_03"],
        },
      ],
    },
  ],
  aliases: {},
};

const baguio = (
  barangays: Array<{
    id: number;
    name: string;
    mention?: string;
    pcode?: string;
  }>,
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

const task = { text: "Baguio City: Asin Road, Irisan", feeder: "FEEDER_03" };
const asin = {
  id: 14,
  name: "asin",
  mention: "Asin Road",
  pcode: "PH1401102002",
};

describe("checkResolution", () => {
  it("keeps a correct answer and uses the gazetteer's names", () => {
    const { resolution, failures } = checkResolution(
      baguio([asin]),
      gazetteer,
      task,
    );
    expect(failures).toEqual([]);
    expect(resolution.municipalities[0].name).toBe("Baguio City");
    expect(resolution.municipalities[0].scope).toMatchObject({
      kind: "included",
      barangays: [{ name: "Asin Road", confidence: "high" }],
    });
    expect(resolution.unresolved).toEqual([]);
  });

  it("rejects a barangay that is not in the gazetteer", () => {
    const { resolution, failures } = checkResolution(
      baguio([
        { id: 777, name: "Made Up", mention: "Asin Road", pcode: "PH0" },
      ]),
      gazetteer,
      task,
    );
    expect(failures).toEqual([
      { name: "Made Up", reason: "is not in the gazetteer" },
    ]);
    expect(resolution.municipalities).toEqual([]);
    expect(resolution.unresolved).toEqual(["Made Up"]);
  });

  it("rejects a barangay named under the wrong municipality", () => {
    const { failures } = checkResolution(
      baguio([{ id: 20, name: "Poblacion", mention: "Asin Road" }]),
      gazetteer,
      task,
    );
    expect(failures).toEqual([
      { name: "Poblacion", reason: "is not in Baguio City" },
    ]);
  });

  it("rejects a barangay the feeder does not serve", () => {
    const { resolution, failures } = checkResolution(
      baguio([{ id: 15, name: "Irisan", mention: "Irisan" }]),
      gazetteer,
      task,
    );
    expect(failures).toEqual([
      { name: "Irisan", reason: "is not served by feeder FEEDER_03" },
    ]);
    expect(resolution.unresolved).toEqual(["Irisan"]);
  });

  it("skips the feeder check when the feeder is unmapped", () => {
    const { failures } = checkResolution(
      baguio([{ id: 15, name: "Irisan", mention: "Irisan" }]),
      gazetteer,
      { ...task, feeder: "FEEDER_99" },
    );
    expect(failures).toEqual([]);
  });

  it("rejects a mention that is not in the text, ignoring case and punctuation", () => {
    const loose = checkResolution(
      baguio([{ ...asin, mention: "ASIN-road" }]),
      gazetteer,
      task,
    );
    expect(loose.failures).toEqual([]);

    const { failures } = checkResolution(
      baguio([{ ...asin, mention: "Session Road" }]),
      gazetteer,
      task,
    );
    expect(failures).toEqual([
      {
        name: "asin",
        reason: '"Session Road" does not appear in the notice text',
      },
    ]);
  });

  it("moves unknown municipalities to unresolved", () => {
    const { resolution, failures } = checkResolution(
      {
        municipalities: [
          {
            id: 999,
            name: "Atlantis",
            confidence: "high",
            scope: { kind: "whole" },
          },
        ],
        unresolved: ["Zzyzx"],
      },
      gazetteer,
      task,
    );
    expect(failures).toEqual([]);
    expect(resolution.unresolved).toEqual(["Zzyzx", "Atlantis"]);
  });

  it("treats an exclusion list that lost every barangay as the whole city", () => {
    const { resolution } = checkResolution(
      baguio([{ id: 777, name: "Made Up", mention: "Asin" }], "excluded"),
      gazetteer,
      task,
    );
    expect(resolution.municipalities[0].scope).toEqual({ kind: "whole" });
  });
});
