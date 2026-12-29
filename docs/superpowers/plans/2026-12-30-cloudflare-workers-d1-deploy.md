# Beacon Cloudflare Workers + D1 + Split Poller Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deploy Beacon to `https://beacon.jmrecondo.com` at \$0/month using Cloudflare Workers Free, Cloudflare D1 Free, pre-sliced R2 geo files, and a Workers-Cron-triggered GitHub Actions 5-minute poller with automated CI/CD and nightly R2 backups.

**Architecture:** Replace Nitro with `@cloudflare/vite-plugin` v2 and a custom Worker entry (`src/server.ts`) exporting `fetch` (read-only TanStack Start SSR, server functions, and `/api/v1/*` backed by D1 + per-utility R2 geo slices) and `scheduled` (a `*/5 * * * *` Cron Trigger that fires GitHub's `workflow_dispatch` API). A Node 24 GitHub Actions workflow (`pnpm poll:once`) polls BENECO and the 132 `brownoutba.com` utilities, runs `AreaMatcher` and LLM resolvers, and writes only changed advisories plus pre-computed `advisory_placements` to D1 via the D1 HTTP API, keeping Worker reads under 10 ms CPU and daily writes well under 100k rows.

**Tech Stack:** TanStack Start (`@tanstack/react-start` 1.169.5), Vite 8 + Rolldown, `@cloudflare/vite-plugin` v2, Wrangler, Cloudflare D1 (SQLite), Cloudflare R2, GitHub Actions, Vitest, Biome, LikeC4.

**Spec:** `docs/superpowers/specs/2026-12-30-cloudflare-workers-d1-deploy-design.md`

## Global Constraints

- **Cost ceiling:** \$0/month — Cloudflare Workers Free (100k req/day, 128 MB RAM, **10 ms CPU/invocation**, 3 Cron Triggers, 50 subrequests), D1 Free (500 MB DB, 5M reads/day, **100k writes/day**, **max 100 bound params per SQL statement**), R2 Free (`assets.jmrecondo.com`), public GitHub Actions.
- **Custom domain:** `beacon.jmrecondo.com` via `routes: [{ pattern: "beacon.jmrecondo.com", custom_domain: true }]`.
- **Observability:** `observability.enabled: true` and `observability.traces.enabled: true` in `wrangler.jsonc`, with structured JSON logging.
- **Bundle isolation:** Production Workers bundle must NOT import `node:sqlite`, `node:fs`, `src/resolver/golden-files.ts`, or `src/outages/backup.ts`; `/dev/resolver` must return 404 in production while remaining usable in local `pnpm dev`.
- **5-minute polling:** Triggered by Workers Cron (`*/5 * * * *`) → GitHub `workflow_dispatch` (never GitHub `schedule:` alone).
- **CI/CD:** `.github/workflows/deploy.yml` runs `tsc --noEmit`, `biome check`, `vitest run`, `c4:validate`, and `vite build` on both PRs to `main` and pushes to `main`; remote D1 migrations + `wrangler deploy` run only on pushes to `main` (or `workflow_dispatch`).
- **Architecture docs:** Update `docs/architecture/model.c4` and `docs/architecture/views.c4` and pass `pnpm c4:validate`.

## Review Focus

1. **D1 >100 bound-parameter limit on large polls or resolution batches:** Passing >100 keys to `loadResolutions` or >15 advisories to `upsertAdvisories` must chunk cleanly into batches under 100 bound parameters without dropping rows or throwing SQLite bind errors (pinned in Task 2).
2. **Unchanged advisories re-polled 288 times/day:** Repeatedly polling identical advisories must emit 0 SQL writes via `diffAdvisories` so D1 Free's 100k rows/day write budget is never exhausted (pinned in Task 1 & Task 5).
3. **Missing or stale `advisory_placements` row on read:** If a placement row is missing (e.g., fresh local DB or test store) or has a mismatched `areaKey`, services must fall back cleanly to live `AreaMatcher` instead of throwing or returning empty areas (pinned in Task 4).
4. **Missing `GITHUB_DISPATCH_TOKEN` or GitHub API 5xx in `scheduled()`:** The Cron Trigger must log structured JSON error details and never throw unhandled rejections or leak the token in logs (pinned in Task 6).
5. **Cold-start missing utility geo slice in R2 (404 / network error):** `loadUtilityGeoSlice(utilityId)` must fail cleanly (or return empty fallback in test mode) without hanging or caching permanent failures past the retry window (pinned in Task 3).

---

### Task 1: Pre-Computed Placement Store Contract & Diff-Only Write Helper

**Files:**
- Modify: `src/outages/store/types.ts`
- Modify: `src/outages/store/codec.ts`
- Modify: `src/outages/store/memory-store.ts`
- Modify: `src/outages/store/sqlite-store.ts`
- Create: `src/outages/store/diff.ts`
- Test: `src/outages/store/store.test.ts`

**Interfaces:**
- Produces in `src/outages/store/types.ts`:
  - `export interface SavedPlacement { utilityId: string; kind: Advisory["kind"]; id: number; areaKey: string; gazetteerVersion: string; placedBy: PlacedBy; affected: Record<string, BarangayScope>; aiPcodes?: string[]; unresolved: string[]; updatedAt: Date; }`
  - `export interface PlacementStore { savePlacements(placements: readonly SavedPlacement[]): Promise<void>; loadPlacements(keys: readonly { utilityId: string; kind: Advisory["kind"]; id: number }[]): Promise<Map<string, SavedPlacement>>; }`
  - `OutageStore` extended with `PlacementStore` (both `InMemoryOutageStore` and `SqliteOutageStore` implement it).
- Produces in `src/outages/store/diff.ts`:
  - `export function diffAdvisories(incoming: readonly Advisory[], existing: readonly Advisory[]): Advisory[]` — returns only advisories not present in `existing` or whose `encodeAdvisory` payload differs.
  - `export function pairsEqual(a: readonly FeederBarangayPair[], b: readonly FeederBarangayPair[]): boolean`

- [ ] **Step 1: Write failing tests for `PlacementStore` and `diffAdvisories` in `src/outages/store/store.test.ts`**

Add tests inside the shared `OutageStore` contract suite (runs against both `InMemoryOutageStore` and `SqliteOutageStore`) plus a unit test block for `diffAdvisories` / `pairsEqual`:
```ts
it("saves, updates, and loads advisory placements by composite key", async () => {
  const placement: SavedPlacement = {
    utilityId: "beneco",
    kind: "unscheduled",
    id: 101,
    areaKey: "key-1",
    gazetteerVersion: "v1",
    placedBy: "rules",
    affected: { "1401102001": { kind: "whole" } },
    unresolved: [],
    updatedAt: new Date("2026-12-30T00:00:00Z"),
  };
  await store.savePlacements([placement]);
  const loaded = await store.loadPlacements([
    { utilityId: "beneco", kind: "unscheduled", id: 101 },
    { utilityId: "beneco", kind: "unscheduled", id: 999 },
  ]);
  expect(loaded.size).toBe(1);
  expect(loaded.get("beneco:unscheduled:101")?.affected).toEqual(placement.affected);
});

it("diffAdvisories returns only new or changed advisories", () => {
  expect(diffAdvisories([advA, advB], [advA, advB])).toEqual([]);
  const updatedB = { ...advB, state: "restored" as const };
  expect(diffAdvisories([advA, updatedB, advC], [advA, advB])).toEqual([
    updatedB,
    advC,
  ]);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run src/outages/store/store.test.ts`
Expected: FAIL (missing `savePlacements`, `loadPlacements`, `diffAdvisories`).

- [ ] **Step 3: Implement `PlacementStore`, `advisory_placements` in `SqliteOutageStore` / `InMemoryOutageStore`, and `src/outages/store/diff.ts`**

- Add `SavedPlacement` and `PlacementStore` to `src/outages/store/types.ts` and include `PlacementStore` in `OutageStore`.
- Add `encodePlacement` / `decodePlacement` in `src/outages/store/codec.ts` and key helper `placementKey(utilityId, kind, id) => "${utilityId}:${kind}:${id}"`.
- Add `advisory_placements` table (`utility_id, kind, id, area_key, gazetteer_version, data, updated_at`, `PRIMARY KEY (utility_id, kind, id)`) to `SqliteOutageStore` schema and implement `savePlacements` / `loadPlacements` in both `SqliteOutageStore` and `InMemoryOutageStore`.
- Implement `diffAdvisories` and `pairsEqual` in `src/outages/store/diff.ts`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run src/outages/store/store.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/outages/store/
git commit -m "feat(store): add advisory_placements contract and diff-only helpers"
```

---

### Task 2: Cloudflare D1 Store (`D1OutageStore` — Binding & HTTP Drivers)

**Files:**
- Create: `migrations/0001_initial.sql`
- Create: `src/outages/store/d1-store.ts`
- Test: `src/outages/store/d1-store.test.ts`

**Interfaces:**
- Consumes: `OutageStore`, `SavedPlacement`, `encodeAdvisory`, `decodeAdvisory`, `encodeResolution`, `decodeResolution`, `encodePlacement`, `decodePlacement`, `pairsEqual` from Task 1.
- Produces in `src/outages/store/d1-store.ts`:
  - `export interface D1Statement { sql: string; params?: readonly unknown[]; }`
  - `export interface D1Executor { query<T = Record<string, unknown>>(stmt: D1Statement): Promise<T[]>; batch(stmts: readonly D1Statement[]): Promise<void>; }`
  - `export function createBindingD1Executor(db: D1Database): D1Executor`
  - `export function createHttpD1Executor(config: { accountId: string; databaseId: string; apiToken: string; fetch?: typeof fetch }): D1Executor`
  - `export class D1OutageStore implements OutageStore`

- [ ] **Step 1: Write failing tests in `src/outages/store/d1-store.test.ts`**

Test:
1. Full `OutageStore` contract against `D1OutageStore` backed by an in-memory `node:sqlite` fake `D1Executor` (verifying `migrations/0001_initial.sql` executes cleanly and all methods including `savePlacements`/`loadPlacements` match `SqliteOutageStore` semantics).
2. **>100 bound-parameter chunking:** calling `loadResolutions` with 150 keys and `upsertAdvisories` with 30 advisories (210 params) never sends a single SQL statement with >90 bound parameters.
3. **`createHttpD1Executor`:** sends `POST https://api.cloudflare.com/client/v4/accounts/{accountId}/d1/database/{databaseId}/query` with `Authorization: Bearer {apiToken}`, returns `result[0].results`, and throws a descriptive error on non-2xx or `success: false` responses.
4. **`savePairs` skip-when-unchanged:** calling `savePairs` with identical pairs skips `DELETE`/`INSERT` writes.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run src/outages/store/d1-store.test.ts`
Expected: FAIL (files not found).

- [ ] **Step 3: Create `migrations/0001_initial.sql` and implement `src/outages/store/d1-store.ts`**

- `migrations/0001_initial.sql`: exact `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS` statements for `advisories`, `pairs`, `meta`, `gaps`, `area_resolutions`, `cause_categories`, and `advisory_placements`.
- `D1OutageStore`: chunk multi-row `IN (...)` lookups at 50 keys per query and multi-row `batch()` statements at 50 statements per batch (keeping every statement well below D1's 100-parameter limit). `createHttpD1Executor` executes `batch()` sequentially or in chunked requests via Cloudflare D1 REST API.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run src/outages/store/d1-store.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add migrations/0001_initial.sql src/outages/store/d1-store.ts src/outages/store/d1-store.test.ts
git commit -m "feat(store): add Cloudflare D1OutageStore with binding and HTTP drivers"
```

---

### Task 3: Pre-Sliced Per-Utility Geo Bundle (`scripts/slice-geo-bundle.ts` & Lazy `geo-bundle.ts`)

**Files:**
- Create: `scripts/slice-geo-bundle.ts`
- Modify: `src/outages/geo-bundle.ts`
- Modify: `src/outages/utilities-overview.ts`
- Modify: `src/outages/outage.functions.ts`
- Modify: `src/outages/analytics.ts`
- Modify: `src/server/open-data-api.ts`
- Modify: `package.json` (add `"geo:slice": "tsx scripts/slice-geo-bundle.ts"`)
- Test: `scripts/slice-geo-bundle.test.ts`, `src/outages/geo-bundle.test.ts`

**Interfaces:**
- Produces in `src/outages/geo-bundle.ts`:
  - `export interface NationalGeoIndex { psgcVersion: string; cities: Record<string, string>; provinces: Record<string, string>; utilityCenters: Record<string, [number, number] | null>; }`
  - `export interface UtilityGeoSlice extends UtilityGeoData { utilityId: string; psgcVersion: string; barangays: PsgcGazetteer["barangays"]; centroids?: AreaCentroids; }`
  - `export async function loadNationalGeoIndex(baseUrl?: string, fetchImpl?: typeof fetch): Promise<NationalGeoIndex | null>`
  - `export async function loadUtilityGeoSlice(utilityId: string, baseUrl?: string, fetchImpl?: typeof fetch): Promise<UtilityGeoSlice | null>`
- Produces in `scripts/slice-geo-bundle.ts`:
  - `export function buildGeoSlices(input: { gazetteer: PsgcGazetteer; bounds: AreaBoundsMap; centroids?: AreaCentroids | null; utilities?: readonly UtilityConfig[] }): { nationalIndex: NationalGeoIndex; utilities: Record<string, UtilityGeoSlice> }`

- [ ] **Step 1: Write failing tests in `scripts/slice-geo-bundle.test.ts` and `src/outages/geo-bundle.test.ts`**

Test:
1. `buildGeoSlices` emits a `nationalIndex` with `utilityCenters` for every active utility and per-utility slices containing only that utility's `barangays`, `bounds`, `cityNames`, `provinceNames`, and `centroids`.
2. `loadUtilityGeoSlice("beneco", baseUrl, mockFetch)` fetches `${baseUrl}/geo/utilities/beneco.json` once, caches it in memory, and does NOT fetch `beacon-psgc-gazetteer.json`.
3. **Failure resilience (Review Focus #5):** when `mockFetch` returns 404 or rejects, `loadUtilityGeoSlice` returns `null` without throwing and retries after the failure TTL (or after `clearGeoBundleCache()`).
4. `loadNationalGeoIndex` fetches `${baseUrl}/geo/national-index.json` once and caches it.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run scripts/slice-geo-bundle.test.ts src/outages/geo-bundle.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `scripts/slice-geo-bundle.ts` and update `geo-bundle.ts` + read services**

- Implement `buildGeoSlices` + CLI in `scripts/slice-geo-bundle.ts` (reads national JSON from local dir or `GEO_BUNDLE_BASE_URL`, writes `geo/national-index.json` and `geo/utilities/<id>.json` to `--out` directory ready for R2 upload).
- Implement `loadNationalGeoIndex` and `loadUtilityGeoSlice` in `src/outages/geo-bundle.ts` with per-key caching and test-fixture fallback.
- Update `getUtilityGeo` (`src/outages/outage.functions.ts`), `UtilitiesOverviewService.getOverview`, `AnalyticsService.getAnalytics`, and `open-data-api.ts` so they load only `loadNationalGeoIndex` or `loadUtilityGeoSlice(utilityId)` when the full national bundle isn't already loaded in memory — ensuring Workers Free never downloads or parses the 42,004-barangay JSON.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run scripts/slice-geo-bundle.test.ts src/outages/geo-bundle.test.ts src/outages/utilities-overview.test.ts src/outages/analytics.test.ts src/server/open-data-api.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/slice-geo-bundle.ts scripts/slice-geo-bundle.test.ts src/outages/geo-bundle.ts src/outages/geo-bundle.test.ts src/outages/utilities-overview.ts src/outages/outage.functions.ts src/outages/analytics.ts src/server/open-data-api.ts package.json
git commit -m "feat(geo): add pre-sliced per-utility geo bundle and lazy Workers loaders"
```

---

### Task 4: Pre-Computed Placements on Read (`OverlayService`, `UptimeService`, `AnalyticsService`)

**Files:**
- Modify: `src/outages/placement.ts`
- Modify: `src/outages/overlay.ts`
- Modify: `src/outages/uptime.ts`
- Modify: `src/outages/analytics.ts`
- Test: `src/outages/placement.test.ts`, `src/outages/services.test.ts`

**Interfaces:**
- Consumes: `SavedPlacement`, `PlacementStore` from Task 1.
- Produces in `src/outages/placement.ts`:
  - `export async function computePlacements(store: OutageStore, reference: AreaReference, pairs: readonly FeederBarangayPair[], advisories: readonly Advisory[], now?: Date): Promise<SavedPlacement[]>`
  - `placeAdvisories` checks `store.loadPlacements(...)` first; for any advisory with a matching `SavedPlacement` (`areaKey === resolutionKey(advisory.area, advisory.feeder)`), it converts the saved placement directly into `AreaOverlayOutage` without constructing or invoking `AreaMatcher`. Missing or stale placements fall back to the existing live `AreaMatcher` path.

- [ ] **Step 1: Write failing tests in `src/outages/placement.test.ts`**

Test:
1. `computePlacements` produces a `SavedPlacement` whose `affected`, `placedBy`, `aiPcodes`, and `unresolved` match `placeAdvisories` output.
2. When `store.savePlacements` has a matching `SavedPlacement` for an advisory, `OverlayService.getOverlay` returns the exact overlay result without calling `matchAdvisory` (verify with a spy or by passing a store with pre-computed placement and asserting `placedBy` / `affected`).
3. **Stale/missing fallback (Review Focus #3):** when `advisory.area` changes so `areaKey` no longer matches the saved placement, or when no placement row exists, `placeAdvisories` falls back cleanly to live `AreaMatcher`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run src/outages/placement.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `computePlacements` and read-side placement reuse in `placement.ts`, `overlay.ts`, `uptime.ts`, `analytics.ts`**

- Implement `computePlacements` in `src/outages/placement.ts`.
- Update `placeAdvisories` to load saved placements first and only run `matchAdvisory` / `loadResolutions` for advisories lacking a fresh placement.
- Update `UptimeService.getBarangayUptime` to check `store.loadPlacements` for notice reach before falling back to `reachOf` + `AreaMatcher`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run src/outages/placement.test.ts src/outages/services.test.ts src/outages/analytics.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/outages/placement.ts src/outages/placement.test.ts src/outages/overlay.ts src/outages/uptime.ts src/outages/analytics.ts
git commit -m "feat(placement): reuse pre-computed advisory placements on read"
```

---

### Task 5: Split Poller CLI (`scripts/poll-once.ts`) & Local D1 Seeding (`scripts/seed-mock.ts`)

**Files:**
- Create: `scripts/poll-once.ts`
- Modify: `src/outages/poller.ts` (use `diffAdvisories` before `store.upsertAdvisories` so unchanged advisories produce 0 writes)
- Modify: `scripts/seed-mock.ts` (compute & save `advisory_placements`; add `--sql-out <path>` flag to emit SQL statements for `wrangler d1 execute --local`)
- Modify: `package.json` (add `"poll:once": "tsx scripts/poll-once.ts"`)
- Test: `scripts/poll-once.test.ts`, `src/outages/poller.test.ts`

**Interfaces:**
- Consumes: `D1OutageStore`, `createHttpD1Executor` (Task 2), `computePlacements` (Task 4), `diffAdvisories` (Task 1).
- Produces in `scripts/poll-once.ts`:
  - `export async function runPollOnce(options: { store: OutageStore; utilities?: readonly UtilityConfig[]; frozen?: boolean; now?: Date }): Promise<PollOnceSummary>`
  - CLI entrypoint reading `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_D1_DATABASE_ID`, `CLOUDFLARE_API_TOKEN` (D1 HTTP mode) or `SQLITE_FILE` (local mode), respecting `BENECO_FEED_FROZEN`, and printing structured JSON summary.

- [ ] **Step 1: Write failing tests in `scripts/poll-once.test.ts` and `src/outages/poller.test.ts`**

Test:
1. **Diff-only write guard (Review Focus #2):** running `OutagePoller.runOnce()` twice with identical upstream advisories calls `store.upsertAdvisories` with 0 items (or skips it) on the second run.
2. `runPollOnce` with `frozen: true` performs zero fetches and returns `{ frozen: true, utilitiesPolled: 0 }`.
3. `runPollOnce` polls utilities, awaits `AreaFallback` and `CauseClassifier`, computes and saves `advisory_placements` for newly upserted advisories, and continues when one utility's fetch throws (recording a gap).

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run scripts/poll-once.test.ts src/outages/poller.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement diff-only upsert in `src/outages/poller.ts`, create `scripts/poll-once.ts`, and update `scripts/seed-mock.ts`**

- In `OutagePoller.runOnce`, fetch existing advisories for the polled range and pass `diffAdvisories(incoming, existing)` to `store.upsertAdvisories` (skipping the call when empty).
- Implement `runPollOnce` and CLI in `scripts/poll-once.ts`.
- Update `scripts/seed-mock.ts` to populate `advisory_placements` via `computePlacements` and support `--sql-out <file>` so `wrangler d1 execute beacon-db --local --file=<file>` seeds local Miniflare D1 cleanly.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run scripts/poll-once.test.ts src/outages/poller.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/outages/poller.ts src/outages/poller.test.ts scripts/poll-once.ts scripts/poll-once.test.ts scripts/seed-mock.ts package.json
git commit -m "feat(poller): add split poll:once CLI, diff-only writes, and local D1 seeding"
```

---

### Task 6: Cloudflare Workers Runtime, `wrangler.jsonc`, Cron Trigger, & Dev-Only `/dev/resolver` Bridge

**Files:**
- Modify: `package.json` (add `@cloudflare/vite-plugin` v2, `wrangler`; update `deploy` and `cf-typegen` scripts; remove unused `nitro` dep)
- Modify: `vite.config.ts` (swap `nitro` for `cloudflare({ viteEnvironment: { name: "ssr" } })` before `tanstackStart()`; add `apply: "serve"` Node middleware plugin for `/dev/resolver`)
- Create: `wrangler.jsonc`
- Create: `src/server.ts`
- Create: `src/server/dev-resolver-middleware.ts` (Node-only Vite dev middleware for `/dev/resolver` golden-file I/O and inspector)
- Modify: `src/outages/composition.ts` (select `D1OutageStore` from `cloudflare:workers` `env.DB` when available; remove static `node:sqlite` / `backup.ts` imports from the Workers path)
- Modify: `src/outages/resolver-dev.functions.ts` (in dev, delegate to the Vite dev middleware or guard so `node:fs` / `golden-files.ts` are never bundled into Workers production output)
- Delete: `src/server/poller-plugin.ts` (no longer used once Nitro is removed)
- Test: `src/server.test.ts`

**Interfaces:**
- Consumes: `D1OutageStore`, `createBindingD1Executor` (Task 2).
- Produces in `src/server.ts`:
  - `export async function dispatchPollWorkflow(env: { GITHUB_DISPATCH_TOKEN?: string; GITHUB_REPO?: string; GITHUB_WORKFLOW_ID?: string; GITHUB_REF?: string }, fetchImpl?: typeof fetch): Promise<{ ok: boolean; status?: number; reason?: string }>`
  - Default export `{ fetch, scheduled }` for Cloudflare Workers.

- [ ] **Step 1: Write failing tests in `src/server.test.ts`**

Test:
1. `dispatchPollWorkflow` sends `POST https://api.github.com/repos/jmrec/beacon/actions/workflows/poll.yml/dispatches` with `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`, `User-Agent: beacon-worker`, and JSON body `{"ref":"main"}`, returning `{ ok: true, status: 204 }`.
2. **Missing token & API error guard (Review Focus #4):** when `GITHUB_DISPATCH_TOKEN` is missing, returns `{ ok: false, reason: "missing_token" }` without calling `fetch` or throwing; when GitHub returns 500, returns `{ ok: false, status: 500 }` without throwing or leaking the token in logged output.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run src/server.test.ts`
Expected: FAIL.

- [ ] **Step 3: Install `@cloudflare/vite-plugin` & `wrangler`, configure `vite.config.ts` & `wrangler.jsonc`, implement `src/server.ts`, isolate Node-only modules, and wire `/dev/resolver` dev middleware**

- Run `pnpm add -D @cloudflare/vite-plugin wrangler && pnpm remove nitro`.
- Create `wrangler.jsonc` with:
  - `name: "beacon"`, `main: "src/server.ts"`
  - `compatibility_date: "2026-12-30"`, `compatibility_flags: ["nodejs_compat"]`
  - `routes: [{ pattern: "beacon.jmrecondo.com", custom_domain: true }]`
  - `d1_databases: [{ binding: "DB", database_name: "beacon-db", database_id: "PLACEHOLDER_D1_DATABASE_ID", migrations_dir: "migrations" }]`
  - `triggers: { crons: ["*/5 * * * *"] }`
  - `observability: { enabled: true, traces: { enabled: true } }`
  - `vars: { GEO_BUNDLE_BASE_URL: "https://assets.jmrecondo.com/ph-administrative-boundaries/q2-2024", GITHUB_REPO: "jmrec/beacon", GITHUB_WORKFLOW_ID: "poll.yml", GITHUB_REF: "main" }`
- Update `vite.config.ts` with `cloudflare({ viteEnvironment: { name: "ssr" } })` before `tanstackStart()` and the `apply: "serve"` dev middleware for `/dev/resolver`.
- Update `src/outages/composition.ts` so the Workers runtime resolves `env.DB` via `cloudflare:workers` and constructs `D1OutageStore` without ever importing `node:sqlite`, `node:fs`, or `backup.ts`.
- Run `pnpm exec wrangler types` to generate `worker-configuration.d.ts`.

- [ ] **Step 4: Run tests, typecheck, lint, and production Workers build**

Run: `pnpm vitest run src/server.test.ts && pnpm exec tsc --noEmit && pnpm biome check && pnpm build`
Expected: All PASS, and `pnpm build` produces the Cloudflare Workers bundle with zero `node:sqlite` / `node:fs` bundle errors.

- [ ] **Step 5: Commit**

```bash
git add package.json pnpm-lock.yaml vite.config.ts wrangler.jsonc worker-configuration.d.ts src/server.ts src/server.test.ts src/server/dev-resolver-middleware.ts src/outages/composition.ts src/outages/resolver-dev.functions.ts
git rm src/server/poller-plugin.ts
git commit -m "feat(cloudflare): migrate runtime to Cloudflare Workers, D1, and Cron Trigger"
```

---

### Task 7: GitHub Actions Workflows (CI/CD, 5-Min Poller, Nightly R2 Backup), Architecture Docs, & Deployment Guide

**Files:**
- Create: `.github/workflows/deploy.yml`
- Create: `.github/workflows/poll.yml`
- Create: `.github/workflows/backup.yml`
- Modify: `docs/architecture/model.c4`
- Modify: `docs/architecture/views.c4`
- Modify: `README.md`

**Interfaces:**
- Consumes: `pnpm poll:once` (Task 5), `wrangler.jsonc` & `migrations/0001_initial.sql` (Tasks 2 & 6).
- Produces: Complete automated CI/CD, 5-minute polling, nightly R2 backup workflows, validated LikeC4 architecture model, and provisioning/migration instructions in `README.md`.

- [ ] **Step 1: Create `.github/workflows/deploy.yml`, `.github/workflows/poll.yml`, and `.github/workflows/backup.yml`**

- `deploy.yml`:
  - Triggers: `pull_request` (branches: `[main]`), `push` (branches: `[main]`), `workflow_dispatch`.
  - `check` job: `pnpm install --frozen-lockfile`, `pnpm exec tsc --noEmit`, `pnpm biome check`, `pnpm test`, `pnpm c4:validate`, `pnpm build`.
  - `deploy` job (`needs: check`, `if: github.event_name == 'push' || github.event_name == 'workflow_dispatch'`): `pnpm exec wrangler d1 migrations apply beacon-db --remote`, `pnpm exec wrangler deploy` using `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
- `poll.yml`:
  - Triggers: `workflow_dispatch`.
  - `concurrency: { group: "beacon-poll", cancel-in-progress: false }`.
  - Runs `pnpm poll:once` with `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_D1_DATABASE_ID`, `CLOUDFLARE_API_TOKEN`, `LLM_API_KEY`, `LLM_PROVIDER`, `LLM_MODEL`.
- `backup.yml`:
  - Triggers: `schedule: [{ cron: "0 19 * * *" }]` (03:00 PHT) + `workflow_dispatch`.
  - Exports D1 via `pnpm exec wrangler d1 export beacon-db --remote --output=beacon.sql`, compresses to `beacon-$(date -u +%F).sql.gz`, and uploads via SigV4 PUT to R2 using `BACKUP_S3_*` secrets.

- [ ] **Step 2: Update `docs/architecture/model.c4`, `docs/architecture/views.c4`, and `README.md`**

- Update `model.c4` and `views.c4` to show Cloudflare Workers (`beacon.jmrecondo.com`), Cloudflare D1 (`beacon-db`), pre-sliced R2 geo JSON, Workers Cron Trigger → GitHub Actions `poll.yml`, GitHub Actions `deploy.yml`, and nightly R2 `backup.yml`.
- Update `README.md` with step-by-step Cloudflare provisioning (creating D1, updating `database_id` in `wrangler.jsonc`, running `pnpm geo:slice` + uploading to R2, setting Workers & GitHub secrets, optional one-time SQLite → D1 import, and local dev commands).

- [ ] **Step 3: Run full verification suite**

Run: `pnpm c4:validate && pnpm test && pnpm biome check && pnpm exec tsc --noEmit && pnpm build`
Expected: All PASS with zero errors.

- [ ] **Step 4: Commit**

```bash
git add .github/workflows/ docs/architecture/ README.md
git commit -m "chore(deploy): add CI/CD, poller, and backup workflows and update architecture docs"
```
