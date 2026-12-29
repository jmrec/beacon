import { SystemClock } from "../../outages/adms/clock.ts";
import type { Clock } from "../../outages/adms/types.ts";
import type { Advisory, AdvisorySource } from "../../outages/advisory/types.ts";
import type { OutagePeriod } from "../../outages/types.ts";
import { parseBrownoutbaHtml } from "./parser.ts";

export const BROWNOUTBA_DEFAULT_URL = "https://brownoutba.com/advisories";

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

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
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const response = await this.fetchImpl(this.url, { signal: requestSignal });
    if (!response.ok) {
      throw new Error(`brownoutba: HTTP ${response.status}`);
    }
    const contentType = response.headers.get("content-type");
    if (contentType && !contentType.toLowerCase().includes("text/html")) {
      throw new Error(`brownoutba: unexpected content type "${contentType}"`);
    }
    const contentLength = response.headers.get("content-length");
    if (contentLength !== null) {
      const length = Number(contentLength);
      if (Number.isFinite(length) && length > MAX_RESPONSE_BYTES) {
        throw new Error(
          `brownoutba: response body too large (${length} bytes)`,
        );
      }
    }
    const html = await response.text();
    const byteLength = new TextEncoder().encode(html).byteLength;
    if (byteLength > MAX_RESPONSE_BYTES) {
      throw new Error(
        `brownoutba: response body too large (${byteLength} bytes)`,
      );
    }
    return parseBrownoutbaHtml(html, {
      providerSlug: this.providerSlug,
      utilityId: this.utilityId,
      now: this.clock.now(),
    });
  }
}
