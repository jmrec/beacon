import type { Map as MapLibreMap } from "maplibre-gl";
import { env } from "../env";
import { pmtilesUrl, registerPmtilesProtocol } from "./pmtiles-protocol";

export const BENGUET_SOURCE = "benguet";

export const LEVEL_PCODE_MAP = {
  barangay: "adm4_pcode",
  city: "adm3_pcode",
  province: "adm2_pcode",
} as const;

export const LEVELS = [
  {
    id: "barangay",
    pcodeKey: LEVEL_PCODE_MAP.barangay,
    label: "Barangay",
    color: "#088",
  },
  {
    id: "city",
    pcodeKey: LEVEL_PCODE_MAP.city,
    label: "City/Mun.",
    color: "#088",
  },
  {
    id: "province",
    pcodeKey: LEVEL_PCODE_MAP.province,
    label: "Province",
    color: "#088",
  },
] as const;

export type AdminLevel = (typeof LEVELS)[number]["id"];
export type PcodeKey = (typeof LEVELS)[number]["pcodeKey"];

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
    promoteId: LEVEL_PCODE_MAP,
    encoding: "mlt",
  });
}
