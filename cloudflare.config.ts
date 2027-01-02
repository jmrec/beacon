// @cloudflare/vite-plugin 2.x and `cf deploy` read cloudflare.config.ts, while
// `wrangler` CLI commands (`wrangler types`, D1 migrations, D1 export) read
// wrangler.jsonc. Keep the two configurations in sync.
const text = (value: string) => ({ type: "text" as const, value });

// workerd rejects compatibility dates later than today's UTC date. Keep the
// target date from wrangler.jsonc, but clamp during local dev if the machine's
// clock is still before it. Deployment uses cloudflare.config.ts via `cf deploy`.
const targetCompatibilityDate = "2026-12-30";
const today = new Date().toISOString().slice(0, 10);
const compatibilityDate =
  targetCompatibilityDate > today ? today : targetCompatibilityDate;

export default {
  worker: {
    name: "beacon",
    compatibilityDate,
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "./src/server.ts",
    domains: ["beacon.jmrecondo.com"],
    triggers: [{ type: "scheduled" as const, schedule: "*/5 * * * *" }],
    observability: {
      enabled: true,
      traces: { enabled: true },
    },
    env: {
      DB: {
        type: "d1" as const,
        name: "beacon-db",
        id: "443a9a79-46f4-4901-96ab-7af2133cb700",
      },
      API_LIMITER: {
        type: "rate-limit" as const,
        namespace: "1001",
        simple: { limit: 60, period: 60 as const },
      },
      MCP_LIMITER: {
        type: "rate-limit" as const,
        namespace: "1002",
        simple: { limit: 300, period: 60 as const },
      },
      GEO_BUNDLE_BASE_URL: text(
        "https://assets.jmrecondo.com/ph-administrative-boundaries/q2-2024",
      ),
      GITHUB_REPO: text("jmrec/beacon"),
      GITHUB_WORKFLOW_ID: text("poll.yml"),
      GITHUB_REF: text("main"),
    },
  },
};
