import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MunicipalityAffect } from "../resolver/area-types.ts";
import { resolutionKey } from "../resolver/resolution-key.ts";
import mappingFixture from "./adms/fixtures/barangay-mapping.json";
import { BenecoMappingClient } from "./adms/mapping-client.ts";
import { mappingResponseSchema } from "./adms/schema.ts";
import type { Advisory } from "./advisory/types.ts";
import { AnalyticsService } from "./analytics.ts";
import { AreaMatcher } from "./areas/matcher.ts";
import { buildReference, buildUtilityReference } from "./areas/reach.ts";
import { OutageFeedService } from "./feed-service.ts";
import { barangayWindowInput } from "./outage.functions.ts";
import { dateTimeText, flagText } from "./outage-time.ts";
import { OverlayService } from "./overlay.ts";
import { computePlacements } from "./placement.ts";
import { InMemoryOutageStore } from "./store/memory-store.ts";
import { UptimeService } from "./uptime.ts";

const matcherSpy = vi.hoisted(() => ({ constructed: 0, matched: 0 }));

vi.mock("./areas/matcher.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./areas/matcher.ts")>();
  class TrackedAreaMatcher extends actual.AreaMatcher {
    constructor(...args: ConstructorParameters<typeof actual.AreaMatcher>) {
      super(...args);
      matcherSpy.constructed += 1;
    }

    override match(
      input: Parameters<InstanceType<typeof actual.AreaMatcher>["match"]>[0],
    ) {
      matcherSpy.matched += 1;
      return super.match(input);
    }
  }
  return { ...actual, AreaMatcher: TrackedAreaMatcher };
});

// These tests exercise the feeder path; BENECO itself is now a non-feeder source.
vi.mock("./utilities.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./utilities.ts")>();
  return {
    ...actual,
    getUtility: (id: string) => {
      const utility = actual.getUtility(id);
      return utility && id === "beneco"
        ? {
            ...utility,
            capabilities: { ...utility.capabilities, feeders: true },
          }
        : utility;
    },
  };
});

const NOW = new Date("2026-11-28T01:00:00Z");
const clock = { now: () => NOW };
const iso = (value: string) => new Date(value);

function advisory(overrides: Partial<Advisory>): Advisory {
  return {
    id: 1,
    kind: "unscheduled",
    state: "ongoing",
    feederRaw: "Feeder 3",
    feeder: "FEEDER_03",
    area: "Baguio City: Asin",
    reason: "Repair",
    consumers: null,
    startsAt: iso("2026-11-27T20:00:00Z"),
    endsAt: null,
    timesConsistent: true,
    ...overrides,
  };
}

const NO_BOUNDARY = {
  feeder: "FEEDER_05",
  barangayId: 9999,
  barangay: "Imaginary",
  municipality: "BAGUIO CITY",
};

async function addNoBoundaryBarangay(store: InMemoryOutageStore) {
  const set = await store.loadPairs();
  await store.savePairs({
    pairs: [...(set?.pairs ?? []), NO_BOUNDARY],
    refreshedAt: NOW,
  });
}

async function seededStore() {
  const store = new InMemoryOutageStore();
  const mapping = new BenecoMappingClient({
    url: "http://test.invalid/map",
    fetch: async () =>
      Response.json(mappingResponseSchema.parse(mappingFixture)),
  });
  await store.savePairs({
    pairs: await mapping.fetchPairs(),
    refreshedAt: NOW,
  });
  await store.extendCoverage(iso("2026-10-01T00:00:00Z"));
  return store;
}

