# Beacon Deployment Design: Cloudflare Workers + D1 + Split Poller

**Date:** 2026-12-30  
**Target URL:** `https://beacon.jmrecondo.com`  
**Status:** Approved

## Intent & Why

Deploy Beacon publicly to `beacon.jmrecondo.com` on Cloudflare at **\$0/month**, while keeping **strict 5-minute polling** across BENECO and the 132 `brownoutba.com` utilities, full historical uptime/analytics data, and the public `/api/v1` Open Data API.

Beacon has no user accounts and no user write paths: all writes come from the background poller and LLM resolvers, and all web requests are public reads. Splitting the compute-heavy polling/resolution pipeline from the read-only edge web app lets Beacon stay within Cloudflare's Free tier limits (10 ms CPU per Worker invocation, 100k D1 rows written/day) without sacrificing 5-minute freshness.

## Goals, Non-Goals, and Anti-Goals

### Goals
- **\$0/month hosting** using Cloudflare Workers Free, Cloudflare D1 Free, existing Cloudflare R2 (`assets.jmrecondo.com`), and public GitHub Actions.
- **Live on `https://beacon.jmrecondo.com`** via a Cloudflare Workers Custom Domain.
- **Strict 5-minute polling** triggered reliably every 5 minutes (not dependent on GitHub Actions' unreliable `schedule:` cron).
- **Full feature parity** for all public pages (`/`, `/summary`, `/map`, `/outages`, `/uptime`, `/analytics`, `/feeders`, `/utilities`) and `/api/v1/*` routes within Workers Free's 10 ms CPU budget.
- **Observability enabled** (`observability.enabled: true` and `observability.traces.enabled: true` in `wrangler.jsonc`) with structured JSON logging.
- **Clean local dev & test workflow** (`pnpm dev`, `pnpm test`, `pnpm biome check`, `pnpm exec tsc --noEmit`) without requiring live Cloudflare credentials.
- **Architecture docs kept current** (`docs/architecture/model.c4`, `docs/architecture/views.c4`, validated with `pnpm c4:validate`).

### Non-Goals
- User authentication, write APIs, or paid Cloudflare products (Workers Paid, Hyperdrive, Queues, Containers).
- Changing the map UI, PMTiles boundaries (`PH_Adm_Boundaries.pmtiles`), or visual design.
- Exposing `/dev/resolver` in production (remains dev-only / 404 in production and must not pull `node:fs` or `node:sqlite` into the Workers production bundle).

### Anti-Goals
- **Tripping Workers Free's 10 ms CPU limit** on cold start or requests by parsing the 42,004-barangay national JSON bundle or running `minisearch` / `AreaMatcher` on every request.
- **Tripping D1 Free's 100k rows written/day limit** by blindly re-upserting unchanged advisories on every 5-minute poll (500 advisories × 288 polls/day = 144k writes/day).
- **Relying on GitHub Actions `schedule:`** for 5-minute polling (commonly delayed 15–30+ minutes and auto-disabled after 60 days of repo inactivity).

## Constraints

- **Cloudflare Workers Free:** 100,000 requests/day, 128 MB RAM, **10 ms CPU time per invocation** (network I/O wait does not count toward CPU), 3 Cron Triggers per Worker, 50 subrequests per invocation.
- **Cloudflare D1 Free:** 500 MB per database, 5M rows read/day, 100k rows written/day, 7-day Time Travel backups, max 100 bound parameters per SQL statement.
- **Public GitHub repository:** Unlimited free GitHub Actions minutes on standard Linux runners.
- **Toolchain:** Vite 8 + Rolldown + TanStack Start (`@tanstack/react-start` 1.169.5) + React 19; `@cloudflare/vite-plugin` v2 supports Vite 8 natively.
- **Domain:** `jmrecondo.com` is already on Cloudflare DNS (R2 assets already live at `assets.jmrecondo.com`).

## Approaches Considered

1. **Docker container on a VPS / Fly.io + Cloudflare DNS/Tunnel**  
   *Tradeoffs:* Zero code rewrite (keeps `node:sqlite`, Nitro, and `croner`), but requires managing a VM/container or paying ~\$4–\$5/mo.
2. **All-in-one Cloudflare Workers Paid + D1 + Cron Triggers**  
   *Tradeoffs:* Simplest Cloudflare-only setup with 30s CPU / 15m cron limits, but costs \$5/mo.
3. **Split data/poller from the web app (\$0/mo)** — three variants:
   - **3A: Workers Free + Supabase Free + Workers Cron → GitHub Actions**  
     *Tradeoffs:* Postgres + Table Editor UI, but adds a 5 GB/mo egress cap and 7-day inactivity pause.
   - **3B: Workers Free + Cloudflare D1 Free + Workers Cron → GitHub Actions (Chosen)**  
     *Tradeoffs:* 100% Cloudflare for serving and storage, no egress cap or inactivity pause, existing SQLite schema ports almost 1:1, and the Node 24 poller runs as-is on public GitHub Actions. Trades away Supabase's Table Editor UI in favor of Wrangler / Cloudflare D1 Studio.
   - **3C: Workers Free + Supabase Free + Supabase `pg_cron` & Edge Functions**  
     *Tradeoffs:* Tightest 5-min trigger with no GitHub runner boot time, but requires porting the Node poller (`cheerio`, `@tanstack/ai`, `AreaMatcher`) to Deno.

**Decision:** **3B** — stays strictly \$0/mo, keeps storage and serving inside one Cloudflare account with no egress cap, preserves the existing SQLite data model, and runs the existing Node 24 poller without a Deno rewrite.

## Architecture & Design

```
┌──────────────────────────────────────────────────────────────────────┐
│ Cloudflare Edge (beacon.jmrecondo.com)                               │
│                                                                      │
│  TanStack Start Worker (@cloudflare/vite-plugin, src/server.ts)      │
│  ├─ fetch()      → SSR, server functions, /api/v1/* (read-only)      │
│  │                 reads D1 (env.DB) + pre-sliced R2 geo JSON        │
│  │                 edge-cached (Cache-Control 60–300s)               │
│  └─ scheduled()  → Cron Trigger (*/5 * * * *), <1 ms CPU             │
│                    POST GitHub workflow_dispatch (poll.yml)          │
└───────────────────────────┬──────────────────────────┬───────────────┘
                            │ D1 binding (reads)       │ workflow_dispatch
                            ▼                          ▼
                ┌───────────────────────┐   ┌──────────────────────────┐
                │ Cloudflare D1 Free    │◄──│ GitHub Actions (Node 24) │
                │ beacon-db (SQLite)    │   │ pnpm poll:once           │
                │ - advisories          │   │ - BENECO + 132 brownoutba│
                │ - advisory_placements │   │ - AreaMatcher + LLM      │
                │ - pairs, gaps, meta   │   │ - CauseClassifier        │
                │ - area_resolutions    │   │ - diff-only D1 HTTP API  │
                │ - cause_categories    │   └──────────────────────────┘
                └───────────────────────┘
                            ▲
                ┌───────────┴───────────┐
                │ Cloudflare R2         │
                │ assets.jmrecondo.com  │
                │ - PMTiles (existing)  │
                │ - geo/national-index  │  ← pre-sliced by sync script
                │ - geo/utilities/*.json│    (keeps Worker <10 ms CPU)
                └───────────────────────┘
```

### 1. Workers Runtime, Build, and Routing

- **Vite (`vite.config.ts`):** Replace `nitro/vite` (and the Nitro-only `markModuleImportsAsScripts` plugin if no longer needed) with `@cloudflare/vite-plugin` (`cloudflare({ viteEnvironment: { name: "ssr" } })`) placed before `tanstackStart()`. Remove `src/server/poller-plugin.ts` from the Workers build (in-process polling is replaced by the split poller).
- **Custom Worker Entry (`src/server.ts`):** Export a default object with:
  - `fetch(request, env, ctx)`: delegates to `@tanstack/react-start/server-entry`.
  - `scheduled(controller, env, ctx)`: fires on `*/5 * * * *`, validates `env.GITHUB_DISPATCH_TOKEN` and `env.GITHUB_REPO`, and sends a single `POST` to `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/poll.yml/dispatches` with `{ ref: "main" }`. Emits structured JSON logs (`event`, `cron`, `status`, `durationMs`). Uses <1 ms CPU.
- **Wrangler Config (`wrangler.jsonc`):**
  - `name: "beacon"`, `main: "src/server.ts"`
  - `compatibility_date`: current date on implementation; `compatibility_flags: ["nodejs_compat"]`
  - `routes: [{ pattern: "beacon.jmrecondo.com", custom_domain: true }]`
  - `d1_databases: [{ binding: "DB", database_name: "beacon-db", database_id: "<provisioned>" }]`
  - `triggers: { crons: ["*/5 * * * *"] }`
  - `observability: { enabled: true, traces: { enabled: true } }`
  - `vars`: non-secret config (`GEO_BUNDLE_BASE_URL`, `GITHUB_REPO`, `GITHUB_WORKFLOW_ID: "poll.yml"`, `GITHUB_REF: "main"`).
  - Secrets (via `wrangler secret put`): `GITHUB_DISPATCH_TOKEN` (fine-grained PAT scoped strictly to `Actions: Read and write` on this repo).
- **Node-only isolation & `/dev/resolver` (local dev only):**
  - Production Cloudflare builds must never bundle `node:sqlite` (`SqliteOutageStore`), `node:fs` (`src/resolver/golden-files.ts`), or `src/outages/backup.ts`, and `/dev/resolver` returns 404 in production (`import.meta.env.DEV` guard).
  - During local `pnpm dev` (`apply: "serve"` in `vite.config.ts`), a small Node-side Vite dev middleware exposes `/dev/resolver`'s golden-file I/O (`evals/golden/*.json`) and resolver inspector endpoints to the browser, so `/dev/resolver` continues working locally even while SSR runs in `workerd`. No Node-only modules are imported by the Workers bundle.

### 2. Cloudflare D1 Store & Write-Budget Protection

- **Schema (`migrations/0001_initial.sql`):**
  - Preserves all 6 tables from `src/outages/store/sqlite-store.ts`: `advisories`, `pairs`, `meta`, `gaps`, `area_resolutions`, `cause_categories`, with their existing primary keys and indexes.
  - Adds `advisory_placements`:
    ```sql
    CREATE TABLE IF NOT EXISTS advisory_placements (
      utility_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      id INTEGER NOT NULL,
      area_key TEXT NOT NULL,
      gazetteer_version TEXT NOT NULL,
      data TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (utility_id, kind, id)
    );
    ```
    Stores the pre-computed placement result (resolved municipality/barangay pcodes, scopes, `placedBy`, `aiPcodes`, `unresolved`, and per-barangay reach flags) so Workers Free reads do not need to run `AreaMatcher`.
- **Shared D1 Store (`src/outages/store/d1-store.ts`):**
  - Implements `OutageStore` (plus placement read/write methods) over a minimal `D1Executor` interface (`query`, `batch`).
  - **Workers driver:** wraps the native `D1Database` binding (`env.DB` via `cloudflare:workers`).
  - **Node HTTP driver:** wraps Cloudflare's D1 REST API (`POST /client/v4/accounts/{accountId}/d1/database/{databaseId}/query`) for `scripts/poll-once.ts` running in GitHub Actions.
  - **Parameter-limit chunking:** All multi-row queries/upserts (e.g., `loadResolutions`, `upsertAdvisories`, `savePairs`) chunk bound parameters safely below D1's 100-parameter limit.
- **Diff-only writes (staying under 100k rows written/day):**
  - Before writing advisories on each poll, the poller compares incoming encoded advisories against the currently stored rows for that utility/period and **only upserts rows that are new or changed**.
  - `savePairs` only writes when the pair set actually changed (or on initial load), rather than deleting and re-inserting 431 rows on every refresh.
  - `extendCoverage` only writes when the new start date is earlier than the cached coverage start.
  - Under steady state, 288 polls/day write only genuinely new/updated advisories (~tens to a few hundred rows/day, well below D1 Free's 100,000 rows/day ceiling).

### 3. Staying Under 10 ms CPU on Workers Free

Two changes remove the heavy CPU work from Worker request paths:

1. **Pre-sliced per-utility geo JSON in R2:**
   - Extend `scripts/sync-bettergov.ts` (or add a companion `scripts/slice-geo-bundle.ts`) to generate from the national Q2_2024 bundle and upload to R2 under `GEO_BUNDLE_BASE_URL`:
     - `geo/national-index.json`: `cities`, `provinces`, and pre-computed `[lon, lat]` centers per active utility (~50 KB, used by `UtilitiesOverviewService`).
     - `geo/utilities/<utilityId>.json`: only that utility's `bounds`, `cityNames`, `provinceNames`, `barangays`, and `centroids` (a few KB–tens of KB per utility instead of all 42,004 barangays).
   - Update `src/outages/geo-bundle.ts` so the Worker loads only `national-index.json` or `utilities/<utilityId>.json` on demand, caching in isolate memory (and honoring HTTP cache headers). The full national bundle remains used only by Node scripts (`poll-once.ts`, `sync-bettergov.ts`, `eval-golden.ts`).
2. **Pre-computed placements on poll:**
   - At the end of `scripts/poll-once.ts`, compute and upsert `advisory_placements` for every new/changed advisory (and any advisory whose `area_resolutions` entry or `gazetteer_version` changed).
   - In the Worker, `OverlayService`, `UptimeService`, and `AnalyticsService` consume pre-computed placements from `advisory_placements`, avoiding `minisearch` index construction and fuzzy text matching on read. (If a placement row is absent — e.g., in tests or local `InMemoryOutageStore` — services fall back to the existing live `AreaMatcher` path.)
3. **Edge caching:**
   - Keep existing `Cache-Control` headers on `/api/v1/*` (`60s` / `s-maxage=300` / `stale-while-revalidate=600`, `1h`/`1d` for `/api/v1/utilities`).

### 4. Split Poller on GitHub Actions

- **CLI entry (`scripts/poll-once.ts`, `"poll:once"` script):**
  - Connects to D1 via `D1HttpOutageStore` using `CF_ACCOUNT_ID`, `CF_D1_DATABASE_ID`, `CF_API_TOKEN` (or `SQLITE_FILE` for local dry-runs).
  - Respects `BENECO_FEED_FROZEN=true` as an emergency kill switch.
  - Loads the national geo bundle once, runs `poller.runOnce()` across all active utilities (BENECO + 132 `brownoutba.com` utilities, sharing the single-flight HTML cache), awaits `AreaFallback` (LLM) and `CauseClassifier` (bounded by `LLM_MAX_PER_POLL` / `LLM_MAX_CAUSES_PER_POLL`), upserts changed advisories and `advisory_placements`, and logs a concise JSON summary.
  - Per-utility network errors record gaps in D1 without failing other utilities.
- **Workflow (`.github/workflows/poll.yml`):**
  - Trigger: `workflow_dispatch` (invoked every 5 minutes by the Worker's Cron Trigger; also manually runnable from GitHub UI).
  - `concurrency: { group: "beacon-poll", cancel-in-progress: false }` prevents overlapping poll runs.
  - Runs on `ubuntu-latest` with Node 24 + pnpm cache (~15–25s total runtime).
  - Secrets stored in GitHub Actions: `CF_ACCOUNT_ID`, `CF_D1_DATABASE_ID`, `CF_API_TOKEN`, `LLM_API_KEY` (and optional `LLM_PROVIDER`, `LLM_MODEL`).

### 5. Automated Deploys & Nightly R2 Backups (GitHub Actions)

- **CI & Continuous Deployment (`.github/workflows/deploy.yml`):**
  - Triggers: `pull_request` (targeting `main`), `push` to `main`, and `workflow_dispatch` (manual re-deploy).
  - **`check` job (runs on PRs, pushes to `main`, and manual runs):** install deps, run `pnpm exec tsc --noEmit`, `pnpm biome check`, `pnpm test`, `pnpm c4:validate`, and `pnpm build`.
  - **`deploy` job (runs only on `push` to `main` or `workflow_dispatch`, after `check` passes):** apply pending D1 migrations (`wrangler d1 migrations apply beacon-db --remote`) and deploy the Worker (`wrangler deploy`).
  - Uses `CF_ACCOUNT_ID` and `CF_API_TOKEN` (with Workers Scripts Edit + D1 Edit scopes).
- **Nightly R2 Backup (`.github/workflows/backup.yml`):**
  - Complements D1 Free's built-in 7-day Time Travel (point-in-time restore within 7 days) with long-term retention beyond 7 days, replacing `src/outages/backup.ts`.
  - Trigger: `schedule: "0 19 * * *"` (03:00 PHT daily) + `workflow_dispatch`.
  - Runs `wrangler d1 export beacon-db --remote --output=beacon.sql`, gzips to `beacon-YYYY-MM-DD.sql.gz`, and uploads to the existing R2 backup bucket via SigV4 PUT (using `BACKUP_S3_*` secrets in GitHub Actions; bucket lifecycle rule handles expiration).

### 6. Local Development, Testing, and Migration

- **Local dev (`pnpm dev`) *(architect's call)*:**
  - Runs with `@cloudflare/vite-plugin` and Miniflare's local D1 instance (`wrangler d1 migrations apply beacon-db --local` initializes tables).
  - Update `pnpm seed:mock` to support seeding Miniflare's local D1 (including `advisory_placements`), and support `pnpm poll:once --local` (targeting local D1 / SQLite) so a fresh checkout can be populated with either mock or live data in one command.
- **Tests (`pnpm test`):** Existing Vitest suite continues passing against `InMemoryOutageStore` and `SqliteOutageStore`. Add unit tests for:
  - `D1OutageStore` (both binding and HTTP executors, including >100-param chunking and diff-only upsert).
  - Worker `scheduled()` handler (`workflow_dispatch` request formation, missing-secret guard, error handling).
  - Pre-computed placement read/write round-trip and fallback behavior.
  - Per-utility geo slicing and lazy loader in `geo-bundle.ts`.
- **Optional one-time data import:** Document how to export an existing local `beacon.db` (if desired) into D1 via `wrangler d1 execute` (or a small migration script).
- **Architecture docs:** Update `docs/architecture/model.c4` and `docs/architecture/views.c4` to show the Cloudflare Workers + D1 + R2 pre-sliced geo + Workers Cron → GitHub Actions poller/backup/CD deployment, and verify with `pnpm c4:validate`.

## What's Left to the Builder

- Exact chunk sizes for D1 batched queries/upserts (within the 100-parameter limit).
- Exact JSON shape of `advisory_placements.data` and `geo/utilities/<utilityId>.json` (must cover all fields needed by `OverlayService`, `UptimeService`, `AnalyticsService`, `getUtilityGeo`, and `/api/v1/*`).
- Exact `wrangler` provisioning commands and setup checklist (D1 creation, R2 upload of sliced geo files, Cloudflare secrets, GitHub secrets, custom domain verification) documented in `README.md` or a deployment doc.
- Resolved: optional Docker self-hosting was dropped and the Docker packaging files were removed; Cloudflare Workers is the only deployment target.
