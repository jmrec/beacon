import { describe, expect, it } from "vitest";
import type { AreaResolution } from "../../resolver/area-types.ts";
import type { FeederBarangayPair } from "../adms/types.ts";
import type { Advisory } from "../advisory/types.ts";
import type { PairSet } from "../store/types.ts";
import {
  buildReference,
  matchAdvisory,
  ReferenceCache,
  reachOf,
  reachOfResolution,
  type ServedBarangay,
} from "./reach.ts";

const NOW = new Date("2026-12-29T04:00:00Z");

const pair = (
  feeder: string,
  barangayId: number,
  barangay: string,
): FeederBarangayPair => ({
  feeder,
  barangayId,
  barangay,
  municipality: "BAGUIO CITY",
});

const advisory = (overrides: Partial<Advisory>): Advisory => ({
  id: 1,
  kind: "unscheduled",
  state: "ongoing",
  feederRaw: "",
  feeder: null,
  area: "",
  reason: "repair",
  consumers: null,
  startsAt: new Date("2026-12-29T00:00:00Z"),
  endsAt: null,
  timesConsistent: true,
  ...overrides,
});

const pcodesOf = (match: ReturnType<typeof matchAdvisory>) =>
  (match?.resolution.municipalities ?? []).flatMap((municipality) =>
    municipality.scope.kind === "included"
      ? municipality.scope.barangays.flatMap((b) => (b.pcode ? [b.pcode] : []))
      : [],
  );

describe("ReferenceCache", () => {
  it("does not let a utility cache entry collide with the all-utilities entry", () => {
    const cache = new ReferenceCache();
    const pairs: PairSet = { pairs: [], refreshedAt: NOW };
    const beneco = cache.get(pairs, "beneco");
    const all = cache.getAll(pairs);
    expect(all.barangays.length).toBeGreaterThan(beneco.barangays.length);
    expect(cache.get(pairs, "beneco").barangays).toHaveLength(
      beneco.barangays.length,
    );
  });
});

describe("matchAdvisory with mapped feeders", () => {
  const pairs = [
    pair("FEEDER_03", 2, "Asin Road"),
    pair("FEEDER_04", 999_999, "Asin Road"),
  ];
  const reference = buildReference(pairs);

  it("uses the advisory feeder to disambiguate duplicate barangay names", () => {
    const match = matchAdvisory(
      reference,
      advisory({ feeder: "FEEDER_03", area: "Baguio City: Asin Road" }),
    );
    expect(match?.complete).toBe(true);
    expect(pcodesOf(match)).toEqual(["1430300002"]);
  });
});

describe("reachOfResolution", () => {
  const target: ServedBarangay = {
    id: 2,
    name: "Asin Road",
    benecoName: "Asin Road",
    municipality: "Baguio City",
    pcode: "1430300002",
    feeders: [],
  };
  const other: ServedBarangay = {
    ...target,
    id: 61,
    name: "Irisan",
    benecoName: "Irisan",
    pcode: "1430300050",
  };
  const resolution: AreaResolution = {
    municipalities: [
      {
        id: 1,
        name: "Baguio City",
        pcode: "1430300000",
        confidence: "high",
        scope: {
          kind: "excluded",
          barangays: [
            {
              id: 2,
              name: "Asin Road",
              pcode: "1430300002",
              confidence: "high",
              scope: { kind: "whole" },
            },
          ],
        },
      },
    ],
    unresolved: [],
  };

  it("treats excluded barangays as elsewhere and the rest as whole", () => {
    expect(reachOfResolution(resolution, target)).toEqual({
      kind: "elsewhere",
    });
    expect(reachOfResolution(resolution, other)).toEqual({
      kind: "named",
      scope: { kind: "whole" },
    });
  });
});

describe("reachOf with mapped feeders", () => {
  const pairs = [
    pair("FEEDER_03", 2, "Asin Road"),
    pair("FEEDER_04", 61, "Irisan"),
  ];
  const reference = buildReference(pairs);
  const asin = {
    id: 2,
    name: "Asin Road",
    benecoName: "Asin Road",
    municipality: "Baguio City",
    pcode: "1430300002",
    feeders: ["FEEDER_03"],
  };

  it("returns elsewhere when the barangay is not on the advisory feeder", () => {
    expect(
      reachOf(
        reference,
        advisory({ feeder: "FEEDER_04", area: "Baguio City: Asin Road" }),
        asin,
      ),
    ).toEqual({ kind: "elsewhere" });
  });
});
