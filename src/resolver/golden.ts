import { z } from "zod";
import type { Gazetteer } from "../outages/areas/matcher.ts";
import type {
  AreaResolution,
  BarangayAffect,
  BarangayScope,
  MunicipalityAffect,
  MunicipalityScope,
} from "./area-types.ts";

const scopeKind = z.enum(["whole", "partial", "included", "excluded"]);
const confidence = z.enum(["high", "medium", "low"]).default("high");

const BarangaySchema = z.object({
  id: z.number().int(),
  name: z.string().min(1),
  mention: z.string().optional(),
  pcode: z.string().optional(),
  confidence,
  scope: z.discriminatedUnion("kind", [
    z.object({ kind: z.enum(["whole", "partial"]) }),
    z.object({
      kind: z.enum(["included", "excluded"]),
      areas: z.array(z.string().trim().min(1)).min(1),
    }),
  ]),
});

const MunicipalitySchema = z.object({
  id: z.number().int(),
  name: z.string().min(1),
  pcode: z.string().optional(),
  confidence,
  scope: z.discriminatedUnion("kind", [
    z.object({ kind: z.enum(["whole", "partial"]) }),
    z.object({
      kind: z.enum(["included", "excluded"]),
      barangays: z.array(BarangaySchema).min(1),
    }),
  ]),
});

export const GoldenResolutionSchema = z.object({
  municipalities: z.array(MunicipalitySchema),
  unresolved: z.array(z.string()).default([]),
});

export const GoldenRecordSchema = z.object({
  version: z.literal(1),
  /** `resolutionKey(text, feeder)`, the same key AI answers are saved under. */
  key: z.string().regex(/^[0-9a-f]{64}$/),
  kind: z.enum(["unscheduled", "scheduled"]),
  outageId: z.number().int().optional(),
  feeder: z.string().optional(),
  text: z.string().min(1),
  expected: GoldenResolutionSchema,
  /** False when the answer shown was accepted as it was. */
  edited: z.boolean(),
  note: z.string().optional(),
  savedAt: z.iso.datetime(),
});

export type GoldenRecord = Omit<
  z.infer<typeof GoldenRecordSchema>,
  "expected"
> & { expected: AreaResolution };

/** Validate a stored record and narrow its answer to the domain type. */
export function parseGoldenRecord(raw: unknown): GoldenRecord {
  const parsed = GoldenRecordSchema.parse(raw);
  return { ...parsed, expected: toAreaResolution(parsed.expected) };
}

/** Narrow a validated golden answer to the resolver's domain type. */
export function toAreaResolution(
  value: z.infer<typeof GoldenResolutionSchema>,
): AreaResolution {
  return value as AreaResolution;
}

/** Ids that are not in the gazetteer, or barangays filed under the wrong municipality. */
export function goldenProblems(
  expected: AreaResolution,
  gazetteer: Gazetteer,
): string[] {
  const problems: string[] = [];
  const municipalities = new Map(
    gazetteer.municipalities.map((m) => [m.id, m]),
  );
  for (const m of expected.municipalities) {
    const known = municipalities.get(m.id);
    if (!known) {
      problems.push(`${m.name}: municipality ${m.id} is not in the gazetteer`);
      continue;
    }
    const barangays = new Set(known.barangays.map((b) => b.id));
    for (const b of barangaysOf(m.scope)) {
      if (!barangays.has(b.id)) {
        problems.push(`${b.name}: barangay ${b.id} is not in ${known.name}`);
      }
    }
  }
  return problems;
}

//
// SCORING
//

export interface GoldenScore {
  /** Expected entries found (municipality scopes and barangays in their role). */
  hits: number;
  /** Entries the answer has that the golden record does not. */
  extra: string[];
  /** Entries the golden record has that the answer missed. */
  missing: string[];
  /** Barangays in both whose own scope (kind, sitios) differs. */
  scopeMismatches: string[];
  exact: boolean;
}

const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

function barangaysOf(scope: MunicipalityScope): BarangayAffect[] {
  return "barangays" in scope ? scope.barangays : [];
}

function scopeLabel(scope: BarangayScope): string {
  return "areas" in scope
    ? `${scope.kind}: ${scope.areas.map(norm).sort().join(", ")}`
    : scope.kind;
}

/**
 * Entries keyed so that a barangay listed as excluded never matches one listed
 * as included; labels are human-readable for reports.
 */
function entries(resolution: AreaResolution) {
  const items = new Map<string, string>();
  const scopes = new Map<string, { label: string; scope: string }>();
  /** Words that would name the entry in the notice text. */
  const names = new Map<string, string[]>();
  for (const m of resolution.municipalities) {
    const key = `m:${m.id}:${m.scope.kind}`;
    items.set(key, `${m.name} (${m.scope.kind})`);
    names.set(key, [m.name]);
    for (const b of barangaysOf(m.scope)) {
      const key = `b:${m.id}:${m.scope.kind}:${b.id}`;
      const label = `${m.name} › ${b.name} (${m.scope.kind})`;
      items.set(key, label);
      scopes.set(key, { label, scope: scopeLabel(b.scope) });
      names.set(key, b.mention ? [b.name, b.mention] : [b.name]);
    }
  }
  return { items, scopes, names };
}

