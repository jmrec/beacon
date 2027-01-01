import { beforeEach, describe, expect, it, vi } from "vitest";
import { listUptimeBarangays } from "#/outages/outage.functions.ts";
import { feederCoverage, mappedBarangaysQueryOptions } from "./feeders.ts";

vi.mock("#/outages/outage.functions.ts", () => ({
  listUptimeBarangays: vi.fn(async () => [
    {
      id: 1,
      name: "Asin",
      benecoName: "Asin",
      municipality: "Baguio City",
      pcode: "1430300001",
      feeders: ["FEEDER_05"],
    },
  ]),
}));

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
      "1430300120",
    ),
    barangay(2, "Asin", "Baguio City", ["FEEDER_05"], "1430300001"),
    barangay(3, "Nowhere", "Tuba", ["FEEDER_05"]),
    barangay(4, "Poblacion", "Bakun", ["FEEDER_10"], "1401104010"),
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
    expect(coverage[0].pcodes).toEqual(["1430300001", "1430300120"]);
  });

  it("sorts municipalities alphabetically regardless of barangay order", () => {
    const [feeder] = feederCoverage([
      barangay(1, "Alpha", "Tuba", ["FEEDER_05"]),
      barangay(2, "Beta", "Baguio City", ["FEEDER_05"]),
    ]);
    expect(feeder.municipalities).toEqual(["Baguio City", "Tuba"]);
  });
});

describe("mappedBarangaysQueryOptions", () => {
  beforeEach(() => {
    vi.mocked(listUptimeBarangays).mockClear();
  });

  it.each([
    ["omitted", undefined],
    ["empty string", ""],
  ])("uses a disabled no-utility key without a utility when %s", async (_label, utilityId) => {
    const options = mappedBarangaysQueryOptions(utilityId);
    expect(options.queryKey).toEqual(["uptime-barangays", undefined]);
    expect(options.enabled).toBe(false);
    expect(options.staleTime).toBe(60 * 60 * 1000);
    await expect(options.queryFn()).resolves.toEqual([]);
    expect(listUptimeBarangays).not.toHaveBeenCalled();
  });

  it("fetches and keys by utility when selected", async () => {
    const options = mappedBarangaysQueryOptions("aleco");
    expect(options.queryKey).toEqual(["uptime-barangays", "aleco"]);
    expect(options.enabled).toBe(true);
    expect(options.staleTime).toBe(60 * 60 * 1000);
    const result = await options.queryFn();
    expect(listUptimeBarangays).toHaveBeenCalledWith({
      data: { utilityId: "aleco" },
    });
    expect(result).toHaveLength(1);
  });
});
