import Valkey from "iovalkey";
import { env } from "../env.ts";
import { AdmsClient } from "./adms/adms-client.ts";
import { BenecoMappingClient } from "./adms/mapping-client.ts";
import { AdvisoryClient } from "./advisory/advisory-client.ts";
import { OverlayService } from "./overlay.ts";
import { OutagePoller } from "./poller.ts";
import type { OutageStore } from "./store/types.ts";
import { ValkeyOutageStore } from "./store/valkey-store.ts";
import { UptimeService } from "./uptime.ts";

interface Shared {
  client: Valkey;
  store: OutageStore;
  overlay: OverlayService;
  uptime: UptimeService;
}

let shared: Shared | null | undefined;

function getShared(): Shared | null {
  if (shared !== undefined) return shared;
  if (!env.VALKEY_URL) {
    shared = null;
    return shared;
  }
  const client = new Valkey(env.VALKEY_URL);
  const store = new ValkeyOutageStore({ client });
  shared = {
    client,
    store,
    overlay: new OverlayService({ store }),
    uptime: new UptimeService({ store }),
  };
  return shared;
}

export function getOutageServices(): Pick<Shared, "overlay" | "uptime"> | null {
  return getShared();
}

export interface OutageRuntime {
  poller: OutagePoller;
  close(): Promise<void>;
}

export function createOutageRuntime(): OutageRuntime | null {
  const deps = getShared();
  if (!deps) return null;

  const poller = new OutagePoller({
    store: deps.store,
    advisories: new AdvisoryClient({
      unscheduledUrl: env.BENECO_UNSCHEDULED_OUTAGE_URL,
      scheduledUrl: env.BENECO_SCHEDULED_OUTAGE_URL,
    }),
    mapping: new BenecoMappingClient({ url: env.BENECO_BARANGAY_MAPPING_URL }),
    adms: new AdmsClient({ url: env.BENECO_ADMS_URL }),
  });

  return {
    poller,
    async close() {
      await poller.stop();
      await deps.client.quit();
      shared = undefined;
    },
  };
}
