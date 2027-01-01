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
const benecoFixture = readFileSync(
  new URL("./fixtures/beneco.html", import.meta.url),
  "utf8",
);
const fixtureBytes = new TextEncoder().encode(fixture).byteLength;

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

  it("parses BENECO records from the checked-in fixture through the default URL", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const fetchImpl = vi.fn(
      async () =>
        new Response(benecoFixture, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
    );
    const client = new BrownoutbaClient({
      providerSlug: "beneco",
      utilityId: "beneco",
      fetchImpl,
      clock: { now: () => new Date("2027-01-01T00:00:00Z") },
    });

    const advisories = await client.fetchAdvisories("this_week");

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://brownoutba.com/",
      expect.any(Object),
    );
    expect(advisories).toHaveLength(4);
    expect(
      advisories.every((advisory) => advisory.utilityId === "beneco"),
    ).toBe(true);
    expect(
      advisories.filter((advisory) => advisory.kind === "unscheduled"),
    ).toHaveLength(2);
    expect(
      advisories.filter((advisory) => advisory.kind === "scheduled"),
    ).toHaveLength(2);
    expect(info).toHaveBeenCalledTimes(1);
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
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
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
    expect(info).toHaveBeenCalledTimes(1);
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
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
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
    expect(info).toHaveBeenCalledTimes(1);
    expect(String(info.mock.calls[0][0])).toMatch(
      new RegExp(
        `^\\[brownoutba\\] request duration_ms=\\d+ status=200 bytes=${fixtureBytes} etag=true last_modified=true$`,
      ),
    );

    now += 2 * 60_000 + 1;
    const second = await client.fetchAdvisories("today");
    expect(second).toEqual(first);
    expect(info).toHaveBeenCalledTimes(2);
    expect(String(info.mock.calls[1][0])).toMatch(
      /^\[brownoutba\] request duration_ms=\d+ status=304 bytes=0 etag=true last_modified=false$/,
    );
    expect(requests).toHaveLength(2);
    expect(requests[1].get("if-none-match")).toBe('"v1"');
    expect(requests[1].get("if-modified-since")).toBe(
      "Mon, 01 Dec 2025 00:00:00 GMT",
    );

    const third = await client.fetchAdvisories("today");
    expect(third).toEqual(first);
    expect(info).toHaveBeenCalledTimes(2);
    expect(requests).toHaveLength(2);

    now += 2 * 60_000 + 1;
    await client.fetchAdvisories("today");
    expect(info).toHaveBeenCalledTimes(3);
    expect(String(info.mock.calls[2][0])).toMatch(
      /^\[brownoutba\] request duration_ms=\d+ status=304 bytes=0 etag=true last_modified=false$/,
    );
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

describe("BrownoutbaClient request logging", () => {
  const clock = { now: () => new Date("2026-12-28T00:00:00Z") };

  it("logs duration, status, bytes and validators for a successful request", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const client = new BrownoutbaClient({
      providerSlug: "aleco",
      utilityId: "aleco",
      url: "https://example.test/log-success",
      fetchImpl: async () =>
        new Response(fixture, {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8",
            etag: '"v1"',
            "last-modified": "Mon, 01 Dec 2025 00:00:00 GMT",
          },
        }),
      clock,
    });

    const advisories = await client.fetchAdvisories("today");

    expect(advisories.length).toBeGreaterThan(0);
    expect(info).toHaveBeenCalledTimes(1);
    expect(String(info.mock.calls[0][0])).toMatch(
      new RegExp(
        `^\\[brownoutba\\] request duration_ms=\\d+ status=200 bytes=${fixtureBytes} etag=true last_modified=true$`,
      ),
    );
  });

  it("logs false validators and no extra line on a cache hit", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const fetchImpl = vi.fn(
      async () =>
        new Response(fixture, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
    );
    const client = new BrownoutbaClient({
      providerSlug: "aleco",
      utilityId: "aleco",
      url: "https://example.test/log-cache-hit",
      fetchImpl,
      clock,
    });

    const first = await client.fetchAdvisories("today");
    const second = await client.fetchAdvisories("today");

    expect(second).toEqual(first);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledTimes(1);
    expect(String(info.mock.calls[0][0])).toMatch(
      new RegExp(
        `^\\[brownoutba\\] request duration_ms=\\d+ status=200 bytes=${fixtureBytes} etag=false last_modified=false$`,
      ),
    );
  });

  it("accumulates parse time into a run context across parses", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    let tick = 0;
    vi.spyOn(performance, "now").mockImplementation(() => {
      tick += 5;
      return tick;
    });
    const run = {
      attempts: new Map<string, Promise<string>>(),
      parseTotalMs: 0,
    };
    const fetchImpl = vi.fn(
      async () =>
        new Response(fixture, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
    );
    const client = new BrownoutbaClient({
      providerSlug: "aleco",
      utilityId: "aleco",
      url: "https://example.test/parse-total",
      fetchImpl,
      clock,
      run,
    });

    await client.fetchAdvisories("today");
    await client.fetchAdvisories("today");
    await client.fetchAdvisories("today");

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(run.parseTotalMs).toBe(15);
    expect(info).toHaveBeenCalledTimes(1);
  });

  it("returns fetched advisories when console.info throws", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {
      throw new Error("log broken");
    });
    const fetchImpl = vi.fn(
      async () =>
        new Response(fixture, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
    );
    const client = new BrownoutbaClient({
      providerSlug: "aleco",
      utilityId: "aleco",
      url: "https://example.test/log-throws-info",
      fetchImpl,
      clock,
    });

    await expect(client.fetchAdvisories("today")).resolves.toHaveLength(3);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledTimes(1);
  });

  it("preserves a fetch failure when console.warn throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {
      throw new Error("log broken");
    });
    const client = new BrownoutbaClient({
      providerSlug: "aleco",
      utilityId: "aleco",
      url: "https://example.test/log-throws-warn",
      fetchImpl: async () => {
        throw new Error("network down");
      },
      clock,
    });

    await expect(client.fetchAdvisories("today")).rejects.toThrow(
      "network down",
    );
    expect(warn).toHaveBeenCalledTimes(1);
  });

  const failureCases: {
    name: string;
    fetchImpl: typeof fetch;
    expected: RegExp[];
  }[] = [
    {
      name: "a multiline network error",
      fetchImpl: async () => {
        throw new Error("network down\nsecond line");
      },
      expected: [
        / status=network_error bytes=0 etag=false last_modified=false error="network down second line"$/,
      ],
    },
    {
      name: "a timeout",
      fetchImpl: async () => {
        throw new DOMException(
          "The operation was aborted due to timeout",
          "TimeoutError",
        );
      },
      expected: [
        / status=network_error bytes=0 etag=false last_modified=false /,
        /timeout/i,
      ],
    },
    {
      name: "a non-ok response",
      fetchImpl: async () =>
        new Response("down", {
          status: 503,
          headers: {
            "content-type": "text/plain",
            "content-length": "4",
            etag: '"e1"',
          },
        }),
      expected: [
        / status=503 bytes=4 etag=true last_modified=false /,
        /brownoutba: HTTP 503/,
      ],
    },
    {
      name: "an unexpected content type",
      fetchImpl: async () =>
        new Response("{}", {
          status: 200,
          headers: {
            "content-type": "application/json",
            "content-length": "2",
          },
        }),
      expected: [
        / status=200 bytes=2 etag=false last_modified=false /,
        /unexpected content type/,
      ],
    },
    {
      name: "an oversized content-length",
      fetchImpl: async () =>
        new Response(fixture, {
          status: 200,
          headers: {
            "content-type": "text/html",
            "content-length": String(6 * 1024 * 1024),
          },
        }),
      expected: [
        / status=200 bytes=6291456 etag=false last_modified=false /,
        /too large/,
      ],
    },
    {
      name: "an oversized buffered body",
      fetchImpl: async () =>
        new Response("x".repeat(5 * 1024 * 1024 + 1), {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
      expected: [
        / status=200 bytes=5242881 etag=false last_modified=false /,
        /too large/,
      ],
    },
    {
      name: "a 304 without a cached entry",
      fetchImpl: async () =>
        new Response(null, {
          status: 304,
          headers: { etag: '"v1"' },
        }),
      expected: [
        / status=304 bytes=0 etag=true last_modified=false /,
        /brownoutba: HTTP 304/,
      ],
    },
    {
      name: "a body read error",
      fetchImpl: async () =>
        ({
          status: 200,
          ok: true,
          headers: new Headers({
            "content-type": "text/html",
            "content-length": "10",
            etag: '"body"',
          }),
          text: async () => {
            throw new Error("body read failed\nsecond line");
          },
        }) as unknown as Response,
      expected: [
        / status=200 bytes=10 etag=true last_modified=false /,
        /body read failed second line/,
      ],
    },
  ];

  for (const [index, { name, fetchImpl, expected }] of failureCases.entries()) {
    it(`logs one line for ${name}`, async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const info = vi.spyOn(console, "info").mockImplementation(() => {});
      const client = new BrownoutbaClient({
        providerSlug: "aleco",
        utilityId: "aleco",
        url: `https://example.test/log-failure-${index}`,
        fetchImpl,
        clock,
      });

      await expect(client.fetchAdvisories("today")).rejects.toThrow();

      expect(warn).toHaveBeenCalledTimes(1);
      expect(info).not.toHaveBeenCalled();
      const line = String(warn.mock.calls[0][0]);
      expect(line).toContain("[brownoutba] request duration_ms=");
      expect(line).not.toContain("\n");
      for (const pattern of expected) expect(line).toMatch(pattern);
    });
  }
});
