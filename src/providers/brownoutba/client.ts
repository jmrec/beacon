import { formatError } from "../../lib/errors.ts";
import { SystemClock } from "../../outages/adms/clock.ts";
import type { Clock } from "../../outages/adms/types.ts";
import type { Advisory, AdvisorySource } from "../../outages/advisory/types.ts";
import type { OutagePeriod } from "../../outages/types.ts";
import { parseBrownoutbaHtml } from "./parser.ts";

export const BROWNOUTBA_DEFAULT_URL = "https://brownoutba.com/";
export const BROWNOUTBA_USER_AGENT =
  "Beacon/1.0 (+https://beacon.jmrecondo.com)";

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const HTML_CACHE_TTL_MS = 2 * 60_000;

const htmlCache = new Map<
  string,
  { html: string; at: number; etag?: string; lastModified?: string }
>();
const htmlInFlight = new Map<
  string,
  { promise: Promise<string>; controller: AbortController }
>();
let cacheGeneration = 0;

export interface BrownoutbaRunContext {
  attempts: Map<string, Promise<string>>;
  parseTotalMs: number;
}

export function clearBrownoutbaHtmlCache(): void {
  cacheGeneration += 1;
  htmlCache.clear();
  for (const pending of htmlInFlight.values()) {
    pending.controller.abort();
  }
  htmlInFlight.clear();
}

type RequestLogStatus = number | "network_error";

// Bytes reported in a request log. Successful HTML reads report the decoded
// UTF-8 byte length after response.text(); 304 and network failures report 0.
// Responses rejected before their body is read report this Content-Length
// header value when it is a valid non-negative integer, otherwise 0.
function contentLengthBytes(headers: Headers): number {
  const raw = headers.get("content-length");
  if (raw === null) return 0;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : 0;
}

function safeLog(method: "info" | "warn", line: string): void {
  try {
    console[method](line);
  } catch {
    // Logging must never alter fetch or poll control flow.
  }
}

function logRequest(entry: {
  durationMs: number;
  status: RequestLogStatus;
  bytes: number;
  etag: boolean;
  lastModified: boolean;
  error?: string;
}): void {
  const parts = [
    "[brownoutba] request",
    `duration_ms=${Math.max(0, Math.round(entry.durationMs))}`,
    `status=${entry.status}`,
    `bytes=${entry.bytes}`,
    `etag=${entry.etag}`,
    `last_modified=${entry.lastModified}`,
  ];
  if (entry.error !== undefined) {
    const singleLine = entry.error.replace(/\s+/g, " ").trim();
    parts.push(`error=${JSON.stringify(singleLine)}`);
    safeLog("warn", parts.join(" "));
    return;
  }
  safeLog("info", parts.join(" "));
}

function getSharedHtml(
  url: string,
  fetchImpl: typeof fetch,
  userAgent: string,
): Promise<string> {
  const cached = htmlCache.get(url);
  if (cached && Date.now() - cached.at < HTML_CACHE_TTL_MS) {
    return Promise.resolve(cached.html);
  }
  const stale = cached;
  const pending = htmlInFlight.get(url);
  if (pending) return pending.promise;

  const generation = cacheGeneration;
  const controller = new AbortController();
  const task = {
    promise: Promise.resolve("") as Promise<string>,
    controller,
  };
  task.promise = (async () => {
    const startedAt = performance.now();
    let status: RequestLogStatus = "network_error";
    let bytes = 0;
    let etag = false;
    let lastModified = false;
    let errorText: string | undefined;
    try {
      const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      const requestSignal = AbortSignal.any([controller.signal, timeout]);
      const headers: Record<string, string> = {
        "user-agent": userAgent,
        accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
      };
      if (stale?.etag) headers["if-none-match"] = stale.etag;
      if (stale?.lastModified) {
        headers["if-modified-since"] = stale.lastModified;
      }
      const response = await fetchImpl(url, { signal: requestSignal, headers });
      status = response.status;
      etag = response.headers.has("etag");
      lastModified = response.headers.has("last-modified");
      if (response.status === 304 && stale) {
        bytes = 0;
        stale.at = Date.now();
        const responseEtag = response.headers.get("etag");
        if (responseEtag) stale.etag = responseEtag;
        const responseLastModified = response.headers.get("last-modified");
        if (responseLastModified) stale.lastModified = responseLastModified;
        if (generation === cacheGeneration) htmlCache.set(url, stale);
        return stale.html;
      }
      bytes =
        response.status === 304 ? 0 : contentLengthBytes(response.headers);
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
      bytes = byteLength;
      if (byteLength > MAX_RESPONSE_BYTES) {
        throw new Error(
          `brownoutba: response body too large (${byteLength} bytes)`,
        );
      }
      if (generation === cacheGeneration) {
        htmlCache.set(url, {
          html,
          at: Date.now(),
          etag: response.headers.get("etag") ?? undefined,
          lastModified: response.headers.get("last-modified") ?? undefined,
        });
      }
      return html;
    } catch (error) {
      errorText = formatError(error);
      throw error;
    } finally {
      logRequest({
        durationMs: performance.now() - startedAt,
        status,
        bytes,
        etag,
        lastModified,
        error: errorText,
      });
    }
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

function getRunSharedHtml(
  run: BrownoutbaRunContext,
  url: string,
  fetchImpl: typeof fetch,
  userAgent: string,
): Promise<string> {
  const existing = run.attempts.get(url);
  if (existing) return existing;
  const attempt = getSharedHtml(url, fetchImpl, userAgent);
  run.attempts.set(url, attempt);
  return attempt;
}

async function fetchSharedHtml(
  url: string,
  fetchImpl: typeof fetch,
  userAgent: string,
  signal?: AbortSignal,
  run?: BrownoutbaRunContext,
): Promise<string> {
  if (signal?.aborted) throw abortReason(signal);
  const shared = run
    ? getRunSharedHtml(run, url, fetchImpl, userAgent)
    : getSharedHtml(url, fetchImpl, userAgent);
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
  userAgent?: string;
  fetchImpl?: typeof fetch;
  clock?: Clock;
  run?: BrownoutbaRunContext;
}

export class BrownoutbaClient implements AdvisorySource {
  private readonly providerSlug: string;
  private readonly utilityId: string;
  private readonly url: string;
  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;
  private readonly clock: Clock;
  private readonly run?: BrownoutbaRunContext;

  constructor(options: BrownoutbaClientOptions) {
    this.providerSlug = options.providerSlug;
    this.utilityId = options.utilityId;
    this.url = options.url ?? BROWNOUTBA_DEFAULT_URL;
    this.userAgent = options.userAgent ?? BROWNOUTBA_USER_AGENT;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.clock = options.clock ?? new SystemClock();
    this.run = options.run;
  }

  async fetchAdvisories(
    _period: OutagePeriod,
    signal?: AbortSignal,
  ): Promise<Advisory[]> {
    const html = await fetchSharedHtml(
      this.url,
      this.fetchImpl,
      this.userAgent,
      signal,
      this.run,
    );
    const parseStartedAt = performance.now();
    try {
      return parseBrownoutbaHtml(html, {
        providerSlug: this.providerSlug,
        utilityId: this.utilityId,
        now: this.clock.now(),
      });
    } finally {
      if (this.run) {
        this.run.parseTotalMs += performance.now() - parseStartedAt;
      }
    }
  }
}
