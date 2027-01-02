import { llmEnv } from "../resolver/env.ts";
import { resolveArea } from "../resolver/resolver.ts";
import { AnalyticsService } from "./analytics.ts";
import {
  type AreaSearchService,
  createD1AreaSearch,
  searchAreaCatalog,
} from "./area-search.ts";
import { OutageFeedService } from "./feed-service.ts";
import { ensureGeoBundleLoaded } from "./geo-bundle.ts";
import { OverlayService } from "./overlay.ts";
import { ResolverInspector } from "./resolver-inspector.ts";
import {
  createBindingD1Executor,
  type D1DatabaseLike,
  type D1Executor,
  D1OutageStore,
} from "./store/d1-store.ts";
import { InMemoryOutageStore } from "./store/memory-store.ts";
import { withPausedSources } from "./store/paused-store.ts";
import type { OutageStore } from "./store/types.ts";
import { UptimeService } from "./uptime.ts";
import { UtilitiesOverviewService } from "./utilities-overview.ts";

interface Runtime {
  store: OutageStore;
  areaSearch: AreaSearchService;
  overlay: OverlayService;
  feed: OutageFeedService;
  uptime: UptimeService;
  analytics: AnalyticsService;
  overview: UtilitiesOverviewService;
  inspector: ResolverInspector;
}

interface StoreRuntime {
  store: OutageStore;
  d1?: D1Executor;
}

let runtime: Runtime | undefined;

async function createStore(): Promise<StoreRuntime> {
  if (typeof process === "undefined" || !process.env.VITEST) {
    try {
      const { env } = await import("cloudflare:workers");
      const db = (env as unknown as { DB?: D1DatabaseLike }).DB;
      if (db) {
        const d1 = createBindingD1Executor(db);
        return { store: new D1OutageStore(d1), d1 };
      }
    } catch {
      // Node scripts and tests have no cloudflare:workers module; fall through.
    }
  }
  console.warn(
    "[outages] no D1 binding available: using an in-memory store, history is lost on restart",
  );
  return { store: new InMemoryOutageStore() };
}

function createAreaSearch(d1?: D1Executor): AreaSearchService {
  if (d1) return createD1AreaSearch(d1);
  return {
    search: (query, limit) => searchAreaCatalog(query, limit),
  };
}

async function getRuntime(): Promise<Runtime> {
  if (runtime) return runtime;
  const { store: saved, d1 } = await createStore();
  const store = withPausedSources(saved);
  runtime = {
    store,
    areaSearch: createAreaSearch(d1),
    overlay: new OverlayService({ store }),
    feed: new OutageFeedService({ store }),
    uptime: new UptimeService({ store }),
    analytics: new AnalyticsService({ store }),
    overview: new UtilitiesOverviewService({ store }),
    inspector: new ResolverInspector({
      store,
      resolve: llmEnv.LLM_API_KEY ? resolveArea : undefined,
    }),
  };
  return runtime;
}

export async function getOutageServices(): Promise<
  Pick<
    Runtime,
    | "store"
    | "overlay"
    | "feed"
    | "uptime"
    | "analytics"
    | "overview"
    | "areaSearch"
  >
> {
  const current = await getRuntime();
  return {
    store: current.store,
    overlay: current.overlay,
    feed: current.feed,
    uptime: current.uptime,
    analytics: current.analytics,
    overview: current.overview,
    areaSearch: current.areaSearch,
  };
}

export async function getResolverInspector(): Promise<ResolverInspector> {
  await ensureGeoBundleLoaded();
  const current = await getRuntime();
  return current.inspector;
}
