import { describe, expect, it } from "vitest";
import {
  allowedMunicipalitiesFromUtilities,
  BETTERGOV_Q2_2024_BASE,
  type BetterGovArea,
  buildCityNames,
  buildGazetteer,
  fetchAllPages,
  MAX_PAGES,
  withProvinceCityNames,
} from "./sync-bettergov.ts";

const municipalities: BetterGovArea[] = [
  { code: "1401101000", area_name: "Atok" },
  { code: "1430300000", area_name: "Baguio City" },
  { code: "1401104000", area_name: "Bokod" },
];

const barangays: BetterGovArea[] = [
  { code: "1430300001", area_name: "Asin" },
  { code: "1401101002", area_name: "Caliking" },
  { code: "1401104001", area_name: "Poblacion" },
  { code: "1401101001", area_name: "Abiang" },
];

describe("buildGazetteer", () => {
  it("filters to the utility municipalities and sorts by pcode", () => {
    const gg = buildGazetteer({
      barangays,
      municipalities,
      allowedMunicipalities: ["1401101000", "1430300000"],
      syncedAt: "2026-12-28T00:00:00.000Z",
    });
    expect(gg).toEqual({
      psgcVersion: "Q2_2024",
      syncedAt: "2026-12-28T00:00:00.000Z",
      barangays: [
        {
          pcode: "1401101001",
          barangay: "Abiang",
          cityPcode: "1401101000",
          city: "Atok",
        },
        {
          pcode: "1401101002",
          barangay: "Caliking",
          cityPcode: "1401101000",
          city: "Atok",
        },
        {
          pcode: "1430300001",
          barangay: "Asin",
          cityPcode: "1430300000",
          city: "Baguio City",
        },
      ],
    });
  });

  it("keeps every municipality when no filter is given", () => {
    const gg = buildGazetteer({
      barangays,
      municipalities,
      syncedAt: "2026-12-28T00:00:00.000Z",
    });
    expect(gg.barangays.map((entry) => entry.pcode)).toEqual([
      "1401101001",
      "1401101002",
      "1401104001",
      "1430300001",
    ]);
    expect(gg.barangays[2]).toMatchObject({
      barangay: "Poblacion",
      cityPcode: "1401104000",
      city: "Bokod",
    });
  });

  it("populates HUC city names from the provinces fallback", () => {
    const merged = withProvinceCityNames(
      [{ code: "0702227000", area_name: "Liloan" }],
      [
        { code: "0702200000", area_name: "Cebu" },
        { code: "0730600000", area_name: "Cebu City" },
        { code: "0731300000", area_name: "Mandaue City" },
      ],
      [],
    );
    expect(merged).toEqual([
      { code: "0702227000", area_name: "Liloan" },
      { code: "0730600000", area_name: "Cebu City" },
      { code: "0731300000", area_name: "Mandaue City" },
    ]);

    const gg = buildGazetteer({
      barangays: [
        { code: "0730600028", area_name: "Ermita" },
        { code: "0731300001", area_name: "Alang-alang" },
      ],
      municipalities: merged,
      allowedMunicipalities: ["0730600000", "0731300000"],
      syncedAt: "2026-12-28T00:00:00.000Z",
    });
    expect(gg.barangays).toEqual([
      {
        pcode: "0730600028",
        barangay: "Ermita",
        cityPcode: "0730600000",
        city: "Cebu City",
      },
      {
        pcode: "0731300001",
        barangay: "Alang-alang",
        cityPcode: "0731300000",
        city: "Mandaue City",
      },
    ]);
  });

  it("builds a sorted city-name lookup with tile city precedence", () => {
    expect(
      buildCityNames(
        [
          { cityPcode: "1430300000", city: "City of Baguio" },
          { cityPcode: "0500506000", city: "City of Legazpi" },
          { cityPcode: "0500506000", city: "City of Legazpi" },
        ],
        [{ cityPcode: "1430300000", city: "Baguio City" }],
      ),
    ).toEqual({
      "0500506000": "City of Legazpi",
      "1430300000": "Baguio City",
    });
  });

  it("unions and deduplicates utility municipality codes", () => {
    expect(
      allowedMunicipalitiesFromUtilities([
        { municipalities: ["1401101000", "1430300000"] },
        { municipalities: ["1430300000", "1401104000"] },
      ]),
    ).toEqual(["1401101000", "1430300000", "1401104000"]);
    expect(allowedMunicipalitiesFromUtilities()).toContain("1430300000");
  });
});

