/**
 * Run the area resolver (rules + AI, merged as the map shows it) on every
 * golden record and score the answers against the checked ones.
 *
 *   pnpm resolver:eval [--model openai/gpt-6-luna] [--only <key prefix>] [--concurrency 3]
 *
 * Uses the pairs in SQLITE_FILE when set, otherwise fetches BENECO's mapping.
 * Each wrong entry is put on the step it came from (rules, not sent, luna,
 * checks, merge; see `blameErrors`). Writes a JSON report to evals/reports/.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { env } from "../src/env.ts";
import { BenecoMappingClient } from "../src/outages/adms/mapping-client.ts";
import { ResolverInspector } from "../src/outages/resolver-inspector.ts";
import { InMemoryOutageStore } from "../src/outages/store/memory-store.ts";
import { SqliteOutageStore } from "../src/outages/store/sqlite-store.ts";
import type { OutageStore } from "../src/outages/store/types.ts";
import type { AreaResolution } from "../src/resolver/area-types.ts";
import { llmEnv } from "../src/resolver/env.ts";
import {
  type Blame,
  blameErrors,
  countBlames,
  entryCount,
  type GoldenRecord,
  type GoldenScore,
  scoreResolution,
  STAGES,
  summarizeScores,
} from "../src/resolver/golden.ts";
import { listGolden } from "../src/resolver/golden-files.ts";
import { getActiveLlm } from "../src/resolver/llm-client.ts";
import { resolveArea } from "../src/resolver/resolver.ts";

const { values: args } = parseArgs({
  options: {
    model: { type: "string" },
    only: { type: "string" },
    concurrency: { type: "string", default: "3" },
  },
});

type Outcome =
  | {
      record: GoldenRecord;
      by: "rules" | "ai";
      actual: AreaResolution;
      score: GoldenScore;
      blames: Blame[];
      cost: number;
      tokens: number;
      attempts: number;
      durationMs: number;
    }
  | { record: GoldenRecord; failed: true; error: string; expected: number };

async function createStore(): Promise<OutageStore> {
  if (env.SQLITE_FILE) return new SqliteOutageStore(env.SQLITE_FILE);
  const store = new InMemoryOutageStore();
  const pairs = await new BenecoMappingClient({
    url: env.BENECO_BARANGAY_MAPPING_URL,
  }).fetchPairs();
  await store.savePairs({ pairs, refreshedAt: new Date() });
  return store;
}

async function evaluate(
  inspector: ResolverInspector,
  record: GoldenRecord,
  model: string | undefined,
): Promise<Outcome> {
  const fail = (error: string): Outcome => ({
    record,
    failed: true,
    error,
    expected: entryCount(record.expected),
  });
  try {
    const report = await inspector.try({
      text: record.text,
      feeder: record.feeder,
      kind: record.kind,
      ask: true,
      model,
    });
    const { ai, rules, task } = report;
    if (ai && !ai.ok) return fail(ai.error);
    const luna = ai?.ok ? ai : null;
    const actual =
      luna?.merged ??
      rules?.resolution ?? { municipalities: [], unresolved: [] };
    return {
      record,
      by: luna ? "ai" : "rules",
      actual,
      score: scoreResolution(record.expected, actual),
      blames: blameErrors(record.expected, {
        rules: rules?.resolution ?? null,
        asked: luna !== null,
        sent: task?.unread,
        answered: luna?.answered ?? null,
        checked: luna?.checked ?? null,
        failures: luna?.failures,
        merged: actual,
      }),
      cost: ai?.ok ? ai.metrics.cost : 0,
      tokens: ai?.ok ? ai.metrics.tokens : 0,
      attempts: ai?.ok ? ai.metrics.attempts : 0,
      durationMs: ai?.ok ? ai.durationMs : 0,
    };
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

async function pool<T, R>(
  items: readonly T[],
  size: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await run(items[index]);
      }
    }),
  );
  return results;
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const short = (text: string) =>
  text.replace(/\s+/g, " ").slice(0, 70) + (text.length > 70 ? "…" : "");

const records = (await listGolden()).filter(
  (r) => !args.only || r.key.startsWith(args.only),
);
if (records.length === 0) {
  console.log(
    "No golden records yet: save some from /dev/resolver (Check answer).",
  );
  process.exit(0);
}
if (!llmEnv.LLM_API_KEY) {
  console.error("LLM_API_KEY is not set: the eval needs the AI.");
  process.exit(1);
}

const model = args.model?.trim() || undefined;
const active = getActiveLlm(model);
const store = await createStore();
const inspector = new ResolverInspector({ store, resolve: resolveArea });

console.log(
  `Evaluating ${records.length} golden record(s) with ${active.provider}/${active.model}…\n`,
);

const outcomes = await pool(records, Number(args.concurrency), async (r) => {
  const outcome = await evaluate(inspector, r, model);
  const id = r.key.slice(0, 8);
  if ("failed" in outcome) {
    console.log(`✗ ${id} FAILED  ${short(r.text)}\n    ${outcome.error}`);
  } else if (outcome.score.exact) {
    console.log(`✓ ${id} ${outcome.by.padEnd(5)} ${short(r.text)}`);
  } else {
    console.log(`✗ ${id} ${outcome.by.padEnd(5)} ${short(r.text)}`);
    for (const b of outcome.blames) {
      const detail = b.detail ? `  (${b.detail})` : "";
      console.log(`    [${b.stage}] ${b.problem}${detail}`);
    }
  }
  return outcome;
});

const summary = summarizeScores(outcomes);
const answered = outcomes.flatMap((o) => ("failed" in o ? [] : [o]));
const cost = answered.reduce((sum, o) => sum + o.cost, 0);
const tokens = answered.reduce((sum, o) => sum + o.tokens, 0);
const retried = answered.filter((o) => o.attempts > 1).length;
const accepted = records.filter((r) => !r.edited).length;
const byStage = countBlames(answered.flatMap((o) => o.blames));
const errors = STAGES.reduce((sum, s) => sum + byStage[s], 0);

console.log(`
Model       ${active.provider}/${active.model}
Exact       ${summary.exact}/${summary.records} (${pct(summary.exact / summary.records)})
Precision   ${pct(summary.precision)}   Recall ${pct(summary.recall)}
Scope diffs ${summary.scopeMismatches}   Failed calls ${summary.failed}   Retried ${retried}
Errors      ${errors}: ${STAGES.map((s) => `${s} ${byStage[s]}`).join(" · ")}
Cost        $${cost.toFixed(4)} · ${tokens} tokens
Golden set  ${accepted} accepted as shown, ${records.length - accepted} fixed by hand`);

const dir = resolve("evals/reports");
await mkdir(dir, { recursive: true });
const file = join(
  dir,
  `${new Date().toISOString().replace(/[:.]/g, "-")}-${active.model.replace(/[^\w.-]/g, "_")}.json`,
);
await writeFile(
  file,
  `${JSON.stringify({ model: active, summary, byStage, cost, tokens, outcomes }, null, 2)}\n`,
);
console.log(`\nReport: ${file}`);
