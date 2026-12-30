import { createHash } from "node:crypto";
import MiniSearch from "minisearch";
import jaroWinkler from "talisman/metrics/jaro-winkler";
import type {
  AreaResolution,
  BarangayAffect,
  BarangayScope,
  Confidence,
  MunicipalityAffect,
} from "../../resolver/area-types.ts";
import type { FeederBarangayPair } from "../adms/types.ts";
import type { Crosswalk } from "../crosswalk/crosswalk.ts";
import tilesJson from "../crosswalk/tile-barangays.json";
import aliasesJson from "./aliases.json";
import {
  normalizePlace,
  separateRunOns,
  splitList,
  splitTopLevel,
} from "./text.ts";

export interface MatchInput {
  feeder: string | null;
  text: string;
}

export interface MatchResult {
  resolution: AreaResolution;
  unexplained: string[];
  complete: boolean;
}

interface BarangayRef {
  barangayId: number;
  name: string;
  names: Set<string>;
  municipality: string;
  municipalityKey: string;
  feeders: Set<string>;
  pcode: string | undefined;
}

interface ParsedItem {
  name: string;
  modifier: "whole" | "parts" | null;
  areas: string[];
  except: string[];
}

interface Hit {
  ref: BarangayRef;
  item: ParsedItem;
  confidence: Confidence;
}

interface LookupResult {
  ref: BarangayRef;
  fuzzy: boolean;
}

interface FuzzyDocument {
  id: string;
  name: string;
  aliases: string;
}

export type Aliases = Readonly<Record<string, string>>;

export interface GazetteerBarangay {
  id: number;
  name: string;
  pcode?: string;
  feeders: string[];
}

export interface GazetteerMunicipality {
  id: number;
  name: string;
  pcode?: string;
  barangays: GazetteerBarangay[];
}

export interface Gazetteer {
  municipalities: GazetteerMunicipality[];
  aliases: Aliases;
}

interface TileBarangay {
  pcode: string;
  barangay: string;
  cityPcode: string;
  city: string;
}

const numericId = (pcode: string) => Number(pcode.replace(/\D/g, ""));

// Bump when matching rules change: saved placements carry rulesVersion (and
// version() hashes it too), so reads fall back to live matching immediately
// and the poller recomputes stale saved placements.
export const MATCHING_RULES_VERSION = "2026-12-31-bare-municipality-whole";

const OUTSIDE_AREAS = new Set(
  [
    "la union",
    "pangasinan",
    "ilocos sur",
    "ilocos norte",
    "nueva vizcaya",
    "nueva ecija",
    "ifugao",
    "mountain province",
    "abra",
    "kalinga",
    "tarlac",
    "zambales",
    "bataan",
    "batanes",
    "cagayan",
    "isabela",
    "apayao",
    "aurora",
    "quirino",
    "bulacan",
    "pampanga",
    "cavite",
    "laguna",
    "rizal",
    "batangas",
    "quezon",
  ].map(normalizePlace),
);

export class AreaMatcher {
  private readonly refs = new Map<number, BarangayRef>();
  private readonly byMunicipality = new Map<string, BarangayRef[]>();
  private readonly municipalityNames = new Map<string, string>();
  private readonly cityPcodes = new Map<string, string>();
  private readonly crosswalk: Crosswalk;
  private readonly aliases: Aliases;
  private readonly fuzzyIndex: MiniSearch<FuzzyDocument>;
  private hash: string | undefined;