describe("OverlayService", () => {
  let store: InMemoryOutageStore;
  let overlay: OverlayService;
  beforeEach(async () => {
    store = await seededStore();
    overlay = new OverlayService({ store, clock });
  });

  it("falls back to every barangay on the feeder when the area text is not understood", async () => {
    await store.upsertAdvisories([
      advisory({ id: 10, area: "Various areas near the substation" }),
    ]);
    const [outage] = await overlay.getOverlay("today");
    expect(outage).toMatchObject({
      key: "unscheduled:10",
      kind: "unscheduled",
      outageId: 10,
      ongoing: true,
      resolvedRecently: false,
    });
    const barangays = outage.municipalities.flatMap((m) =>
      m.scope.kind === "included" ? m.scope.barangays : [],
    );
    expect(barangays.length).toBeGreaterThan(10);
    expect(barangays.every((b) => b.pcode?.length === 10)).toBe(true);
    expect(barangays.every((b) => b.scope.kind === "partial")).toBe(true);
    expect(outage.municipalities.every((m) => m.pcode?.length === 10)).toBe(
      true,
    );
  });

  it("adds the saved AI answer to the names the rules read", async () => {
    const area = "Baguio City: Asin, Zzyzx Heights Irisan";
    await store.upsertAdvisories([advisory({ id: 15, area })]);
    await store.saveResolution({
      key: resolutionKey(area, "FEEDER_03"),
      resolution: {
        municipalities: [
          {
            id: 1401102,
            name: "Baguio City",
            pcode: "1430300000",
            confidence: "high",
            scope: {
              kind: "included",
              barangays: [
                {
                  id: 2,
                  name: "Asin",
                  pcode: "1430300002",
                  confidence: "high",
                  scope: { kind: "whole" },
                },
                {
                  id: 61,
                  name: "Irisan",
                  pcode: "1430300050",
                  confidence: "medium",
                  scope: { kind: "included", areas: ["Zzyzx Heights"] },
                },
              ],
            },
          },
        ],
        unresolved: [],
      },
      provider: "openrouter",
      model: "openai/gpt-6-luna",
      attempts: 1,
      tokens: 1000,
      cost: 0,
      durationMs: 1000,
      resolvedAt: NOW,
    });
    const [outage] = await overlay.getOverlay("today");
    expect(outage.placedBy).toBe("ai");
    const pcodes = outage.municipalities.flatMap((m) =>
      m.scope.kind === "included" ? m.scope.barangays.map((b) => b.pcode) : [],
    );
    expect(pcodes).toEqual(["1430300002", "1430300050"]);
    expect(outage.aiPcodes).toEqual(["1430300050"]);
  });

  describe("saved answers' unresolved names", () => {
    const irisan: MunicipalityAffect = {
      id: 1401102,
      name: "Baguio City",
      pcode: "1430300000",
      confidence: "high",
      scope: {
        kind: "included",
        barangays: [
          {
            id: 61,
            name: "Irisan",
            pcode: "1430300050",
            confidence: "medium",
            scope: { kind: "whole" },
          },
        ],
      },
    };
    async function withAnswer(area: string, unresolved: string[]) {
      await store.upsertAdvisories([advisory({ id: 16, area })]);
      await store.saveResolution({
        key: resolutionKey(area, "FEEDER_03"),
        resolution: { municipalities: [irisan], unresolved },
        provider: "openrouter",
        model: "openai/gpt-6-luna",
        attempts: 1,
        tokens: 1,
        cost: 0,
        durationMs: 1,
        resolvedAt: NOW,
      });
      const [outage] = await overlay.getOverlay("today");
      return outage;
    }

    it("keeps a name the matcher still cannot read", async () => {
      const outage = await withAnswer("Baguio City: Asin, Qqq Hill", [
        "Qqq Hill",
      ]);
      expect(outage.placedBy).toBe("ai");
      expect(outage.unresolved).toEqual(["Qqq Hill"]);
    });

    it("keeps a reworded name that overlaps one still unread", async () => {
      const outage = await withAnswer("Baguio City: Asin, Qqq Hill", [
        "Brgy. Qqq Hill (Sitio Ridge)",
      ]);
      expect(outage.unresolved).toEqual(["Brgy. Qqq Hill (Sitio Ridge)"]);
    });

    it("drops a name once BENECO's mapping makes the matcher read it", async () => {
      const set = await store.loadPairs();
      await store.savePairs({
        pairs: [
          ...(set?.pairs ?? []),
          {
            feeder: "FEEDER_03",
            barangayId: 9001,
            barangay: "Zzyzx Heights",
            municipality: "BAGUIO CITY",
          },
        ],
        refreshedAt: NOW,
      });
      const outage = await withAnswer(
        "Baguio City: Asin, Zzyzx Heights, Qqq Hill",
        ["Zzyzx Heights", "Qqq Hill"],
      );
      // The new pair has no boundary tile, so it is listed by the crosswalk's
      // wording, not as the AI's unresolved name.
      expect(outage.unresolved).toContain("Qqq Hill");
      expect(outage.unresolved).not.toContain("Zzyzx Heights");
    });
  });

  it("marks municipalities the AI added or widened, and not names both read", async () => {
    const area = "Baguio City: Asin, Zzyzx Heights";
    await store.upsertAdvisories([advisory({ id: 18, area })]);
    const aiMun = (
      id: number,
      pcode: string,
      scope: MunicipalityAffect["scope"],
    ): MunicipalityAffect => ({
      id,
      name: "AI town",
      pcode,
      confidence: "high",
      scope,
    });
    await store.saveResolution({
      key: resolutionKey(area, "FEEDER_03"),
      resolution: {
        municipalities: [
          aiMun(1401102, "1430300000", { kind: "whole" }),
          aiMun(1401199, "1401199000", { kind: "whole" }),
        ],
        unresolved: [],
      },
      provider: "openrouter",
      model: "openai/gpt-6-luna",
      attempts: 1,
      tokens: 1000,
      cost: 0,
      durationMs: 1000,
      resolvedAt: NOW,
    });
    const [outage] = await overlay.getOverlay("today");
    expect(outage.placedBy).toBe("ai");
    expect(outage.aiPcodes).toEqual(["1430300000", "1401199000"]);
  });

  it("marks how each outage was placed", async () => {
    await store.upsertAdvisories([
      advisory({ id: 16, area: "Baguio City: Asin" }),
      advisory({ id: 17, area: "Baguio City: Asin, Zzyzx Heights" }),
    ]);
    const placed = Object.fromEntries(
      (await overlay.getOverlay("today")).map((o) => [o.outageId, o.placedBy]),
    );
    expect(placed).toEqual({ 16: "rules", 17: "feeder" });
  });

  it("marks no barangay as AI-matched unless the AI added it", async () => {
    await store.upsertAdvisories([
      advisory({ id: 16, area: "Baguio City: Asin" }),
      advisory({ id: 17, area: "Baguio City: Asin, Zzyzx Heights" }),
    ]);
    const overlays = await overlay.getOverlay("today");
    expect(overlays.map((o) => o.aiPcodes)).toEqual([undefined, undefined]);
  });

  it("shades only the barangays named in the area text", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 12,
        feeder: "CIRCUIT_04",
        feederRaw: "Circuit 4",
        area: "Parts of Bangao, Buguias",
      }),
    ]);
    const [outage] = await overlay.getOverlay("today");
    expect(outage.unresolved).toEqual([]);
    expect(outage.municipalities).toHaveLength(1);
    expect(outage.municipalities[0]).toMatchObject({
      name: "Buguias",
      pcode: "1401105000",
      scope: {
        kind: "included",
        barangays: [
          { name: "Bangao", pcode: "1401105006", scope: { kind: "partial" } },
        ],
      },
    });
  });

  it("places a barangay pinned by an override", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 13,
        feeder: "FEEDER_05",
        area: "Baguio City: Sto. Nino-Slaughter Compound",
      }),
    ]);
    const [outage] = await overlay.getOverlay("today");
    expect(outage.unresolved).toEqual([]);
    expect(outage.municipalities).toMatchObject([
      {
        name: "Baguio City",
        pcode: "1430300000",
        scope: {
          kind: "included",
          barangays: [{ pcode: "1430300107", scope: { kind: "whole" } }],
        },
      },
    ]);
  });

  it("lists a named barangay with no boundary as unresolved", async () => {
    await addNoBoundaryBarangay(store);
    await store.upsertAdvisories([
      advisory({ id: 14, feeder: "FEEDER_05", area: "Baguio City: Imaginary" }),
    ]);
    const [outage] = await overlay.getOverlay("today");
    expect(outage.municipalities).toEqual([]);
    expect(outage.unresolved).toEqual(["Imaginary (Baguio City)"]);
  });

  it("marks a recently restored unscheduled advisory", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 11,
        state: "restored",
        startsAt: iso("2026-11-27T18:00:00Z"),
        endsAt: iso("2026-11-27T19:00:00Z"),
      }),
    ]);
    const [outage] = await overlay.getOverlay("today");
    expect(outage).toMatchObject({ ongoing: false, resolvedRecently: true });
  });

  it("treats scheduled advisories as downtime only inside their window", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 20,
        kind: "scheduled",
        state: "scheduled",
        startsAt: iso("2026-11-27T23:00:00Z"),
        endsAt: iso("2026-11-28T05:00:00Z"),
      }),
      advisory({
        id: 21,
        kind: "scheduled",
        state: "scheduled",
        startsAt: iso("2026-11-28T03:00:00Z"),
        endsAt: iso("2026-11-28T08:00:00Z"),
      }),
      advisory({
        id: 22,
        kind: "scheduled",
        state: "scheduled",
        startsAt: iso("2026-11-27T17:00:00Z"),
        endsAt: iso("2026-11-27T18:00:00Z"),
      }),
      advisory({
        id: 23,
        kind: "scheduled",
        state: "cancelled",
        startsAt: iso("2026-11-27T23:00:00Z"),
        endsAt: iso("2026-11-28T05:00:00Z"),
      }),
    ]);
    const outages = await overlay.getOverlay("today");
    expect(outages.map((o) => o.outageId)).toEqual([20, 21, 22]);
    expect(outages[0]).toMatchObject({
      ongoing: true,
      resolvedRecently: false,
    });
    expect(outages[1]).toMatchObject({
      ongoing: false,
      resolvedRecently: false,
      scheduled: true,
    });
    expect(outages[2]).toMatchObject({
      ongoing: false,
      resolvedRecently: true,
    });
  });

  it("does not shade withdrawn advisories", async () => {
    await store.upsertAdvisories([advisory({ id: 50, state: "withdrawn" })]);
    expect(await overlay.getOverlay("today")).toEqual([]);
  });

  it("keeps last week's advisories out of today's overlay", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 30,
        state: "restored",
        startsAt: iso("2026-11-17T01:00:00Z"),
        endsAt: iso("2026-11-17T02:00:00Z"),
      }),
    ]);
    expect(await overlay.getOverlay("today")).toEqual([]);
    expect(await overlay.getOverlay("this_week")).toEqual([]);
    expect(await overlay.getOverlay("last_week")).toHaveLength(1);
  });

  it("lists unmapped feeders and unmatched barangays as unresolved", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 40,
        feeder: null,
        feederRaw: "Kayapa Line",
        area: "Kayapa",
      }),
    ]);
    const [unmapped] = await overlay.getOverlay("today");
    expect(unmapped.municipalities).toEqual([]);
    expect(unmapped.unresolved).toEqual(["Kayapa"]);

    await addNoBoundaryBarangay(store);
    await store.upsertAdvisories([
      advisory({ id: 41, feeder: "FEEDER_05", area: "Various areas" }),
    ]);
    const outages = await overlay.getOverlay("today");
    const outage = outages.find((o) => o.outageId === 41);
    expect(outage?.unresolved).toContain("Imaginary (BAGUIO CITY)");
  });

  it("round-trips multi-barangay medium-confidence AI placements with toEqual", async () => {
    const area = "Buguias: Qqq, Zzyzx Ridge";
    const item = advisory({
      id: 63,
      feeder: "CIRCUIT_04",
      feederRaw: "Circuit 4",
      area,
    });
    await store.upsertAdvisories([item]);
    await store.saveResolution({
      key: resolutionKey(area, "CIRCUIT_04"),
      resolution: {
        municipalities: [
          {
            id: 1401105,
            name: "Buguias",
            pcode: "1401105000",
            confidence: "medium",
            scope: {
              kind: "included",
              barangays: [
                {
                  id: 236,
                  name: "Bangao",
                  mention: "Bangao Center",
                  pcode: "1401105006",
                  confidence: "medium",
                  scope: { kind: "partial" },
                },
                {
                  id: 237,
                  name: "Sebang",
                  mention: "Sebang Proper",
                  pcode: "1401105016",
                  confidence: "medium",
                  scope: { kind: "whole" },
                },
              ],
            },
          },
          {
            id: 1401111,
            name: "Mankayan",
            pcode: "1401111000",
            confidence: "medium",
            scope: {
              kind: "excluded",
              barangays: [
                {
                  id: 238,
                  name: "Palasaan",
                  mention: "Palasaan",
                  pcode: "1401111009",
                  confidence: "medium",
                  scope: { kind: "whole" },
                },
              ],
            },
          },
        ],
        unresolved: ["Zzyzx Ridge"],
      },
      provider: "test",
      model: "test",
      attempts: 1,
      tokens: 0,
      cost: 0,
      durationMs: 0,
      resolvedAt: NOW,
    });
    const live = await overlay.getOverlay("today");
    expect(live[0]?.placedBy).toBe("ai");
    expect(
      live[0]?.municipalities.map((municipality) => ({
        confidence: municipality.confidence,
        kind: municipality.scope.kind,
      })),
    ).toEqual([
      { confidence: "medium", kind: "included" },
      { confidence: "medium", kind: "excluded" },
    ]);
    const pairs = (await store.loadPairs())?.pairs ?? [];
    await store.savePlacements(
      await computePlacements(store, buildReference(pairs), pairs, [item], NOW),
    );
    const saved = await new OverlayService({ store, clock }).getOverlay(
      "today",
    );
    expect(saved).toEqual(live);
  });

  it("round-trips ALECO partial-rules overlay and uptime with toEqual", async () => {
    await store.extendCoverage(iso("2026-11-01T00:00:00Z"), "aleco");
    const item = advisory({
      id: 64,
      utilityId: "aleco",
      feeder: null,
      feederRaw: "",
      area: "Daraga: Alobo, Zzyzx",
    });
    await store.upsertAdvisories([item]);
    const liveOverlay = await new OverlayService({
      store,
      clock,
    }).getOverlay("today", "aleco");
    const liveUptime = await new UptimeService({
      store,
      clock,
    }).getBarangayUptime("24h", "0500503002", "aleco");
    expect(liveOverlay[0]?.placedBy).toBe("rules");
    expect(liveUptime?.notices.map((notice) => notice.reach)).toEqual([
      { kind: "unclear" },
    ]);
    await store.savePlacements(
      await computePlacements(
        store,
        buildUtilityReference("aleco"),
        [],
        [item],
        NOW,
      ),
    );
    const savedOverlay = await new OverlayService({
      store,
      clock,
    }).getOverlay("today", "aleco");
    const savedUptime = await new UptimeService({
      store,
      clock,
    }).getBarangayUptime("24h", "0500503002", "aleco");
    expect(savedOverlay).toEqual(liveOverlay);
    expect(savedUptime).toEqual(liveUptime);
  });

  it("ignores stale pre-rulesVersion placements on Overlay and Uptime reads", async () => {
    await store.extendCoverage(iso("2026-11-01T00:00:00Z"), "aleco");
    const item = advisory({
      id: 641,
      utilityId: "aleco",
      feeder: null,
      feederRaw: "",
      area: "Camalig",
    });
    await store.upsertAdvisories([item]);
    await store.savePlacements([
      {
        utilityId: "aleco",
        kind: item.kind,
        id: item.id,
        areaKey: resolutionKey(item.area, item.feeder),
        gazetteerVersion: "legacy000000",
        placedBy: "rules",
        affected: { "0500502000": { kind: "partial" } },
        resolution: {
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
        },
        rulesComplete: true,
        unresolved: [],
        updatedAt: NOW,
      },
    ]);

    const overlay = await new OverlayService({ store, clock }).getOverlay(
      "today",
      "aleco",
    );
    expect(overlay[0]?.municipalities).toEqual([
      expect.objectContaining({
        pcode: "0500502000",
        scope: { kind: "whole" },
      }),
    ]);

    const uptime = await new UptimeService({ store, clock }).getBarangayUptime(
      "24h",
      "0500502001",
      "aleco",
    );
    expect(uptime?.notices[0]?.reach).toEqual({
      kind: "named",
      scope: { kind: "whole" },
    });
  });

  it("constructs AreaMatcher only when a placement is missing or stale", async () => {
    const item = advisory({
      id: 65,
      feeder: "CIRCUIT_04",
      feederRaw: "Circuit 4",
      area: "Parts of Bangao, Buguias",
    });
    await store.upsertAdvisories([item]);
    matcherSpy.constructed = 0;
    matcherSpy.matched = 0;
    await new OverlayService({ store, clock }).getOverlay("today");
    expect(matcherSpy).toEqual({ constructed: 1, matched: 1 });

    const pairs = (await store.loadPairs())?.pairs ?? [];
    await store.savePlacements(
      await computePlacements(store, buildReference(pairs), pairs, [item], NOW),
    );
    await store.upsertAdvisories([
      advisory({ ...item, area: "Parts of Sebang, Buguias" }),
    ]);
    matcherSpy.constructed = 0;
    matcherSpy.matched = 0;
    await new OverlayService({ store, clock }).getOverlay("today");
    expect(matcherSpy).toEqual({ constructed: 1, matched: 1 });
  });

  it("constructs zero AreaMatchers for all-fresh Overlay, Analytics, and Uptime reads", async () => {
    const rules = advisory({
      id: 71,
      feeder: "CIRCUIT_04",
      feederRaw: "Circuit 4",
      area: "Parts of Bangao, Buguias",
    });
    const aiArea = "Buguias: Qqq, Zzyzx Ridge";
    const ai = advisory({
      id: 72,
      feeder: "CIRCUIT_04",
      feederRaw: "Circuit 4",
      area: aiArea,
    });
    const planned = advisory({
      id: 73,
      kind: "scheduled",
      state: "scheduled",
      feeder: "CIRCUIT_04",
      feederRaw: "Circuit 4",
      area: "Parts of Bangao, Buguias",
      startsAt: iso("2026-11-30T00:00:00Z"),
      endsAt: iso("2026-11-30T08:00:00Z"),
    });
    await store.upsertAdvisories([rules, ai, planned]);
    await store.saveResolution({
      key: resolutionKey(aiArea, "CIRCUIT_04"),
      resolution: {
        municipalities: [
          {
            id: 1401105,
            name: "Buguias",
            pcode: "1401105000",
            confidence: "medium",
            scope: {
              kind: "included",
              barangays: [
                {
                  id: 236,
                  name: "Bangao",
                  pcode: "1401105006",
                  confidence: "medium",
                  scope: { kind: "partial" },
                },
                {
                  id: 237,
                  name: "Sebang",
                  pcode: "1401105016",
                  confidence: "medium",
                  scope: { kind: "whole" },
                },
              ],
            },
          },
        ],
        unresolved: ["Zzyzx Ridge"],
      },
      provider: "test",
      model: "test",
      attempts: 1,
      tokens: 0,
      cost: 0,
      durationMs: 0,
      resolvedAt: NOW,
    });
    const pairs = (await store.loadPairs())?.pairs ?? [];
    await store.savePlacements(
      await computePlacements(
        store,
        buildReference(pairs),
        pairs,
        [rules, ai, planned],
        NOW,
      ),
    );
    matcherSpy.constructed = 0;
    matcherSpy.matched = 0;
    await new OverlayService({ store, clock }).getOverlay("today");
    await new AnalyticsService({ store, clock }).getAnalytics("7d");
    await new UptimeService({ store, clock }).getBarangayUptime(
      "24h",
      "1401105006",
    );
    expect(matcherSpy).toEqual({ constructed: 0, matched: 0 });
  });

  it("reuses saved placements without invoking AreaMatcher", async () => {
    const item = advisory({ id: 60, area: "Baguio City: Asin" });
    await store.upsertAdvisories([item]);
    const live = await overlay.getOverlay("today");
    const pairs = (await store.loadPairs())?.pairs ?? [];
    const reference = buildReference(pairs);
    await store.savePlacements(
      await computePlacements(store, reference, pairs, [item], NOW),
    );
    const match = vi
      .spyOn(AreaMatcher.prototype, "match")
      .mockImplementation(() => {
        throw new Error("AreaMatcher must not run for a saved placement");
      });
    try {
      const saved = await new OverlayService({ store, clock }).getOverlay(
        "today",
      );
      expect(saved).toEqual(live);
      expect(saved[0]?.placedBy).toBe("rules");
    } finally {
      match.mockRestore();
    }
  });
});

