import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import utilitiesJson from "../src/data/utilities.json" with { type: "json" };
import tiles from "../src/outages/crosswalk/tile-barangays.json" with { type: "json" };
import { repairMojibake } from "../src/lib/mojibake.ts";
import { areaLevelOfPsgc, pcodeAtLevel } from "../src/lib/psgc.ts";

const PAGE_SIZE = 1000;
export const MAX_PAGES = 200;
export const BETTERGOV_Q2_2024_BASE =
  "https://statistics.bettergov.ph/api/classification/psgc/Q2_2024";

export interface BetterGovArea {
  code: string;
  area_name: string;
}

export interface GazetteerEntry {
  pcode: string;
  barangay: string;
  cityPcode: string;
  city: string;
}

export interface GazetteerFile {
  psgcVersion: "Q2_2024";
  syncedAt: string;
  provinces: Record<string, string>;
  cities: Record<string, string>;
  barangays: GazetteerEntry[];
}

interface CliArgs {
  all: boolean;
  out?: string;
  barangaysFile?: string;
  municipalitiesFile?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function payloadItems(payload: unknown): BetterGovArea[] {
  const raw = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.results)
      ? payload.results
      : null;
  if (!raw) {
    throw new Error("Expected a JSON array or an object with a results array");
  }
  return raw.filter(
    (item): item is BetterGovArea =>
      isRecord(item) &&
      typeof item.code === "string" &&
      typeof item.area_name === "string",
  );
}

export function allowedMunicipalitiesFromUtilities(
  utilities: readonly { municipalities: readonly string[] }[] = utilitiesJson,
): string[] {
  return [...new Set(utilities.flatMap((utility) => utility.municipalities))];
}

export function withProvinceCityNames(
  municipalities: readonly BetterGovArea[],
  provinces: readonly BetterGovArea[],
  tileCities: readonly { cityPcode: string; city: string }[] = tiles,
): BetterGovArea[] {
  const knownCodes = new Set(municipalities.map((item) => item.code));
  const cityNames = new Map<string, string>(
    tileCities.map((tile) => [tile.cityPcode, repairMojibake(tile.city)]),
  );
  for (const item of provinces) {
    if (areaLevelOfPsgc(item.code) === "city" && !cityNames.has(item.code)) {
      cityNames.set(item.code, repairMojibake(item.area_name).trim());
    }
  }
  return [
    ...municipalities,
    ...[...cityNames]
      .filter(([code]) => !knownCodes.has(code))
      .map(([code, area_name]) => ({ code, area_name })),
  ];
}

