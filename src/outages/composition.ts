import Valkey from "iovalkey";
import { env } from "../env.ts";
import { llmEnv } from "../resolver/env.ts";
import { getActiveLlm } from "../resolver/llm-client.ts";
import { resolveArea } from "../resolver/resolver.ts";
import { BenecoMappingClient } from "./adms/mapping-client.ts";
import { AdvisoryClient } from "./advisory/advisory-client.ts";
import { AreaFallback } from "./area-fallback.ts";
import { OutageFeedService } from "./feed-service.ts";
import { OverlayService } from "./overlay.ts";
import { OutagePoller } from "./poller.ts";
import { ResolverInspector } from "./resolver-inspector.ts";
import { InMemoryOutageStore } from "./store/memory-store.ts";
import type { OutageStore } from "./store/types.ts";
import { ValkeyOutageStore } from "./store/valkey-store.ts";
import { UptimeService } from "./uptime.ts";

interface Runtime {
  client: Valkey | null;
  store: OutageStore;
  persistent: boolean;
  poller: OutagePoller;
  overlay: OverlayService;
  feed: OutageFeedService;
  uptime: UptimeService;
  inspector: ResolverInspector;
}

let runtime: Runtime | undefined;

function createStore(): Pick<Runtime, "client" | "store" | "persistent"> {
  if (env.VALKEY_URL) {
    const client = new Valkey(env.VALKEY_URL);
    return {
      client,
      store: new ValkeyOutageStore({ client }),
      persistent: true,
    };
  }
  console.warn(
    "[outages] VALKEY_URL is not set: using an in-memory store, history is lost on restart",
  );
  return { client: null, store: new InMemoryOutageStore(), persistent: false };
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

function getRuntime(): Runtime {
  if (runtime) return runtime;
  const { client, store, persistent } = createStore();
  runtime = {
    client,
    store,
    persistent,
    overlay: new OverlayService({ store }),
    feed: new OutageFeedService({ store }),
    uptime: new UptimeService({ store }),
    inspector: new ResolverInspector({
      store,
      resolve: llmEnv.LLM_API_KEY ? resolveArea : undefined,
    }),
    poller: new OutagePoller({
      store,
      areas: createAreaFallback(store),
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
  Pick<Runtime, "overlay" | "feed" | "uptime">
> {
  const current = getRuntime();
  const firstPoll = current.poller.start();
  if (!current.persistent) await firstPoll;
  return {
    overlay: current.overlay,
    feed: current.feed,
    uptime: current.uptime,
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
  return {
    async close() {
      await current.poller.stop();
      await current.client?.quit();
      runtime = undefined;
    },
  };
}
