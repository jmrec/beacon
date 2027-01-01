import { beforeEach, describe, expect, it, vi } from "vitest";
import { getUtilityGeo } from "#/outages/outage.functions.ts";
import { utilityGeoQueryOptions } from "./use-utility-geo.ts";

vi.mock("#/outages/outage.functions.ts", () => ({
  getUtilityGeo: vi.fn(async () => ({
    bounds: { beneco: [120, 16, 121, 17] },
    cityNames: { "1430300000": "Baguio City" },
    provinceNames: { "1430300000": "Benguet" },
    barangaysByCity: { "1430300000": ["Asin"] },
  })),
}));

const EMPTY_GEO = {
  bounds: {},
  cityNames: {},
  provinceNames: {},
  barangaysByCity: {},
};

describe("utilityGeoQueryOptions", () => {
  beforeEach(() => {
    vi.mocked(getUtilityGeo).mockClear();
  });

  it.each([
    ["omitted", undefined],
    ["empty string", ""],
  ])("uses a disabled no-utility key and returns empty geo when %s", async (_label, utilityId) => {
    const options = utilityGeoQueryOptions(utilityId);
    expect(options.queryKey).toEqual(["utility-geo", undefined]);
    expect(options.enabled).toBe(false);
    expect(options.staleTime).toBe(60 * 60_000);
    expect(options.gcTime).toBe(24 * 60 * 60_000);
    await expect(options.queryFn()).resolves.toEqual(EMPTY_GEO);
    expect(getUtilityGeo).not.toHaveBeenCalled();
  });

  it("fetches and keys by utility when selected", async () => {
    const options = utilityGeoQueryOptions("aleco");
    expect(options.queryKey).toEqual(["utility-geo", "aleco"]);
    expect(options.enabled).toBe(true);
    expect(options.staleTime).toBe(60 * 60_000);
    expect(options.gcTime).toBe(24 * 60 * 60_000);
    const geo = await options.queryFn();
    expect(getUtilityGeo).toHaveBeenCalledWith({
      data: { utilityId: "aleco" },
    });
    expect(geo.bounds.beneco).toEqual([120, 16, 121, 17]);
  });
});