  constructor(options: {
    pairs: readonly FeederBarangayPair[];
    crosswalk: Crosswalk;
    aliases?: Aliases;
    tiles?: readonly TileBarangay[];
    municipalities?: readonly string[];
  }) {
    this.crosswalk = options.crosswalk;
    this.aliases = options.aliases ?? aliasesJson;
    const scoped = options.municipalities
      ? new Set(options.municipalities)
      : null;
    const tileList = options.tiles ?? tilesJson;
    const scopedMunicipalityKeys = scoped
      ? new Set(
          tileList
            .filter((tile) => scoped.has(tile.cityPcode))
            .map((tile) => normalizePlace(stripParens(tile.city))),
        )
      : null;
    for (const pair of options.pairs) {
      if (scoped) {
        const entry = this.crosswalk.entries.get(pair.barangayId);
        if (entry) {
          if (!scoped.has(entry.cityPcode)) continue;
        } else if (
          !scopedMunicipalityKeys?.has(normalizePlace(pair.municipality))
        ) {
          continue;
        }
      }
      const existing = this.refs.get(pair.barangayId);
      if (existing) {
        existing.feeders.add(pair.feeder);
        continue;
      }
      const municipalityKey = normalizePlace(pair.municipality);
      const ref: BarangayRef = {
        barangayId: pair.barangayId,
        name: pair.barangay,
        names: new Set([normalizePlace(pair.barangay)]),
        municipality: pair.municipality,
        municipalityKey,
        feeders: new Set([pair.feeder]),
        pcode: undefined,
      };
      this.refs.set(ref.barangayId, ref);
      this.byMunicipality.set(municipalityKey, [
        ...(this.byMunicipality.get(municipalityKey) ?? []),
        ref,
      ]);
      this.municipalityNames.set(municipalityKey, pair.municipality);
    }
    const used = new Set<string>();
    for (const [id, entry] of this.crosswalk.entries) {
      const ref = this.refs.get(id);
      if (!ref) continue;
      ref.pcode = entry.pcode;
      used.add(entry.pcode);
      for (const name of officialNames(entry.barangay)) ref.names.add(name);
    }
    for (const tile of tileList) {
      if (scoped && !scoped.has(tile.cityPcode)) continue;
      const municipalityKey = normalizePlace(stripParens(tile.city));
      this.cityPcodes.set(municipalityKey, tile.cityPcode);
      this.municipalityNames.set(municipalityKey, stripParens(tile.city));
      if (used.has(tile.pcode)) continue;
      const ref: BarangayRef = {
        barangayId: numericId(tile.pcode),
        name: tile.barangay,
        names: new Set(officialNames(tile.barangay)),
        municipality: tile.city,
        municipalityKey,
        feeders: new Set(),
        pcode: tile.pcode,
      };
      this.refs.set(ref.barangayId, ref);
      this.byMunicipality.set(municipalityKey, [
        ...(this.byMunicipality.get(municipalityKey) ?? []),
        ref,
      ]);
    }
    this.fuzzyIndex = new MiniSearch<FuzzyDocument>({
      fields: ["name", "aliases"],
      idField: "id",
    });
    this.fuzzyIndex.addAll(
      [...this.refs.values()].map((ref) => ({
        id: String(ref.barangayId),
        name: normalizePlace(ref.name),
        aliases: [...ref.names].join(" "),
      })),
    );
  }

  gazetteer(): Gazetteer {
    const byName = (a: { name: string }, b: { name: string }) =>
      a.name.localeCompare(b.name);
    const municipalities = [...this.byMunicipality].map(([key, refs]) => {
      const pcode = this.cityPcodes.get(key);
      return {
        id: pcode ? numericId(pcode) : 0,
        name: this.municipalityNames.get(key) ?? key,
        pcode,
        barangays: refs
          .map((ref) => ({
            id: ref.barangayId,
            name:
              this.crosswalk.entries.get(ref.barangayId)?.barangay ?? ref.name,
            pcode: ref.pcode,
            feeders: [...ref.feeders].sort(),
          }))
          .sort(byName),
      };
    });
    return {
      municipalities: municipalities.sort(byName),
      aliases: Object.fromEntries(Object.entries(this.aliases).sort()),
    };
  }

  /** A short hash of the matching rules and everything the matcher reads: tiles, BENECO's pairs and the aliases. */
  version(): string {
    this.hash ??= createHash("sha256")
      .update(MATCHING_RULES_VERSION)
      .update(JSON.stringify(this.gazetteer()))
      .digest("hex")
      .slice(0, 12);
    return this.hash;
  }

