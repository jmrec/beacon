import geoTestFixture from "../data/geo-test-fixture.json";
import { env } from "../env.ts";
import { repairMojibake } from "../lib/mojibake.ts";
import { pcodeAtLevel, provinceTilePcodes, tilePsgcFor } from "../lib/psgc.ts";
import {
  getUtility,
  listActiveUtilities,
  type UtilityConfig,
} from "./utilities.ts";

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
  /** Barangays per city/municipality, keyed by the city pcode. */
  barangaysByCity: BarangaysByCity;
}

export interface BarangayGeo {
  pcode: string;
  name: string;
}

/** Every barangay of each city/municipality, keyed by the city's pcode. */
export type BarangaysByCity = Record<string, BarangayGeo[]>;

export function barangaysByCityOf(
  barangays: PsgcGazetteer["barangays"],
): BarangaysByCity {
  const out: BarangaysByCity = {};
  for (const entry of barangays) {
    const city = pcodeAtLevel(entry.cityPcode, "city");
    const pcode = pcodeAtLevel(entry.pcode, "barangay");
    if (!city || !pcode) continue;
    if (!out[city]) out[city] = [];
    out[city].push({ pcode, name: entry.barangay });
  }
  return out;
}

export interface NationalGeoIndex {
  psgcVersion: string;
  cities: Record<string, string>;
  provinces: Record<string, string>;
  utilityCenters: Record<string, [number, number] | null>;
}

export interface UtilityGeoSlice extends UtilityGeoData {
  utilityId: string;
  psgcVersion: string;
  barangays: PsgcGazetteer["barangays"];
  centroids?: AreaCentroids;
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

function parseBarangays(
  raw: unknown,
  cities?: Record<string, string>,
): PsgcGazetteer["barangays"] | null {
  if (!Array.isArray(raw)) return null;
  const barangays: PsgcGazetteer["barangays"] = [];
  for (const item of raw) {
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
  return barangays;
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
  const barangays = parseBarangays(raw.barangays, cities ?? undefined);
  if (!barangays) return null;
  return {
    psgcVersion: raw.psgcVersion,
    ...(raw.syncedAt !== undefined ? { syncedAt: raw.syncedAt } : {}),
    ...(provinces ? { provinces } : {}),
    ...(cities ? { cities } : {}),
    barangays,
  };
}

function parseNationalGeoIndex(raw: unknown): NationalGeoIndex | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.psgcVersion !== "string" || raw.psgcVersion === "") {
    return null;
  }
  const cities = parseStringRecord(raw.cities);
  if (!cities) return null;
  const provinces = parseStringRecord(raw.provinces);
  if (!provinces) return null;
  if (!isRecord(raw.utilityCenters)) return null;
  const utilityCenters: Record<string, [number, number] | null> = {};
  for (const [utilityId, value] of Object.entries(raw.utilityCenters)) {
    if (value === null) {
      utilityCenters[utilityId] = null;
      continue;
    }
    if (
      !Array.isArray(value) ||
      value.length !== 2 ||
      typeof value[0] !== "number" ||
      !Number.isFinite(value[0]) ||
      typeof value[1] !== "number" ||
      !Number.isFinite(value[1])
    ) {
      return null;
    }
    utilityCenters[utilityId] = [value[0], value[1]];
  }
  return {
    psgcVersion: raw.psgcVersion,
    cities,
    provinces,
    utilityCenters,
  };
}

