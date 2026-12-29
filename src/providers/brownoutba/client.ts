import { SystemClock } from "../../outages/adms/clock.ts";
import type { Clock } from "../../outages/adms/types.ts";
import type { Advisory, AdvisorySource } from "../../outages/advisory/types.ts";
import type { OutagePeriod } from "../../outages/types.ts";
import { parseBrownoutbaHtml } from "./parser.ts";

export const BROWNOUTBA_DEFAULT_URL = "https://brownoutba.com/advisories";

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const HTML_CACHE_TTL_MS = 2 * 60_000;

const htmlCache = new Map<string, { html: string; at: number }>();
const htmlInFlight = new Map<
  string,
  { promise: Promise<string>; controller: AbortController }
>();
let cacheGeneration = 0;

export function clearBrownoutbaHtmlCache(): void {
  cacheGeneration += 1;
  htmlCache.clear();
  for (const pending of htmlInFlight.values()) {
    pending.controller.abort();
  }
  htmlInFlight.clear();
}

function getSharedHtml(url: string, fetchImpl: typeof fetch): Promise<string> {
  const cached = htmlCache.get(url);
  if (cached) {
    if (Date.now() - cached.at < HTML_CACHE_TTL_MS) {
      return Promise.resolve(cached.html);
    }
    htmlCache.delete(url);
  }
  const pending = htmlInFlight.get(url);
  if (pending) return pending.promise;

  const generation = cacheGeneration;
  const controller = new AbortController();
  const task = {
    promise: Promise.resolve("") as Promise<string>,
    controller,
  };
  task.promise = (async () => {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const requestSignal = AbortSignal.any([controller.signal, timeout]);
    const response = await fetchImpl(url, { signal: requestSignal });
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
    if (generation === cacheGeneration) {
      htmlCache.set(url, { html, at: Date.now() });
    }
    return html;
  })().finally(() => {
    if (htmlInFlight.get(url) === task) htmlInFlight.delete(url);
  });
  htmlInFlight.set(url, task);
  return task.promise;
}

function abortReason(signal: AbortSignal): unknown {
  return (
    signal.reason ??
    new DOMException("The operation was aborted.", "AbortError")
  );
}

async function fetchSharedHtml(
  url: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<string> {
  if (signal?.aborted) throw abortReason(signal);
  const shared = getSharedHtml(url, fetchImpl);
  if (!signal) return shared;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      shared,
      new Promise<never>((_, reject) => {
        onAbort = () => reject(abortReason(signal));
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      }),
    ]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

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
    const html = await fetchSharedHtml(this.url, this.fetchImpl, signal);
    return parseBrownoutbaHtml(html, {
      providerSlug: this.providerSlug,
      utilityId: this.utilityId,
      now: this.clock.now(),
    });
  }
}
