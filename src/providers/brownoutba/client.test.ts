import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BrownoutbaClient } from "./client.ts";

const fixture = readFileSync(
  new URL("./fixtures/advisories.html", import.meta.url),
  "utf8",
);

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

  it("combines the caller signal with the timeout signal", async () => {
    const controller = new AbortController();
    let seenSignal: AbortSignal | null | undefined;
    const client = new BrownoutbaClient({
      providerSlug: "aleco",
      utilityId: "aleco",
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
    expect(seenSignal?.aborted).toBe(true);
  });
});