describe("twin advisories", () => {
  const plan = advisory({
    id: 55385,
    kind: "scheduled",
    state: "scheduled",
    consumers: 186,
    startsAt: iso("2026-11-28T00:00:00Z"),
    endsAt: iso("2026-11-28T08:00:00Z"),
  });
  const report = advisory({ id: 69295, startsAt: iso("2026-11-28T00:30:00Z") });
  let store: InMemoryOutageStore;
  beforeEach(async () => {
    store = await seededStore();
    await store.upsertAdvisories([plan, report]);
  });

  it("shows one overlay entry, the scheduled one, as ongoing", async () => {
    const outages = await new OverlayService({ store, clock }).getOverlay(
      "today",
    );
    expect(outages.map((o) => o.key)).toEqual(["scheduled:55385"]);
    expect(outages[0].ongoing).toBe(true);
  });

  it("lists one entry: scheduled, currently ongoing", async () => {
    const feed = await new OutageFeedService({ store, clock }).getFeed("today");
    expect(feed.unscheduled).toEqual([]);
    expect(feed.scheduled).toHaveLength(1);
    expect(feed.scheduled[0]).toMatchObject({
      id: 55385,
      kind: "scheduled",
      consumers: 186,
      status: { kind: "scheduled", state: "ongoing" },
    });
    expect(dateTimeText(feed.scheduled[0].startsAt)).toBe("Nov 28, 8:00 AM");
    expect(dateTimeText(feed.scheduled[0].endsAt)).toBe("Nov 28, 4:00 PM");
  });

  it("shows both again once the outage outlasts the schedule", async () => {
    const later = { now: () => iso("2026-11-28T12:00:00Z") };
    const feed = await new OutageFeedService({ store, clock: later }).getFeed(
      "today",
    );
    expect(feed.unscheduled.map((o) => o.id)).toEqual([69295]);
    expect(feed.scheduled[0].status.state).toBe("completed");
  });
});

