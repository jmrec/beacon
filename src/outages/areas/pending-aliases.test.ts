import { describe, expect, it } from "vitest";
import type { FeederBarangayPair } from "../adms/types.ts";
import { buildCrosswalk } from "../crosswalk/crosswalk.ts";
import tiles from "../crosswalk/tile-barangays.json";
import type { SavedResolution } from "../store/types.ts";
import { AreaMatcher } from "./matcher.ts";
import { pendingAliases } from "./pending-aliases.ts";

const pairs: FeederBarangayPair[] = [
  {
    feeder: "FEEDER_03",
    barangayId: 14,
    barangay: "Asin",
    municipality: "BAGUIO CITY",
  },
];
const crosswalk = buildCrosswalk(
  pairs.map((p) => ({
    barangayId: p.barangayId,
    barangay: p.barangay,
    municipality: p.municipality,
  })),
);
const asinPcode = crosswalk.entries.get(14)?.pcode as string;
const text = "Baguio City: Asin, Zzyzx Heights";

const matcher = (aliases: Record<string, string>) =>
  new AreaMatcher({ pairs, crosswalk, aliases });

describe("AreaMatcher.version", () => {
  it("is the same for the same inputs", () => {
    expect(matcher({}).version()).toBe(matcher({}).version());
    expect(matcher({}).version()).toMatch(/^[0-9a-f]{12}$/);
  });

  it("changes when an alias is added", () => {
    expect(matcher({ "baguio|zzyzx heights": asinPcode }).version()).not.toBe(
      matcher({}).version(),
    );
  });

  it("changes when BENECO's pairs change", () => {
    const more = new AreaMatcher({
      pairs: [...pairs, { ...pairs[0], barangayId: 15, barangay: "Irisan" }],
      crosswalk,
      aliases: {},
    });
    expect(more.version()).not.toBe(matcher({}).version());
  });
});

describe("aliases.json", () => {
  it("makes the matcher read a name the AI had to place (FR-056)", () => {
    const input = { feeder: "FEEDER_03", text };
    expect(matcher({}).match(input).complete).toBe(false);
    expect(
      matcher({ "baguio|zzyzx heights": asinPcode }).match(input).complete,
    ).toBe(true);
  });
});

function saved(mention: string, pcode = "PH1401102050"): SavedResolution {
  return {
    key: mention,
    resolution: {
      municipalities: [
        {
          id: 1401102,
          name: "Baguio City",
          pcode: "PH1401102",
          confidence: "high",
          scope: {
            kind: "included",
            barangays: [
              {
                id: 61,
                name: "Irisan",
                mention,
                pcode,
                confidence: "medium",
                scope: { kind: "whole" },
              },
            ],
          },
        },
      ],
      unresolved: [],
    },
    provider: "p",
    model: "m",
    attempts: 1,
    tokens: 1,
    cost: 0,
    durationMs: 1,
    resolvedAt: new Date("2026-12-15T00:00:00Z"),
  };
}

describe("pendingAliases", () => {
  it("lists AI-matched names with their use count, most used first", () => {
    expect(
      pendingAliases(
        [saved("Zzyzx Heights"), saved("Other"), saved("zzyzx  heights")],
        {},
      ),
    ).toEqual([
      {
        key: "baguio|zzyzx heights",
        pcode: "PH1401102050",
        barangay: "Irisan",
        municipality: "Baguio City",
        mention: "Zzyzx Heights",
        count: 2,
      },
      expect.objectContaining({ key: "baguio|other", count: 1 }),
    ]);
  });

  it("skips names already in aliases.json and answers without a mention", () => {
    const old = saved("x");
    const [municipality] = old.resolution.municipalities;
    if (municipality.scope.kind === "included") {
      municipality.scope.barangays[0].mention = undefined;
    }
    expect(
      pendingAliases([saved("Zzyzx Heights"), old], {
        "baguio|zzyzx heights": "PH1401102050",
      }),
    ).toEqual([]);
  });
});

describe("alias keys", () => {
  it("are read back by the matcher, including a municipality named with parentheses", () => {
    const tile = tiles.find((t) => t.city === "La Trinidad (Capital)");
    if (!tile) throw new Error("no La Trinidad tile");
    const answer = saved("Zz Alias", tile.pcode);
    const [municipality] = answer.resolution.municipalities;
    municipality.name = tile.city;
    const [pending] = pendingAliases([answer], {});
    expect(pending.key).toBe("la trinidad|zz alias");

    const aliases = { [pending.key]: pending.pcode };
    const input = { feeder: null, text: "La Trinidad: Zz Alias" };
    const none = new AreaMatcher({ pairs: [], crosswalk: buildCrosswalk([]) });
    const some = new AreaMatcher({
      pairs: [],
      crosswalk: buildCrosswalk([]),
      aliases,
    });
    expect(none.match(input).complete).toBe(false);
    expect(some.match(input).complete).toBe(true);
  });
});
