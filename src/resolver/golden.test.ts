import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Gazetteer } from "../outages/areas/matcher.ts";
import type { AreaResolution, BarangayAffect } from "./area-types.ts";
import {
  blameErrors,
  countBlames,
  fromDraft,
  type GoldenRecord,
  goldenProblems,
  scoreResolution,
  summarizeScores,
  toDraft,
} from "./golden.ts";
import { deleteGolden, listGolden, saveGolden } from "./golden-files.ts";
import { mergeResolutions } from "./merge.ts";

const brgy = (
  id: number,
  scope: BarangayAffect["scope"] = { kind: "whole" },
): BarangayAffect => ({
  id,
  name: `Brgy ${id}`,
  confidence: "high",
  scope,
});

const baguio = (
  kind: "included" | "excluded",
  ...barangays: BarangayAffect[]
): AreaResolution => ({
  municipalities: [
    {
      id: 1,
      name: "Baguio",
      confidence: "high",
      scope: { kind, barangays: barangays as [BarangayAffect] },
    },
  ],
  unresolved: [],
});

describe("scoreResolution", () => {
  it("is exact when only confidence, mention and sitio order differ", () => {
    const expected = baguio(
      "included",
      brgy(10, { kind: "included", areas: ["Purok 1", "Purok 2"] }),
    );
    const actual = baguio("included", {
      ...brgy(10, { kind: "included", areas: ["purok 2", " Purok 1"] }),
      confidence: "low",
      mention: "Irisan",
    });
    expect(scoreResolution(expected, actual).exact).toBe(true);
  });

  it("counts missing and extra barangays", () => {
    const score = scoreResolution(
      baguio("included", brgy(10), brgy(11)),
      baguio("included", brgy(10), brgy(12)),
    );
    expect(score).toMatchObject({
      hits: 2,
      missing: ["Baguio › Brgy 11 (included)"],
      extra: ["Baguio › Brgy 12 (included)"],
      exact: false,
    });
  });

  it("never matches an excluded barangay with an included one", () => {
    const score = scoreResolution(
      baguio("excluded", brgy(10)),
      baguio("included", brgy(10)),
    );
    expect(score.hits).toBe(0);
    expect(score.missing).toHaveLength(2);
  });

  it("reports a barangay found with the wrong sitios", () => {
    const score = scoreResolution(
      baguio("included", brgy(10, { kind: "included", areas: ["Purok 1"] })),
      baguio("included", brgy(10)),
    );
    expect(score.missing).toEqual([]);
    expect(score.scopeMismatches).toEqual([
      "Baguio › Brgy 10 (included): expected included: purok 1, got whole",
    ]);
  });
});

describe("summarizeScores", () => {
  it("micro-averages and counts failed calls as misses", () => {
    const summary = summarizeScores([
      {
        score: scoreResolution(
          baguio("included", brgy(10)),
          baguio("included", brgy(10)),
        ),
      },
      { failed: true, expected: 2 },
    ]);
    expect(summary).toMatchObject({
      records: 2,
      exact: 1,
      failed: 1,
      precision: 1,
      recall: 0.5,
    });
  });
});

describe("draft", () => {
  it("round-trips a resolution", () => {
    const value = baguio(
      "included",
      brgy(10, { kind: "excluded", areas: ["Sitio A", "Sitio B"] }),
    );
    value.unresolved = ["Km 5", "La Trinidad side"];
    const back = fromDraft(toDraft(value));
    expect(back).toEqual({ ok: true, value });
  });

  it("explains what is missing", () => {
    const draft = toDraft(
      baguio("included", brgy(10, { kind: "included", areas: ["X"] })),
    );
    draft.municipalities[0].barangays[0].areas = " , ";
    const result = fromDraft(draft);
    expect(result).toEqual({
      ok: false,
      problems: ["Baguio › Brgy 10: list the sitios"],
    });

    draft.municipalities[0].barangays = [];
    expect(fromDraft(draft)).toEqual({
      ok: false,
      problems: ["Baguio: add at least one barangay, or change its scope"],
    });
  });
});

describe("goldenProblems", () => {
  const gazetteer: Gazetteer = {
    aliases: {},
    municipalities: [
      {
        id: 1,
        name: "Baguio",
        barangays: [{ id: 10, name: "Brgy 10", feeders: [] }],
      },
    ],
  };

  it("flags unknown ids and barangays under the wrong municipality", () => {
    expect(goldenProblems(baguio("included", brgy(10)), gazetteer)).toEqual([]);
    expect(goldenProblems(baguio("included", brgy(99)), gazetteer)).toEqual([
      "Brgy 99: barangay 99 is not in Baguio",
    ]);
  });
});

