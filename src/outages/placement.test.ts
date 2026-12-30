import { beforeEach, describe, expect, it } from "vitest";
import type {
  AreaResolution,
  BarangayAffect,
  MunicipalityAffect,
} from "../resolver/area-types.ts";
import { resolutionKey } from "../resolver/resolution-key.ts";
import type { FeederBarangayPair } from "./adms/types.ts";
import type { Advisory } from "./advisory/types.ts";
import { MATCHING_RULES_VERSION } from "./areas/matcher.ts";
import {
  buildReference,
  buildUtilityReference,
  matchAdvisory,
  reachOf,
} from "./areas/reach.ts";
import {
  computePlacements,
  gateAiResolution,
  placeAdvisories,
  placementReach,
} from "./placement.ts";
import { InMemoryOutageStore } from "./store/memory-store.ts";

const pairs: FeederBarangayPair[] = [
  {
    feeder: "FEEDER_03",
    barangayId: 14,
    barangay: "Asin",
    municipality: "BAGUIO CITY",
  },
];
const reference = buildReference(pairs);
const flags = { ongoing: true, resolvedRecently: false };

const now = new Date("2026-12-15T01:00:00Z");

function advisory(overrides: Partial<Advisory>): Advisory {
  return {
    id: 1,
    kind: "unscheduled",
    state: "ongoing",
    feederRaw: "Feeder 3",
    feeder: "FEEDER_03",
    area: "Zzyzx Heights",
    reason: "Repair",
    consumers: null,
    startsAt: now,
    endsAt: null,
    timesConsistent: true,
    ...overrides,
  };
}

function barangay(
  overrides: Partial<BarangayAffect> & { name: string },
): BarangayAffect {
  return {
    id: 1,
    pcode: "1430300050",
    confidence: "high",
    scope: { kind: "whole" },
    ...overrides,
  };
}

function municipality(
  overrides: Partial<MunicipalityAffect> & { name: string },
): MunicipalityAffect {
  return {
    id: 1,
    pcode: "1430300000",
    confidence: "high",
    scope: { kind: "whole" },
    ...overrides,
  };
}

describe("gateAiResolution", () => {
  it("keeps high and medium confidence places and preserves unresolved", () => {
    const resolution: AreaResolution = {
      municipalities: [
        municipality({ name: "High Town", confidence: "high" }),
        municipality({ name: "Medium Town", confidence: "medium" }),
      ],
      unresolved: ["Some Place"],
    };

    const { accepted, held } = gateAiResolution(resolution);

    expect(accepted.municipalities).toEqual(resolution.municipalities);
    expect(accepted.unresolved).toEqual(["Some Place"]);
    expect(held).toEqual([]);
  });

  it("drops low-confidence municipalities and holds mentions or the name", () => {
    const resolution: AreaResolution = {
      municipalities: [
        municipality({
          name: "Low Town",
          confidence: "low",
          scope: {
            kind: "included",
            barangays: [
              barangay({
                name: "Asin",
                mention: "Asin Road",
                confidence: "low",
              }),
              barangay({ name: "Irisan", confidence: "low" }),
            ],
          },
        }),
        municipality({ name: "Whole Low Town", confidence: "low" }),
      ],
      unresolved: [],
    };

    const { accepted, held } = gateAiResolution(resolution);

    expect(accepted.municipalities).toEqual([]);
    expect(held).toEqual(["Asin Road", "Irisan", "Whole Low Town"]);
  });

  it("drops low-confidence barangays from included and excluded scopes", () => {
    const resolution: AreaResolution = {
      municipalities: [
        municipality({
          name: "Included Town",
          confidence: "high",
          scope: {
            kind: "included",
            barangays: [
              barangay({ name: "Asin", confidence: "high" }),
              barangay({ name: "Irisan", confidence: "medium" }),
              barangay({
                name: "Low Brgy",
                mention: "Low Mention",
                confidence: "low",
              }),
            ],
          },
        }),
        municipality({
          name: "Excluded Town",
          confidence: "medium",
          scope: {
            kind: "excluded",
            barangays: [
              barangay({ name: "Kept", confidence: "high" }),
              barangay({ name: "Held Brgy", confidence: "low" }),
            ],
          },
        }),
      ],
      unresolved: [],
    };

    const { accepted, held } = gateAiResolution(resolution);

    expect(accepted.municipalities).toEqual([
      {
        ...resolution.municipalities[0],
        scope: {
          kind: "included",
          barangays: [
            barangay({ name: "Asin", confidence: "high" }),
            barangay({ name: "Irisan", confidence: "medium" }),
          ],
        },
      },
      {
        ...resolution.municipalities[1],
        scope: {
          kind: "excluded",
          barangays: [barangay({ name: "Kept", confidence: "high" })],
        },
      },
    ]);
    expect(held).toEqual(["Low Mention", "Held Brgy"]);
  });

  it("drops a municipality when every barangay is low without widening its scope", () => {
    for (const kind of ["included", "excluded"] as const) {
      const resolution: AreaResolution = {
        municipalities: [
          municipality({
            name: "Town",
            confidence: "high",
            scope: {
              kind,
              barangays: [barangay({ name: "Low Brgy", confidence: "low" })],
            },
          }),
        ],
        unresolved: [],
      };

      const { accepted, held } = gateAiResolution(resolution);

      expect(accepted.municipalities).toEqual([]);
      expect(held).toEqual(["Low Brgy"]);
    }
  });
});

