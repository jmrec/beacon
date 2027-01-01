import { describe, expect, it, vi } from "vitest";
import {
  barangayWindowInput,
  listUptimeBarangaysInput,
  parseListUptimeBarangaysInput,
  parseUtilityGeoInput,
  queryInput,
  searchAreasInput,
  toOutageQuery,
  utilityGeoInput,
} from "./outage.functions.ts";
import {
  handleBarangayUptime,
  handleListUptimeBarangays,
  handleOutageAnalytics,
  handleOutageFeed,
  handleOutageOverlay,
  handleSearchAreas,
  handleUptime,
  handleUtilitiesOverview,
  type OutageServices,
  resolveUtilityGeo,
} from "./outage-handlers.server.ts";

describe("outage function inputs", () => {
  it("normalizes an omitted or empty utility to all utilities", () => {
    expect(queryInput.parse({})).toEqual({ utilityId: "*" });
    expect(queryInput.parse({ utilityId: "" })).toEqual({ utilityId: "*" });
    expect(queryInput.parse({ utilityId: "aleco" })).toEqual({
      utilityId: "aleco",
    });
    expect(() => queryInput.parse({ utilityId: "unknown" })).toThrow();
  });

  it("validates calendar dates and optional range inputs", () => {
    expect(queryInput.parse({ range: "all" })).toEqual({
      range: "all",
      utilityId: "*",
    });
    expect(queryInput.parse({})).not.toHaveProperty("range");
    for (const from of ["2026-02-30", "2026-1-1", "2026-01-01junk"]) {
      expect(() => queryInput.parse({ from })).toThrow();
    }
    expect(() =>
      queryInput.parse({ from: "2026-11-01", to: "2026-11-30" }),
    ).not.toThrow();
  });

  it("maps range and period fields to an outage query", () => {
    expect(toOutageQuery({ from: "2026-11-01", period: "today" })).toEqual({
      from: "2026-11-01",
    });
    expect(toOutageQuery({ to: "2026-11-30", period: "today" })).toEqual({
      to: "2026-11-30",
    });
    expect(
      toOutageQuery({ from: "2026-11-01", to: "2026-11-30", range: "all" }),
    ).toEqual({ from: "2026-11-01", to: "2026-11-30", range: "all" });
    expect(toOutageQuery({ period: "this_week" })).toBe("this_week");
    expect(toOutageQuery({})).toEqual({});
  });

  it("allows listUptimeBarangays input to be missing or empty and maps it to all utilities", () => {
    expect(parseListUptimeBarangaysInput(undefined)).toEqual({
      utilityId: "*",
    });
    expect(listUptimeBarangaysInput.parse({})).toEqual({ utilityId: "*" });
    expect(listUptimeBarangaysInput.parse({ utilityId: "" })).toEqual({
      utilityId: "*",
    });
    expect(listUptimeBarangaysInput.parse({ utilityId: "aleco" })).toEqual({
      utilityId: "aleco",
    });
    expect(() =>
      listUptimeBarangaysInput.parse({ utilityId: "unknown" }),
    ).toThrow();
  });

  it("defaults omitted getUtilityGeo input to BENECO and rejects empty or all-utilities ids", () => {
    expect(parseUtilityGeoInput(undefined)).toEqual({ utilityId: "beneco" });
    expect(utilityGeoInput.parse({})).toEqual({ utilityId: "beneco" });
    expect(utilityGeoInput.parse({ utilityId: "aleco" })).toEqual({
      utilityId: "aleco",
    });
    expect(() => utilityGeoInput.parse({ utilityId: "" })).toThrow();
    expect(() => utilityGeoInput.parse({ utilityId: "*" })).toThrow();
    expect(() => utilityGeoInput.parse({ utilityId: "unknown" })).toThrow();
  });

  it("requires a full 10-digit pcode", () => {
    expect(() =>
      barangayWindowInput.parse({ window: "7d", pcode: "14011020011" }),
    ).toThrow();
  });

  it("validates area search limits and defaults to ten results", async () => {
    expect(searchAreasInput.parse({ query: "Baguio" })).toEqual({
      query: "Baguio",
    });
    expect(() =>
      searchAreasInput.parse({ query: "Baguio", limit: 26 }),
    ).toThrow();
    const search = vi.fn(async () => []);
    const services = {
      areaSearch: { search },
    } as unknown as OutageServices;
    await handleSearchAreas({ query: "Baguio" }, services);
    await handleSearchAreas({ query: "Baguio", limit: 5 }, services);
    expect(search.mock.calls).toEqual([
      ["Baguio", 10],
      ["Baguio", 5],
    ]);
  });
});

