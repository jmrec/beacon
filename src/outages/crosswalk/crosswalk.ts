import { pcodeAtLevel } from "../../lib/psgc.ts";
import overridesJson from "./overrides.json";
import tilesJson from "./tile-barangays.json";

export interface TileBarangay {
  pcode: string;
  barangay: string;
  cityPcode: string;
  city: string;
}

export interface CrosswalkEntry extends TileBarangay {
  provincePcode: string;
}

export interface BenecoBarangay {
  barangayId: number;
  barangay: string;
  municipality: string;
}

export interface Crosswalk {
  entries: Map<number, CrosswalkEntry>;
  unmatched: BenecoBarangay[];
}

const STOP_WORDS = /\b(CITY|OF|MUNICIPALITY|BARANGAY|BRGY|CAPITAL)\b/g;

function normalize(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/\(.*?\)/g, "")
    .replace(/\bSTO\./g, "SANTO")
    .replace(/\bSTA\./g, "SANTA")
    .replace(/\bST\./g, "SAINT")
    .replace(/[^A-Z0-9 ]/g, " ")
    .replace(STOP_WORDS, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const sortedTokens = (value: string) =>
  normalize(value).split(" ").sort().join(" ");
const isPoblacion = (value: string) => normalize(value).startsWith("POBLACION");

const entryOf = (tile: TileBarangay): CrosswalkEntry => ({
  ...tile,
  provincePcode: pcodeAtLevel(tile.cityPcode, "province") ?? "1401100000",
});

export function buildCrosswalk(
  barangays: readonly BenecoBarangay[],
  tiles: readonly TileBarangay[] = tilesJson,
  overrides: Readonly<Record<string, string>> = overridesJson,
): Crosswalk {
  const byPcode = new Map(tiles.map((tile) => [tile.pcode, tile]));
  const byName = new Map<string, TileBarangay[]>();
  const poblacionByCity = new Map<string, TileBarangay[]>();
  for (const tile of tiles) {
    const city = sortedTokens(tile.city);
    const key = `${city}|${sortedTokens(tile.barangay)}`;
    byName.set(key, [...(byName.get(key) ?? []), tile]);
    if (isPoblacion(tile.barangay)) {
      poblacionByCity.set(city, [...(poblacionByCity.get(city) ?? []), tile]);
    }
  }

  const entries = new Map<number, CrosswalkEntry>();
  const unmatched: BenecoBarangay[] = [];

  for (const barangay of barangays) {
    const overridden = byPcode.get(
      overrides[String(barangay.barangayId)] ?? "",
    );
    const city = sortedTokens(barangay.municipality);
    const named = byName.get(`${city}|${sortedTokens(barangay.barangay)}`);
    const poblacion = isPoblacion(barangay.barangay)
      ? poblacionByCity.get(city)
      : undefined;
    const candidates = overridden ? [overridden] : (named ?? poblacion ?? []);

    if (candidates.length === 1) {
      entries.set(barangay.barangayId, entryOf(candidates[0]));
    } else {
      unmatched.push(barangay);
    }
  }
  return { entries, unmatched };
}