describe("OutageFeedService", () => {
  let store: InMemoryOutageStore;
  let feedService: OutageFeedService;
  beforeEach(async () => {
    store = await seededStore();
    feedService = new OutageFeedService({ store, clock });
  });

  it("derives scheduled status from the window", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 1,
        kind: "scheduled",
        state: "scheduled",
        startsAt: iso("2026-11-28T10:00:00Z"),
        endsAt: iso("2026-11-28T14:00:00Z"),
      }),
      advisory({
        id: 2,
        kind: "scheduled",
        state: "scheduled",
        startsAt: iso("2026-11-27T02:00:00Z"),
        endsAt: iso("2026-11-27T06:00:00Z"),
        feeder: "CIRCUIT_04",
      }),
      advisory({
        id: 3,
        kind: "scheduled",
        state: "cancelled",
        startsAt: iso("2026-11-28T10:00:00Z"),
        endsAt: iso("2026-11-28T14:00:00Z"),
        feeder: "CIRCUIT_05",
      }),
    ]);
    const feed = await feedService.getFeed("this_week");
    const state = (id: number) =>
      feed.scheduled.find((o) => o.id === id)?.status.state;
    expect(state(1)).toBe("scheduled");
    expect(state(2)).toBe("completed");
    expect(state(3)).toBe("cancelled");
  });

  it("includes upcoming scheduled outages later in the period", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 4,
        kind: "scheduled",
        state: "scheduled",
        startsAt: iso("2026-11-29T01:00:00Z"),
        endsAt: iso("2026-11-29T09:00:00Z"),
      }),
    ]);
    expect(
      (await feedService.getFeed("this_week")).scheduled.map((o) => o.id),
    ).toEqual([4]);
    expect((await feedService.getFeed("today")).scheduled).toEqual([]);
  });

  it("omits withdrawn advisories and describes unscheduled timing", async () => {
    await store.upsertAdvisories([
      advisory({ id: 5, state: "withdrawn" }),
      advisory({
        id: 6,
        state: "ongoing",
        startsAt: iso("2026-11-28T00:05:00Z"),
      }),
      advisory({
        id: 7,
        state: "restored",
        feeder: "CIRCUIT_04",
        startsAt: iso("2026-11-27T20:00:00Z"),
        endsAt: iso("2026-11-27T21:30:00Z"),
      }),
    ]);
    const { unscheduled } = await feedService.getFeed("today");
    expect(unscheduled.map((o) => o.id).sort()).toEqual([6, 7]);
    const six = unscheduled.find((o) => o.id === 6);
    const seven = unscheduled.find((o) => o.id === 7);
    expect(six).toMatchObject({
      startsAt: "2026-11-28T08:05:00+08:00",
      endsAt: null,
    });
    expect(seven).toMatchObject({
      startsAt: "2026-11-28T04:00:00+08:00",
      endsAt: "2026-11-28T05:30:00+08:00",
    });
    expect(dateTimeText(seven?.endsAt)).toBe("Nov 28, 5:30 AM");
  });

  it("flags an ongoing advisory the feed already marks restored", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 8,
        startsAt: iso("2026-11-28T00:05:00Z"),
        restoredAheadAt: iso("2026-11-28T03:00:00Z"),
      }),
    ]);
    const [outage] = (await feedService.getFeed("today")).unscheduled;
    expect(outage.status.state).toBe("ongoing");
    expect(outage.restoredAheadAt).toBe("2026-11-28T11:00:00+08:00");
    expect(flagText(outage)).toBe(
      "Feed marks this restored at Nov 28, 11:00 AM, which is still ahead; shown as ongoing.",
    );
  });
});

