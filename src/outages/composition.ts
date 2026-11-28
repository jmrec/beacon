import Valkey from "iovalkey";
import { env } from "../env.ts";
import { AdmsClient } from "./adms/adms-client.ts";
import { BenecoMappingClient } from "./adms/mapping-client.ts";
import { AdvisoryClient } from "./advisory/advisory-client.ts";
import { OutagePoller } from "./poller.ts";
import { ValkeyOutageStore } from "./store/valkey-store.ts";

export interface OutageRuntime {
  poller: OutagePoller;
  close(): Promise<void>;
}

export function createOutageRuntime(): OutageRuntime | null {
  if (!env.VALKEY_URL) return null;

  const client = new Valkey(env.VALKEY_URL);
  const store = new ValkeyOutageStore({ client });
  const poller = new OutagePoller({
    store,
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
      await client.quit();
    },
  };
}
