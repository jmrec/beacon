// Usage: pnpm poll:once [--local]
// D1 HTTP mode: CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_D1_DATABASE_ID + CLOUDFLARE_API_TOKEN
// Local mode: SQLITE_FILE (defaults to beacon.db with --local)
import { pathToFileURL } from "node:url";
import { Cron } from "croner";
import { env } from "../src/env.ts";
import { formatError } from "../src/lib/errors.ts";
import { classifyCauses } from "../src/resolver/cause-llm.ts";
import { llmEnv } from "../src/resolver/env.ts";
import { getActiveLlm } from "../src/resolver/llm-client.ts";
import { resolveArea } from "../src/resolver/resolver.ts";
import { BenecoMappingClient } from "../src/outages/adms/mapping-client.ts";
import type { Clock } from "../src/outages/adms/types.ts";
import { AdvisoryClient } from "../src/outages/advisory/advisory-client.ts";
import type { Advisory } from "../src/outages/advisory/types.ts";
import { AreaFallback } from "../src/outages/area-fallback.ts";
import { MATCHING_RULES_VERSION } from "../src/outages/areas/matcher.ts";
import { buildUtilityReference } from "../src/outages/areas/reach.ts";
import { CauseClassifier } from "../src/outages/cause-classifier.ts";
import { ensureGeoBundleLoaded } from "../src/outages/geo-bundle.ts";
import { computePlacements } from "../src/outages/placement.ts";
import { OutagePoller } from "../src/outages/poller.ts";
import { placementKey } from "../src/outages/store/codec.ts";
import { createHttpD1Executor, D1OutageStore } from "../src/outages/store/d1-store.ts";
import { SqliteOutageStore } from "../src/outages/store/sqlite-store.ts";
import type {
  OutageStore,
  SavedPlacement,
} from "../src/outages/store/types.ts";
import {
  DEFAULT_UTILITY_ID,
  listActiveUtilities,
  type UtilityConfig,
} from "../src/outages/utilities.ts";
import {
  BrownoutbaClient,
  type BrownoutbaRunContext,
} from "../src/providers/brownoutba/client.ts";
import { resolutionKey } from "../src/resolver/resolution-key.ts";

export const DEFAULT_SCHEDULE_WINDOW_MS = 5 * 60_000;
export const DEFAULT_POLL_CONCURRENCY = 6;

export interface PollOnceSummary {
  frozen: boolean;
  utilitiesPolled: number;
  utilitiesSkipped?: number;
  advisories?: number;
  changed?: number;
  placements?: number;
  gaps?: number;
}

export const describe = formatError;

function safeInfo(line: string): void {
  try {
    console.info(line);
  } catch {
    // Logging must never alter fetch or poll control flow.
  }
}

export function isUtilityDue(
  schedule: string,
  now: Date,
  windowMs = DEFAULT_SCHEDULE_WINDOW_MS,
): boolean {
  try {
    const cron = new Cron(schedule, { timezone: "UTC" });
    const next = cron.nextRun(new Date(now.getTime() - windowMs));
    return next !== null && next.getTime() <= now.getTime();
  } catch (error) {
    console.warn(
      `[poll-once] invalid schedule "${schedule}": ${describe(error)}`,
    );
    return true;
  }
}

function createAreaFallback(
  store: OutageStore,
  clock: Clock,
): AreaFallback | undefined {
  if (!llmEnv.LLM_API_KEY || llmEnv.LLM_MAX_PER_POLL === 0) return undefined;
  const { provider, model } = getActiveLlm();
  return new AreaFallback({
    store,
    resolve: resolveArea,
    provider,
    model,
    maxPerRun: llmEnv.LLM_MAX_PER_POLL,
    concurrency: env.BENECO_AREA_CONCURRENCY,
    clock,
  });
}

function createCauseClassifier(
  store: OutageStore,
  clock: Clock,
): CauseClassifier | undefined {
  if (
    !llmEnv.LLM_API_KEY ||
    llmEnv.LLM_MAX_CAUSES_PER_POLL === 0
  ) {
    return undefined;
  }
  return new CauseClassifier({
    store,
    classify: classifyCauses,
    model: getActiveLlm().model,
    maxPerRun: llmEnv.LLM_MAX_CAUSES_PER_POLL,
    clock,
  });
}

function createPoller(
  utility: UtilityConfig,
  store: OutageStore,
  clock: Clock,
  brownoutbaRun: BrownoutbaRunContext,
): OutagePoller | undefined {
  const base = {
    store,
    clock,
    utilityId: utility.id,
    frozen: false,
  };
  if (utility.sourceType === "beneco-adms") {
    return new OutagePoller({
      ...base,
      advisories: new AdvisoryClient({
        unscheduledUrl: env.BENECO_UNSCHEDULED_OUTAGE_URL,
        scheduledUrl: env.BENECO_SCHEDULED_OUTAGE_URL,
        clock,
      }),
      mapping: new BenecoMappingClient({
        url: env.BENECO_BARANGAY_MAPPING_URL,
      }),
    });
  }
  if (utility.sourceType === "brownoutba" && utility.providerSlug) {
    return new OutagePoller({
      ...base,
      advisories: new BrownoutbaClient({
        providerSlug: utility.providerSlug,
        utilityId: utility.id,
        clock,
        run: brownoutbaRun,
      }),
      mapping: undefined,
      periods: ["this_week"],
    });
  }
  console.warn(
    `[poll-once] no poller for utility ${utility.id} (${utility.sourceType})`,
  );
  return undefined;
}

