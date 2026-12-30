import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildUtilityGeoSlice,
  clearGeoBundleCache,
  ensureGeoBundleLoaded,
  getAreaBounds,
  getGeoBundleVersion,
  getLoadedPsgcGazetteer,
  getPsgcGazetteer,
  getUtilityGeoData,
  loadAreaBounds,
  loadAreaCentroids,
  loadNationalGeoIndex,
  loadPsgcGazetteer,
  loadUtilityGeoSlice,
} from "./geo-bundle.ts";
import { getUtility } from "./utilities.ts";

const payload = {
  censusVintage: 2024,
  hrslVintage: 2020,
  areas: {
    "1430300002": { lon: 120.6, lat: 16.4, method: "hrsl", pop: 100 },
  },
};

afterEach(() => {
  clearGeoBundleCache();
  vi.restoreAllMocks();
});

const gazetteerPayload = {
  psgcVersion: "Q2_2024",
  syncedAt: "2026-12-29T00:00:00.000Z",
  provinces: { "1401100000": "Benguet", "0500500000": "Albay" },
  cities: {
    "0500503000": "Daraga",
    "1401101000": "Atok",
    "1430300000": "Baguio City",
  },
  barangays: [
    {
      pcode: "0500503002",
      barangay: "Alobo",
      cityPcode: "0500503000",
      city: "Daraga",
    },
    {
      pcode: "1430300002",
      barangay: "Asin",
      cityPcode: "1430300000",
      city: "Baguio City",
    },
  ],
};

const boundsPayload = {
  "0500503002": [123.1, 13.1, 123.2, 13.2],
  "1430300002": [120.554424, 16.399308, 120.578338, 16.409841],
};