  match(input: MatchInput): MatchResult {
    const text = separateRunOns(input.text)
      .replace(/;\s*,/g, ";")
      .replace(/,\s*\(/g, " (")
      .trim();
    const bare = this.matchBareMunicipality(text);
    if (bare) return bare;
    const unexplained: string[] = [];
    const outside: string[] = [];
    const hits: Hit[] = [];

    const dash = this.splitDash(text);
    if (dash?.outside) {
      outside.push(text);
    } else if (dash) {
      this.matchShorthand(dash.head, dash.municipalityKey, hits, unexplained);
    } else {
      this.matchStructured(text, input.feeder, hits, unexplained, outside);
    }
    return this.assemble(hits, unexplained, outside);
  }

  private matchBareMunicipality(text: string): MatchResult | null {
    if (
      /[:;,]/.test(text) ||
      /\s+-\s+/.test(text) ||
      /\s+and\s+/i.test(text) ||
      /[()]/.test(text)
    ) {
      return null;
    }
    const item = parseItem(text);
    const key = normalizePlace(item.name);
    if (!this.byMunicipality.has(key)) return null;
    const cityPcode = this.cityPcodes.get(key);
    const municipality: MunicipalityAffect = {
      id: cityPcode ? numericId(cityPcode) : 0,
      name: this.municipalityNames.get(key) ?? key,
      pcode: cityPcode,
      confidence: "high",
      scope: { kind: item.modifier === "parts" ? "partial" : "whole" },
    };
    return {
      resolution: { municipalities: [municipality], unresolved: [] },
      unexplained: [],
      complete: true,
    };
  }

  private splitDash(text: string) {
    const parts = splitTopLevel(text, /^\s+-\s+/);
    if (parts.length < 2) return null;
    const tail = normalizePlace(parts[parts.length - 1]);
    const outside = OUTSIDE_AREAS.has(tail);
    if (!this.byMunicipality.has(tail) && !outside) return null;
    return {
      head: parts.slice(0, -1).join(" - "),
      municipalityKey: tail,
      outside,
    };
  }

  private matchShorthand(
    head: string,
    municipalityKey: string,
    hits: Hit[],
    unexplained: string[],
  ) {
    const orphans: string[] = [];
    const firstHitAt = hits.length;
    for (const piece of splitTopLevel(head, /^\s*[;,]\s*/)) {
      const found = this.suffixMatch(piece, municipalityKey);
      if (found) {
        hits.push({
          ref: found.ref,
          item: {
            name: found.ref.name,
            modifier: null,
            areas: found.prefix ? [found.prefix] : [],
            except: [],
          },
          confidence: "medium",
        });
      } else {
        orphans.push(piece);
      }
    }
    const added = hits.slice(firstHitAt);
    if (orphans.length === 0) return;
    if (added.length === 0) {
      unexplained.push(...orphans);
      return;
    }
    const target = added[added.length - 1];
    target.item.areas.unshift(...orphans);
  }

  private suffixMatch(piece: string, municipalityKey: string) {
    const words = piece.trim().split(/\s+/);
    for (let take = words.length; take >= 1; take--) {
      const candidate = words.slice(words.length - take).join(" ");
      const found = this.lookup(candidate, municipalityKey, null);
      if (found) {
        return {
          ref: found.ref,
          prefix: words.slice(0, words.length - take).join(" "),
        };
      }
    }
    return null;
  }

  private matchStructured(
    text: string,
    feeder: string | null,
    hits: Hit[],
    unexplained: string[],
    outside: string[],
  ) {
    let pieces = splitTopLevel(text, /^\s*[;,]\s*/);
    let municipalityKey: string | null = null;
    const last = normalizePlace(pieces[pieces.length - 1] ?? "");
    if (
      pieces.length > 1 &&
      !pieces.some((piece) => this.header(piece)) &&
      this.byMunicipality.has(last)
    ) {
      municipalityKey = last;
      pieces = pieces.slice(0, -1);
    }
    for (const piece of pieces) {
      let body = piece;
      let unknownHeader: string | null = null;
      const header = this.header(piece);
      if (header) {
        if (header.outside) {
          outside.push(piece);
          municipalityKey = "?";
          continue;
        }
        if (header.key === null) {
          if (!header.rest) {
            unexplained.push(piece);
            municipalityKey = "?";
            continue;
          }
          unknownHeader = piece;
          municipalityKey = null;
          body = header.rest;
        } else {
          municipalityKey = header.key;
          body = header.rest;
          if (!body) continue;
        }
      }
      const hitsBefore = hits.length;
      const unexplainedBefore = unexplained.length;
      for (const part of splitTopLevel(body, /^\s+and\s+/i)) {
        const raw = part.replace(/^and\s+/i, "");
        const item = parseItem(raw);
        if (!item.name) continue;
        if (municipalityKey === "?") {
          outside.push(raw);
          continue;
        }
        const found =
          this.lookup(item.name, municipalityKey, feeder) ??
          (municipalityKey ? this.lookup(item.name, null, feeder) : null);
        if (!found) {
          unexplained.push(raw);
          continue;
        }
        hits.push({
          ref: found.ref,
          item,
          confidence: found.fuzzy || !municipalityKey ? "medium" : "high",
        });
      }
      if (unknownHeader && hits.length === hitsBefore) {
        unexplained.splice(unexplainedBefore);
        unexplained.push(unknownHeader);
      }
    }
  }

  private header(
    piece: string,
  ): { key: string | null; rest: string; outside: boolean } | null {
    let depth = 0;
    for (let i = 0; i < piece.length; i++) {
      const char = piece[i];
      if (char === "(") depth++;
      if (char === ")") depth = Math.max(0, depth - 1);
      if (char === ":" && depth === 0) {
        const left = piece.slice(0, i).trim();
        if (/[()]/.test(left) || left.split(/\s+/).length > 4) return null;
        const key = normalizePlace(left);
        return {
          key: this.byMunicipality.has(key) ? key : null,
          rest: piece.slice(i + 1).trim(),
          outside: OUTSIDE_AREAS.has(key),
        };
      }
    }
    return null;
  }

  private lookup(
    name: string,
    municipalityKey: string | null,
    feeder: string | null,
  ): LookupResult | null {
    const key = normalizePlace(name);
    if (!key) return null;
    const pool = municipalityKey
      ? (this.byMunicipality.get(municipalityKey) ?? [])
      : [...this.refs.values()].filter((r) => !feeder || r.feeders.has(feeder));

    const aliased = pool.find(
      (ref) =>
        ref.pcode !== undefined &&
        this.aliases[`${ref.municipalityKey}|${key}`] === ref.pcode,
    );
    if (aliased) return { ref: aliased, fuzzy: false };

    const exact = pool.filter((ref) => ref.names.has(key));
    if (exact.length === 1) return { ref: exact[0], fuzzy: false };
    if (exact.length > 1 && feeder) {
      const onFeeder = exact.filter((ref) => ref.feeders.has(feeder));
      if (onFeeder.length === 1) return { ref: onFeeder[0], fuzzy: false };
    }
    const fuzzy = this.fuzzyLookup(key, municipalityKey, feeder);
    return fuzzy ? { ref: fuzzy, fuzzy: true } : null;
  }

  private fuzzyLookup(
    key: string,
    municipalityKey: string | null,
    feeder: string | null,
  ): BarangayRef | null {
    const bareKey = key.replace(/\s+city$/, "");
    if (
      key.length < 5 ||
      OUTSIDE_AREAS.has(key) ||
      this.byMunicipality.has(key) ||
      this.municipalityNames.has(key) ||
      this.byMunicipality.has(bareKey) ||
      this.municipalityNames.has(bareKey)
    ) {
      return null;
    }
    const pool = municipalityKey
      ? (this.byMunicipality.get(municipalityKey) ?? [])
      : this.fuzzyPool(feeder);
    if (pool.length === 0) return null;
    const poolIds = new Set(pool.map((ref) => String(ref.barangayId)));
    const results = this.fuzzyIndex.search(key, {
      fields: ["name", "aliases"],
      fuzzy: 0.2,
      prefix: true,
      filter: (result) => poolIds.has(String(result.id)),
    });
    const candidates = new Map<number, { ref: BarangayRef; score: number }>();
    for (const result of results) {
      const id = Number(result.id);
      const ref = this.refs.get(id);
      if (!ref || !poolIds.has(String(id)) || candidates.has(id)) continue;
      let score = 0;
      for (const name of ref.names) {
        score = Math.max(score, jaroWinkler(key, name));
      }
      candidates.set(id, { ref, score });
    }
    const ranked = [...candidates.values()].sort(
      (a, b) => b.score - a.score || a.ref.barangayId - b.ref.barangayId,
    );
    const top = ranked[0];
    if (!top || top.score < 0.92) return null;
    const second = ranked[1];
    if (second && top.score - second.score < 0.04) return null;
    return top.ref;
  }

  private fuzzyPool(feeder: string | null): BarangayRef[] {
    const refs = [...this.refs.values()];
    return feeder ? refs.filter((ref) => ref.feeders.has(feeder)) : refs;
  }

  private assemble(
    hits: Hit[],
    unexplained: string[],
    outside: string[],
  ): MatchResult {
    const merged = new Map<number, Hit>();
    for (const hit of hits) {
      const existing = merged.get(hit.ref.barangayId);
      if (!existing) {
        merged.set(hit.ref.barangayId, {
          ...hit,
          item: { ...hit.item, areas: [...hit.item.areas] },
        });
        continue;
      }
      existing.item.areas.push(...hit.item.areas);
      if (hit.item.modifier === "whole") existing.item.modifier = "whole";
    }

    const byMunicipality = new Map<string, Hit[]>();
    for (const hit of merged.values()) {
      const list = byMunicipality.get(hit.ref.municipalityKey) ?? [];
      list.push(hit);
      byMunicipality.set(hit.ref.municipalityKey, list);
    }

    const municipalities: MunicipalityAffect[] = [...byMunicipality].map(
      ([key, list]) => {
        const cityPcode = this.cityPcodes.get(key);
        const barangays = list.map((hit) => this.barangayAffect(hit));
        return {
          id: cityPcode ? numericId(cityPcode) : 0,
          name: this.municipalityNames.get(key) ?? key,
          pcode: cityPcode,
          confidence: list.every((h) => h.confidence === "high")
            ? "high"
            : "medium",
          scope: {
            kind: "included",
            barangays: barangays as [BarangayAffect, ...BarangayAffect[]],
          },
        };
      },
    );

    return {
      resolution: { municipalities, unresolved: outside },
      unexplained,
      complete:
        unexplained.length === 0 && (merged.size > 0 || outside.length > 0),
    };
  }

  private barangayAffect(hit: Hit): BarangayAffect {
    const entry = this.crosswalk.entries.get(hit.ref.barangayId);
    return {
      id: hit.ref.barangayId,
      name: entry?.barangay ?? hit.ref.name,
      pcode: hit.ref.pcode,
      confidence: hit.confidence,
      scope: scopeOf(hit.item),
    };
  }
}

export const stripParens = (value: string) =>
  value.replace(/\s*\([^)]*\)/g, "");