describe("fetchAllPages", () => {
  it("requests every page and concatenates the results", async () => {
    const calls: string[] = [];
    const stub = (async (url: string) => {
      calls.push(url);
      const page = new URL(url).searchParams.get("page");
      const payload =
        page === "1"
          ? {
              count: 3,
              next: "/api/classification/psgc/Q2_2024/barangays?page=2&page_size=1000",
              results: barangays.slice(0, 2),
            }
          : { count: 3, next: null, results: barangays.slice(2) };
      return { ok: true, status: 200, json: async () => payload };
    }) as unknown as typeof fetch;

    const result = await fetchAllPages<BetterGovArea>(
      `${BETTERGOV_Q2_2024_BASE}/barangays`,
      stub,
    );
    expect(result).toEqual(barangays);
    expect(calls).toEqual([
      `${BETTERGOV_Q2_2024_BASE}/barangays?page=1&page_size=1000`,
      `${BETTERGOV_Q2_2024_BASE}/barangays?page=2&page_size=1000`,
    ]);
  });

  it("throws on a failed HTTP response", async () => {
    const stub = (async () => ({
      ok: false,
      status: 503,
      json: async () => ({}),
    })) as unknown as typeof fetch;
    await expect(
      fetchAllPages(`${BETTERGOV_Q2_2024_BASE}/barangays`, stub),
    ).rejects.toThrow("HTTP 503");
  });

  it("stops on an empty page even when next is set", async () => {
    let calls = 0;
    const stub = (async () => {
      calls++;
      const payload =
        calls === 1
          ? {
              next: "/api/classification/psgc/Q2_2024/barangays?page=2&page_size=1000",
              results: barangays.slice(0, 2),
            }
          : { next: "/api/classification/psgc/Q2_2024/barangays?page=3", results: [] };
      return { ok: true, status: 200, json: async () => payload };
    }) as unknown as typeof fetch;

    const result = await fetchAllPages<BetterGovArea>(
      `${BETTERGOV_Q2_2024_BASE}/barangays`,
      stub,
    );
    expect(result).toEqual(barangays.slice(0, 2));
    expect(calls).toBe(2);
  });

  it("stops when pagination loops back to a visited page", async () => {
    const calls: string[] = [];
    const stub = (async (url: string) => {
      calls.push(url);
      const page = new URL(url).searchParams.get("page");
      const payload =
        page === "1"
          ? {
              next: "/api/classification/psgc/Q2_2024/barangays?page=2&page_size=1000",
              results: barangays.slice(0, 2),
            }
          : {
              next: "/api/classification/psgc/Q2_2024/barangays?page=1&page_size=1000",
              results: barangays.slice(2),
            };
      return { ok: true, status: 200, json: async () => payload };
    }) as unknown as typeof fetch;

    const result = await fetchAllPages<BetterGovArea>(
      `${BETTERGOV_Q2_2024_BASE}/barangays`,
      stub,
    );
    expect(result).toEqual(barangays);
    expect(calls).toHaveLength(2);
  });

  it("throws after MAX_PAGES pages", async () => {
    let calls = 0;
    const stub = (async (url: string) => {
      calls++;
      const page = Number(new URL(url).searchParams.get("page"));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          next: `/api/classification/psgc/Q2_2024/barangays?page=${page + 1}&page_size=1000`,
          results: [barangays[0]],
        }),
      };
    }) as unknown as typeof fetch;

    await expect(
      fetchAllPages(`${BETTERGOV_Q2_2024_BASE}/barangays`, stub),
    ).rejects.toThrow(`Exceeded ${MAX_PAGES} pages`);
    expect(calls).toBe(MAX_PAGES);
  });
});