describe("range queries", () => {
  let store: InMemoryOutageStore;
  let overlay: OverlayService;
  let feedService: OutageFeedService;
  beforeEach(async () => {
    store = await seededStore();
    overlay = new OverlayService({ store, clock });
    feedService = new OutageFeedService({ store, clock });
  });

  it("includes notices on the inclusive PHT day boundaries", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 100,
        state: "restored",
        startsAt: iso("2026-11-27T15:00:00Z"),
        endsAt: iso("2026-11-27T15:59:59.999Z"),
      }),
      advisory({
        id: 101,
        state: "restored",
        feeder: "CIRCUIT_04",
        startsAt: iso("2026-11-27T16:00:00Z"),
        endsAt: iso("2026-11-27T17:00:00Z"),
      }),
    ]);

    expect(
      (
        await feedService.getFeed({ from: "2026-11-27", to: "2026-11-27" })
      ).unscheduled.map((o) => o.id),
    ).toEqual([100]);
    expect(
      (
        await feedService.getFeed({ from: "2026-11-28", to: "2026-11-28" })
      ).unscheduled.map((o) => o.id),
    ).toEqual([101]);
    expect(
      (await overlay.getOverlay({ from: "2026-11-27", to: "2026-11-27" })).map(
        (o) => o.outageId,
      ),
    ).toEqual([100]);
    expect(
      (await overlay.getOverlay({ from: "2026-11-28", to: "2026-11-28" })).map(
        (o) => o.outageId,
      ),
    ).toEqual([101]);
  });

  it("keeps an open-ended from range open for future scheduled notices", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 102,
        kind: "scheduled",
        state: "scheduled",
        startsAt: iso("2026-12-10T01:00:00Z"),
        endsAt: iso("2026-12-10T05:00:00Z"),
      }),
    ]);

    expect(
      (await feedService.getFeed({ from: "2026-11-28" })).scheduled.map(
        (o) => o.id,
      ),
    ).toEqual([102]);
    expect((await feedService.getFeed("today")).scheduled).toEqual([]);
    expect(
      (await overlay.getOverlay({ from: "2026-11-28" })).map((o) => o.key),
    ).toEqual(["scheduled:102"]);
    expect(await overlay.getOverlay("today")).toEqual([]);
  });

  it("keeps an open-ended to range open for past restored notices", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 103,
        state: "restored",
        startsAt: iso("2025-01-01T00:00:00Z"),
        endsAt: iso("2025-01-01T01:00:00Z"),
      }),
      advisory({
        id: 104,
        state: "restored",
        feeder: "CIRCUIT_04",
        startsAt: iso("2026-11-27T15:59:59.999Z"),
        endsAt: iso("2026-11-27T15:59:59.999Z"),
      }),
    ]);

    expect(
      (await feedService.getFeed({ to: "2026-11-27" })).unscheduled
        .map((o) => o.id)
        .sort(),
    ).toEqual([103, 104]);
    expect(
      (await overlay.getOverlay({ to: "2026-11-27" }))
        .map((o) => o.outageId)
        .sort(),
    ).toEqual([103, 104]);
    expect(
      (await feedService.getFeed({ to: "2026-11-26" })).unscheduled.map(
        (o) => o.id,
      ),
    ).toEqual([103]);
  });

  it("includes the whole safe store span for range=all", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 105,
        state: "restored",
        startsAt: iso("2020-01-01T00:00:00Z"),
        endsAt: iso("2020-01-01T01:00:00Z"),
      }),
      advisory({
        id: 106,
        kind: "scheduled",
        state: "scheduled",
        feeder: "CIRCUIT_04",
        startsAt: iso("2030-01-01T00:00:00Z"),
        endsAt: iso("2030-01-01T08:00:00Z"),
      }),
    ]);

    expect(
      (await feedService.getFeed({ range: "all" })).unscheduled.map(
        (o) => o.id,
      ),
    ).toEqual([105]);
    expect(
      (await feedService.getFeed({ range: "all" })).scheduled.map((o) => o.id),
    ).toEqual([106]);
    expect(
      (await overlay.getOverlay({ range: "all" }))
        .map((o) => o.outageId)
        .sort(),
    ).toEqual([105, 106]);
    expect((await feedService.getFeed("today")).unscheduled).toEqual([]);
    expect((await feedService.getFeed("today")).scheduled).toEqual([]);
  });
});

