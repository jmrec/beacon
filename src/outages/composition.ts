import { llmEnv } from "../resolver/env.ts";
import { resolveArea } from "../resolver/resolver.ts";
import { AnalyticsService } from "./analytics.ts";
import { OutageFeedService } from "./feed-service.ts";
import { ensureGeoBundleLoaded } from "./geo-bundle.ts";
import { OverlayService } from "./overlay.ts";
import { ResolverInspector } from "./resolver-inspector.ts";
import {
  createBindingD1Executor,
  type D1DatabaseLike,
  D1OutageStore,
} from "./store/d1-store.ts";
import { InMemoryOutageStore } from "./store/memory-store.ts";
import type { OutageStore } from "./store/types.ts";
import { UptimeService } from "./uptime.ts";
import { UtilitiesOverviewService } from "./utilities-overview.ts";

interface Runtime {
  store: OutageStore;
  overlay: OverlayService;
  feed: OutageFeedService;
  uptime: UptimeService;
  analytics: AnalyticsService;
  overview: UtilitiesOverviewService;
  inspector: ResolverInspector;
}

let runtime: Runtime | undefined;

async function createStore(): Promise<OutageStore> {
  if (typeof process === "undefined" || !process.env.VITEST) {
    try {
      const { env } = await import("cloudflare:workers");
      const db = (env as unknown as { DB?: D1DatabaseLike }).DB;
      if (db) return new D1OutageStore(createBindingD1Executor(db));
    } catch {
      // Node scripts and tests have no cloudflare:workers module; fall through.
    }
  }
  console.warn(
    "[outages] no D1 binding available: using an in-memory store, history is lost on restart",
  );
  return new InMemoryOutageStore();
}

async function getRuntime(): Promise<Runtime> {
  if (runtime) return runtime;
  const store = await createStore();
  runtime = {
    store,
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
  Pick<Runtime, "overlay" | "feed" | "uptime" | "analytics" | "overview">
> {
  const current = await getRuntime();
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
  const current = await getRuntime();
  return current.inspector;
}
