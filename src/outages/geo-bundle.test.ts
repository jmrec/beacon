import { afterEach, describe, expect, it, vi } from "vitest";
import { clearGeoBundleCache, loadAreaCentroids } from "./geo-bundle.ts";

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
