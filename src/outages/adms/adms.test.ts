import { describe, expect, it } from "vitest";
import { toSnapshot } from "./adms-client.ts";
import { attributePairs } from "./attribution.ts";
import admsFixture from "./fixtures/adms-outage.json";
import mappingFixture from "./fixtures/barangay-mapping.json";
import { BenecoMappingClient } from "./mapping-client.ts";
import { admsResponseSchema, mappingResponseSchema } from "./schema.ts";
import type { FeederBarangayPair } from "./types.ts";

const FETCHED_AT = new Date("2026-11-27T00:00:00Z");

const snapshot = toSnapshot(admsResponseSchema.parse(admsFixture), FETCHED_AT);

function loadPairs(): Promise<FeederBarangayPair[]> {
  const rows = mappingResponseSchema.parse(mappingFixture);
  const client = new BenecoMappingClient({
    url: "http://test.invalid/map",
    fetch: async () => Response.json(rows),
  });
  return client.fetchPairs();
}

describe("toSnapshot", () => {
  it("collects feeders, barangays, footprint and the latest update time", () => {
    expect(snapshot.feederIds).toEqual([
      "FEEDER_02",
      "FEEDER_11",
      "FEEDER_12",
      "FEEDER_14",
    ]);
    expect(snapshot.barangays).toHaveLength(47);
    expect(snapshot.footprint?.type).toBe("MultiPolygon");
    expect(snapshot.updatedAt?.toISOString()).toBe("2026-09-02T01:08:09.740Z");
    expect(snapshot.fetchedAt).toBe(FETCHED_AT);
  });

  it("handles an empty feed", () => {
    const empty = toSnapshot({ features: [] }, FETCHED_AT);
    expect(empty).toMatchObject({
      footprint: null,
      updatedAt: null,
      feederIds: [],
      barangays: [],
    });
  });
});

describe("BenecoMappingClient", () => {
  it("splits comma-separated feeders into pairs", async () => {
    const pairs = await loadPairs();
    expect(pairs).toHaveLength(431);
    const wangal = pairs.filter((p) => p.barangay === "Wangal");
    expect(wangal.map((p) => p.feeder)).toEqual(["FEEDER_03A", "FEEDER_10"]);
  });
});

describe("attributePairs", () => {
  it("matches the sampled outage", async () => {
    const { out, feederUnknown } = attributePairs(snapshot, await loadPairs());
    expect(new Set(out.map((o) => o.pair.barangayId)).size).toBe(40);
    expect(out).toHaveLength(54);
    expect(feederUnknown).toHaveLength(7);
    expect(feederUnknown.find((b) => b.barangay === "Caponga")).toMatchObject({
      affectedConsumers: 917,
    });
  });

  it("keeps mapped barangays that ADMS does not list up", async () => {
    const { out } = attributePairs(snapshot, await loadPairs());
    const listed = new Set(snapshot.barangays.map((b) => b.barangay));
    expect(out.every((o) => listed.has(o.pair.barangay))).toBe(true);
  });

  it("only marks pairs whose feeder is out", () => {
    const pairs: FeederBarangayPair[] = [
      { feeder: "A", barangayId: 1, barangay: "Foo", municipality: "X" },
      { feeder: "B", barangayId: 1, barangay: "Foo", municipality: "X" },
    ];
    const result = attributePairs(
      {
        feederIds: ["B"],
        barangays: [
          {
            municipality: "x",
            barangay: " foo ",
            affectedConsumers: 3,
            overlapAreaM2: 1,
          },
        ],
      },
      pairs,
    );
    expect(result.out.map((o) => o.pair.feeder)).toEqual(["B"]);
    expect(result.feederUnknown).toEqual([]);
  });

  it("reports unmapped listed barangays as feeder unknown", () => {
    const result = attributePairs(
      {
        feederIds: ["A"],
        barangays: [
          {
            municipality: "Y",
            barangay: "Nowhere",
            affectedConsumers: 2,
            overlapAreaM2: 1,
          },
        ],
      },
      [],
    );
    expect(result.out).toEqual([]);
    expect(result.feederUnknown).toHaveLength(1);
  });
});