describe("placeAdvisories with gated AI answers", () => {
  let store: InMemoryOutageStore;

  beforeEach(() => {
    store = new InMemoryOutageStore();
  });

  async function saveAnswer(area: string, resolution: AreaResolution) {
    await store.saveResolution({
      key: resolutionKey(area, "FEEDER_03"),
      resolution,
      provider: "openrouter",
      model: "test/model",
      attempts: 1,
      tokens: 1,
      cost: 0,
      durationMs: 1,
      resolvedAt: now,
    });
  }

  async function place(area: string) {
    await store.upsertAdvisories([advisory({ area })]);
    return placeAdvisories(store, reference, pairs, [
      { advisory: advisory({ area }), flags },
    ]);
  }

  it("falls back to the feeder when the saved answer is only low confidence", async () => {
    const area = "Zzyzx Heights";
    await saveAnswer(area, {
      municipalities: [
        municipality({
          name: "Maybe Town",
          confidence: "low",
          scope: {
            kind: "included",
            barangays: [
              barangay({
                name: "Uncertain",
                mention: "Zzyzx Heights",
                confidence: "low",
              }),
            ],
          },
        }),
      ],
      unresolved: [],
    });

    const [outage] = await place(area);

    expect(outage.placedBy).toBe("feeder");
    expect(outage.municipalities.length).toBeGreaterThan(0);
    const placed = outage.municipalities.flatMap((m) =>
      m.scope.kind === "included" ? m.scope.barangays : [],
    );
    expect(placed.map((b) => b.pcode)).toEqual(["1430300002"]);
    expect(outage.unresolved).toContain("Zzyzx Heights");
  });

  it("keeps held low-confidence names when the gated AI answer falls back to the feeder", async () => {
    const area = "Zzyzx Heights, Atlantis";
    await saveAnswer(area, {
      municipalities: [
        municipality({
          name: "Maybe Town",
          confidence: "low",
          scope: {
            kind: "included",
            barangays: [
              barangay({
                name: "Uncertain",
                mention: "Zzyzx Heights",
                confidence: "low",
              }),
            ],
          },
        }),
      ],
      unresolved: ["Atlantis"],
    });

    const [outage] = await place(area);

    expect(outage.placedBy).toBe("feeder");
    expect(outage.unresolved).toContain("Zzyzx Heights");
    expect(outage.unresolved).toContain("Atlantis");
    expect(new Set(outage.unresolved).size).toBe(outage.unresolved.length);
  });

  it("normalizes legacy PH14 pcodes in saved AI answers", async () => {
    const area = "Zzyzx Heights";
    await saveAnswer(area, {
      municipalities: [
        municipality({
          name: "Baguio City",
          pcode: "PH1401102",
          confidence: "high",
          scope: {
            kind: "included",
            barangays: [
              barangay({
                id: 14,
                name: "Asin Road",
                pcode: "PH1401102002",
                confidence: "high",
              }),
            ],
          },
        }),
      ],
      unresolved: [],
    });

    const [outage] = await place(area);

    expect(outage.placedBy).toBe("ai");
    expect(outage.municipalities[0]).toMatchObject({
      pcode: "1430300000",
      scope: {
        kind: "included",
        barangays: [{ pcode: "1430300002" }],
      },
    });
    expect(outage.aiPcodes).toContain("1430300002");
  });

  it("places only high and medium items when the saved answer mixes confidence", async () => {
    const area = "Zzyzx Heights";
    await saveAnswer(area, {
      municipalities: [
        municipality({
          name: "Baguio City",
          confidence: "high",
          scope: {
            kind: "included",
            barangays: [
              barangay({
                id: 14,
                name: "Asin Road",
                pcode: "1430300002",
                confidence: "high",
              }),
              barangay({
                id: 61,
                name: "Irisan",
                pcode: "1430300050",
                confidence: "medium",
              }),
              barangay({
                id: 99,
                name: "Qqq Hill",
                mention: "Qqq Heights",
                pcode: "1430300999",
                confidence: "low",
              }),
            ],
          },
        }),
        municipality({ name: "Maybe Town", confidence: "low" }),
      ],
      unresolved: [],
    });

    const [outage] = await place(area);

    expect(outage.placedBy).toBe("ai");
    expect(outage.municipalities).toHaveLength(1);
    const placed = outage.municipalities[0].scope;
    expect(placed.kind === "included" && placed.barangays).toMatchObject([
      { name: "Asin Road", confidence: "high" },
      { name: "Irisan", confidence: "medium" },
    ]);
    expect(outage.unresolved).toEqual(["Qqq Heights", "Maybe Town"]);
  });

  it("keeps partial rules matches for a feederless utility", async () => {
    const utilityReference = buildUtilityReference("aleco");
    const area = "Camalig: Anoling, Zzyzx Heights";
    const adv = advisory({
      utilityId: "aleco",
      feeder: null,
      feederRaw: "",
      area,
    });
    await store.upsertAdvisories([adv]);

    const [outage] = await placeAdvisories(
      store,
      utilityReference,
      [],
      [{ advisory: adv, flags }],
    );

    expect(outage.placedBy).toBe("rules");
    expect(outage.unresolved).toEqual(["Zzyzx Heights"]);
    const placed = outage.municipalities.flatMap((m) =>
      m.scope.kind === "included" ? m.scope.barangays : [],
    );
    expect(placed.map((b) => b.pcode)).toEqual(["0500502001"]);
  });

  it("places a bare municipality advisory for a feederless utility", async () => {
    const utilityReference = buildUtilityReference("aleco");
    const adv = advisory({
      utilityId: "aleco",
      feeder: null,
      feederRaw: "",
      area: "Camalig",
    });
    await store.upsertAdvisories([adv]);

    const [outage] = await placeAdvisories(
      store,
      utilityReference,
      [],
      [{ advisory: adv, flags }],
    );

    expect(outage).toMatchObject({
      placedBy: "rules",
      unresolved: [],
      municipalities: [
        {
          id: 500502000,
          name: "Camalig",
          pcode: "0500502000",
          confidence: "high",
          scope: { kind: "whole" },
        },
      ],
    });
  });

  it("still places rules-matched barangays when the AI answer is low confidence", async () => {
    const area = "Baguio City: Asin Road, Zzyzx Heights";
    await saveAnswer(area, {
      municipalities: [
        municipality({
          name: "Baguio City",
          confidence: "high",
          scope: {
            kind: "included",
            barangays: [
              barangay({
                name: "Zzyzx",
                mention: "Zzyzx Heights",
                confidence: "low",
              }),
            ],
          },
        }),
      ],
      unresolved: [],
    });

    const [outage] = await place(area);

    expect(outage.placedBy).toBe("ai");
    expect(outage.unresolved).toContain("Zzyzx Heights");
    const placed = outage.municipalities.flatMap((m) =>
      m.scope.kind === "included" ? m.scope.barangays : [],
    );
    expect(placed.map((b) => b.pcode)).toEqual(["1430300002"]);
  });
});

