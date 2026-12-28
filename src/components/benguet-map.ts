import type { Map as MapLibreMap } from "maplibre-gl";
import { env } from "../env";
import { pcodeAtLevel } from "../lib/psgc.ts";
import tileBarangays from "../outages/crosswalk/tile-barangays.json";
import { pmtilesUrl, registerPmtilesProtocol } from "./pmtiles-protocol";

export const BENGUET_SOURCE = "benguet";

export const LEVELS = [
  {
    id: "barangay",
    sourceLayer: "PH_Adm4_BgySubMuns",
    pcodeKey: "adm4_psgc",
    label: "Barangay",
    color: "#088",
  },
  {
    id: "city",
    sourceLayer: "PH_Adm3_MuniCities",
    pcodeKey: "adm3_psgc",
    label: "City/Mun.",
    color: "#088",
  },
  {
    id: "province",
    sourceLayer: "PH_Adm2_ProvDists",
    pcodeKey: "adm2_psgc",
    label: "Province",
    color: "#088",
  },
] as const;

export type AdminLevel = (typeof LEVELS)[number]["id"];
export type PcodeKey = (typeof LEVELS)[number]["pcodeKey"];

const PROMOTE_ID: Record<string, string> = Object.fromEntries(
  LEVELS.map((level) => [level.sourceLayer, level.pcodeKey]),
);

const CITY_NAMES = new Map<string, string>();
for (const row of tileBarangays) {
  if (!CITY_NAMES.has(row.cityPcode)) CITY_NAMES.set(row.cityPcode, row.city);
}
const PROVINCE_NAMES: Record<string, string> = {
  "1401100000": "Benguet",
};

/** City/municipality name for a barangay or city PSGC, when known. */
export function cityNameFor(pcode: string | undefined): string | undefined {
  const city = pcodeAtLevel(pcode, "city");
  return city ? CITY_NAMES.get(city) : undefined;
}

/** Province name for any PSGC inside it, when known. */
export function provinceNameFor(pcode: string | undefined): string | undefined {
  const province = pcodeAtLevel(pcode, "province");
  return province ? PROVINCE_NAMES[province] : undefined;
}

export const CENTER: [number, number] = [120.594542, 16.410872];
export const LIGHT_STYLE_URL = "https://tiles.openfreemap.org/styles/positron";
export const DARK_STYLE_URL = "https://tiles.openfreemap.org/styles/dark";
export const BENGUET_BOUNDS: [[number, number], [number, number]] = [
  [119.711151, 16.060331],
  [121.654358, 16.988502],
];

export function addBenguetSource(map: MapLibreMap) {
  if (map.getSource(BENGUET_SOURCE)) return;
  registerPmtilesProtocol();
  map.addSource(BENGUET_SOURCE, {
    type: "vector",
    url: pmtilesUrl(env.VITE_BOUNDARY_PMTILES_URL),
    promoteId: PROMOTE_ID,
  });
}
