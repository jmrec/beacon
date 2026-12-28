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
        return new Response(fixture, { status: 200 });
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
});
