import type { AreaLabels } from "../components/sheet.ts";
import { type AreaLevel, areaLevelOfPsgc, pcodeAtLevel } from "../lib/psgc.ts";
import { loadPsgcGazetteer, type PsgcGazetteer } from "./geo-bundle.ts";
import { listActiveUtilities, type UtilityConfig } from "./utilities.ts";

/** One area a user can search for and pick as their home area. */
export interface AreaSearchResult {
  level: AreaLevel;
  pcode: string;
  labels: AreaLabels;
  utilityIds: string[];
}

/** A searchable catalog of every area served by an active utility. */
export interface AreaSearchIndex {
  search(query: string, limit?: number): AreaSearchResult[];
}

type UtilityLike = Pick<UtilityConfig, "id" | "municipalities" | "active">;

interface IndexEntry {
  result: AreaSearchResult;
  foldedPrimary: string;
  foldedPlace: string;
  bonus: number;
}

const DEFAULT_LIMIT = 10;

function fold(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function addUtility(
  map: Map<string, string[]>,
  pcode: string,
  utilityId: string,
) {
  const ids = map.get(pcode);
  if (!ids) {
    map.set(pcode, [utilityId]);
  } else if (!ids.includes(utilityId)) {
    ids.push(utilityId);
  }
}

export function buildAreaSearchIndex(
  gazetteer: PsgcGazetteer,
  utilities: readonly UtilityLike[] = listActiveUtilities(),
): AreaSearchIndex {
  const cityUtilities = new Map<string, string[]>();
  const provinceUtilities = new Map<string, string[]>();
  for (const utility of utilities) {
    if (!utility.active) continue;
    for (const municipality of utility.municipalities) {
      const cityPcode = pcodeAtLevel(municipality, "city");
      if (cityPcode) addUtility(cityUtilities, cityPcode, utility.id);
      const provincePcode = pcodeAtLevel(municipality, "province");
      if (provincePcode) {
        addUtility(provinceUtilities, provincePcode, utility.id);
      }
    }
  }

  const cityNameByPcode = new Map<string, string>();
  for (const entry of gazetteer.barangays) {
    if (!cityNameByPcode.has(entry.cityPcode)) {
      cityNameByPcode.set(entry.cityPcode, entry.city);
    }
  }

  const provinceName = (cityPcode: string): string | undefined => {
    const provincePcode = pcodeAtLevel(cityPcode, "province");
    if (!provincePcode || areaLevelOfPsgc(provincePcode) !== "province") {
      return undefined;
    }
    return gazetteer.provinces?.[provincePcode];
  };

  const entries: IndexEntry[] = [];
  const seen = new Set<string>();
  const add = (result: AreaSearchResult, bonus: number) => {
    if (seen.has(result.pcode)) return;
    seen.add(result.pcode);
    entries.push({
      result,
      foldedPrimary: fold(result.labels.primary),
      foldedPlace: fold(result.labels.secondary ?? ""),
      bonus,
    });
  };

  for (const [pcode, utilityIds] of provinceUtilities) {
    if (areaLevelOfPsgc(pcode) !== "province") continue;
    const name = gazetteer.provinces?.[pcode];
    if (!name) continue;
    add({ level: "province", pcode, labels: { primary: name }, utilityIds }, 0);
  }

  for (const [pcode, utilityIds] of cityUtilities) {
    const name = gazetteer.cities?.[pcode] ?? cityNameByPcode.get(pcode);
    if (!name) continue;
    const province = provinceName(pcode);
    add(
      {
        level: "city",
        pcode,
        labels: { primary: name, ...(province ? { secondary: province } : {}) },
        utilityIds,
      },
      0,
    );
  }

  for (const entry of gazetteer.barangays) {
    const utilityIds = cityUtilities.get(entry.cityPcode);
    if (!utilityIds) continue;
    const province = provinceName(entry.cityPcode);
    add(
      {
        level: "barangay",
        pcode: entry.pcode,
        labels: {
          primary: entry.barangay,
          secondary: gazetteer.cities?.[entry.cityPcode] ?? entry.city,
          ...(province ? { tertiary: province } : {}),
        },
        utilityIds,
      },
      0.5,
    );
  }

  return {
    search(query: string, limit = DEFAULT_LIMIT): AreaSearchResult[] {
      const q = fold(query);
      if (!q) return [];
      const ranked: { entry: IndexEntry; rank: number }[] = [];
      for (const entry of entries) {
        let rank: number | null = null;
        if (entry.foldedPrimary.startsWith(q)) {
          rank = entry.bonus;
        } else if (entry.foldedPrimary.includes(q)) {
          rank = 2 + entry.bonus;
        } else if (`${entry.foldedPrimary} ${entry.foldedPlace}`.includes(q)) {
          rank = 4;
        }
        if (rank !== null) ranked.push({ entry, rank });
      }
      ranked.sort((a, b) => a.rank - b.rank);
      return ranked.slice(0, limit).map(({ entry }) => entry.result);
    },
  };
}

let cachedIndex: { gazetteer: PsgcGazetteer; index: AreaSearchIndex } | null =
  null;

export async function searchAreaCatalog(
  query: string,
  limit = DEFAULT_LIMIT,
): Promise<AreaSearchResult[]> {
  if (!query.trim()) return [];
  const gazetteer = await loadPsgcGazetteer();
  if (!gazetteer) throw new Error("Area gazetteer not loaded");
  if (cachedIndex?.gazetteer !== gazetteer) {
    cachedIndex = {
      gazetteer,
      index: buildAreaSearchIndex(gazetteer, listActiveUtilities()),
    };
  }
  return cachedIndex.index.search(query, limit);
}
