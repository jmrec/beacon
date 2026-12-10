import { describe, expect, it } from "vitest";
import mappingFixture from "./fixtures/barangay-mapping.json";
import { BenecoMappingClient } from "./mapping-client.ts";
import { mappingResponseSchema } from "./schema.ts";
import type { FeederBarangayPair } from "./types.ts";

function loadPairs(): Promise<FeederBarangayPair[]> {
  const rows = mappingResponseSchema.parse(mappingFixture);
  const client = new BenecoMappingClient({
    url: "http://test.invalid/map",
    fetch: async () => Response.json(rows),
  });
  return client.fetchPairs();
}

describe("BenecoMappingClient", () => {
  it("splits comma-separated feeders into pairs", async () => {
    const pairs = await loadPairs();
    expect(pairs).toHaveLength(431);
    const wangal = pairs.filter((p) => p.barangay === "Wangal");
    expect(wangal.map((p) => p.feeder)).toEqual(["FEEDER_03A", "FEEDER_10"]);
  });
});