function affectedOf(outage: {
  municipalities: {
    pcode?: string;
    scope:
      | { kind: "whole" | "partial" }
      | {
          kind: "included" | "excluded";
          barangays: { pcode?: string; scope: unknown }[];
        };
  }[];
}): Record<string, unknown> {
  const affected: Record<string, unknown> = {};
  for (const municipality of outage.municipalities) {
    if (municipality.scope.kind === "included") {
      for (const barangay of municipality.scope.barangays) {
        if (barangay.pcode) affected[barangay.pcode] = barangay.scope;
      }
      continue;
    }
    if (!municipality.pcode) continue;
    affected[municipality.pcode] =
      municipality.scope.kind === "excluded"
        ? {
            kind: "excluded",
            areas: municipality.scope.barangays.map((b) => b.pcode),
          }
        : { kind: municipality.scope.kind };
  }
  return affected;
}

describe("pre-computed placements", () => {
  const placedAt = new Date("2026-12-30T01:00:00Z");
  const flags = { ongoing: true, resolvedRecently: false };

  it("computePlacements matches placeAdvisories for rules, AI, and feeder placements", async () => {
    const store = new InMemoryOutageStore();
    const area = "Baguio City: Asin, Zzyzx Heights";
    await store.saveResolution({
      key: resolutionKey(area, "FEEDER_03"),
      resolution: {
        municipalities: [
          municipality({
            id: 1401102,
            name: "Baguio City",
            pcode: "1430300000",
            scope: {
              kind: "included",
              barangays: [
                barangay({
                  id: 14,
                  name: "Asin",
                  pcode: "1430300002",
                  confidence: "medium",
                }),
                barangay({
                  id: 15,
                  name: "Irisan",
                  pcode: "1430300050",
                  confidence: "medium",
                }),
              ],
            },
          }),
        ],
        unresolved: ["Faraway"],
      },
      provider: "test",
      model: "test",
      attempts: 1,
      tokens: 0,
      cost: 0,
      durationMs: 0,
      resolvedAt: placedAt,
    });
    const advisories = [
      advisory({ id: 201, area: "Baguio City: Asin" }),
      advisory({ id: 202, area }),
      advisory({ id: 203, area: "Zzyzx Heights" }),
    ];
    const items = advisories.map((item) => ({ advisory: item, flags }));
    const placed = await placeAdvisories(store, reference, pairs, items);
    const placements = await computePlacements(
      store,
      reference,
      pairs,
      advisories,
      placedAt,
    );

    expect(placements).toHaveLength(advisories.length);
    placements.forEach((placement, index) => {
      const outage = placed[index];
      expect(placement).toMatchObject({
        utilityId: "beneco",
        kind: outage.kind,
        id: outage.outageId,
        areaKey: resolutionKey(
          advisories[index].area,
          advisories[index].feeder,
        ),
        gazetteerVersion: reference.matcher.version(),
        rulesVersion: MATCHING_RULES_VERSION,
        placedBy: outage.placedBy,
        affected: affectedOf(outage),
        unresolved: outage.unresolved,
        updatedAt: placedAt,
      });
      expect(placement.aiPcodes).toEqual(outage.aiPcodes);
      expect(placement.resolution).toEqual({
        municipalities: outage.municipalities,
        unresolved: outage.unresolved,
      });
      expect(placement.rulesComplete).toBe(
        matchAdvisory(reference, advisories[index])?.complete === true,
      );
    });
    expect(placements.map((p) => p.placedBy)).toEqual([
      "rules",
      "ai",
      "feeder",
    ]);
    expect(placements[0].affected).toEqual({
      "1430300002": { kind: "whole" },
    });
    expect(placements[2].affected).toEqual({
      "1430300002": { kind: "partial" },
    });
  });

  it("recomputes live instead of reusing a stored placement", async () => {
    const store = new InMemoryOutageStore();
    const item = advisory({ id: 231, area: "Baguio City: Asin" });
    await store.upsertAdvisories([item]);
    const [fresh] = await computePlacements(
      store,
      reference,
      pairs,
      [item],
      placedAt,
    );
    await store.savePlacements([
      {
        ...fresh,
        placedBy: "feeder",
        affected: { "1430300002": { kind: "partial" } },
        resolution: { municipalities: [], unresolved: ["wrong"] },
        rulesComplete: false,
      },
    ]);

    const [recomputed] = await computePlacements(
      store,
      reference,
      pairs,
      [item],
      placedAt,
    );

    expect(recomputed).toEqual(fresh);
    expect(recomputed.placedBy).toBe("rules");
    expect(recomputed.rulesComplete).toBe(true);
  });

  it("matches live reach for partial-rules placements", async () => {
    const store = new InMemoryOutageStore();
    const aleco = buildUtilityReference("aleco");
    const item = advisory({
      id: 232,
      utilityId: "aleco",
      feeder: null,
      feederRaw: "",
      area: "Daraga: Alobo, Zzyzx",
    });
    const [placement] = await computePlacements(
      store,
      aleco,
      [],
      [item],
      placedAt,
    );
    const barangay = aleco.barangays.find(
      (candidate) => candidate.pcode === "0500503002",
    );
    if (!barangay) throw new Error("Alobo fixture missing");

    expect(placement.placedBy).toBe("rules");
    expect(placement.rulesComplete).toBe(false);
    expect(placementReach(aleco, placement, item, barangay)).toEqual(
      reachOf(aleco, item, barangay),
    );
    expect(reachOf(aleco, item, barangay)).toEqual({ kind: "unclear" });
  });

  it("reuses a saved placement without touching AreaMatcher", async () => {
    const store = new InMemoryOutageStore();
    const item = advisory({ id: 211, area: "Baguio City: Asin" });
    await store.upsertAdvisories([item]);
    const items = [{ advisory: item, flags }];
    const live = await placeAdvisories(store, reference, pairs, items);
    const [placement] = await computePlacements(
      store,
      reference,
      pairs,
      [item],
      placedAt,
    );
    await store.savePlacements([placement]);

    const withoutMatcher = {
      crosswalk: reference.crosswalk,
      barangays: reference.barangays,
      mappedFeeders: reference.mappedFeeders,
      get matcher(): never {
        throw new Error("AreaMatcher must not be used for a saved placement");
      },
    };
    const reused = await placeAdvisories(store, withoutMatcher, pairs, items);

    expect(reused).toEqual(live);
    expect(reused[0]?.placedBy).toBe("rules");
  });

  it("falls back to live matching when a placement is missing or stale", async () => {
    const store = new InMemoryOutageStore();
    const missing = advisory({ id: 221, area: "Baguio City: Asin" });
    await store.upsertAdvisories([missing]);
    const missingResult = await placeAdvisories(store, reference, pairs, [
      { advisory: missing, flags },
    ]);
    expect(missingResult[0]?.placedBy).toBe("rules");

    const [placement] = await computePlacements(
      store,
      reference,
      pairs,
      [missing],
      placedAt,
    );
    await store.savePlacements([placement]);

    const changed = advisory({ id: 221, area: "Zzyzx Heights" });
    await store.upsertAdvisories([changed]);
    const items = [{ advisory: changed, flags }];
    const live = await placeAdvisories(
      new InMemoryOutageStore(),
      reference,
      pairs,
      items,
    );
    const fallback = await placeAdvisories(store, reference, pairs, items);

    expect(fallback).toEqual(live);
    expect(fallback[0]?.placedBy).toBe("feeder");
    expect(fallback[0]?.municipalities).toEqual([
      expect.objectContaining({
        pcode: "1430300000",
        scope: expect.objectContaining({
          kind: "included",
          barangays: [
            expect.objectContaining({
              pcode: "1430300002",
              scope: { kind: "partial" },
            }),
          ],
        }),
      }),
    ]);
  });

  it("ignores saved placements from older matching rules and recomputes bare municipalities as whole", async () => {
    const store = new InMemoryOutageStore();
    const aleco = buildUtilityReference("aleco");
    const camalig = advisory({
      id: 241,
      utilityId: "aleco",
      feeder: null,
      feederRaw: "",
      area: "Camalig",
    });
    await store.upsertAdvisories([camalig]);
    const staleResolution: AreaResolution = {
      municipalities: [
        {
          id: 500502000,
          name: "Camalig",
          pcode: "0500502000",
          confidence: "high",
          scope: { kind: "partial" },
        },
      ],
      unresolved: [],
    };
    await store.savePlacements([
      {
        utilityId: "aleco",
        kind: camalig.kind,
        id: camalig.id,
        areaKey: resolutionKey(camalig.area, camalig.feeder),
        gazetteerVersion: "legacy000000",
        placedBy: "rules",
        affected: { "0500502000": { kind: "partial" } },
        resolution: staleResolution,
        rulesComplete: true,
        unresolved: [],
        updatedAt: placedAt,
      },
    ]);

    const [placed] = await placeAdvisories(
      store,
      aleco,
      [],
      [{ advisory: camalig, flags }],
    );
    expect(placed.municipalities).toEqual([
      expect.objectContaining({
        pcode: "0500502000",
        scope: { kind: "whole" },
      }),
    ]);
  });
});
