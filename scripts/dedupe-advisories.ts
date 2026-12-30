// Usage: pnpm dedupe:advisories [--apply] [--local]
// Dry run by default; --apply removes duplicate rows (and their placements).
// D1 HTTP mode: CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_D1_DATABASE_ID + CLOUDFLARE_API_TOKEN
// Local mode: SQLITE_FILE (defaults to beacon.db with --local)
// Known limitation: the script uses store.listAdvisories(ALL_TIME), which does
// not return rows with startsAt NULL and a non-ongoing state, so such undated
// rows are not listed or removed.
// Recommended: run it after the poller has reconciled current feed rows. Among
// stale duplicates the script keeps the lowest-id row, whereas the poller
// treats fetched current rows as canonical.
import { pathToFileURL } from "node:url";
import {
  advisoryContentKey,
  dedupeAdvisories,
} from "../src/outages/advisory/dedupe.ts";
import type { Advisory } from "../src/outages/advisory/types.ts";
import { advisoryKey } from "../src/outages/store/rules.ts";
import type { OutageStore } from "../src/outages/store/types.ts";
import { DEFAULT_UTILITY_ID } from "../src/outages/utilities.ts";
import { openStoreFromEnv } from "./poll-once.ts";

const ALL_TIME = {
  from: new Date(0),
  to: new Date(8640000000000000),
};

export interface DuplicateRow {
  key: string;
  keptKey: string | undefined;
  utilityId: string;
  kind: Advisory["kind"];
  id: number;
  area: string;
  reason: string;
  startsAt: string | null;
  endsAt: string | null;
}

export interface DedupeSummary {
  mode: "dry-run" | "apply";
  total: number;
  duplicates: number;
  removed: number;
  rows: DuplicateRow[];
}

export async function dedupeStoredAdvisories(
  store: OutageStore,
  options: { apply: boolean },
): Promise<DedupeSummary> {
  const all = await store.listAdvisories(ALL_TIME);
  const kept = dedupeAdvisories(all);
  const keptKeys = new Set(kept.map(advisoryKey));
  const keptByContent = new Map(
    kept.map((advisory) => [advisoryContentKey(advisory), advisoryKey(advisory)]),
  );
  const remove = all.filter(
    (advisory) => !keptKeys.has(advisoryKey(advisory)),
  );
  if (options.apply && remove.length > 0) {
    await store.deleteAdvisories(
      remove.map((advisory) => ({
        utilityId: advisory.utilityId ?? DEFAULT_UTILITY_ID,
        kind: advisory.kind,
        id: advisory.id,
      })),
    );
  }
  return {
    mode: options.apply ? "apply" : "dry-run",
    total: all.length,
    duplicates: remove.length,
    removed: options.apply ? remove.length : 0,
    rows: remove.map((advisory) => ({
      key: advisoryKey(advisory),
      keptKey: keptByContent.get(advisoryContentKey(advisory)),
      utilityId: advisory.utilityId ?? DEFAULT_UTILITY_ID,
      kind: advisory.kind,
      id: advisory.id,
      area: advisory.area,
      reason: advisory.reason,
      startsAt: advisory.startsAt?.toISOString() ?? null,
      endsAt: advisory.endsAt?.toISOString() ?? null,
    })),
  };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const apply = argv.includes("--apply");
  const { store, close } = openStoreFromEnv(argv);
  try {
    const summary = await dedupeStoredAdvisories(store, { apply });
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    close();
  }
}

const entry = process.argv[1]
  ? pathToFileURL(process.argv[1]).href
  : undefined;
if (entry === import.meta.url) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
