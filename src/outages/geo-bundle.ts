import geoTestFixture from "../data/geo-test-fixture.json";
import { env } from "../env.ts";
import { repairMojibake } from "../lib/mojibake.ts";
import { pcodeAtLevel, tilePsgcFor } from "../lib/psgc.ts";
import { getUtility } from "./utilities.ts";

export interface AreaCentroid {
  lon: number;
  lat: number;
  method: string;
  pop?: number | null;
}

export interface AreaCentroids {
  censusVintage?: number;
  hrslVintage?: number;
  areas: Record<string, AreaCentroid>;
}

export interface PsgcGazetteer {
  psgcVersion: string;
  syncedAt?: string;
  provinces?: Record<string, string>;
  cities?: Record<string, string>;
  barangays: {
    pcode: string;
    barangay: string;
    cityPcode: string;
    city: string;
  }[];
}

export type AreaBoundsMap = Record<string, number[]>;

export interface UtilityGeoData {
  bounds: Record<string, number[]>;
  cityNames: Record<string, string>;
  provinceNames: Record<string, string>;
}

const RETRY_MS = 10 * 60_000;

let geoBundleVersion = 0;

function inTest(): boolean {
  return (
    typeof process !== "undefined" &&
    (process.env.VITEST === "true" || process.env.NODE_ENV === "test")
  );
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parseAreaCentroids(raw: unknown): AreaCentroids | null {
  if (!isRecord(raw)) return null;
  const data = raw;
  if (!isRecord(data.areas)) return null;
  const areas: Record<string, AreaCentroid> = {};
  for (const [pcode, value] of Object.entries(data.areas)) {
    if (!isRecord(value)) return null;
    const entry = value;
    if (
      typeof entry.lon !== "number" ||
      !Number.isFinite(entry.lon) ||
      typeof entry.lat !== "number" ||
      !Number.isFinite(entry.lat) ||
      typeof entry.method !== "string"
    ) {
      return null;
    }
    if (
      entry.pop !== undefined &&
      entry.pop !== null &&
      (typeof entry.pop !== "number" || !Number.isFinite(entry.pop))
    ) {
      return null;
    }
    areas[pcode] = {
      lon: entry.lon,
      lat: entry.lat,
      method: entry.method,
      ...(entry.pop !== undefined ? { pop: entry.pop as number | null } : {}),
    };
  }
  if (
    data.censusVintage !== undefined &&
    (typeof data.censusVintage !== "number" ||
      !Number.isFinite(data.censusVintage))
  ) {
    return null;
  }
  if (
    data.hrslVintage !== undefined &&
    (typeof data.hrslVintage !== "number" || !Number.isFinite(data.hrslVintage))
  ) {
    return null;
  }
  return {
    areas,
    ...(data.censusVintage !== undefined
      ? { censusVintage: data.censusVintage }
      : {}),
    ...(data.hrslVintage !== undefined
      ? { hrslVintage: data.hrslVintage }
      : {}),
  };
}

function parseStringRecord(value: unknown): Record<string, string> | null {
  if (!isRecord(value)) return null;
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== "string") return null;
    result[key] = repairMojibake(entry);
  }
  return result;
}

function parseGazetteer(raw: unknown): PsgcGazetteer | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.psgcVersion !== "string" || raw.psgcVersion === "") {
    return null;
  }
  if (raw.syncedAt !== undefined && typeof raw.syncedAt !== "string") {
    return null;
  }
  const provinces =
    raw.provinces === undefined ? undefined : parseStringRecord(raw.provinces);
  if (raw.provinces !== undefined && !provinces) return null;
  const cities =
    raw.cities === undefined ? undefined : parseStringRecord(raw.cities);
  if (raw.cities !== undefined && !cities) return null;
  if (!Array.isArray(raw.barangays)) return null;

  const barangays: PsgcGazetteer["barangays"] = [];
  for (const item of raw.barangays) {
    if (Array.isArray(item)) {
      if (typeof item[0] !== "string" || typeof item[1] !== "string") {
        return null;
      }
      const pcode = item[0];
      const cityPcode = pcodeAtLevel(pcode, "city");
      const city = cityPcode ? cities?.[cityPcode] : undefined;
      if (!cityPcode || !city) return null;
      barangays.push({
        pcode,
        barangay: repairMojibake(item[1]),
        cityPcode,
        city,
      });
      continue;
    }
    if (!isRecord(item)) return null;
    if (
      typeof item.pcode !== "string" ||
      typeof item.barangay !== "string" ||
      typeof item.cityPcode !== "string" ||
      typeof item.city !== "string"
    ) {
      return null;
    }
    barangays.push({
      pcode: item.pcode,
      barangay: repairMojibake(item.barangay),
      cityPcode: item.cityPcode,
      city: repairMojibake(item.city),
    });
  }
  return {
    psgcVersion: raw.psgcVersion,
    ...(raw.syncedAt !== undefined ? { syncedAt: raw.syncedAt } : {}),
    ...(provinces ? { provinces } : {}),
    ...(cities ? { cities } : {}),
    barangays,
  };
}

