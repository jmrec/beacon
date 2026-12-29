import type { FilterSpecification, Map as MapLibreMap } from "maplibre-gl";
import { env } from "../env";
import { pcodeAtLevel, psgcToTileId } from "../lib/psgc.ts";
import { getUtility } from "../outages/utilities.ts";
import areaBounds from "./area-bounds.json";
import cityNames from "./city-names.json";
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

const CITY_NAMES: Record<string, string> = cityNames;
const PROVINCE_NAMES: Record<string, string> = {
  "0102900000": "Ilocos Sur",
  "0105500000": "Pangasinan",
  "0300800000": "Bataan",
  "0301400000": "Bulacan",
  "0305400000": "Pampanga",
  "0401000000": "Batangas",
  "0402100000": "Cavite",
  "0403400000": "Laguna",
  "0405600000": "Quezon",
  "0405800000": "Rizal",
  "0500500000": "Albay",
  "0501700000": "Camarines Sur",
  "0502000000": "Catanduanes",
  "0601900000": "Capiz",
  "0607900000": "Guimaras",
  "0702200000": "Cebu",
  "0803700000": "Leyte",
  "0804800000": "Northern Samar",
  "1400100000": "Abra",
  "1401100000": "Benguet",
};
const AREA_BOUNDS = areaBounds as Record<string, number[]>;

/** City/municipality name for a barangay or city PSGC, when known. */
export function cityNameFor(pcode: string | undefined): string | undefined {
  const city = pcodeAtLevel(pcode, "city");
  return city ? CITY_NAMES[city] : undefined;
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
export const PHILIPPINES_BOUNDS: [[number, number], [number, number]] = [
  [116.5, 4.5],
  [127.0, 21.5],
];

export function boundsForUtility(
  utilityId: string,
): [[number, number], [number, number]] {
  let box: [number, number, number, number] | null = null;
  for (const pcode of getUtility(utilityId)?.municipalities ?? []) {
    const b = AREA_BOUNDS[pcode];
    if (!b || b.length < 4) continue;
    const [west, south, east, north] = b;
    box = box
      ? [
          Math.min(box[0], west),
          Math.min(box[1], south),
          Math.max(box[2], east),
          Math.max(box[3], north),
        ]
      : [west, south, east, north];
  }
  return box
    ? [
        [box[0], box[1]],
        [box[2], box[3]],
      ]
    : BENGUET_BOUNDS;
}

/** MapLibre filter limiting a boundary layer to the utility's service area. */
export function utilityFilterForLevel(
  utilityId: string,
  level: AdminLevel,
): FilterSpecification {
  const municipalities = getUtility(utilityId)?.municipalities ?? [];
  if (level === "province") {
    const provinceTileIds = [
      ...new Set(
        municipalities
          .map((pcode) => pcodeAtLevel(pcode, "province"))
          .filter((pcode): pcode is string => pcode != null)
          .map(psgcToTileId),
      ),
    ];
    if (provinceTileIds.length === 0) {
      return ["==", ["get", "adm2_psgc"], -1];
    }
    return ["in", ["get", "adm2_psgc"], ["literal", provinceTileIds]];
  }
  const muniTileIds = municipalities.map(psgcToTileId);
  if (muniTileIds.length === 0) {
    return ["==", ["get", "adm3_psgc"], -1];
  }
  return ["in", ["get", "adm3_psgc"], ["literal", muniTileIds]];
}

export function addBenguetSource(map: MapLibreMap) {
  if (map.getSource(BENGUET_SOURCE)) return;
  registerPmtilesProtocol();
  map.addSource(BENGUET_SOURCE, {
    type: "vector",
    url: pmtilesUrl(env.VITE_BOUNDARY_PMTILES_URL),
    promoteId: PROMOTE_ID,
  });
}
