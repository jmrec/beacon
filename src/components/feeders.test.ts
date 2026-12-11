import { describe, expect, it } from "vitest";
import { feederCoverage } from "./feeders.ts";

const barangay = (
  id: number,
  name: string,
  municipality: string,
  feeders: string[],
  pcode?: string,
) => ({ id, name, benecoName: name, municipality, feeders, pcode });

describe("feederCoverage", () => {
  const coverage = feederCoverage([
    barangay(
      1,
      "Salud Mitra",
      "Baguio City",
      ["FEEDER_05", "FEEDER_05A"],
      "PH1401102120",
    ),
    barangay(2, "Asin", "Baguio City", ["FEEDER_05"], "PH1401102001"),
    barangay(3, "Nowhere", "Tuba", ["FEEDER_05"]),
    barangay(4, "Poblacion", "Bakun", ["FEEDER_10"], "PH1401104010"),
  ]);

  it("lists each feeder once, in natural order, with its barangays by name", () => {
    expect(coverage.map((f) => f.label)).toEqual([
      "Feeder 5",
      "Feeder 5A",
      "Feeder 10",
    ]);
    expect(coverage[0].barangays.map((b) => b.name)).toEqual([
      "Asin",
      "Nowhere",
      "Salud Mitra",
    ]);
  });

  it("keeps municipalities and only the barangays the map can draw", () => {
    expect(coverage[0].municipalities).toEqual(["Baguio City", "Tuba"]);
    expect(coverage[0].pcodes).toEqual(["PH1401102001", "PH1401102120"]);
  });
});