/** Compare an answer with a golden one. Confidence, mentions and unresolved text are not scored. */
export function scoreResolution(
  expected: AreaResolution,
  actual: AreaResolution,
): GoldenScore {
  const want = entries(expected);
  const got = entries(actual);
  const missing = [...want.items]
    .filter(([key]) => !got.items.has(key))
    .map(([, label]) => label);
  const extra = [...got.items]
    .filter(([key]) => !want.items.has(key))
    .map(([, label]) => label);
  const scopeMismatches: string[] = [];
  for (const [key, w] of want.scopes) {
    const g = got.scopes.get(key);
    if (g && g.scope !== w.scope) {
      scopeMismatches.push(`${w.label}: expected ${w.scope}, got ${g.scope}`);
    }
  }
  return {
    hits: want.items.size - missing.length,
    extra,
    missing,
    scopeMismatches,
    exact:
      missing.length === 0 &&
      extra.length === 0 &&
      scopeMismatches.length === 0,
  };
}

//
// BLAME
//

/**
 * Which step of the pipeline a wrong entry came from:
 * - rules: the code matcher's reading was wrong or incomplete (it wins over
 *   Luna's where both name a place, and Luna is not asked when it reads a
 *   notice fully);
 * - not sent: Luna was asked only about the names the rules could not read,
 *   and none of them names this place (judged by name, so an alias the rules
 *   should have read also lands here);
 * - luna: Luna was asked and answered wrong;
 * - checks: Luna had it right and the checks in code dropped it;
 * - merge: neither step had it as the map shows it.
 */
export type Stage = "rules" | "not sent" | "luna" | "checks" | "merge";

export const STAGES: readonly Stage[] = [
  "rules",
  "not sent",
  "luna",
  "checks",
  "merge",
];

export interface Blame {
  stage: Stage;
  /** "missing …", "extra …" or "scope …", as in the score. */
  problem: string;
  detail?: string;
}

/** What each step produced for one notice. */
export interface PipelineStages {
  /** The rules' reading, or null when the rules were not tried. */
  rules: AreaResolution | null;
  /** Whether Luna was asked at all. */
  asked: boolean;
  /** When set, the only names Luna was asked about; otherwise the whole text. */
  sent?: readonly string[];
  /** Luna's answer before the checks, and after. */
  answered: AreaResolution | null;
  checked: AreaResolution | null;
  failures?: readonly { name: string; reason: string }[];
  /** The answer the map shows. */
  merged: AreaResolution;
}

