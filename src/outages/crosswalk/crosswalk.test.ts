import { describe, expect, it } from "vitest";
import { pcodeAtLevel } from "../../lib/psgc.ts";
import mappingFixture from "../adms/fixtures/barangay-mapping.json";
import { type BenecoBarangay, buildCrosswalk } from "./crosswalk.ts";
import tiles from "./tile-barangays.json";

const barangays: BenecoBarangay[] = mappingFixture.map((row) => ({
  barangayId: row.barangayid,
  barangay: row.barangay,
  municipality: row.municipality,
}));

describe("buildCrosswalk", () => {
  const { entries, unmatched } = buildCrosswalk(barangays);

  it("matches every BENECO barangay to a tile pcode", () => {
    expect(entries.size).toBe(267);
    expect(unmatched).toEqual([]);
  });

  it("pins renamed and merged barangays to their tile", () => {
    expect(entries.get(20)?.pcode).toBe("1430300005");
    expect(entries.get(236)?.pcode).toBe("1401111009");
    expect(entries.get(121)?.pcode).toBe("1430300107");
  });

  it("never assigns one tile to two BENECO barangays outside the known pairs", () => {
    const counts = new Map<string, number>();
    for (const entry of entries.values()) {
      counts.set(entry.pcode, (counts.get(entry.pcode) ?? 0) + 1);
    }
    const shared = [...counts].filter(([, count]) => count > 1);
    expect(shared).toEqual([]);
  });

  it("derives city and province pcodes", () => {
    const asin = entries.get(14);
    expect(asin).toMatchObject({ barangay: "Asin Road", city: "Baguio City" });
    expect(asin?.pcode).toHaveLength(10);
    expect(asin?.cityPcode).toHaveLength(10);
    expect(asin?.provincePcode).toHaveLength(10);
    expect(pcodeAtLevel(asin?.pcode, "city")).toBe(asin?.cityPcode);
    expect(asin?.provincePcode).toBe("1401100000");
  });

  it("matches word-order and abbreviation differences by name", () => {
    const upperQuezonHill = barangays.find(
      (b) => b.barangay === "Upper Quezon Hill",
    );
    expect(upperQuezonHill).toBeDefined();
    expect(entries.get(upperQuezonHill?.barangayId ?? -1)?.barangay).toBe(
      "Quezon Hill, Upper",
    );
  });

  it("maps Poblacion suffixes to the city's single poblacion", () => {
    const poblacion = barangays.find((b) => b.barangay === "Poblacion AT");
    expect(entries.get(poblacion?.barangayId ?? -1)).toMatchObject({
      city: "Atok",
    });
  });

  it("only points overrides at tiles that exist", () => {
    const known = new Set(tiles.map((t) => t.pcode));
    for (const entry of entries.values())
      expect(known.has(entry.pcode)).toBe(true);
  });

  it("leaves a barangay unmatched when two tiles share its name", () => {
    const twin = [
      {
        pcode: "PH0000000001",
        barangay: "Twin",
        cityPcode: "PH000000",
        city: "X",
      },
      {
        pcode: "PH0000000002",
        barangay: "Twin",
        cityPcode: "PH000000",
        city: "X",
      },
    ];
    const result = buildCrosswalk(
      [{ barangayId: 1, barangay: "Twin", municipality: "X" }],
      twin,
      {},
    );
    expect(result.entries.size).toBe(0);
    expect(result.unmatched).toHaveLength(1);
  });
});
