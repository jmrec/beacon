import type { FilterSpecification, Map as MapLibreMap } from "maplibre-gl";
import { env } from "../env";
import {
  pcodeAtLevel,
  provinceTilePcodes,
  psgcToTileId,
  tilePsgcFor,
} from "../lib/psgc.ts";
import { getUtility } from "../outages/utilities.ts";
import { pmtilesUrl, registerPmtilesProtocol } from "./pmtiles-protocol";

export const BENGUET_SOURCE = "benguet";

export const LEVELS = [
  {
    id: "barangay",
    sourceLayer: "PH_Adm4_BgySubMuns",
    pcodeKey: "adm4_psgc",
    label: "Barangay",
    color: "#0a44bd",
  },
  {
    id: "city",
    sourceLayer: "PH_Adm3_MuniCities",
    pcodeKey: "adm3_psgc",
    label: "City/Mun.",
    color: "#0a44bd",
  },
  {
    id: "province",
    sourceLayer: "PH_Adm2_ProvDists",
    pcodeKey: "adm2_psgc",
    label: "Province",
    color: "#0a44bd",
  },
] as const;

export type AdminLevel = (typeof LEVELS)[number]["id"];
export type PcodeKey = (typeof LEVELS)[number]["pcodeKey"];

const PROMOTE_ID: Record<string, string> = Object.fromEntries(
  LEVELS.map((level) => [level.sourceLayer, level.pcodeKey]),
);

/** City/municipality name for a barangay or city PSGC, when known. */
export function cityNameFor(
  pcode: string | undefined,
  cityNames?: Record<string, string>,
): string | undefined {
  const city = pcodeAtLevel(pcode, "city");
  return city ? cityNames?.[city] : undefined;
}

/** Province name for any PSGC inside it, when known. */
export function provinceNameFor(
  pcode: string | undefined,
  provinceNames?: Record<string, string>,
): string | undefined {
  const province = pcodeAtLevel(pcode, "province");
  return province ? provinceNames?.[province] : undefined;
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
  areaBounds?: Record<string, number[]>,
): [[number, number], [number, number]] {
  let box: [number, number, number, number] | null = null;
  for (const pcode of getUtility(utilityId)?.municipalities ?? []) {
    const b = areaBounds?.[pcode] ?? areaBounds?.[tilePsgcFor(pcode)];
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
      ...new Set(municipalities.flatMap(provinceTilePcodes).map(psgcToTileId)),
    ];
    if (provinceTileIds.length === 0) {
      return ["==", ["get", "adm2_psgc"], -1];
    }
    return ["in", ["get", "adm2_psgc"], ["literal", provinceTileIds]];
  }
  const muniTileIds = [
    ...new Set(municipalities.map((p) => psgcToTileId(tilePsgcFor(p)))),
  ];
  if (muniTileIds.length === 0) {
    return ["==", ["get", "adm3_psgc"], -1];
  }
  const byMuni: FilterSpecification = [
    "in",
    ["get", "adm3_psgc"],
    ["literal", muniTileIds],
  ];
  // PH_Adm4_BgySubMuns also contains Manila's 14 SubMun district polygons
  // overlapping its barangays; exclude them so barangay hover/click hits the
  // barangay itself instead of the surrounding district (e.g. Sampaloc).
  if (level === "barangay") {
    return ["all", byMuni, ["!=", ["get", "geo_level"], "SubMun"]];
  }
  return byMuni;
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
