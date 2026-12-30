import type { AreaLabels } from "../components/sheet.ts";
import { type AreaLevel, areaLevelOfPsgc, pcodeAtLevel } from "../lib/psgc.ts";
import { loadPsgcGazetteer, type PsgcGazetteer } from "./geo-bundle.ts";
import type { D1Executor } from "./store/d1-store.ts";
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

export interface AreaSearchService {
  search(query: string, limit?: number): Promise<AreaSearchResult[]>;
}

export interface AreaCatalogRow {
  pcode: string;
  level: AreaLevel;
  labels: AreaLabels;
  foldedPrimary: string;
  foldedPlace: string;
  utilityIds: string[];
  rankBonus: number;
}

type UtilityLike = Pick<UtilityConfig, "id" | "municipalities" | "active">;

interface IndexEntry {
  result: AreaSearchResult;
  foldedPrimary: string;
  tokens: string[];
  bonus: number;
}

interface CatalogQueryRow {
  pcode: string;
  level: AreaLevel;
  primaryLabel: string;
  secondaryLabel: string | null;
  tertiaryLabel: string | null;
  utilityIds: string;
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

function tokenizeFolded(value: string): string[] {
  return value.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

export function buildFtsQuery(foldedQuery: string): string {
  return tokenizeFolded(foldedQuery)
    .map((token) => `"${token}"*`)
    .join(" ");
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

export function buildAreaCatalogRows(
  gazetteer: PsgcGazetteer,
  utilities: readonly UtilityLike[] = listActiveUtilities(),
): AreaCatalogRow[] {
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

  const rows: AreaCatalogRow[] = [];
  const seen = new Set<string>();
  const add = (
    level: AreaLevel,
    pcode: string,
    labels: AreaLabels,
    utilityIds: string[],
    rankBonus: number,
  ) => {
    if (seen.has(pcode)) return;
    seen.add(pcode);
    rows.push({
      pcode,
      level,
      labels,
      foldedPrimary: fold(labels.primary),
      foldedPlace: fold(labels.secondary ?? ""),
      utilityIds: [...utilityIds],
      rankBonus,
    });
  };

  for (const [pcode, utilityIds] of provinceUtilities) {
    if (areaLevelOfPsgc(pcode) !== "province") continue;
    const name = gazetteer.provinces?.[pcode];
    if (!name) continue;
    add("province", pcode, { primary: name }, utilityIds, 0);
  }

  for (const [pcode, utilityIds] of cityUtilities) {
    const name = gazetteer.cities?.[pcode] ?? cityNameByPcode.get(pcode);
    if (!name) continue;
    const province = provinceName(pcode);
    add(
      "city",
      pcode,
      { primary: name, ...(province ? { secondary: province } : {}) },
      utilityIds,
      0,
    );
  }

  for (const entry of gazetteer.barangays) {
    const utilityIds = cityUtilities.get(entry.cityPcode);
    if (!utilityIds) continue;
    const province = provinceName(entry.cityPcode);
    add(
      "barangay",
      entry.pcode,
      {
        primary: entry.barangay,
        secondary: gazetteer.cities?.[entry.cityPcode] ?? entry.city,
        ...(province ? { tertiary: province } : {}),
      },
      utilityIds,
      0.5,
    );
  }

  return rows;
}

export function buildAreaSearchIndex(
  gazetteer: PsgcGazetteer,
  utilities: readonly UtilityLike[] = listActiveUtilities(),
): AreaSearchIndex {
  const entries: IndexEntry[] = buildAreaCatalogRows(gazetteer, utilities).map(
    (row) => ({
      result: {
        level: row.level,
        pcode: row.pcode,
        labels: row.labels,
        utilityIds: row.utilityIds,
      },
      foldedPrimary: row.foldedPrimary,
      tokens: [
        ...new Set([
          ...tokenizeFolded(row.foldedPrimary),
          ...tokenizeFolded(row.foldedPlace),
        ]),
      ],
      bonus: row.rankBonus,
    }),
  );

  return {
    search(query: string, limit = DEFAULT_LIMIT): AreaSearchResult[] {
      if (limit <= 0) return [];
      const q = fold(query);
      if (!q) return [];
      const queryTokens = tokenizeFolded(q);
      if (queryTokens.length === 0) return [];
      const buckets = new Map<number, IndexEntry[]>();
      for (const entry of entries) {
        const matches = queryTokens.every((token) =>
          entry.tokens.some((entryToken) => entryToken.startsWith(token)),
        );
        if (!matches) continue;
        let rank: number;
        if (entry.foldedPrimary.startsWith(q)) {
          rank = entry.bonus;
        } else if (entry.foldedPrimary.includes(q)) {
          rank = 2 + entry.bonus;
        } else {
          rank = 4;
        }
        const bucket = buckets.get(rank);
        if (bucket) bucket.push(entry);
        else buckets.set(rank, [entry]);
      }
      const results: AreaSearchResult[] = [];
      for (const rank of [...buckets.keys()].sort((a, b) => a - b)) {
        for (const entry of buckets.get(rank) ?? []) {
          results.push(entry.result);
          if (results.length >= limit) return results;
        }
      }
      return results;
    },
  };
}

function toResult(row: CatalogQueryRow): AreaSearchResult {
  const labels: AreaLabels = { primary: row.primaryLabel };
  if (row.secondaryLabel != null) labels.secondary = row.secondaryLabel;
  if (row.tertiaryLabel != null) labels.tertiary = row.tertiaryLabel;
  return {
    level: row.level,
    pcode: row.pcode,
    labels,
    utilityIds: JSON.parse(row.utilityIds) as string[],
  };
}

export function createD1AreaSearch(executor: D1Executor): AreaSearchService {
  return {
    async search(
      query: string,
      limit = DEFAULT_LIMIT,
    ): Promise<AreaSearchResult[]> {
      if (limit <= 0) return [];
      const folded = fold(query);
      if (!folded) return [];
      let rows: CatalogQueryRow[];
      try {
        rows = await executor.query<CatalogQueryRow>({
          sql: `SELECT a.pcode, a.level,
                       a.primary_label AS primaryLabel,
                       a.secondary_label AS secondaryLabel,
                       a.tertiary_label AS tertiaryLabel,
                       a.utility_ids AS utilityIds
                FROM area_catalog_fts
                JOIN area_catalog a ON a.rowid = area_catalog_fts.rowid
                WHERE area_catalog_fts MATCH ?
                ORDER BY CASE
                  WHEN a.folded_primary LIKE ? THEN a.rank_bonus
                  WHEN a.folded_primary LIKE ? THEN 2.0 + a.rank_bonus
                  ELSE 4.0
                END ASC, a.rowid ASC
                LIMIT ?`,
          params: [buildFtsQuery(folded), `${folded}%`, `%${folded}%`, limit],
        });
      } catch {
        return searchAreaCatalog(query, limit);
      }
      if (rows.length > 0) return rows.map(toResult);
      try {
        const populated = await executor.query<{ one: number }>({
          sql: "SELECT 1 FROM area_catalog LIMIT 1",
        });
        if (populated.length > 0) return [];
      } catch {
        // Missing table or unavailable D1: fall through to the in-memory index.
      }
      return searchAreaCatalog(query, limit);
    },
  };
}

let cachedIndex: { gazetteer: PsgcGazetteer; index: AreaSearchIndex } | null =
  null;

export async function searchAreaCatalog(
  query: string,
  limit = DEFAULT_LIMIT,
  options?: { d1?: D1Executor },
): Promise<AreaSearchResult[]> {
  if (!query.trim()) return [];
  if (options?.d1) {
    return createD1AreaSearch(options.d1).search(query, limit);
  }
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
