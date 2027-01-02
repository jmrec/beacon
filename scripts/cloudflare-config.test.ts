import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import deployed from "../cloudflare.config.ts";

// The site deploys from cloudflare.config.ts; wrangler.jsonc serves the CLI.
// A binding missing from the first is silently absent in production.
const wrangler = JSON.parse(
  readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"),
);
const { env, compatibilityFlags, triggers } = deployed.worker;

describe("Cloudflare configuration files", () => {
  it("declare the same bindings", () => {
    const names = [
      ...wrangler.d1_databases.map((d: { binding: string }) => d.binding),
      ...wrangler.ratelimits.map((r: { name: string }) => r.name),
      ...Object.keys(wrangler.vars),
    ];
    expect(Object.keys(env).sort()).toEqual(names.sort());
  });

  it("agree on values", () => {
    const limiters: {
      name: "API_LIMITER" | "MCP_LIMITER";
      namespace_id: string;
      simple: { limit: number; period: number };
    }[] = wrangler.ratelimits;
    expect(limiters.map((l) => l.name)).toEqual(["API_LIMITER", "MCP_LIMITER"]);
    for (const limiter of limiters) {
      expect(env[limiter.name].namespace).toBe(limiter.namespace_id);
      expect(env[limiter.name].simple).toEqual(limiter.simple);
    }
    expect(env.DB.id).toBe(wrangler.d1_databases[0].database_id);
    expect(compatibilityFlags).toEqual(wrangler.compatibility_flags);
    expect(triggers.map((t) => t.schedule)).toEqual(wrangler.triggers.crons);
  });
});