const stablePlacement = (placement: SavedPlacement) =>
  JSON.stringify({ ...placement, updatedAt: undefined });

interface PollOutcome {
  utility: UtilityConfig;
  fetched: Advisory[];
  changed: Advisory[];
  gaps: number;
}

async function savePlacementsFor(
  store: OutageStore,
  outcome: PollOutcome,
  now: Date,
): Promise<number> {
  const advisories = new Map<string, Advisory>();
  for (const advisory of [...outcome.fetched, ...outcome.changed]) {
    advisories.set(
      `${advisory.utilityId ?? DEFAULT_UTILITY_ID}:${advisory.kind}:${advisory.id}`,
      advisory,
    );
  }
  if (advisories.size === 0) return 0;

  const list = [...advisories.values()];
  const pairSet =
    outcome.utility.sourceType === "beneco-adms"
      ? await store.loadPairs()
      : null;
  const pairs = pairSet?.pairs ?? [];
  const reference = buildUtilityReference(outcome.utility.id, pairs);
  const version = reference.matcher.version();

  const existing = await store.loadPlacements(
    list.map((advisory) => ({
      utilityId: advisory.utilityId ?? DEFAULT_UTILITY_ID,
      kind: advisory.kind,
      id: advisory.id,
    })),
  );
  const areaKeys = [
    ...new Set(
      list
        .filter((advisory) => advisory.area.trim())
        .map((advisory) => resolutionKey(advisory.area, advisory.feeder)),
    ),
  ];
  const resolutions = await store.loadResolutions(areaKeys);

  const toCompute: Advisory[] = [];
  for (const advisory of list) {
    const utilityId = advisory.utilityId ?? DEFAULT_UTILITY_ID;
    const saved = existing.get(placementKey(utilityId, advisory.kind, advisory.id));
    const areaKey = resolutionKey(advisory.area, advisory.feeder);
    const resolution = advisory.area.trim()
      ? resolutions.get(areaKey)
      : undefined;
    const stale =
      !saved ||
      saved.areaKey !== areaKey ||
      saved.gazetteerVersion !== version ||
      saved.rulesVersion !== MATCHING_RULES_VERSION ||
      (resolution !== undefined &&
        saved.updatedAt.getTime() < resolution.resolvedAt.getTime());
    if (stale) toCompute.push(advisory);
  }
  if (toCompute.length === 0) return 0;

  const computed = await computePlacements(
    store,
    reference,
    pairs,
    toCompute,
    now,
  );
  const toSave = computed.filter((placement) => {
    const saved = existing.get(
      placementKey(placement.utilityId, placement.kind, placement.id),
    );
    return !saved || stablePlacement(saved) !== stablePlacement(placement);
  });
  if (toSave.length === 0) return 0;
  await store.savePlacements(toSave);
  return toSave.length;
}

