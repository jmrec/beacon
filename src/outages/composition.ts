import { env } from "../env.ts";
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
import { OverlayService } from "./overlay.ts";
import { OutagePoller } from "./poller.ts";
import { ResolverInspector } from "./resolver-inspector.ts";
import { InMemoryOutageStore } from "./store/memory-store.ts";
import { SqliteOutageStore } from "./store/sqlite-store.ts";
import type { OutageStore } from "./store/types.ts";
import { UptimeService } from "./uptime.ts";

interface Runtime {
  store: OutageStore;
  persistent: boolean;
  close(): void;
  poller: OutagePoller;
  overlay: OverlayService;
  feed: OutageFeedService;
  uptime: UptimeService;
  analytics: AnalyticsService;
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

function getRuntime(): Runtime {
  if (runtime) return runtime;
  const { store, persistent, close } = createStore();
  if (env.BENECO_FEED_FROZEN && !persistent) {
    console.warn(
      "[outages] BENECO_FEED_FROZEN with an in-memory store: nothing will ever be shown",
    );
  }
  runtime = {
    store,
    persistent,
    close,
    overlay: new OverlayService({ store }),
    feed: new OutageFeedService({ store }),
    uptime: new UptimeService({ store }),
    analytics: new AnalyticsService({ store }),
    inspector: new ResolverInspector({
      store,
      resolve: llmEnv.LLM_API_KEY ? resolveArea : undefined,
    }),
    poller: new OutagePoller({
      store,
      frozen: env.BENECO_FEED_FROZEN,
      areas: createAreaFallback(store),
      causes: createCauseClassifier(store),
      advisories: new AdvisoryClient({
        unscheduledUrl: env.BENECO_UNSCHEDULED_OUTAGE_URL,
        scheduledUrl: env.BENECO_SCHEDULED_OUTAGE_URL,
      }),
      mapping: new BenecoMappingClient({
        url: env.BENECO_BARANGAY_MAPPING_URL,
      }),
    }),
  };
  return runtime;
}

export async function getOutageServices(): Promise<
  Pick<Runtime, "overlay" | "feed" | "uptime" | "analytics">
> {
  const current = getRuntime();
  const firstPoll = current.poller.start();
  if (!current.persistent) await firstPoll;
  return {
    overlay: current.overlay,
    feed: current.feed,
    uptime: current.uptime,
    analytics: current.analytics,
  };
}

export async function getResolverInspector(): Promise<ResolverInspector> {
  const current = getRuntime();
  const firstPoll = current.poller.start();
  if (!current.persistent) await firstPoll;
  return current.inspector;
}

export function startOutagePoller(): { close(): Promise<void> } {
  const current = getRuntime();
  void current.poller.start();
  const stopBackup = startNightlyBackup(env);
  return {
    async close() {
      await stopBackup();
      await current.poller.stop();
      current.close();
      runtime = undefined;
    },
  };
}
