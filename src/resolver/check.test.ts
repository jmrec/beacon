import { describe, expect, it } from "vitest";
import type { Gazetteer } from "../outages/areas/matcher.ts";
import type { AreaResolution, BarangayAffect } from "./area-types.ts";
import { checkResolution } from "./check.ts";
import { mergeResolutions } from "./merge.ts";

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

  it("rejects a mention that is empty once punctuation is stripped", () => {
    for (const mention of ["", "-", "()"]) {
      const { failures } = checkResolution(
        baguio([{ ...asin, mention }]),
        gazetteer,
        task,
      );
      expect(failures).toHaveLength(1);
    }
  });

  it("matches a decomposed accent against a composed one", () => {
    const { failures } = checkResolution(
      baguio([{ ...asin, mention: "Nin\u0303o" }]),
      gazetteer,
      { ...task, text: "Baguio City: Ni\u00f1o" },
    );
    expect(failures).toEqual([]);
  });

  it("needs a whole word, not part of another", () => {
    const { failures } = checkResolution(
      baguio([{ ...asin, mention: "Asin" }]),
      gazetteer,
      { ...task, text: "Baguio City: Pasing" },
    );
    expect(failures).toHaveLength(1);
  });

  it("passes an answer saved before mentions existed, and it still merges", () => {
    const saved = baguio([
      { id: 14, name: "Asin Road", pcode: "PH1401102002" },
    ]);
    const { resolution, failures } = checkResolution(saved, gazetteer, task);
    expect(failures).toEqual([]);
    const merged = mergeResolutions(
      { municipalities: [], unresolved: ["Zzyzx"] },
      resolution,
    );
    expect(merged.municipalities).toHaveLength(1);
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

describe("whole-municipality grounding", () => {
  const whole = (id: number, name: string, pcode: string) => ({
    id,
    name,
    pcode,
    confidence: "high" as const,
    scope: { kind: "whole" as const },
  });

  it("rejects a whole municipality the notice never names", () => {
    const { resolution, failures } = checkResolution(
      {
        municipalities: [whole(1401103, "La Trinidad", "PH1401103")],
        unresolved: [],
      },
      gazetteer,
      { text: "Asin Road", feeder: "FEEDER_03" },
    );
    expect(resolution.municipalities).toEqual([]);
    expect(resolution.unresolved).toEqual(["La Trinidad"]);
    expect(failures).not.toEqual([]);
  });

  it("rejects a named municipality the feeder does not serve", () => {
    const { resolution, failures } = checkResolution(
      {
        municipalities: [whole(1401103, "La Trinidad", "PH1401103")],
        unresolved: [],
      },
      gazetteer,
      { text: "Whole of La Trinidad", feeder: "FEEDER_04" },
    );
    expect(resolution.municipalities).toEqual([]);
    expect(failures[0].reason).toContain("FEEDER_04");
  });

  it("accepts a named municipality on a matching feeder", () => {
    const { resolution, failures } = checkResolution(
      {
        municipalities: [whole(1401103, "La Trinidad", "PH1401103")],
        unresolved: [],
      },
      gazetteer,
      { text: "Whole of La Trinidad", feeder: "FEEDER_03" },
    );
    expect(resolution.municipalities).toHaveLength(1);
    expect(failures).toEqual([]);
  });

  it("does not widen an excluded scope whose exclusions all fail", () => {
    const excluded = {
      id: 1401102,
      name: "Baguio City",
      pcode: "PH1401102",
      confidence: "high" as const,
      scope: {
        kind: "excluded" as const,
        barangays: [
          {
            id: 999,
            name: "Nowhere",
            pcode: "PH0000000000",
            confidence: "high" as const,
            scope: { kind: "whole" as const },
          },
        ] as [BarangayAffect, ...BarangayAffect[]],
      },
    };
    const run = (text: string) =>
      checkResolution(
        { municipalities: [excluded], unresolved: [] },
        gazetteer,
        {
          text,
          feeder: "FEEDER_03",
        },
      );

    const bad = run("Asin Road");
    expect(bad.resolution.municipalities).toEqual([]);
    expect(bad.resolution.unresolved).toContain("Baguio City");

    // Named and served: whole is justified.
    expect(
      run("Whole of Baguio City").resolution.municipalities[0].scope,
    ).toEqual({
      kind: "whole",
    });
  });
});