export async function runPollOnce(options: {
  store: OutageStore;
  utilities?: readonly UtilityConfig[];
  frozen?: boolean;
  now?: Date;
  respectSchedule?: boolean;
  scheduleWindowMs?: number;
  concurrency?: number;
}): Promise<PollOnceSummary> {
  if (options.frozen) return { frozen: true, utilitiesPolled: 0 };

  const store = options.store;
  const allUtilities = options.utilities ?? listActiveUtilities();
  const now = options.now ?? new Date();
  const respectSchedule = options.respectSchedule ?? true;
  const scheduleWindowMs =
    options.scheduleWindowMs ?? DEFAULT_SCHEDULE_WINDOW_MS;
  const utilities = respectSchedule
    ? allUtilities.filter((utility) =>
        isUtilityDue(utility.schedule, now, scheduleWindowMs),
      )
    : allUtilities;
  const utilitiesSkipped = allUtilities.length - utilities.length;
  const clock: Clock = { now: () => now };

  await ensureGeoBundleLoaded();

  const brownoutbaRun: BrownoutbaRunContext = {
    attempts: new Map(),
    parseTotalMs: 0,
  };
  const pollers = utilities
    .map((utility) => ({
      utility,
      poller: createPoller(utility, store, clock, brownoutbaRun),
    }))
    .filter(
      (
        entry,
      ): entry is {
        utility: UtilityConfig;
        poller: OutagePoller;
      } => entry.poller !== undefined,
    );

  const outcomes = new Array<PollOutcome>(pollers.length);
  const requestedConcurrency = options.concurrency ?? DEFAULT_POLL_CONCURRENCY;
  const concurrency = Math.max(
    1,
    Number.isFinite(requestedConcurrency)
      ? Math.floor(requestedConcurrency)
      : DEFAULT_POLL_CONCURRENCY,
  );
  let next = 0;
  const worker = async () => {
    while (next < pollers.length) {
      const index = next;
      next += 1;
      const { utility, poller } = pollers[index];
      try {
        const result = await poller.runOnce();
        outcomes[index] = {
          utility,
          fetched: [...result.fetched],
          changed: [...result.changed],
          gaps: result.gaps,
        };
      } catch (error) {
        const reason = describe(error);
        try {
          await store.recordGap({
            at: now,
            source: "advisories",
            reason,
            utilityId: utility.id,
          });
        } catch (gapError) {
          console.error(
            `[poll-once] ${utility.id} recordGap failed: ${describe(gapError)}`,
          );
        }
        console.error(`[poll-once] ${utility.id} poll failed: ${reason}`);
        outcomes[index] = {
          utility,
          fetched: [],
          changed: [],
          gaps: 1,
        };
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, pollers.length) }, () =>
      worker(),
    ),
  );
  const brownoutbaUtilities = pollers.filter(
    ({ utility }) => utility.sourceType === "brownoutba",
  ).length;
  if (brownoutbaUtilities > 0) {
    safeInfo(
      `[brownoutba] parse total_ms=${Math.round(brownoutbaRun.parseTotalMs)} utilities=${brownoutbaUtilities}`,
    );
  }

  const areaRuns = outcomes
    .filter(
      (outcome) =>
        outcome.utility.sourceType === "beneco-adms" &&
        outcome.fetched.length > 0,
    )
    .map(async (outcome) => {
      const areas = createAreaFallback(store, clock);
      if (!areas) return;
      try {
        await areas.run(outcome.fetched, await store.loadPairs());
      } catch (error) {
        console.error(
          `[poll-once] ${outcome.utility.id} area AI failed: ${describe(error)}`,
        );
      }
    });
  const causeRun = (async () => {
    if (!outcomes.some((outcome) => outcome.fetched.length > 0)) return;
    const causes = createCauseClassifier(store, clock);
    if (!causes) return;
    try {
      await causes.run();
    } catch (error) {
      console.error(`[poll-once] cause AI failed: ${describe(error)}`);
    }
  })();
  await Promise.all([...areaRuns, causeRun]);

  let placements = 0;
  for (const outcome of outcomes) {
    placements += await savePlacementsFor(store, outcome, now);
  }

  return {
    frozen: false,
    utilitiesPolled: outcomes.length,
    utilitiesSkipped,
    advisories: outcomes.reduce(
      (total, outcome) => total + outcome.fetched.length,
      0,
    ),
    changed: outcomes.reduce(
      (total, outcome) => total + outcome.changed.length,
      0,
    ),
    placements,
    gaps: outcomes.reduce((total, outcome) => total + outcome.gaps, 0),
  };
}

export function openStoreFromEnv(
  argv: readonly string[] = process.argv,
  envVars: NodeJS.ProcessEnv = process.env,
): { store: OutageStore; close: () => void } {
  const local = argv.includes("--local");
  const accountId = envVars.CLOUDFLARE_ACCOUNT_ID?.trim();
  const databaseId = envVars.CLOUDFLARE_D1_DATABASE_ID?.trim();
  const apiToken = envVars.CLOUDFLARE_API_TOKEN?.trim();
  const sqliteFile = envVars.SQLITE_FILE?.trim();
  const hasD1 = Boolean(accountId && databaseId && apiToken);
  const hasAnyD1 = Boolean(accountId || databaseId || apiToken);

  if (!local && hasD1) {
    return {
      store: new D1OutageStore(
        createHttpD1Executor({
          accountId: accountId as string,
          databaseId: databaseId as string,
          apiToken: apiToken as string,
        }),
      ),
      close: () => {},
    };
  }
  if (local || (!hasAnyD1 && sqliteFile)) {
    const file = sqliteFile || "beacon.db";
    const sqlite = new SqliteOutageStore(file);
    return { store: sqlite, close: () => sqlite.close() };
  }
  if (hasAnyD1) {
    throw new Error(
      "Incomplete Cloudflare D1 configuration: set CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_D1_DATABASE_ID and CLOUDFLARE_API_TOKEN, or SQLITE_FILE / --local.",
    );
  }
  throw new Error(
    "No store configured: set CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_D1_DATABASE_ID and CLOUDFLARE_API_TOKEN, or SQLITE_FILE / --local.",
  );
}

async function main(): Promise<void> {
  const { store, close } = openStoreFromEnv();
  try {
    const summary = await runPollOnce({
      store,
      frozen: env.BENECO_FEED_FROZEN,
      respectSchedule: !process.argv.includes("--force"),
    });
    console.log(JSON.stringify(summary));
  } finally {
    close();
  }
}

const entry = process.argv[1]
  ? pathToFileURL(process.argv[1]).href
  : undefined;
if (entry === import.meta.url) {
  main().catch((error) => {
    console.error(describe(error));
    process.exit(1);
  });
}
