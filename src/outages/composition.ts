import { env } from "../env.ts";
import { BrownoutbaClient } from "../providers/brownoutba/client.ts";
import { classifyCauses } from "../resolver/cause-llm.ts";
import { llmEnv } from "../resolver/env.ts";
import { getActiveLlm } from "../resolver/llm-client.ts";
import { resolveArea } from "../resolver/resolver.ts";
import { BenecoMappingClient } from "./adms/mapping-client.ts";
import { AdvisoryClient } from "./advisory/advisory-client.ts";
import { AnalyticsService } from "./analytics.ts";
import { AreaFallback } from "./area-fallback.ts";
import { startNightlyBackup } from "./backup.ts";
import { CauseClassifier } from "./cause-classifier.ts";
import { OutageFeedService } from "./feed-service.ts";
import { ensureGeoBundleLoaded } from "./geo-bundle.ts";
import { OverlayService } from "./overlay.ts";
import { OutagePoller } from "./poller.ts";
import { ResolverInspector } from "./resolver-inspector.ts";
import { InMemoryOutageStore } from "./store/memory-store.ts";
import { SqliteOutageStore } from "./store/sqlite-store.ts";
import type { OutageStore } from "./store/types.ts";
import { UptimeService } from "./uptime.ts";
import { listActiveUtilities, type UtilityConfig } from "./utilities.ts";
import { UtilitiesOverviewService } from "./utilities-overview.ts";

interface Runtime {
  store: OutageStore;
  persistent: boolean;
  close(): void;
  pollers: OutagePoller[];
  overlay: OverlayService;
  feed: OutageFeedService;
  uptime: UptimeService;
  analytics: AnalyticsService;
  overview: UtilitiesOverviewService;
  inspector: ResolverInspector;
}

let runtime: Runtime | undefined;

function createStore(): Pick<Runtime, "store" | "persistent" | "close"> {
  if (env.SQLITE_FILE) {
    const store = new SqliteOutageStore(env.SQLITE_FILE);
    return { store, persistent: true, close: () => store.close() };
  }
  console.warn(
    "[outages] SQLITE_FILE is not set: using an in-memory store, history is lost on restart",
  );
  return { store: new InMemoryOutageStore(), persistent: false, close() {} };
}

/** The area AI, or nothing when no LLM key is set or it is turned off. */
function createAreaFallback(store: OutageStore): AreaFallback | undefined {
  if (!llmEnv.LLM_API_KEY || llmEnv.LLM_MAX_PER_POLL === 0) {
    console.info(
      "[outages] area AI is off (no LLM_API_KEY, or LLM_MAX_PER_POLL=0)",
    );
    return undefined;
  }
  const { provider, model } = getActiveLlm();
  return new AreaFallback({
    store,
    resolve: resolveArea,
    provider,
    model,
    maxPerRun: llmEnv.LLM_MAX_PER_POLL,
    concurrency: env.BENECO_AREA_CONCURRENCY,
  });
}

/** The cause sorter, or nothing when no LLM key is set or it is turned off. */
function createCauseClassifier(
  store: OutageStore,
): CauseClassifier | undefined {
  if (!llmEnv.LLM_API_KEY || llmEnv.LLM_MAX_CAUSES_PER_POLL === 0) {
    console.info(
      "[outages] cause AI is off (no LLM_API_KEY, or LLM_MAX_CAUSES_PER_POLL=0)",
    );
    return undefined;
  }
  return new CauseClassifier({
    store,
    classify: classifyCauses,
    model: getActiveLlm().model,
    maxPerRun: llmEnv.LLM_MAX_CAUSES_PER_POLL,
  });
}

function createPoller(
  utility: UtilityConfig,
  store: OutageStore,
): OutagePoller | undefined {
  const base = {
    store,
    utilityId: utility.id,
    schedule: utility.schedule,
    frozen: env.BENECO_FEED_FROZEN,
  };
  if (utility.sourceType === "beneco-adms") {
    return new OutagePoller({
      ...base,
      areas: createAreaFallback(store),
      causes: createCauseClassifier(store),
      advisories: new AdvisoryClient({
        unscheduledUrl: env.BENECO_UNSCHEDULED_OUTAGE_URL,
        scheduledUrl: env.BENECO_SCHEDULED_OUTAGE_URL,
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
      }),
      mapping: undefined,
      periods: ["this_week"],
      causes: createCauseClassifier(store),
    });
  }
  console.warn(
    `[outages] no poller for utility ${utility.id} (${utility.sourceType})`,
  );
  return undefined;
}

function startPollers(pollers: readonly OutagePoller[]): Promise<void> {
  return Promise.allSettled(pollers.map((poller) => poller.start())).then(
    () => undefined,
  );
}

function getRuntime(): Runtime {
  if (runtime) return runtime;
  const { store, persistent, close } = createStore();
  if (env.BENECO_FEED_FROZEN && !persistent) {
    console.warn(
      "[outages] BENECO_FEED_FROZEN with an in-memory store: nothing will ever be shown",
    );
  }
  const pollers = listActiveUtilities()
    .map((utility) => createPoller(utility, store))
    .filter((poller): poller is OutagePoller => poller !== undefined);
  runtime = {
    store,
    persistent,
    close,
    overlay: new OverlayService({ store }),
    feed: new OutageFeedService({ store }),
    uptime: new UptimeService({ store }),
    analytics: new AnalyticsService({ store }),
    overview: new UtilitiesOverviewService({ store }),
    inspector: new ResolverInspector({
      store,
      resolve: llmEnv.LLM_API_KEY ? resolveArea : undefined,
    }),
    pollers,
  };
  return runtime;
}

export async function getOutageServices(): Promise<
  Pick<Runtime, "overlay" | "feed" | "uptime" | "analytics" | "overview">
> {
  await ensureGeoBundleLoaded();
  const current = getRuntime();
  const firstPolls = startPollers(current.pollers);
  if (!current.persistent) await firstPolls;
  return {
    overlay: current.overlay,
    feed: current.feed,
    uptime: current.uptime,
    analytics: current.analytics,
    overview: current.overview,
  };
}

export async function getResolverInspector(): Promise<ResolverInspector> {
  await ensureGeoBundleLoaded();
  const current = getRuntime();
  const firstPolls = startPollers(current.pollers);
  if (!current.persistent) await firstPolls;
  return current.inspector;
}

export function startOutagePoller(): { close(): Promise<void> } {
  const current = getRuntime();
  void startPollers(current.pollers);
  const stopBackup = startNightlyBackup(env);
  return {
    async close() {
      await stopBackup();
      await Promise.allSettled(current.pollers.map((poller) => poller.stop()));
      current.close();
      runtime = undefined;
    },
  };
}