describe("utility isolation", () => {
  let store: InMemoryOutageStore;

  beforeEach(async () => {
    store = await seededStore();
    await store.upsertAdvisories([
      advisory({
        id: 1,
        utilityId: "beneco",
        area: "Baguio City: Asin",
        reason: "BENECO repair",
      }),
      advisory({
        id: 1,
        utilityId: "aleco",
        area: "Baguio City: Irisan",
        reason: "ALECO repair",
      }),
    ]);
  });

  it("OutageFeedService returns only each utility's outage", async () => {
    const feed = new OutageFeedService({ store, clock });
    const beneco = await feed.getFeed("today", "beneco");
    expect(beneco.unscheduled).toHaveLength(1);
    expect(beneco.unscheduled[0]).toMatchObject({
      id: 1,
      area: "Baguio City: Asin",
      purpose: "BENECO repair",
    });

    const aleco = await feed.getFeed("today", "aleco");
    expect(aleco.unscheduled).toHaveLength(1);
    expect(aleco.unscheduled[0]).toMatchObject({
      id: 1,
      area: "Baguio City: Irisan",
      purpose: "ALECO repair",
    });
  });

  it("OverlayService isolates same-id advisories and scopes keys", async () => {
    const overlay = new OverlayService({ store, clock });
    const beneco = await overlay.getOverlay("today", "beneco");
    expect(beneco).toHaveLength(1);
    expect(beneco[0]).toMatchObject({
      key: "unscheduled:1",
      outageId: 1,
    });

    const aleco = await overlay.getOverlay("today", "aleco");
    expect(aleco).toHaveLength(1);
    expect(aleco[0]).toMatchObject({
      key: "aleco:unscheduled:1",
      outageId: 1,
    });
  });
});

describe("UptimeService", () => {
  let store: InMemoryOutageStore;
  let uptime: UptimeService;
  beforeEach(async () => {
    store = await seededStore();
    uptime = new UptimeService({ store, clock });
  });

  const feeder = (
    report: Awaited<ReturnType<UptimeService["getUptime"]>>,
    id: string,
  ) => {
    const row = report.feeders.find((f) => f.feeder === id);
    if (!row) throw new Error(`no row for ${id}`);
    return row;
  };

  it("gives every mapped feeder a full row of bars", async () => {
    const report = await uptime.getUptime("24h");
    expect(report.feeders.length).toBe(25);
    expect(report.pairs).toHaveLength(431);
    for (const row of report.feeders) {
      expect(row.bars).toHaveLength(24);
      expect(row.uptimePct).toBe(100);
    }
    expect(report.bucketMs).toBe(3_600_000);
    expect(report.to).toEqual(NOW);
  });

  it("lists each barangay once with its pcode and feeders", async () => {
    const barangays = await uptime.listBarangays();
    expect(barangays).toHaveLength(267);
    expect(barangays.find((b) => b.id === 236)).toEqual({
      id: 236,
      name: "Palasaan",
      benecoName: "Suyoc",
      municipality: "Mankayan",
      pcode: "1401111009",
      feeders: ["CIRCUIT_04", "CIRCUIT_05"],
    });
  });

  it("marks outage bars and computes uptime from downtime", async () => {
    await store.upsertAdvisories([advisory({ id: 1 })]);
    const row = feeder(await uptime.getUptime("24h"), "FEEDER_03");
    expect(row.bars.filter((b) => b.state === "outage")).toHaveLength(5);
    expect(row.downtimeMs).toBe(5 * 3_600_000);
    expect(row.uptimePct).toBeCloseTo((19 / 24) * 100, 5);
    expect(row.outages).toBe(1);
    expect(feeder(await uptime.getUptime("24h"), "FEEDER_01").uptimePct).toBe(
      100,
    );
  });

  it("counts scheduled advisories only inside their window", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 2,
        kind: "scheduled",
        state: "scheduled",
        startsAt: iso("2026-11-27T23:00:00Z"),
        endsAt: iso("2026-11-28T05:00:00Z"),
      }),
      advisory({
        id: 3,
        kind: "scheduled",
        state: "cancelled",
        feeder: "FEEDER_04",
        startsAt: iso("2026-11-27T10:00:00Z"),
        endsAt: iso("2026-11-27T12:00:00Z"),
      }),
    ]);
    const report = await uptime.getUptime("24h");
    expect(feeder(report, "FEEDER_03").downtimeMs).toBe(2 * 3_600_000);
    expect(feeder(report, "FEEDER_04").downtimeMs).toBe(0);
  });

  it("lists upcoming planned advisories apart from downtime", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 4,
        kind: "scheduled",
        state: "scheduled",
        consumers: 12,
        startsAt: iso("2026-11-29T01:00:00Z"),
        endsAt: iso("2026-11-29T09:00:00Z"),
      }),
    ]);
    const report = await uptime.getUptime("24h");
    expect(report.planned.map((p) => p.id)).toEqual([4]);
    expect(report.planned[0].consumers).toBe(12);
    expect(feeder(report, "FEEDER_03").downtimeMs).toBe(0);
  });

  it("treats time before coverage as no data and excludes it from uptime", async () => {
    const fresh = new InMemoryOutageStore();
    await fresh.savePairs({
      pairs: (await store.loadPairs())?.pairs ?? [],
      refreshedAt: NOW,
    });
    await fresh.extendCoverage(iso("2026-11-27T13:00:00Z"));
    const row = feeder(
      await new UptimeService({ store: fresh, clock }).getUptime("24h"),
      "FEEDER_03",
    );
    expect(row.bars.filter((b) => b.state === "no_data")).toHaveLength(12);
    expect(row.bars.filter((b) => b.state === "powered")).toHaveLength(12);
    expect(row.uptimePct).toBe(100);
  });

  it("keeps a known outage visible before coverage began", async () => {
    const fresh = new InMemoryOutageStore();
    await fresh.extendCoverage(iso("2026-11-27T13:00:00Z"));
    await fresh.upsertAdvisories([
      advisory({
        id: 5,
        state: "restored",
        startsAt: iso("2026-11-27T05:00:00Z"),
        endsAt: iso("2026-11-27T07:00:00Z"),
      }),
    ]);
    const row = feeder(
      await new UptimeService({ store: fresh, clock }).getUptime("24h"),
      "FEEDER_03",
    );
    expect(row.bars.some((b) => b.state === "outage")).toBe(true);
    expect(row.uptimePct).not.toBeNull();
  });

  it("reports no data and no percentage before any poll", async () => {
    const empty = new InMemoryOutageStore();
    await empty.savePairs({
      pairs: (await store.loadPairs())?.pairs ?? [],
      refreshedAt: NOW,
    });
    const row = feeder(
      await new UptimeService({ store: empty, clock }).getUptime("24h"),
      "FEEDER_03",
    );
    expect(row.bars.every((b) => b.state === "no_data")).toBe(true);
    expect(row.uptimePct).toBeNull();
  });

  it("flips a bar to no data only when gaps cover half of it", async () => {
    const at = (m: number) => new Date(NOW.getTime() - m * 60_000);
    await store.recordGap({ at: at(95), source: "advisories", reason: "a" });
    let row = feeder(await uptime.getUptime("24h"), "FEEDER_01");
    expect(row.bars.every((b) => b.state === "powered")).toBe(true);

    for (const minutes of [80, 85, 90, 100, 105, 110, 115]) {
      await store.recordGap({
        at: at(minutes),
        source: "advisories",
        reason: String(minutes),
      });
    }
    row = feeder(await uptime.getUptime("24h"), "FEEDER_01");
    expect(row.bars.filter((b) => b.state === "no_data")).toHaveLength(1);
  });

  it("treats a bar as no data when gaps cover exactly half of it", async () => {
    const fresh = new InMemoryOutageStore();
    await fresh.savePairs({
      pairs: (await store.loadPairs())?.pairs ?? [],
      refreshedAt: NOW,
    });
    await fresh.extendCoverage(iso("2026-10-01T00:00:00Z"));
    for (const minutes of [120, 115, 110, 105, 100, 95, 90]) {
      await fresh.recordGap({
        at: new Date(NOW.getTime() - minutes * 60_000),
        source: "advisories",
        reason: String(minutes),
      });
    }
    const row = feeder(
      await new UptimeService({ store: fresh, clock }).getUptime("24h"),
      "FEEDER_01",
    );
    const bar = row.bars.find(
      (b) => b.start.toISOString() === "2026-11-27T23:00:00.000Z",
    );
    expect(bar?.state).toBe("no_data");
  });

  it("stops an ended scheduled outage at its end rather than now", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 9,
        kind: "scheduled",
        state: "scheduled",
        startsAt: iso("2026-11-27T21:00:00Z"),
        endsAt: iso("2026-11-27T23:00:00Z"),
      }),
    ]);
    const row = feeder(await uptime.getUptime("24h"), "FEEDER_03");
    expect(row.downtimeMs).toBe(2 * 3_600_000);
  });

  it("lists outages on unmapped feeders separately", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 6,
        feeder: null,
        feederRaw: "Kayapa Line",
        area: "Kayapa",
      }),
    ]);
    const report = await uptime.getUptime("24h");
    expect(report.unmapped).toMatchObject([
      { id: 6, feederRaw: "Kayapa Line", area: "Kayapa" },
    ]);
    expect(report.feeders.every((f) => f.downtimeMs === 0)).toBe(true);
  });

  it("does not count withdrawn advisories as downtime", async () => {
    await store.upsertAdvisories([advisory({ id: 8, state: "withdrawn" })]);
    const report = await uptime.getUptime("24h");
    expect(feeder(report, "FEEDER_03")).toMatchObject({
      downtimeMs: 0,
      uptimePct: 100,
    });
  });

  it("skips advisories whose times contradict each other", async () => {
    await store.upsertAdvisories([
      advisory({
        id: 7,
        state: "restored",
        startsAt: iso("2026-11-27T12:00:00Z"),
        endsAt: iso("2026-11-27T03:00:00Z"),
        timesConsistent: false,
      }),
    ]);
    const report = await uptime.getUptime("24h");
    expect(feeder(report, "FEEDER_03").downtimeMs).toBe(0);
  });
});