describe("golden files", () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("saves, lists, replaces and deletes by key", async () => {
    dir = await mkdtemp(join(tmpdir(), "golden-"));
    const record: GoldenRecord = {
      version: 1,
      key: "a".repeat(64),
      kind: "unscheduled",
      text: "Irisan",
      expected: baguio("included", brgy(10)),
      edited: false,
      savedAt: "2026-12-17T00:00:00.000Z",
    };
    expect(await listGolden(join(dir, "missing"))).toEqual([]);
    await saveGolden(record, dir);
    await saveGolden({ ...record, edited: true }, dir);
    expect(await listGolden(dir)).toEqual([{ ...record, edited: true }]);
    await deleteGolden(record.key, dir);
    expect(await listGolden(dir)).toEqual([]);
  });
});

describe("blameErrors", () => {
  const expected = baguio("included", brgy(10), brgy(11));
  const rules = baguio("included", brgy(10));
  const stages = (luna: AreaResolution | null, extra = {}) => ({
    rules,
    asked: luna !== null,
    answered: luna,
    checked: luna,
    merged: luna ? mergeResolutions(rules, luna) : rules,
    ...extra,
  });

  it("blames the rules when Luna was not asked", () => {
    expect(blameErrors(expected, stages(null))).toEqual([
      {
        stage: "rules",
        problem: "missing Baguio › Brgy 11 (included)",
        detail: "Luna was not asked",
      },
    ]);
  });

  it("blames Luna when it was asked about the name and missed it", () => {
    const blames = blameErrors(
      expected,
      stages({ municipalities: [], unresolved: [] }, { sent: ["Brgy 11"] }),
    );
    expect(blames.map((b) => b.stage)).toEqual(["luna"]);
  });

  it("says when the name was never sent to Luna", () => {
    const blames = blameErrors(
      expected,
      stages({ municipalities: [], unresolved: [] }, { sent: ["Purok 9"] }),
    );
    expect(blames).toEqual([
      {
        stage: "not sent",
        problem: "missing Baguio › Brgy 11 (included)",
        detail: "asked only about: Purok 9",
      },
    ]);
  });

  it("blames the checks for a right answer they dropped, with the reason", () => {
    const luna = baguio("included", brgy(11));
    const blames = blameErrors(expected, {
      ...stages(luna),
      checked: { municipalities: [], unresolved: ["Brgy 11"] },
      merged: rules,
      failures: [{ name: "Brgy 11", reason: "is not served by feeder F3" }],
    });
    expect(blames).toEqual([
      {
        stage: "checks",
        problem: "missing Baguio › Brgy 11 (included)",
        detail: "is not served by feeder F3",
      },
    ]);
  });

  it("blames the rules when their reading wins over a right Luna answer", () => {
    const whole: AreaResolution = {
      municipalities: [
        { id: 1, name: "Baguio", confidence: "high", scope: { kind: "whole" } },
      ],
      unresolved: [],
    };
    const luna = baguio("included", brgy(11));
    const blames = blameErrors(baguio("included", brgy(11)), {
      rules: whole,
      asked: true,
      answered: luna,
      checked: luna,
      merged: mergeResolutions(whole, luna),
    });
    expect(countBlames(blames)).toMatchObject({ rules: 3, luna: 0 });
  });

  it("blames extras and wrong sitios on the step that added them", () => {
    const luna = baguio(
      "included",
      brgy(11, { kind: "included", areas: ["Purok 1"] }),
      brgy(12),
    );
    const extraFromRules = baguio("included", brgy(10), brgy(13));
    const blames = blameErrors(expected, {
      rules: extraFromRules,
      asked: true,
      answered: luna,
      checked: luna,
      merged: mergeResolutions(extraFromRules, luna),
    });
    expect(blames).toEqual([
      { stage: "rules", problem: "extra Baguio › Brgy 13 (included)" },
      { stage: "luna", problem: "extra Baguio › Brgy 12 (included)" },
      {
        stage: "luna",
        problem:
          "scope Baguio › Brgy 11 (included): expected whole, got included: purok 1",
      },
    ]);
  });
});