const words = (text: string) =>
  ` ${text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;

/** Put each wrong entry of the merged answer on the step it came from. */
export function blameErrors(
  expected: AreaResolution,
  stages: PipelineStages,
): Blame[] {
  const want = entries(expected);
  const got = entries(stages.merged);
  const rules = stages.rules ? entries(stages.rules) : null;
  const answered = stages.answered ? entries(stages.answered) : null;
  const checked = stages.checked ? entries(stages.checked) : null;
  const sent = stages.sent?.map(words);
  const blames: Blame[] = [];

  for (const [key, label] of want.items) {
    if (got.items.has(key)) continue;
    const problem = `missing ${label}`;
    const names = want.names.get(key) ?? [];
    if (!stages.asked) {
      blames.push({ stage: "rules", problem, detail: "Luna was not asked" });
    } else if (checked?.items.has(key)) {
      blames.push({
        stage: "rules",
        problem,
        detail: "the rules' reading was kept over Luna's",
      });
    } else if (answered?.items.has(key)) {
      const failure = stages.failures?.find((f) =>
        names.some((n) => words(n) === words(f.name)),
      );
      blames.push({ stage: "checks", problem, detail: failure?.reason });
    } else if (
      sent &&
      !names.some((n) => sent.some((s) => s.includes(words(n))))
    ) {
      blames.push({
        stage: "not sent",
        problem,
        detail: `asked only about: ${stages.sent?.join("; ")}`,
      });
    } else {
      blames.push({ stage: "luna", problem });
    }
  }

  for (const [key, label] of got.items) {
    if (want.items.has(key)) continue;
    const problem = `extra ${label}`;
    const stage: Stage = rules?.items.has(key)
      ? "rules"
      : checked?.items.has(key)
        ? "luna"
        : "merge";
    blames.push({ stage, problem });
  }

  for (const [key, w] of want.scopes) {
    const g = got.scopes.get(key);
    if (!g || g.scope === w.scope) continue;
    blames.push({
      // The merge keeps the rules' barangay where both name it.
      stage: rules?.scopes.has(key) ? "rules" : "luna",
      problem: `scope ${w.label}: expected ${w.scope}, got ${g.scope}`,
    });
  }
  return blames;
}

/** Wrong entries per step, over many records. */
export function countBlames(blames: readonly Blame[]): Record<Stage, number> {
  const counts = Object.fromEntries(STAGES.map((s) => [s, 0])) as Record<
    Stage,
    number
  >;
  for (const b of blames) counts[b.stage]++;
  return counts;
}

export interface GoldenSummary {
  records: number;
  exact: number;
  failed: number;
  precision: number;
  recall: number;
  scopeMismatches: number;
}

/** Micro-averaged over every entry; a failed call counts every expected entry as missed. */
export function summarizeScores(
  results: readonly (
    | { score: GoldenScore }
    | { failed: true; expected: number }
  )[],
): GoldenSummary {
  let hits = 0;
  let extra = 0;
  let missing = 0;
  let exact = 0;
  let failed = 0;
  let scopeMismatches = 0;
  for (const r of results) {
    if ("failed" in r) {
      failed++;
      missing += r.expected;
      continue;
    }
    hits += r.score.hits;
    extra += r.score.extra.length;
    missing += r.score.missing.length;
    scopeMismatches += r.score.scopeMismatches.length;
    if (r.score.exact) exact++;
  }
  return {
    records: results.length,
    exact,
    failed,
    precision: hits + extra === 0 ? 1 : hits / (hits + extra),
    recall: hits + missing === 0 ? 1 : hits / (hits + missing),
    scopeMismatches,
  };
}

/** How many entries a golden answer has, for counting a failed call. */
export function entryCount(resolution: AreaResolution): number {
  return entries(resolution).items.size;
}

//
// EDITOR DRAFT
//

export interface DraftBarangay {
  id: number;
  name: string;
  pcode?: string;
  confidence: BarangayAffect["confidence"];
  mention?: string;
  kind: z.infer<typeof scopeKind>;
  /** Comma-separated sitios/puroks, used when kind is included/excluded. */
  areas: string;
}

export interface DraftMunicipality {
  id: number;
  name: string;
  pcode?: string;
  confidence: MunicipalityAffect["confidence"];
  kind: z.infer<typeof scopeKind>;
  barangays: DraftBarangay[];
}

export interface Draft {
  municipalities: DraftMunicipality[];
  unresolved: string;
}

/** A loose, editable copy of a resolution: lists may be empty while editing. */
export function toDraft(resolution: AreaResolution): Draft {
  return {
    municipalities: resolution.municipalities.map((m) => ({
      id: m.id,
      name: m.name,
      pcode: m.pcode,
      confidence: m.confidence,
      kind: m.scope.kind,
      barangays: barangaysOf(m.scope).map((b) => ({
        id: b.id,
        name: b.name,
        pcode: b.pcode,
        confidence: b.confidence,
        mention: b.mention,
        kind: b.scope.kind,
        areas: "areas" in b.scope ? b.scope.areas.join(", ") : "",
      })),
    })),
    unresolved: resolution.unresolved.join("; "),
  };
}

const splitList = (s: string, sep: RegExp) =>
  s
    .split(sep)
    .map((x) => x.trim())
    .filter(Boolean);

/** Turn a draft back into a resolution, or list what still needs fixing. */
export function fromDraft(
  draft: Draft,
): { ok: true; value: AreaResolution } | { ok: false; problems: string[] } {
  const parsed = GoldenResolutionSchema.safeParse({
    municipalities: draft.municipalities.map((m) => ({
      id: m.id,
      name: m.name,
      pcode: m.pcode,
      confidence: m.confidence,
      scope:
        m.kind === "included" || m.kind === "excluded"
          ? {
              kind: m.kind,
              barangays: m.barangays.map((b) => ({
                id: b.id,
                name: b.name,
                pcode: b.pcode,
                mention: b.mention,
                confidence: b.confidence,
                scope:
                  b.kind === "included" || b.kind === "excluded"
                    ? { kind: b.kind, areas: splitList(b.areas, /,/) }
                    : { kind: b.kind },
              })),
            }
          : { kind: m.kind },
    })),
    unresolved: splitList(draft.unresolved, /;/),
  });
  if (parsed.success) {
    return { ok: true, value: toAreaResolution(parsed.data) };
  }
  return {
    ok: false,
    problems: parsed.error.issues.map((issue) =>
      describeIssue(draft, issue.path, issue.message),
    ),
  };
}

function describeIssue(
  draft: Draft,
  path: readonly PropertyKey[],
  message: string,
): string {
  const [, mi, , , bi, , field] = path;
  const m = typeof mi === "number" ? draft.municipalities[mi] : undefined;
  const b = m && typeof bi === "number" ? m.barangays[bi] : undefined;
  if (m && b && field === "areas") {
    return `${m.name} › ${b.name}: list the sitios`;
  }
  if (m && path[3] === "barangays" && path.length === 4) {
    return `${m.name}: add at least one barangay, or change its scope`;
  }
  return `${[m?.name, b?.name].filter(Boolean).join(" › ") || "answer"}: ${message}`;
}
