import { env } from "../env.ts";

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

const RETRY_MS = 10 * 60_000;

let cached: { url: string; value: AreaCentroids } | null = null;
let pending: { url: string; promise: Promise<AreaCentroids | null> } | null =
  null;
let failed: { url: string; at: number } | null = null;

export function clearGeoBundleCache(): void {
  cached = null;
  pending = null;
  failed = null;
}

function inTest(): boolean {
  return (
    typeof process !== "undefined" &&
    (process.env.VITEST === "true" || process.env.NODE_ENV === "test")
  );
}

function parseAreaCentroids(raw: unknown): AreaCentroids | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  if (
    !data.areas ||
    typeof data.areas !== "object" ||
    Array.isArray(data.areas)
  ) {
    return null;
  }
  const areas: Record<string, AreaCentroid> = {};
  for (const [pcode, value] of Object.entries(
    data.areas as Record<string, unknown>,
  )) {
    if (!value || typeof value !== "object") return null;
    const entry = value as Record<string, unknown>;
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
  const result: AreaCentroids = {
    areas,
    ...(data.censusVintage !== undefined
      ? { censusVintage: data.censusVintage }
      : {}),
    ...(data.hrslVintage !== undefined
      ? { hrslVintage: data.hrslVintage }
      : {}),
  };
  return result;
}

export async function loadAreaCentroids(
  baseUrl: string = env.GEO_BUNDLE_BASE_URL,
  fetchImpl?: typeof fetch,
): Promise<AreaCentroids | null> {
  const url = `${baseUrl.replace(/\/+$/, "")}/beacon-area-centroids.json`;
  if (cached?.url === url) return cached.value;
  if (pending?.url === url) return pending.promise;
  if (failed?.url === url && Date.now() - failed.at < RETRY_MS) return null;
  if (!fetchImpl && inTest()) return null;
  const fetcher =
    fetchImpl ?? (typeof fetch === "function" ? fetch : undefined);
  if (!fetcher) {
    failed = { url, at: Date.now() };
    return null;
  }

  const task = {
    url,
    promise: Promise.resolve(null) as Promise<AreaCentroids | null>,
  };
  task.promise = (async () => {
    try {
      const response = await fetcher(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const parsed = parseAreaCentroids(await response.json());
      if (!parsed) throw new Error("invalid area centroids");
      cached = { url, value: parsed };
      failed = null;
      return parsed;
    } catch {
      failed = { url, at: Date.now() };
      return null;
    }
  })().finally(() => {
    if (pending === task) pending = null;
  });
  pending = task;
  return task.promise;
}