function parseUtilityGeoSlice(
  raw: unknown,
  utilityId: string,
): UtilityGeoSlice | null {
  if (!isRecord(raw)) return null;
  if (raw.utilityId !== undefined && raw.utilityId !== utilityId) {
    return null;
  }
  if (typeof raw.psgcVersion !== "string" || raw.psgcVersion === "") {
    return null;
  }
  const bounds = parseAreaBounds(raw.bounds);
  if (!bounds) return null;
  const cityNames = parseStringRecord(raw.cityNames);
  if (!cityNames) return null;
  const provinceNames = parseStringRecord(raw.provinceNames);
  if (!provinceNames) return null;
  const barangays = parseBarangays(raw.barangays);
  if (!barangays) return null;
  let centroids: AreaCentroids | undefined;
  if (raw.centroids !== undefined) {
    const parsed = parseAreaCentroids(raw.centroids);
    if (!parsed) return null;
    centroids = parsed;
  }
  return {
    utilityId,
    psgcVersion: raw.psgcVersion,
    bounds,
    cityNames,
    provinceNames,
    barangaysByCity: barangaysByCityOf(barangays),
    barangays,
    ...(centroids ? { centroids } : {}),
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

function createKeyedResource<T, K extends string>(
  parse: (raw: unknown, key: K) => T | null,
  testFallback: ((key: K) => T | null) | null,
  onLoaded?: () => void,
) {
  const states = new Map<K, ResourceState<T>>();
  function stateFor(key: K): ResourceState<T> {
    let state = states.get(key);
    if (!state) {
      state = { cached: null, pending: null, failed: null };
      states.set(key, state);
    }
    return state;
  }
  async function load(
    key: K,
    url: string,
    fetchImpl?: typeof fetch,
  ): Promise<T | null> {
    const state = stateFor(key);
    if (state.cached?.url === url) return state.cached.value;
    if (state.pending?.url === url) return state.pending.promise;
    if (state.failed?.url === url && Date.now() - state.failed.at < RETRY_MS) {
      return null;
    }
    if (!fetchImpl && inTest()) return testFallback ? testFallback(key) : null;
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
        const parsed = parse(await response.json(), key);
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
  function peek(key: K): T | null {
    return states.get(key)?.cached?.value ?? null;
  }
  function clear(): void {
    states.clear();
  }
  return { load, peek, clear };
}

let fixtureGazetteer: PsgcGazetteer | null = null;
let fixtureBounds: AreaBoundsMap | null = null;
let fixtureNationalIndex: NationalGeoIndex | null = null;
const fixtureSlices = new Map<string, UtilityGeoSlice>();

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

function getFixtureNationalIndex(): NationalGeoIndex {
  if (!fixtureNationalIndex) {
    fixtureNationalIndex = buildNationalGeoIndex(
      getFixtureGazetteer(),
      getFixtureBounds(),
    );
  }
  return fixtureNationalIndex;
}

function getFixtureSlice(utilityId: string): UtilityGeoSlice | null {
  const existing = fixtureSlices.get(utilityId);
  if (existing) return existing;
  const utility = getUtility(utilityId);
  if (!utility) return null;
  const slice = buildUtilityGeoSlice(
    utility,
    getFixtureGazetteer(),
    getFixtureBounds(),
    null,
  );
  fixtureSlices.set(utilityId, slice);
  return slice;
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
const nationalIndexResource = createKeyedResource<NationalGeoIndex, "national">(
  parseNationalGeoIndex,
  () => getFixtureNationalIndex(),
);
const utilitySliceResource = createKeyedResource<UtilityGeoSlice, string>(
  parseUtilityGeoSlice,
  getFixtureSlice,
  () => {
    geoBundleVersion += 1;
  },
);

export function getGeoBundleVersion(): number {
  return geoBundleVersion;
}

export function isFullGeoBundleLoaded(): boolean {
  return gazetteerResource.peek() !== null && boundsResource.peek() !== null;
}

export function getLoadedUtilityGeoSlice(
  utilityId: string,
): UtilityGeoSlice | null {
  return utilitySliceResource.peek(utilityId);
}

export function clearGeoBundleCache(): void {
  centroidsResource.clear();
  gazetteerResource.clear();
  boundsResource.clear();
  nationalIndexResource.clear();
  utilitySliceResource.clear();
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

export async function loadNationalGeoIndex(
  baseUrl: string = env.GEO_BUNDLE_BASE_URL,
  fetchImpl?: typeof fetch,
): Promise<NationalGeoIndex | null> {
  return nationalIndexResource.load(
    "national",
    bundleUrl(baseUrl, "geo/national-index.json"),
    fetchImpl,
  );
}

export async function loadUtilityGeoSlice(
  utilityId: string,
  baseUrl: string = env.GEO_BUNDLE_BASE_URL,
  fetchImpl?: typeof fetch,
): Promise<UtilityGeoSlice | null> {
  return utilitySliceResource.load(
    utilityId,
    bundleUrl(baseUrl, `geo/utilities/${utilityId}.json`),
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

export function getLoadedPsgcGazetteer(): PsgcGazetteer | null {
  return gazetteerResource.peek() ?? (inTest() ? getFixtureGazetteer() : null);
}

export function getPsgcGazetteer(): PsgcGazetteer {
  const loaded = getLoadedPsgcGazetteer();
  if (loaded) return loaded;
  throw new Error("Geo bundle gazetteer not loaded from R2");
}

export function getAreaBounds(): AreaBoundsMap {
  const loaded = boundsResource.peek();
  if (loaded) return loaded;
  if (!inTest()) throw new Error("Geo bundle area bounds not loaded from R2");
  return getFixtureBounds();
}

export function centerForUtility(
  municipalities: readonly string[],
  bounds: AreaBoundsMap,
): [number, number] | null {
  let west = Number.POSITIVE_INFINITY;
  let south = Number.POSITIVE_INFINITY;
  let east = Number.NEGATIVE_INFINITY;
  let north = Number.NEGATIVE_INFINITY;
  for (const pcode of municipalities) {
    const box = bounds[pcode] ?? bounds[tilePsgcFor(pcode)];
    if (!box) continue;
    west = Math.min(west, box[0]);
    south = Math.min(south, box[1]);
    east = Math.max(east, box[2]);
    north = Math.max(north, box[3]);
  }
  if (!Number.isFinite(west)) return null;
  const round5 = (value: number) => Math.round(value * 100_000) / 100_000;
  return [round5((west + east) / 2), round5((south + north) / 2)];
}

export function buildNationalGeoIndex(
  gazetteer: PsgcGazetteer,
  bounds: AreaBoundsMap,
  utilities: readonly UtilityConfig[] = listActiveUtilities(),
): NationalGeoIndex {
  const utilityCenters: Record<string, [number, number] | null> = {};
  for (const utility of utilities) {
    utilityCenters[utility.id] = centerForUtility(
      utility.municipalities,
      bounds,
    );
  }
  return {
    psgcVersion: gazetteer.psgcVersion,
    cities: gazetteer.cities ?? {},
    provinces: gazetteer.provinces ?? {},
    utilityCenters,
  };
}

function utilityGeoSliceData(
  utility: UtilityConfig,
  gazetteer: PsgcGazetteer,
  allBounds: AreaBoundsMap,
) {
  const municipalities = utility.municipalities;
  const municipalitySet = new Set(municipalities);
  const barangays = gazetteer.barangays.filter((entry) =>
    municipalitySet.has(entry.cityPcode),
  );
  const provinceCodes = new Set<string>();
  for (const pcode of municipalities) {
    const province = pcodeAtLevel(pcode, "province");
    if (province) provinceCodes.add(province);
    for (const tilePcode of provinceTilePcodes(pcode)) {
      provinceCodes.add(tilePcode);
    }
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

  return {
    utilityId: utility.id,
    psgcVersion: gazetteer.psgcVersion,
    bounds,
    cityNames,
    provinceNames,
    barangaysByCity: barangaysByCityOf(barangays),
    barangays,
    pcodes: new Set([...Object.keys(bounds), ...barangays.map((b) => b.pcode)]),
  };
}

export function buildUtilityGeoSlice(
  utility: UtilityConfig,
  gazetteer: PsgcGazetteer,
  bounds: AreaBoundsMap,
  centroids?: AreaCentroids | null,
): UtilityGeoSlice {
  const data = utilityGeoSliceData(utility, gazetteer, bounds);
  const slice: UtilityGeoSlice = {
    utilityId: data.utilityId,
    psgcVersion: data.psgcVersion,
    bounds: data.bounds,
    cityNames: data.cityNames,
    provinceNames: data.provinceNames,
    barangaysByCity: data.barangaysByCity,
    barangays: data.barangays,
  };
  if (centroids) {
    const areas: Record<string, AreaCentroid> = {};
    for (const [pcode, centroid] of Object.entries(centroids.areas)) {
      if (data.pcodes.has(pcode)) areas[pcode] = centroid;
    }
    slice.centroids = {
      ...(centroids.censusVintage !== undefined
        ? { censusVintage: centroids.censusVintage }
        : {}),
      ...(centroids.hrslVintage !== undefined
        ? { hrslVintage: centroids.hrslVintage }
        : {}),
      areas,
    };
  }
  return slice;
}

export function getUtilityGeoData(utilityId: string): UtilityGeoData {
  const utility = getUtility(utilityId);
  if (!utility) {
    return {
      bounds: {},
      cityNames: {},
      provinceNames: {},
      barangaysByCity: {},
    };
  }
  const data = utilityGeoSliceData(
    utility,
    getPsgcGazetteer(),
    getAreaBounds(),
  );
  return {
    bounds: data.bounds,
    cityNames: data.cityNames,
    provinceNames: data.provinceNames,
    barangaysByCity: data.barangaysByCity,
  };
}