function officialNames(name: string): string[] {
  const names = new Set<string>([normalizePlace(name)]);
  const base = name.replace(/\s*\([^)]*\)/g, "");
  names.add(normalizePlace(base));
  for (const inner of name.matchAll(/\(([^)]*)\)/g)) {
    names.add(normalizePlace(inner[1]));
  }
  const reversed =
    /^(.+),\s*(upper|lower|north|south|east|west|central)$/i.exec(base);
  if (reversed) names.add(normalizePlace(`${reversed[2]} ${reversed[1]}`));
  names.delete("");
  return [...names];
}

function scopeOf(item: ParsedItem): BarangayScope {
  const areas = [...new Set(item.areas.filter((a) => a.length > 0))];
  if (item.except.length > 0) {
    return { kind: "excluded", areas: item.except as [string, ...string[]] };
  }
  if (areas.length > 0) {
    return { kind: "included", areas: areas as [string, ...string[]] };
  }
  if (item.modifier === "parts") return { kind: "partial" };
  return { kind: "whole" };
}

const NAME_QUALIFIER_WORDS = new Set(["pob", "poblacion", "proper", "centro"]);

// "Baybay (Pob.)" names the poblacion barangay Baybay, not sitio "Pob" inside
// it. A parenthetical made only of these qualifier words describes the
// barangay's name, so it must not turn the scope into "included".
function isNameQualifier(inner: string): boolean {
  const words = normalizePlace(inner).split(" ").filter(Boolean);
  return (
    words.length > 0 && words.every((word) => NAME_QUALIFIER_WORDS.has(word))
  );
}

export function parseItem(raw: string): ParsedItem {
  const trimmed = raw.trim().replace(/[.\s]+$/g, "");
  const paren = /^(.*?)\s*\(([\s\S]*)\)$/.exec(trimmed);
  let head = paren ? paren[1] : trimmed;
  const inner = paren ? paren[2].trim() : "";

  let modifier: ParsedItem["modifier"] = null;
  const parts = /^(?:parts?|portions?)\s+of\s+/i.exec(head);
  const whole = /^whole\s+of\s+/i.exec(head);
  if (parts) {
    modifier = "parts";
    head = head.slice(parts[0].length);
  } else if (whole) {
    modifier = "whole";
    head = head.slice(whole[0].length);
  }

  let areas: string[] = [];
  let except: string[] = [];
  if (inner) {
    const excepted = /^except\s+/i.exec(inner);
    if (excepted) {
      except = splitList(inner.slice(excepted[0].length));
    } else if (!isNameQualifier(inner)) {
      areas = splitList(
        inner.replace(/^(?:including|incl\.?|along|via)\s+/i, ""),
      );
    }
  }
  return { name: head.trim(), modifier, areas, except };
}