function parseAreaBounds(raw: unknown): AreaBoundsMap | null {
  if (!isRecord(raw)) return null;
  const bounds: AreaBoundsMap = {};
  for (const [pcode, value] of Object.entries(raw)) {
    if (
      !Array.isArray(value) ||
      value.length < 4 ||
      !value.every(
        (coord) => typeof coord === "number" && Number.isFinite(coord),
      )
    ) {
      return null;
    }
    bounds[pcode] = value as number[];
  }
  return bounds;
}

interface ResourceState<T> {
  cached: { url: string; value: T } | null;
  pending: { url: string; promise: Promise<T | null> } | null;
  failed: { url: string; at: number } | null;
}

function createResource<T>(
  parse: (raw: unknown) => T | null,
  testFallback: (() => T | null) | null,
  onLoaded?: () => void,
) {
  const state: ResourceState<T> = {
    cached: null,
    pending: null,
    failed: null,
  };
  async function load(
    url: string,
    fetchImpl?: typeof fetch,
  ): Promise<T | null> {
    if (state.cached?.url === url) return state.cached.value;
    if (state.pending?.url === url) return state.pending.promise;
    if (state.failed?.url === url && Date.now() - state.failed.at < RETRY_MS) {
      return null;
    }
    if (!fetchImpl && inTest()) return testFallback ? testFallback() : null;
    const fetcher =
      fetchImpl ?? (typeof fetch === "function" ? fetch : undefined);
    if (!fetcher) {
      state.failed = { url, at: Date.now() };
      return null;
    }
    const task = {
      url,
      promise: Promise.resolve(null) as Promise<T | null>,
    };
    task.promise = (async () => {
      try {
        const response = await fetcher(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const parsed = parse(await response.json());
        if (!parsed) throw new Error("invalid geo bundle resource");
        state.cached = { url, value: parsed };
        state.failed = null;
        onLoaded?.();
        return parsed;
      } catch {
        state.failed = { url, at: Date.now() };
        return null;
      }
    })().finally(() => {
      if (state.pending === task) state.pending = null;
    });
    state.pending = task;
    return task.promise;
  }
  function peek(): T | null {
    return state.cached?.value ?? null;
  }
  function clear(): void {
    state.cached = null;
    state.pending = null;
    state.failed = null;
  }
  return { load, peek, clear };
}

let fixtureGazetteer: PsgcGazetteer | null = null;
let fixtureBounds: AreaBoundsMap | null = null;

function getFixtureGazetteer(): PsgcGazetteer {
  if (!fixtureGazetteer) {
    const parsed = parseGazetteer(geoTestFixture);
    if (!parsed) throw new Error("invalid geo-test-fixture.json");
    fixtureGazetteer = parsed;
  }
  return fixtureGazetteer;
}

function getFixtureBounds(): AreaBoundsMap {
  if (!fixtureBounds) {
    const parsed = parseAreaBounds(geoTestFixture.bounds);
    if (!parsed) throw new Error("invalid geo-test-fixture.json bounds");
    fixtureBounds = parsed;
  }
  return fixtureBounds;
}

const centroidsResource = createResource(parseAreaCentroids, null);
const gazetteerResource = createResource(
  parseGazetteer,
  getFixtureGazetteer,
  () => {
    geoBundleVersion += 1;
  },
);
const boundsResource = createResource(parseAreaBounds, getFixtureBounds, () => {
  geoBundleVersion += 1;
});

export function getGeoBundleVersion(): number {
  return geoBundleVersion;
}

export function clearGeoBundleCache(): void {
  centroidsResource.clear();
  gazetteerResource.clear();
  boundsResource.clear();
  geoBundleVersion = 0;
}

function bundleUrl(baseUrl: string, file: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/${file}`;
}

export async function loadAreaCentroids(
  baseUrl: string = env.GEO_BUNDLE_BASE_URL,
  fetchImpl?: typeof fetch,
): Promise<AreaCentroids | null> {
  return centroidsResource.load(
    bundleUrl(baseUrl, "beacon-area-centroids.json"),
    fetchImpl,
  );
}

export async function loadPsgcGazetteer(
  baseUrl: string = env.GEO_BUNDLE_BASE_URL,
  fetchImpl?: typeof fetch,
): Promise<PsgcGazetteer | null> {
  return gazetteerResource.load(
    bundleUrl(baseUrl, "beacon-psgc-gazetteer.json"),
    fetchImpl,
  );
}

export async function loadAreaBounds(
  baseUrl: string = env.GEO_BUNDLE_BASE_URL,
  fetchImpl?: typeof fetch,
): Promise<AreaBoundsMap | null> {
  return boundsResource.load(
    bundleUrl(baseUrl, "beacon-area-bounds.json"),
    fetchImpl,
  );
}

export async function ensureGeoBundleLoaded(
  baseUrl: string = env.GEO_BUNDLE_BASE_URL,
): Promise<void> {
  const [gazetteer, bounds] = await Promise.all([
    loadPsgcGazetteer(baseUrl),
    loadAreaBounds(baseUrl),
  ]);
  if (!inTest()) {
    if (!gazetteer) throw new Error("Geo bundle gazetteer not loaded from R2");
    if (!bounds) throw new Error("Geo bundle area bounds not loaded from R2");
  }
}

export function getPsgcGazetteer(): PsgcGazetteer {
  const loaded = gazetteerResource.peek();
  if (loaded) return loaded;
  if (!inTest()) throw new Error("Geo bundle gazetteer not loaded from R2");
  return getFixtureGazetteer();
}

export function getAreaBounds(): AreaBoundsMap {
  const loaded = boundsResource.peek();
  if (loaded) return loaded;
  if (!inTest()) throw new Error("Geo bundle area bounds not loaded from R2");
  return getFixtureBounds();
}

export function getUtilityGeoData(utilityId: string): UtilityGeoData {
  const municipalities = getUtility(utilityId)?.municipalities ?? [];
  const municipalitySet = new Set(municipalities);
  const gazetteer = getPsgcGazetteer();
  const allBounds = getAreaBounds();
  const barangays = gazetteer.barangays.filter((entry) =>
    municipalitySet.has(entry.cityPcode),
  );
  const provinceCodes = new Set<string>();
  for (const pcode of municipalities) {
    const province = pcodeAtLevel(pcode, "province");
    if (province) provinceCodes.add(province);
  }

  const bounds: Record<string, number[]> = {};
  const boundPcodes = new Set<string>([
    ...municipalities,
    ...barangays.map((entry) => entry.pcode),
    ...provinceCodes,
  ]);
  for (const pcode of boundPcodes) {
    const tilePcode = tilePsgcFor(pcode);
    const box = allBounds[pcode] ?? allBounds[tilePcode];
    if (box) {
      bounds[pcode] = box;
      bounds[tilePcode] = box;
    }
  }

  const cityNames: Record<string, string> = {};
  for (const pcode of municipalities) {
    const name =
      gazetteer.cities?.[pcode] ??
      barangays.find((entry) => entry.cityPcode === pcode)?.city;
    if (name) cityNames[pcode] = name;
  }

  const provinceNames: Record<string, string> = {};
  for (const pcode of provinceCodes) {
    const name = gazetteer.provinces?.[pcode];
    if (name) provinceNames[pcode] = name;
  }

  return { bounds, cityNames, provinceNames };
}