export function buildCityNames(
  barangays: readonly { cityPcode: string; city: string }[],
  tileCities: readonly { cityPcode: string; city: string }[] = tiles,
): Record<string, string> {
  const byPcode = new Map<string, string>();
  for (const row of tileCities) {
    if (!byPcode.has(row.cityPcode)) {
      byPcode.set(row.cityPcode, repairMojibake(row.city));
    }
  }
  for (const row of barangays) {
    if (!byPcode.has(row.cityPcode)) {
      byPcode.set(row.cityPcode, repairMojibake(row.city));
    }
  }
  return Object.fromEntries(
    [...byPcode.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

export function buildProvinces(
  areas: readonly BetterGovArea[] = [],
): Record<string, string> {
  const byCode = new Map<string, string>();
  for (const item of areas) {
    if (areaLevelOfPsgc(item.code) !== "province") continue;
    const name = repairMojibake(item.area_name).trim();
    if (name) byCode.set(item.code, name);
  }
  return Object.fromEntries(
    [...byCode.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

export function buildGazetteer({
  barangays,
  municipalities,
  provinces = [],
  allowedMunicipalities,
  syncedAt = new Date().toISOString(),
  tileCities = tiles,
}: {
  barangays: readonly BetterGovArea[];
  municipalities: readonly BetterGovArea[];
  provinces?: readonly BetterGovArea[];
  allowedMunicipalities?: readonly string[];
  syncedAt?: string;
  tileCities?: readonly { cityPcode: string; city: string }[];
}): GazetteerFile {
  const allowed = allowedMunicipalities
    ? new Set(allowedMunicipalities)
    : null;
  const cityByPcode = new Map(
    municipalities.map((municipality) => [
      municipality.code,
      repairMojibake(municipality.area_name).trim(),
    ]),
  );
  const byPcode = new Map<string, GazetteerEntry>();
  for (const area of barangays) {
    const cityPcode = pcodeAtLevel(area.code, "city");
    if (!cityPcode) continue;
    if (allowed && !allowed.has(cityPcode)) continue;
    const city = cityByPcode.get(cityPcode);
    const barangay = repairMojibake(area.area_name).trim();
    if (!city || !barangay) continue;
    byPcode.set(area.code, {
      pcode: area.code,
      barangay,
      cityPcode,
      city,
    });
  }
  const entries = [...byPcode.values()].sort((a, b) =>
    a.pcode < b.pcode ? -1 : a.pcode > b.pcode ? 1 : 0,
  );
  const cityMap = buildCityNames(entries, tileCities);
  for (const municipality of municipalities) {
    if (allowed && !allowed.has(municipality.code)) continue;
    if (!(municipality.code in cityMap)) {
      cityMap[municipality.code] = repairMojibake(
        municipality.area_name,
      ).trim();
    }
  }
  const cities = Object.fromEntries(
    Object.entries(cityMap).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  return {
    psgcVersion: "Q2_2024",
    syncedAt,
    provinces: buildProvinces(provinces),
    cities,
    barangays: entries,
  };
}

export async function fetchAllPages<T>(
  url: string,
  fetchImpl: typeof fetch = fetch,
): Promise<T[]> {
  const all: T[] = [];
  const visited = new Set<string>();
  const separator = url.includes("?") ? "&" : "?";
  let pageUrl: string | null =
    `${url}${separator}page=1&page_size=${PAGE_SIZE}`;
  for (let page = 1; pageUrl; page++) {
    if (page > MAX_PAGES) {
      throw new Error(`Exceeded ${MAX_PAGES} pages fetching ${url}`);
    }
    if (visited.has(pageUrl)) break;
    visited.add(pageUrl);
    const response = await fetchImpl(pageUrl);
    if (!response.ok) {
      throw new Error(`Failed to fetch ${pageUrl}: HTTP ${response.status}`);
    }
    const payload: unknown = await response.json();
    const pageRecords = payloadItems(payload) as T[];
    if (pageRecords.length === 0) break;
    all.push(...pageRecords);
    const next =
      isRecord(payload) && !Array.isArray(payload) ? payload.next : null;
    pageUrl =
      typeof next === "string" && next
        ? new URL(next, pageUrl).toString()
        : null;
  }
  return all;
}

export function loadAreaFile(path: string): BetterGovArea[] {
  return payloadItems(JSON.parse(readFileSync(path, "utf8")));
}

export function parseArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = { all: true };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--all") {
      args.all = true;
    } else if (arg === "--utilities-only") {
      args.all = false;
    } else if (arg === "--out") {
      const value = argv[++i];
      if (!value) throw new Error("--out requires a path");
      args.out = value;
    } else if (arg.startsWith("--out=")) {
      const value = arg.slice("--out=".length);
      if (!value) throw new Error("--out requires a path");
      args.out = value;
    } else if (arg === "--barangays-file") {
      const value = argv[++i];
      if (!value) throw new Error("--barangays-file requires a path");
      args.barangaysFile = value;
    } else if (arg.startsWith("--barangays-file=")) {
      args.barangaysFile = arg.slice("--barangays-file=".length);
    } else if (arg === "--municipalities-file") {
      const value = argv[++i];
      if (!value) throw new Error("--municipalities-file requires a path");
      args.municipalitiesFile = value;
    } else if (arg.startsWith("--municipalities-file=")) {
      args.municipalitiesFile = arg.slice("--municipalities-file=".length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const barangays = args.barangaysFile
    ? loadAreaFile(args.barangaysFile)
    : await fetchAllPages<BetterGovArea>(
        `${BETTERGOV_Q2_2024_BASE}/barangays`,
      );
  const municipalities = args.municipalitiesFile
    ? loadAreaFile(args.municipalitiesFile)
    : await fetchAllPages<BetterGovArea>(
        `${BETTERGOV_Q2_2024_BASE}/municipalities`,
      );
  // BetterGov's municipalities list omits highly urbanized cities (e.g. Baguio,
  // Cebu City, Mandaue City); they live under /provinces in PSA's PSGC schema.
  const provinces = args.municipalitiesFile
    ? []
    : await fetchAllPages<BetterGovArea>(
        `${BETTERGOV_Q2_2024_BASE}/provinces`,
      );
  const withKnownCities = withProvinceCityNames(municipalities, provinces);
  const gazetteer = buildGazetteer({
    barangays,
    municipalities: withKnownCities,
    provinces,
    allowedMunicipalities: args.all
      ? undefined
      : allowedMunicipalitiesFromUtilities(),
  });
  const file = args.out
    ? resolve(args.out)
    : resolve(import.meta.dirname, "../.tmp/beacon-psgc-gazetteer.json");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(gazetteer)}\n`);
  console.log(`Wrote ${gazetteer.barangays.length} barangays to ${file}`);
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  await main();
}