describe("UptimeService per barangay", () => {
  const BANGAO = "1401105006";
  const HOUR = 3_600_000;
  let store: InMemoryOutageStore;
  let uptime: UptimeService;
  beforeEach(async () => {
    store = await seededStore();
    uptime = new UptimeService({ store, clock });
  });

  const onCircuit4 = (overrides: Partial<Advisory>) =>
    advisory({ feeder: "CIRCUIT_04", feederRaw: "Circuit 4", ...overrides });

  it("counts only notices that name the barangay", async () => {
    await store.upsertAdvisories([
      onCircuit4({ id: 1, area: "Parts of Bangao, Buguias" }),
      onCircuit4({
        id: 2,
        area: "Parts of Sebang, Buguias",
        state: "restored",
        startsAt: iso("2026-11-27T10:00:00Z"),
        endsAt: iso("2026-11-27T12:00:00Z"),
      }),
      advisory({ id: 3, area: "Baguio City: Asin" }),
    ]);
    const report = await uptime.getBarangayUptime("24h", BANGAO);
    expect(report?.barangay.name).toBe("Bangao");
    expect(report?.notices.map((n) => [n.id, n.reach])).toEqual([
      [1, { kind: "named", scope: { kind: "partial" } }],
    ]);
    expect(report?.outages).toBe(1);
    expect(report?.possibleOutages).toBe(0);
    expect(report?.downtimeMs).toBe(5 * HOUR);
    expect(report?.uptimePct).toBeCloseTo((19 / 24) * 100, 5);
    expect(report?.bars.filter((b) => b.state === "outage")).toHaveLength(5);
  });

  it("shows unclear notices as possible outages, left out of the uptime", async () => {
    await store.upsertAdvisories([
      onCircuit4({
        id: 4,
        area: "Various areas near the substation",
        state: "restored",
        startsAt: iso("2026-11-27T10:00:00Z"),
        endsAt: iso("2026-11-27T12:00:00Z"),
      }),
    ]);
    const report = await uptime.getBarangayUptime("24h", BANGAO);
    expect(report?.notices.map((n) => n.reach.kind)).toEqual(["unclear"]);
    expect(report?.outages).toBe(0);
    expect(report?.possibleOutages).toBe(1);
    expect(report?.downtimeMs).toBe(0);
    expect(report?.uptimePct).toBe(100);
    expect(report?.bars.filter((b) => b.state === "possible")).toHaveLength(2);
  });

  it("lists planned outages that name the barangay or are unclear", async () => {
    const planned = (id: number, area: string) =>
      onCircuit4({
        id,
        kind: "scheduled",
        state: "scheduled",
        area,
        startsAt: iso("2026-11-30T00:00:00Z"),
        endsAt: iso("2026-11-30T08:00:00Z"),
      });
    await store.upsertAdvisories([
      planned(10, "Parts of Bangao, Buguias"),
      planned(11, "Parts of Sebang, Buguias"),
      planned(12, "Various areas near the substation"),
    ]);
    const report = await uptime.getBarangayUptime("24h", BANGAO);
    expect(report?.planned.map((p) => [p.id, p.reach.kind])).toEqual([
      [10, "named"],
      [12, "unclear"],
    ]);
  });

  it("round-trips multi-barangay AI and rules notice reaches with toEqual", async () => {
    const rules = onCircuit4({
      id: 30,
      area: "Parts of Bangao, Buguias",
    });
    const aiArea = "Buguias: Qqq, Zzyzx Ridge";
    const ai = onCircuit4({ id: 31, area: aiArea });
    const planned = onCircuit4({
      id: 32,
      kind: "scheduled",
      state: "scheduled",
      area: "Parts of Bangao, Buguias",
      startsAt: iso("2026-11-30T00:00:00Z"),
      endsAt: iso("2026-11-30T08:00:00Z"),
    });
    await store.upsertAdvisories([rules, ai, planned]);
    await store.saveResolution({
      key: resolutionKey(aiArea, "CIRCUIT_04"),
      resolution: {
        municipalities: [
          {
            id: 1401105,
            name: "Buguias",
            pcode: "1401105000",
            confidence: "medium",
            scope: {
              kind: "included",
              barangays: [
                {
                  id: 236,
                  name: "Bangao",
                  pcode: "1401105006",
                  confidence: "medium",
                  scope: { kind: "partial" },
                },
                {
                  id: 237,
                  name: "Sebang",
                  pcode: "1401105016",
                  confidence: "medium",
                  scope: { kind: "whole" },
                },
              ],
            },
          },
        ],
        unresolved: ["Zzyzx Ridge"],
      },
      provider: "test",
      model: "test",
      attempts: 1,
      tokens: 0,
      cost: 0,
      durationMs: 0,
      resolvedAt: NOW,
    });
    const live = await uptime.getBarangayUptime("24h", BANGAO);
    expect(live?.notices.find((notice) => notice.id === 30)?.reach).toEqual({
      kind: "named",
      scope: { kind: "partial" },
    });
    expect(live?.notices.find((notice) => notice.id === 31)?.reach).toEqual({
      kind: "unclear",
    });
    const pairs = (await store.loadPairs())?.pairs ?? [];
    await store.savePlacements(
      await computePlacements(
        store,
        buildReference(pairs),
        pairs,
        [rules, ai, planned],
        NOW,
      ),
    );
    const saved = await new UptimeService({
      store,
      clock,
    }).getBarangayUptime("24h", BANGAO);
    expect(saved).toEqual(live);
  });

  it("falls back to live matching for missing and stale notice placements", async () => {
    const item = onCircuit4({
      id: 33,
      area: "Parts of Bangao, Buguias",
      state: "restored",
      startsAt: iso("2026-11-27T10:00:00Z"),
      endsAt: iso("2026-11-27T12:00:00Z"),
    });
    await store.upsertAdvisories([item]);
    const live = await uptime.getBarangayUptime("24h", BANGAO);
    matcherSpy.constructed = 0;
    matcherSpy.matched = 0;
    const missing = await new UptimeService({
      store,
      clock,
    }).getBarangayUptime("24h", BANGAO);
    expect(missing).toEqual(live);
    expect(missing?.notices).toHaveLength(1);
    expect(matcherSpy).toEqual({ constructed: 1, matched: 1 });

    const pairs = (await store.loadPairs())?.pairs ?? [];
    await store.savePlacements(
      await computePlacements(store, buildReference(pairs), pairs, [item], NOW),
    );
    const changed = onCircuit4({ ...item, area: "Parts of Sebang, Buguias" });
    await store.upsertAdvisories([changed]);
    const freshStore = await seededStore();
    await freshStore.upsertAdvisories([changed]);
    const freshLive = await new UptimeService({
      store: freshStore,
      clock,
    }).getBarangayUptime("24h", BANGAO);
    matcherSpy.constructed = 0;
    matcherSpy.matched = 0;
    const stale = await new UptimeService({
      store,
      clock,
    }).getBarangayUptime("24h", BANGAO);
    expect(stale).toEqual(freshLive);
    expect(stale?.notices).toEqual([]);
    expect(matcherSpy).toEqual({ constructed: 1, matched: 1 });
  });

  it("reuses saved placements for notice reach without invoking AreaMatcher", async () => {
    const item = onCircuit4({
      id: 20,
      area: "Parts of Bangao, Buguias",
      state: "restored",
      startsAt: iso("2026-11-27T10:00:00Z"),
      endsAt: iso("2026-11-27T12:00:00Z"),
    });
    await store.upsertAdvisories([item]);
    const live = await uptime.getBarangayUptime("24h", BANGAO);
    const pairs = (await store.loadPairs())?.pairs ?? [];
    const reference = buildReference(pairs);
    await store.savePlacements(
      await computePlacements(store, reference, pairs, [item], NOW),
    );
    const match = vi
      .spyOn(AreaMatcher.prototype, "match")
      .mockImplementation(() => {
        throw new Error("AreaMatcher must not run for a saved placement");
      });
    try {
      const saved = await new UptimeService({ store, clock }).getBarangayUptime(
        "24h",
        BANGAO,
      );
      expect(saved).toEqual(live);
      expect(saved?.notices.map((n) => n.reach)).toEqual([
        { kind: "named", scope: { kind: "partial" } },
      ]);
    } finally {
      match.mockRestore();
    }
  });

  it("returns null for a pcode outside BENECO's mapping", async () => {
    expect(await uptime.getBarangayUptime("24h", "9999999999")).toBeNull();
  });
});

describe("barangay uptime input", () => {
  it("accepts 10-digit PSGC and upgrades legacy PH14 pcodes", () => {
    expect(
      barangayWindowInput.parse({
        window: "7d",
        pcode: "1401102001",
        utilityId: "beneco",
      }),
    ).toEqual({ window: "7d", pcode: "1401102001", utilityId: "beneco" });
    expect(
      barangayWindowInput.parse({
        window: "7d",
        pcode: "PH1401102002",
        utilityId: "beneco",
      }),
    ).toEqual({ window: "7d", pcode: "1430300002", utilityId: "beneco" });
    expect(
      barangayWindowInput.parse({
        window: "7d",
        pcode: "PH1401102",
        utilityId: "beneco",
      }),
    ).toEqual({ window: "7d", pcode: "1430300000", utilityId: "beneco" });
  });

  it("rejects invalid pcodes", () => {
    for (const pcode of ["", "12345", "PH9999999999", "not-a-pcode"]) {
      expect(() =>
        barangayWindowInput.parse({ window: "7d", pcode }),
      ).toThrow();
    }
  });
});