describe("loadAreaCentroids", () => {
  it("parses, caches, and dedupes concurrent loads", async () => {
    const fetchImpl = vi.fn(async () => Response.json(payload));
    const [a, b] = await Promise.all([
      loadAreaCentroids("https://example.test/bundle", fetchImpl as never),
      loadAreaCentroids("https://example.test/bundle", fetchImpl as never),
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://example.test/bundle/beacon-area-centroids.json",
    );
    expect(a).toEqual(payload);
    expect(b).toEqual(payload);
    expect(
      await loadAreaCentroids(
        "https://example.test/bundle",
        fetchImpl as never,
      ),
    ).toEqual(payload);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("returns null on bad shapes or failed fetches and cools down for ten minutes", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const fail = vi.fn(async () => {
      throw new Error("offline");
    });
    expect(
      await loadAreaCentroids("https://example.test/bundle", fail as never),
    ).toBeNull();
    expect(
      await loadAreaCentroids("https://example.test/bundle", fail as never),
    ).toBeNull();
    expect(fail).toHaveBeenCalledTimes(1);
    now += 10 * 60_000;
    expect(
      await loadAreaCentroids("https://example.test/bundle", fail as never),
    ).toBeNull();
    expect(fail).toHaveBeenCalledTimes(2);

    const bad = vi.fn(async () =>
      Response.json({ areas: { "1430300002": { lon: "x", lat: 1 } } }),
    );
    expect(
      await loadAreaCentroids("https://example.test/bad", bad as never),
    ).toBeNull();
    const badVintage = vi.fn(async () =>
      Response.json({ censusVintage: "2024", areas: {} }),
    );
    expect(
      await loadAreaCentroids(
        "https://example.test/bad-vintage",
        badVintage as never,
      ),
    ).toBeNull();
  });

  it("returns null in tests when no fetcher is supplied", async () => {
    expect(await loadAreaCentroids("https://example.test/bundle")).toBeNull();
  });
});

describe("loadPsgcGazetteer", () => {
  it("parses, caches, and dedupes concurrent loads", async () => {
    const fetchImpl = vi.fn(async () => Response.json(gazetteerPayload));
    const [a, b] = await Promise.all([
      loadPsgcGazetteer("https://example.test/bundle", fetchImpl as never),
      loadPsgcGazetteer("https://example.test/bundle", fetchImpl as never),
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://example.test/bundle/beacon-psgc-gazetteer.json",
    );
    expect(a).toEqual(gazetteerPayload);
    expect(b).toEqual(gazetteerPayload);
    expect(
      await loadPsgcGazetteer(
        "https://example.test/bundle",
        fetchImpl as never,
      ),
    ).toEqual(gazetteerPayload);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("returns null on bad shapes and failed fetches and cools down", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const fail = vi.fn(async () => {
      throw new Error("offline");
    });
    expect(
      await loadPsgcGazetteer("https://example.test/bundle", fail as never),
    ).toBeNull();
    expect(
      await loadPsgcGazetteer("https://example.test/bundle", fail as never),
    ).toBeNull();
    expect(fail).toHaveBeenCalledTimes(1);
    now += 10 * 60_000;
    expect(
      await loadPsgcGazetteer("https://example.test/bundle", fail as never),
    ).toBeNull();
    expect(fail).toHaveBeenCalledTimes(2);

    const bad = vi.fn(async () =>
      Response.json({ psgcVersion: "Q2_2024", barangays: [{ pcode: 1 }] }),
    );
    expect(
      await loadPsgcGazetteer("https://example.test/bad", bad as never),
    ).toBeNull();
  });

  it("repairs mojibake in province, city, and barangay names", async () => {
    const payload = {
      psgcVersion: "Q2_2024",
      provinces: { "0500500000": "PeÃ±afrancia" },
      cities: { "0500503000": "City of BiÃ±an" },
      barangays: [
        {
          pcode: "0500503002",
          barangay: "BaÃ±ag",
          cityPcode: "0500503000",
          city: "City of BiÃ±an",
        },
        ["0500503003", "Santo NiÃ±o"],
      ],
    };
    await loadPsgcGazetteer(
      "https://example.test/mojibake",
      vi.fn(async () => Response.json(payload)) as never,
    );
    const gazetteer = getPsgcGazetteer();
    expect(gazetteer.provinces).toEqual({ "0500500000": "Peñafrancia" });
    expect(gazetteer.cities).toEqual({ "0500503000": "City of Biñan" });
    expect(gazetteer.barangays).toEqual([
      {
        pcode: "0500503002",
        barangay: "Bañag",
        cityPcode: "0500503000",
        city: "City of Biñan",
      },
      {
        pcode: "0500503003",
        barangay: "Santo Niño",
        cityPcode: "0500503000",
        city: "City of Biñan",
      },
    ]);
  });

  it("falls back to the offline fixture in tests", async () => {
    const fixture = await loadPsgcGazetteer("https://example.test/bundle");
    expect(fixture?.psgcVersion).toBe("Q2_2024");
    expect(
      fixture?.barangays.find((entry) => entry.pcode === "0500503002"),
    ).toEqual({
      pcode: "0500503002",
      barangay: "Alobo",
      cityPcode: "0500503000",
      city: "Daraga",
    });
    expect(getPsgcGazetteer().cities?.["1381300000"]).toBe("Quezon City");
  });
});

describe("loadAreaBounds", () => {
  it("parses, caches, and dedupes concurrent loads", async () => {
    const fetchImpl = vi.fn(async () => Response.json(boundsPayload));
    const [a, b] = await Promise.all([
      loadAreaBounds("https://example.test/bundle", fetchImpl as never),
      loadAreaBounds("https://example.test/bundle", fetchImpl as never),
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://example.test/bundle/beacon-area-bounds.json",
    );
    expect(a).toEqual(boundsPayload);
    expect(b).toEqual(boundsPayload);
    expect(
      await loadAreaBounds("https://example.test/bundle", fetchImpl as never),
    ).toEqual(boundsPayload);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("returns null on bad shapes and failed fetches", async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({ "1430300002": [1, 2] }),
    );
    expect(
      await loadAreaBounds("https://example.test/bad", fetchImpl as never),
    ).toBeNull();
    expect(await loadAreaBounds("https://example.test/bundle")).toMatchObject({
      "1430300002": expect.any(Array),
    });
  });

  it("falls back to the offline fixture in tests", async () => {
    const fixture = await loadAreaBounds("https://example.test/bundle");
    expect(fixture?.["1430300002"]).toHaveLength(4);
    expect(getAreaBounds()["0300803000"]).toHaveLength(4);
    await expect(
      ensureGeoBundleLoaded("https://example.test/bundle"),
    ).resolves.toBeUndefined();
  });
});

describe("getUtilityGeoData", () => {
  it("slices bounds, city and province names for BENECO", () => {
    const geo = getUtilityGeoData("beneco");
    expect(geo.cityNames).toMatchObject({
      "1401101000": "Atok",
      "1430300000": "Baguio City",
    });
    expect(geo.cityNames).not.toHaveProperty("0500503000");
    expect(geo.provinceNames).toEqual({ "1401100000": "Benguet" });
    expect(geo.bounds).toHaveProperty("1430300000");
    expect(geo.bounds).toHaveProperty("1430300002");
    expect(geo.bounds).toHaveProperty("1401100000");
    expect(geo.bounds).not.toHaveProperty("0500503002");
    expect(geo.bounds).not.toHaveProperty("1381300000");
    expect(geo.barangaysByCity["1430300000"]).toContainEqual({
      pcode: "1430300002",
      name: "Asin Road",
    });
    expect(geo.barangaysByCity).not.toHaveProperty("0500503000");
  });

  it("slices for ALECO and returns empty data for an unknown utility", () => {
    const geo = getUtilityGeoData("aleco");
    expect(geo.cityNames).toHaveProperty("0500503000", "Daraga");
    expect(geo.cityNames).not.toHaveProperty("1430300000");
    expect(geo.provinceNames).toEqual({ "0500500000": "Albay" });
    expect(geo.bounds).toHaveProperty("0500503002");
    expect(geo.bounds).not.toHaveProperty("1430300002");

    expect(getUtilityGeoData("unknown")).toEqual({
      bounds: {},
      cityNames: {},
      provinceNames: {},
      barangaysByCity: {},
    });
  });

  it("uses loaded R2 gazetteer and bounds instead of the fixture", async () => {
    const payload = {
      psgcVersion: "Q2_2024",
      provinces: { "1401100000": "Benguet R2" },
      cities: { "1430300000": "Baguio R2" },
      barangays: [
        {
          pcode: "1430300002",
          barangay: "Asin R2",
          cityPcode: "1430300000",
          city: "Baguio R2",
        },
      ],
    };
    await loadPsgcGazetteer(
      "https://example.test/bundle",
      vi.fn(async () => Response.json(payload)) as never,
    );
    await loadAreaBounds(
      "https://example.test/bundle",
      vi.fn(async () => Response.json({ "1430300002": [1, 2, 3, 4] })) as never,
    );
    const geo = getUtilityGeoData("beneco");
    expect(geo.cityNames["1430300000"]).toBe("Baguio R2");
    expect(geo.provinceNames).toEqual({ "1401100000": "Benguet R2" });
    expect(geo.bounds).toEqual({ "1430300002": [1, 2, 3, 4] });
    expect(geo.barangaysByCity).toEqual({
      "1430300000": [{ pcode: "1430300002", name: "Asin R2" }],
    });
  });
});

describe("geo bundle version and production loading", () => {
  it("increments the version on payload loads and resets on clear", async () => {
    expect(getGeoBundleVersion()).toBe(0);
    const fetchGazetteer = vi.fn(async () => Response.json(gazetteerPayload));
    await loadPsgcGazetteer(
      "https://example.test/bundle",
      fetchGazetteer as never,
    );
    expect(getGeoBundleVersion()).toBe(1);
    await loadPsgcGazetteer(
      "https://example.test/bundle",
      fetchGazetteer as never,
    );
    expect(getGeoBundleVersion()).toBe(1);
    await loadAreaBounds(
      "https://example.test/bundle",
      vi.fn(async () => Response.json(boundsPayload)) as never,
    );
    expect(getGeoBundleVersion()).toBe(2);
    clearGeoBundleCache();
    expect(getGeoBundleVersion()).toBe(0);
  });

  it("throws instead of falling back to the fixture outside test mode", async () => {
    const originalVitest = process.env.VITEST;
    const originalNodeEnv = process.env.NODE_ENV;
    process.env.VITEST = "false";
    process.env.NODE_ENV = "production";
    try {
      const fail = vi.fn(async () => {
        throw new Error("offline");
      });
      expect(
        await loadPsgcGazetteer("https://example.test/bundle", fail as never),
      ).toBeNull();
      expect(getLoadedPsgcGazetteer()).toBeNull();
      expect(() => getPsgcGazetteer()).toThrow(
        "Geo bundle gazetteer not loaded from R2",
      );
      expect(() => getAreaBounds()).toThrow(
        "Geo bundle area bounds not loaded from R2",
      );

      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockRejectedValue(new Error("offline"));
      await expect(
        ensureGeoBundleLoaded("https://example.test/ensure"),
      ).rejects.toThrow("Geo bundle gazetteer not loaded from R2");
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    } finally {
      if (originalVitest === undefined) {
        delete process.env.VITEST;
      } else {
        process.env.VITEST = originalVitest;
      }
      if (originalNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = originalNodeEnv;
      }
    }
  });
});

const slicePayload = {
  utilityId: "beneco",
  psgcVersion: "Q2_2024",
  bounds: { "1430300002": [120.55, 16.39, 120.58, 16.41] },
  cityNames: { "1430300000": "Baguio City" },
  provinceNames: { "1401100000": "Benguet" },
  barangays: [
    {
      pcode: "1430300002",
      barangay: "Asin",
      cityPcode: "1430300000",
      city: "Baguio City",
    },
  ],
  centroids: {
    censusVintage: 2024,
    hrslVintage: 2020,
    areas: {
      "1430300002": { lon: 120.6, lat: 16.4, method: "hrsl", pop: 100 },
    },
  },
};

const parsedSlice = {
  ...slicePayload,
  barangaysByCity: {
    "1430300000": [{ pcode: "1430300002", name: "Asin" }],
  },
};

const nationalIndexPayload = {
  psgcVersion: "Q2_2024",
  cities: { "1430300000": "Baguio City" },
  provinces: { "1401100000": "Benguet" },
  utilityCenters: { beneco: [120.6, 16.4], aleco: null },
};

describe("loadUtilityGeoSlice", () => {
  it("fetches only the per-utility slice and caches it", async () => {
    const fetchImpl = vi.fn(async (_url: string) =>
      Response.json(slicePayload),
    );
    const [a, b] = await Promise.all([
      loadUtilityGeoSlice(
        "beneco",
        "https://example.test/bundle",
        fetchImpl as never,
      ),
      loadUtilityGeoSlice(
        "beneco",
        "https://example.test/bundle",
        fetchImpl as never,
      ),
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://example.test/bundle/geo/utilities/beneco.json",
    );
    expect(a).toEqual(parsedSlice);
    expect(b).toEqual(parsedSlice);
    expect(
      await loadUtilityGeoSlice(
        "beneco",
        "https://example.test/bundle",
        fetchImpl as never,
      ),
    ).toEqual(parsedSlice);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(
      fetchImpl.mock.calls.some(([url]) =>
        String(url).includes("beacon-psgc-gazetteer.json"),
      ),
    ).toBe(false);
  });

  it("returns null on 404 or network failure and retries after the TTL", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const notFound = vi.fn(
      async () => new Response("missing", { status: 404 }),
    );
    expect(
      await loadUtilityGeoSlice(
        "beneco",
        "https://example.test/bundle",
        notFound as never,
      ),
    ).toBeNull();
    expect(
      await loadUtilityGeoSlice(
        "beneco",
        "https://example.test/bundle",
        notFound as never,
      ),
    ).toBeNull();
    expect(notFound).toHaveBeenCalledTimes(1);
    now += 10 * 60_000;
    expect(
      await loadUtilityGeoSlice(
        "beneco",
        "https://example.test/bundle",
        notFound as never,
      ),
    ).toBeNull();
    expect(notFound).toHaveBeenCalledTimes(2);

    const reject = vi.fn(async () => {
      throw new Error("offline");
    });
    expect(
      await loadUtilityGeoSlice(
        "aleco",
        "https://example.test/bundle",
        reject as never,
      ),
    ).toBeNull();
    expect(
      await loadUtilityGeoSlice(
        "aleco",
        "https://example.test/bundle",
        reject as never,
      ),
    ).toBeNull();
    expect(reject).toHaveBeenCalledTimes(1);
    clearGeoBundleCache();
    expect(
      await loadUtilityGeoSlice(
        "aleco",
        "https://example.test/bundle",
        reject as never,
      ),
    ).toBeNull();
    expect(reject).toHaveBeenCalledTimes(2);
  });

  it("falls back to the test fixture slice when no fetcher is supplied", async () => {
    const slice = await loadUtilityGeoSlice(
      "beneco",
      "https://example.test/bundle",
    );
    expect(slice?.utilityId).toBe("beneco");
    expect(slice?.psgcVersion).toBe("Q2_2024");
    expect(slice?.bounds).toHaveProperty("1430300002");
    expect(slice?.bounds).not.toHaveProperty("0500503002");
    expect(slice?.barangays.some((entry) => entry.pcode === "1430300002")).toBe(
      true,
    );
  });
});

describe("loadNationalGeoIndex", () => {
  it("fetches the national index once and caches it", async () => {
    const fetchImpl = vi.fn(async () => Response.json(nationalIndexPayload));
    const [a, b] = await Promise.all([
      loadNationalGeoIndex("https://example.test/bundle", fetchImpl as never),
      loadNationalGeoIndex("https://example.test/bundle", fetchImpl as never),
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://example.test/bundle/geo/national-index.json",
    );
    expect(a).toEqual(nationalIndexPayload);
    expect(b).toEqual(nationalIndexPayload);
    expect(
      await loadNationalGeoIndex(
        "https://example.test/bundle",
        fetchImpl as never,
      ),
    ).toEqual(nationalIndexPayload);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("falls back to an index built from the test fixture", async () => {
    const index = await loadNationalGeoIndex("https://example.test/bundle");
    expect(index?.psgcVersion).toBe("Q2_2024");
    expect(index?.cities["1430300000"]).toBe("Baguio City");
    expect(index?.provinces["1401100000"]).toBe("Benguet");
    expect(index?.utilityCenters.beneco).toHaveLength(2);
  });
});

describe("buildUtilityGeoSlice", () => {
  it("includes province tile pcodes in bounds for NCR and HUC municipalities", () => {
    const base = getUtility("meralco");
    if (!base) throw new Error("expected meralco utility");
    const utility = {
      ...base,
      id: "test-ncr",
      municipalities: ["1380600000"],
    };
    const gazetteer = {
      psgcVersion: "test",
      provinces: {},
      cities: {},
      barangays: [],
    };
    const slice = buildUtilityGeoSlice(utility, gazetteer, {
      "1303900000": [120.9, 14.5, 121, 14.7],
    });
    expect(slice.bounds["1303900000"]).toEqual([120.9, 14.5, 121, 14.7]);
  });

  it("stores Sulu bounds under both raw 19066 and tile-normalized 09066 pcodes", () => {
    const base = getUtility("meralco");
    if (!base) throw new Error("expected meralco utility");
    const utility = {
      ...base,
      id: "test-sulu",
      municipalities: ["1906612000"],
    };
    const gazetteer = {
      psgcVersion: "test",
      provinces: {},
      cities: {},
      barangays: [],
    };
    const slice = buildUtilityGeoSlice(utility, gazetteer, {
      "1906612000": [120, 5, 121, 6],
    });
    expect(slice.bounds["1906612000"]).toEqual([120, 5, 121, 6]);
    expect(slice.bounds["0906612000"]).toEqual([120, 5, 121, 6]);
  });
});