describe("outage function handlers pass parsed data to services", () => {
  const overlayGet = vi.fn(async () => []);
  const feedGet = vi.fn(async () => ({}) as never);
  const listBarangays = vi.fn(async () => []);
  const getBarangayUptime = vi.fn(async () => null);
  const getUptime = vi.fn(async () => ({}) as never);
  const getAnalytics = vi.fn(async () => ({}) as never);
  const getOverview = vi.fn(async () => ({}) as never);
  const services = {
    overlay: { getOverlay: overlayGet },
    feed: { getFeed: feedGet },
    uptime: { listBarangays, getBarangayUptime, getUptime },
    analytics: { getAnalytics },
    overview: { getOverview },
  } as unknown as OutageServices;

  it("forwards utility and query to overlay and feed", async () => {
    await handleOutageOverlay(
      { period: "today", utilityId: "aleco" },
      services,
    );
    await handleOutageFeed(
      { from: "2026-11-01", utilityId: "aleco" },
      services,
    );
    expect(overlayGet).toHaveBeenCalledWith("today", "aleco");
    expect(feedGet).toHaveBeenCalledWith({ from: "2026-11-01" }, "aleco");
  });

  it("forwards utility to all uptime handlers", async () => {
    await handleListUptimeBarangays({ utilityId: "aleco" }, services);
    await handleBarangayUptime(
      { window: "7d", pcode: "0500503002", utilityId: "aleco" },
      services,
    );
    await handleUptime({ window: "24h", utilityId: "aleco" }, services);
    expect(listBarangays).toHaveBeenCalledWith("aleco");
    expect(getBarangayUptime).toHaveBeenCalledWith("7d", "0500503002", "aleco");
    expect(getUptime).toHaveBeenCalledWith("24h", "aleco");
  });

  it("forwards utility to analytics and query to overview", async () => {
    await handleOutageAnalytics({ window: "7d", utilityId: "aleco" }, services);
    await handleUtilitiesOverview({ range: "all" }, services);
    expect(getAnalytics).toHaveBeenCalledWith("7d", "aleco");
    expect(getOverview).toHaveBeenCalledWith({ range: "all" });
  });
});

describe("resolveUtilityGeo", () => {
  const geo = {
    bounds: { "1430300002": [1, 2, 3, 4] },
    cityNames: { "1430300000": "Baguio City" },
    provinceNames: { "1401100000": "Benguet" },
    barangaysByCity: {
      "1430300000": [{ pcode: "1430300002", name: "Asin" }],
    },
  };
  const sliceGeo = {
    ...geo,
    utilityId: "beneco",
    psgcVersion: "test",
    barangays: [],
  };
  const deps = (overrides: Record<string, unknown>) =>
    ({
      isFullGeoBundleLoaded: vi.fn(() => false),
      getUtilityGeoData: vi.fn(() => geo),
      loadUtilityGeoSlice: vi.fn(async () => null),
      ensureGeoBundleLoaded: vi.fn(async () => {}),
      ...overrides,
    }) as unknown as Parameters<typeof resolveUtilityGeo>[1];

  it("returns full geo data when the bundle is loaded", async () => {
    const getUtilityGeoData = vi.fn(() => geo);
    const loadUtilityGeoSlice = vi.fn(async () => sliceGeo);
    const result = await resolveUtilityGeo(
      "beneco",
      deps({
        isFullGeoBundleLoaded: () => true,
        getUtilityGeoData,
        loadUtilityGeoSlice,
      }),
    );
    expect(result).toBe(geo);
    expect(getUtilityGeoData).toHaveBeenCalledWith("beneco");
    expect(loadUtilityGeoSlice).not.toHaveBeenCalled();
  });

  it("returns a utility slice without loading the full bundle", async () => {
    const getUtilityGeoData = vi.fn(() => geo);
    const ensureGeoBundleLoaded = vi.fn(async () => {});
    const result = await resolveUtilityGeo(
      "beneco",
      deps({
        loadUtilityGeoSlice: vi.fn(async () => sliceGeo),
        getUtilityGeoData,
        ensureGeoBundleLoaded,
      }),
    );
    expect(result).toEqual(geo);
    expect(getUtilityGeoData).not.toHaveBeenCalled();
    expect(ensureGeoBundleLoaded).not.toHaveBeenCalled();
  });

  it("falls back to full geo data, then empty data on failure", async () => {
    const getUtilityGeoData = vi.fn(() => geo);
    const ensureGeoBundleLoaded = vi.fn(async () => {});
    const loaded = await resolveUtilityGeo(
      "beneco",
      deps({ getUtilityGeoData, ensureGeoBundleLoaded }),
    );
    expect(loaded).toEqual(geo);
    expect(ensureGeoBundleLoaded).toHaveBeenCalledTimes(1);

    const failed = await resolveUtilityGeo(
      "beneco",
      deps({
        getUtilityGeoData: vi.fn(() => {
          throw new Error("load failed");
        }),
        ensureGeoBundleLoaded,
      }),
    );
    expect(failed).toEqual({
      bounds: {},
      cityNames: {},
      provinceNames: {},
      barangaysByCity: {},
    });
  });
});
