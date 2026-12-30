import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BROWNOUTBA_USER_AGENT,
  BrownoutbaClient,
  clearBrownoutbaHtmlCache,
} from "./client.ts";

const fixture = readFileSync(
  new URL("./fixtures/advisories.html", import.meta.url),
  "utf8",
);

afterEach(() => {
  clearBrownoutbaHtmlCache();
  vi.restoreAllMocks();
});

describe("BrownoutbaClient", () => {
  it("fetches the configured URL and parses the provider section", async () => {
    let requestedUrl = "";
    const client = new BrownoutbaClient({
      providerSlug: "aleco",
      utilityId: "aleco",
      url: "https://example.test/advisories",
      fetchImpl: async (input) => {
        requestedUrl = String(input);
        return new Response(fixture, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
      clock: { now: () => new Date("2026-12-28T00:00:00Z") },
    });
    const advisories = await client.fetchAdvisories("this_week");
    expect(requestedUrl).toBe("https://example.test/advisories");
    expect(advisories).toHaveLength(3);
    expect(advisories.every((a) => a.utilityId === "aleco")).toBe(true);
  });

  it("throws on a non-ok response", async () => {
    const client = new BrownoutbaClient({
      providerSlug: "aleco",
      utilityId: "aleco",
      fetchImpl: async () => new Response("down", { status: 503 }),
    });
    await expect(client.fetchAdvisories("today")).rejects.toThrow(
      "brownoutba: HTTP 503",
    );
  });

  it("rejects a non-HTML content type", async () => {
    const client = new BrownoutbaClient({
      providerSlug: "aleco",
      utilityId: "aleco",
      fetchImpl: async () =>
        new Response(fixture, {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    await expect(client.fetchAdvisories("today")).rejects.toThrow(
      /unexpected content type.*application\/json/i,
    );
  });

  it("rejects an oversized response from content-length", async () => {
    const client = new BrownoutbaClient({
      providerSlug: "aleco",
      utilityId: "aleco",
      fetchImpl: async () =>
        new Response(fixture, {
          status: 200,
          headers: {
            "content-type": "text/html",
            "content-length": String(6 * 1024 * 1024),
          },
        }),
    });
    await expect(client.fetchAdvisories("today")).rejects.toThrow(/too large/i);
  });

  it("rejects an oversized buffered response", async () => {
    const client = new BrownoutbaClient({
      providerSlug: "aleco",
      utilityId: "aleco",
      fetchImpl: async () =>
        new Response("x".repeat(5 * 1024 * 1024 + 1), {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    });
    await expect(client.fetchAdvisories("today")).rejects.toThrow(/too large/i);
  });

  it("shares one fetch between concurrent clients and parses each slug", async () => {
    const url = "https://example.test/shared-concurrent";
    const fetchImpl = vi.fn(
      async () =>
        new Response(fixture, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
    );
    const clock = { now: () => new Date("2026-12-28T00:00:00Z") };
    const aleco = new BrownoutbaClient({
      providerSlug: "aleco",
      utilityId: "aleco",
      url,
      fetchImpl,
      clock,
    });
    const veco = new BrownoutbaClient({
      providerSlug: "veco",
      utilityId: "veco",
      url,
      fetchImpl,
      clock,
    });
    const [alecoAdvisories, vecoAdvisories] = await Promise.all([
      aleco.fetchAdvisories("this_week"),
      veco.fetchAdvisories("this_week"),
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(url, expect.any(Object));
    expect(alecoAdvisories.length).toBeGreaterThan(0);
    expect(alecoAdvisories.every((a) => a.utilityId === "aleco")).toBe(true);
    expect(vecoAdvisories.length).toBeGreaterThan(0);
    expect(vecoAdvisories.every((a) => a.utilityId === "veco")).toBe(true);
  });

  it("reuses cached HTML across sequential clients until cleared", async () => {
    const url = "https://example.test/shared-sequential";
    const fetchImpl = vi.fn(
      async () =>
        new Response(fixture, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
    );
    const clock = { now: () => new Date("2026-12-28T00:00:00Z") };
    const aleco = new BrownoutbaClient({
      providerSlug: "aleco",
      utilityId: "aleco",
      url,
      fetchImpl,
      clock,
    });
    const veco = new BrownoutbaClient({
      providerSlug: "veco",
      utilityId: "veco",
      url,
      fetchImpl,
      clock,
    });
    const first = await aleco.fetchAdvisories("today");
    const second = await veco.fetchAdvisories("today");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(first.every((a) => a.utilityId === "aleco")).toBe(true);
    expect(second.every((a) => a.utilityId === "veco")).toBe(true);

    clearBrownoutbaHtmlCache();
    await aleco.fetchAdvisories("today");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("uses an internal fetch signal independent from the caller signal", async () => {
    const controller = new AbortController();
    let seenSignal: AbortSignal | null | undefined;
    const client = new BrownoutbaClient({
      providerSlug: "aleco",
      utilityId: "aleco",
      url: "https://example.test/internal-signal",
      fetchImpl: async (_input, init) => {
        seenSignal = init?.signal;
        return new Response(fixture, {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      },
    });
    await client.fetchAdvisories("today", controller.signal);
    expect(seenSignal).toBeInstanceOf(AbortSignal);
    expect(seenSignal?.aborted).toBe(false);
    controller.abort();
    expect(seenSignal?.aborted).toBe(false);
  });

  it("aborts only the caller that aborted while a concurrent caller succeeds", async () => {
    const url = "https://example.test/abort-shared";
    let resolveFetch!: (response: Response) => void;
    let seenSignal: AbortSignal | null | undefined;
    const fetchImpl = vi.fn(
      (
        _input: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1],
      ) => {
        seenSignal = init?.signal;
        return new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        });
      },
    );
    const clock = { now: () => new Date("2026-12-28T00:00:00Z") };
    const aleco = new BrownoutbaClient({
      providerSlug: "aleco",
      utilityId: "aleco",
      url,
      fetchImpl,
      clock,
    });
    const veco = new BrownoutbaClient({
      providerSlug: "veco",
      utilityId: "veco",
      url,
      fetchImpl,
      clock,
    });
    const controller = new AbortController();
    const first = aleco.fetchAdvisories("today", controller.signal);
    const second = veco.fetchAdvisories("today");
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    controller.abort();
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    expect(seenSignal?.aborted).toBe(false);

    resolveFetch(
      new Response(fixture, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    );
    const advisories = await second;
    expect(advisories.length).toBeGreaterThan(0);
    expect(advisories.every((a) => a.utilityId === "veco")).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("clears an in-flight fetch and does not repopulate the cache", async () => {
    const url = "https://example.test/clear-in-flight";
    let calls = 0;
    let resolveFetch!: (response: Response) => void;
    let seenSignal: AbortSignal | null | undefined;
    const fetchImpl = vi.fn(
      (
        _input: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1],
      ) => {
        calls += 1;
        seenSignal = init?.signal;
        if (calls === 1) {
          return new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          });
        }
        return Promise.resolve(
          new Response(fixture, {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
          }),
        );
      },
    );
    const client = new BrownoutbaClient({
      providerSlug: "aleco",
      utilityId: "aleco",
      url,
      fetchImpl,
      clock: { now: () => new Date("2026-12-28T00:00:00Z") },
    });
    const first = client.fetchAdvisories("today");
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    clearBrownoutbaHtmlCache();
    expect(seenSignal?.aborted).toBe(true);
    resolveFetch(
      new Response(fixture, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    );
    await expect(first).resolves.toHaveLength(3);

    const second = await client.fetchAdvisories("today");
    expect(second).toHaveLength(3);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("sends the identifying User-Agent and Accept headers", async () => {
    let seenHeaders: Headers | undefined;
    const client = new BrownoutbaClient({
      providerSlug: "aleco",
      utilityId: "aleco",
      url: "https://example.test/headers-default",
      fetchImpl: async (_input, init) => {
        seenHeaders = new Headers(init?.headers);
        return new Response(fixture, {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      },
    });
    await client.fetchAdvisories("today");
    expect(BROWNOUTBA_USER_AGENT).toBe(
      "Beacon/1.0 (+https://beacon.jmrecondo.com)",
    );
    expect(seenHeaders?.get("user-agent")).toBe(BROWNOUTBA_USER_AGENT);
    expect(seenHeaders?.get("accept")).toBe(
      "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
    );
  });

  it("allows overriding the User-Agent", async () => {
    let seenUserAgent: string | null | undefined;
    const client = new BrownoutbaClient({
      providerSlug: "aleco",
      utilityId: "aleco",
      url: "https://example.test/headers-custom",
      userAgent: "CustomAgent/2.0",
      fetchImpl: async (_input, init) => {
        seenUserAgent = new Headers(init?.headers).get("user-agent");
        return new Response(fixture, {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      },
    });
    await client.fetchAdvisories("today");
    expect(seenUserAgent).toBe("CustomAgent/2.0");
  });

  it("revalidates stale cached HTML with conditional headers and reuses it on 304", async () => {
    const url = "https://example.test/revalidate-304";
    let now = 1_700_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const requests: Headers[] = [];
    const fetchImpl = vi.fn(async (_input, init) => {
      const headers = new Headers(init?.headers);
      requests.push(headers);
      if (requests.length === 1) {
        return new Response(fixture, {
          status: 200,
          headers: {
            "content-type": "text/html",
            etag: '"v1"',
            "last-modified": "Mon, 01 Dec 2025 00:00:00 GMT",
          },
        });
      }
      return new Response(null, {
        status: 304,
        headers: { etag: '"v2"' },
      });
    });
    const client = new BrownoutbaClient({
      providerSlug: "aleco",
      utilityId: "aleco",
      url,
      fetchImpl,
      clock: { now: () => new Date("2026-12-28T00:00:00Z") },
    });

    const first = await client.fetchAdvisories("today");
    expect(first).toHaveLength(3);

    now += 2 * 60_000 + 1;
    const second = await client.fetchAdvisories("today");
    expect(second).toEqual(first);
    expect(requests).toHaveLength(2);
    expect(requests[1].get("if-none-match")).toBe('"v1"');
    expect(requests[1].get("if-modified-since")).toBe(
      "Mon, 01 Dec 2025 00:00:00 GMT",
    );

    const third = await client.fetchAdvisories("today");
    expect(third).toEqual(first);
    expect(requests).toHaveLength(2);

    now += 2 * 60_000 + 1;
    await client.fetchAdvisories("today");
    expect(requests).toHaveLength(3);
    expect(requests[2].get("if-none-match")).toBe('"v2"');
    expect(requests[2].get("if-modified-since")).toBe(
      "Mon, 01 Dec 2025 00:00:00 GMT",
    );
  });

  it("replaces cached HTML on a 200 OK revalidation", async () => {
    const url = "https://example.test/revalidate-200";
    let now = 1_700_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const updated = fixture.replace("Daraga", "Legazpi");
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      return new Response(calls === 1 ? fixture : updated, {
        status: 200,
        headers: {
          "content-type": "text/html",
          etag: calls === 1 ? '"v1"' : '"v2"',
        },
      });
    });
    const client = new BrownoutbaClient({
      providerSlug: "aleco",
      utilityId: "aleco",
      url,
      fetchImpl,
      clock: { now: () => new Date("2026-12-28T00:00:00Z") },
    });

    const first = await client.fetchAdvisories("today");
    expect(first[0].area).toContain("Daraga");

    now += 2 * 60_000 + 1;
    const second = await client.fetchAdvisories("today");
    expect(second[0].area).toContain("Legazpi");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("throws when a 304 arrives with no cached entry", async () => {
    const client = new BrownoutbaClient({
      providerSlug: "aleco",
      utilityId: "aleco",
      url: "https://example.test/304-without-cache",
      fetchImpl: async () => new Response(null, { status: 304 }),
    });
    await expect(client.fetchAdvisories("today")).rejects.toThrow(
      "brownoutba: HTTP 304",
    );
  });
});
