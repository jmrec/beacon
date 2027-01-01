// Usage: pnpm cutover:beneco [--apply] [--at ISO_TIMESTAMP] [--local]
// Dry run by default. Run before the first brownoutba.com poll for BENECO.
// D1 HTTP mode: CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_D1_DATABASE_ID + CLOUDFLARE_API_TOKEN
// Local mode: SQLITE_FILE (defaults to beacon.db with --local)
import { pathToFileURL } from "node:url";
import type { Advisory } from "../src/outages/advisory/types.ts";
import type { OutageStore } from "../src/outages/store/types.ts";
import { openStoreFromEnv } from "./poll-once.ts";

const UTILITY_ID = "beneco";
export const BENECO_CUTOVER_REASON =
  "BENECO source cutover: beneco-adms -> brownoutba";
const ALL_TIME = {
  from: new Date(0),
  to: new Date(8640000000000000),
};

export interface CutoverChange {
  kind: Advisory["kind"];
  id: number;
  state: Advisory["state"];
  endsAt: string | null;
}

export interface CutoverSummary {
  mode: "dry-run" | "apply";
  boundary: string;
  alreadyCutOver: boolean;
  changes: CutoverChange[];
  gapRecorded: boolean;
}

/**
 * Moves still-live ADMS records out of the open set at the boundary.
 * Past downtime stays in history: ongoing notices become restored at the
 * boundary, and in-progress scheduled windows end there. Notices that had
 * not started yet are cancelled because the new source will supply them.
 */
export function planBenecoCutover(
  advisories: readonly Advisory[],
  boundary: Date,
): Advisory[] {
  const changes: Advisory[] = [];
  for (const advisory of advisories) {
    if (advisory.state === "ongoing") {
      const end =
        advisory.endsAt && advisory.endsAt.getTime() < boundary.getTime()
          ? advisory.endsAt
          : boundary;
      changes.push({ ...advisory, state: "restored", endsAt: end });
      continue;
    }
    if (advisory.state !== "scheduled") continue;
    if (advisory.endsAt && advisory.endsAt.getTime() <= boundary.getTime()) {
      continue;
    }
    if (
      advisory.startsAt &&
      advisory.startsAt.getTime() <= boundary.getTime()
    ) {
      changes.push({ ...advisory, endsAt: boundary });
    } else {
      changes.push({ ...advisory, state: "cancelled" });
    }
  }
  return changes;
}

function summarize(advisory: Advisory): CutoverChange {
  return {
    kind: advisory.kind,
    id: advisory.id,
    state: advisory.state,
    endsAt: advisory.endsAt?.toISOString() ?? null,
  };
}

export async function cutoverBenecoSource(
  store: OutageStore,
  options: { at: Date; apply: boolean },
): Promise<CutoverSummary> {
  const { at, apply } = options;
  const gaps = await store.listGaps(ALL_TIME, UTILITY_ID);
  if (gaps.some((gap) => gap.reason === BENECO_CUTOVER_REASON)) {
    return {
      mode: apply ? "apply" : "dry-run",
      boundary: at.toISOString(),
      alreadyCutOver: true,
      changes: [],
      gapRecorded: false,
    };
  }

  const advisories = await store.listAdvisories(ALL_TIME, UTILITY_ID);
  const changes = planBenecoCutover(advisories, at);
  if (apply) {
    await store.upsertAdvisories(changes);
    await store.recordGap({
      at,
      source: "advisories",
      reason: BENECO_CUTOVER_REASON,
      utilityId: UTILITY_ID,
    });
  }
  return {
    mode: apply ? "apply" : "dry-run",
    boundary: at.toISOString(),
    alreadyCutOver: false,
    changes: changes.map(summarize),
    gapRecorded: apply,
  };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const apply = argv.includes("--apply");
  const atIndex = argv.indexOf("--at");
  const rawAt = atIndex >= 0 ? argv[atIndex + 1] : undefined;
  const at = rawAt ? new Date(rawAt) : new Date();
  if (Number.isNaN(at.getTime())) {
    throw new Error(`Invalid --at timestamp: ${rawAt ?? ""}`);
  }
  const { store, close } = openStoreFromEnv(argv);
  try {
    const summary = await cutoverBenecoSource(store, { at, apply });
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
