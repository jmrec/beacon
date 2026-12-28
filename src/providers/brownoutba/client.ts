import { SystemClock } from "../../outages/adms/clock.ts";
import type { Clock } from "../../outages/adms/types.ts";
import type { Advisory, AdvisorySource } from "../../outages/advisory/types.ts";
import type { OutagePeriod } from "../../outages/types.ts";
import { parseBrownoutbaHtml } from "./parser.ts";

export const BROWNOUTBA_DEFAULT_URL = "https://brownoutba.com/advisories";

export interface BrownoutbaClientOptions {
  providerSlug: string;
  utilityId: string;
  url?: string;
  fetchImpl?: typeof fetch;
  clock?: Clock;
}

export class BrownoutbaClient implements AdvisorySource {
  private readonly providerSlug: string;
  private readonly utilityId: string;
  private readonly url: string;
  private readonly fetchImpl: typeof fetch;
  private readonly clock: Clock;

  constructor(options: BrownoutbaClientOptions) {
    this.providerSlug = options.providerSlug;
    this.utilityId = options.utilityId;
    this.url = options.url ?? BROWNOUTBA_DEFAULT_URL;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.clock = options.clock ?? new SystemClock();
  }

  async fetchAdvisories(
    _period: OutagePeriod,
    signal?: AbortSignal,
  ): Promise<Advisory[]> {
    const response = await this.fetchImpl(this.url, { signal });
    if (!response.ok) {
      throw new Error(`brownoutba: HTTP ${response.status}`);
    }
    const html = await response.text();
    return parseBrownoutbaHtml(html, {
      providerSlug: this.providerSlug,
      utilityId: this.utilityId,
      now: this.clock.now(),
    });
  }
}
