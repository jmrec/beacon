# Beacon architecture

LikeC4 model of the system **as it exists today**: Beacon is a public outage map
and advisory list for 133 active electric utilities nationwide. All 133 entries
in `src/data/utilities.json` use `sourceType: brownoutba`; BENECO uses provider
slug `beneco` and disabled feeder capability. No active utility has feeder
mapping, so advisories are placed by the code matcher only or left unresolved.
BENECO's historical feeder data remains in storage. Cause classification runs
across stored unscheduled notices for all utilities.

`model.c4` is current-state, `views.c4` holds the views, `deployment.c4` the
production deployment, and `specification.c4` the tags;
[design-notes.md](./design-notes.md) records the reasoning. The Worker's Cron
Trigger dispatches `poll.yml` every five minutes; `deploy.yml` checks pull
requests and, on pushes to `main` or manual dispatch, deploys after applying D1
migrations; `backup.yml` exports D1 to R2 every night. Geo JSON and PMTiles
are static on `assets.jmrecondo.com`, not a Worker R2 binding.

## Run

```bash
pnpm c4:dev       # preview at http://localhost:5173
pnpm c4:build     # static build
pnpm c4:validate  # syntax + semantic check
pnpm c4:check     # run the docs guard against the working tree
```

Graphviz is opt-in via `--use-dot` (for example `likec4 start --use-dot`);
otherwise LikeC4 uses its built-in layout engine. `pnpm c4:validate` runs
`likec4 validate --no-layout`; pass `--layout` to check the layout engine.

## Agent docs guard

The guard is model-agnostic and lives in
[`.agents/hooks/likec4-docs/`](../../.agents/hooks/likec4-docs/). Any harness
can run `hook.mjs` directly; the per-agent files are only adapters:

- **AGENTS.md-aware agents** (DSH, Codex, etc.) load the `Architecture docs
  (LikeC4)` section from [`AGENTS.md`](../../AGENTS.md) with every session.
- **Antigravity** runs the `Stop` hook in
  [`.agents/hooks.json`](../../.agents/hooks.json), invoking `hook.mjs` with
  `--antigravity` to remind once when source changed without a
  `docs/architecture/` update.
- **Claude Code** runs the `PostToolUse` hook in
  [`.claude/settings.json`](../../.claude/settings.json) after `Edit` / `Write`;
  it calls the hook with `--claude` and injects a reminder only when source
  changed without a `docs/architecture/` update.
- **Manual / CI**: `pnpm c4:check` uses the `--all` mode and exits 1 on the
  same condition.

Bypass the manual check with:

```bash
C4_ALLOW_STALE_DOCS=1 pnpm c4:check
```

The hook is a reminder, not a generator: it cannot infer the model change.
When it fires, update `model.c4` or `views.c4` and run `pnpm c4:validate`.
It deliberately does not run `likec4 format`, which rewrites `'''` to `"""` and
creates needless quote churn.

## Views

| View | What it shows |
| --- | --- |
| `index` | System context: user, Beacon, GitHub Actions, and external dependencies |
| `containers` | Web app, Cloudflare Worker + Cron Trigger, GitHub Actions poller, Cloudflare D1 `beacon-db`, geo JSON on the assets host, backups, and external systems |
| `components` | Client components, Worker services, poller components, workflows, and D1; provider parts are excluded |
| `resolver` | Area resolution: code matcher first, LLM area resolver and cause classifier in `poll.yml`, answer checks, D1 placements, and the dev-only resolver inspector, golden records, and golden middleware |
| `map-data` | How the map gets its shading, placements, geo slices from the assets host, and boundaries |
| `open-data` | Read-only `/api/v1` routes and the Worker services they expose |
| `poll-cycle` | Sequence: one poll cycle from the Worker Cron Trigger dispatch, through `poll.yml`, LLM and placements, to D1 writes |
| `read-map` | Sequence: opening the map (saved placements, fallback matcher, geo from the assets host) |
| `browse-area` | Sequence: client-side area drill-down |
| `deployment-production` | Cloudflare Worker + D1, GitHub Actions workflows, external APIs, and geo/PMTiles on the assets host |

## Current flow

1. **Poll** — the Worker (`src/server.ts`) Cron Trigger (`*/5 * * * *`)
   dispatches GitHub Actions `poll.yml` via REST; `poll.yml` (concurrency group
   `beacon-poll`) runs `pnpm poll:once` on Node 24 against the D1 HTTP API. The
   poller is not inside the Worker or Nitro server. Each active utility is
   polled only when the current UTC time matches its own cron `schedule`
   (all 133 brownoutba utilities, including BENECO, use `*/15 * * * *`; the
   schedule window is 5 minutes by default). `--force` bypasses the schedule
   gating; `BENECO_FEED_FROZEN=true` short-circuits the run.
   - **All active utilities, including BENECO**, use the brownoutba.com source
     with provider slug `beneco` for BENECO. They share one run-scoped promise per URL per poll run
      for `https://brownoutba.com/` (the root page, not `/advisories`). The run
      attempt wraps the module-level single-flight + 2-minute TTL HTML cache:
      within the TTL a run can make zero real requests, a stale cached entry
      triggers conditional `If-None-Match` / `If-Modified-Since` revalidation
      with 304 reuse, and at most one real request is made per run per URL,
      including when the run lasts longer than the 2-minute TTL. A failure is
      shared by every brownoutba utility in that run (each still records its
      own gap) and is not cached across runs, so the next run tries again.
      Direct client calls retain the module-level single-flight + 2-minute TTL
      cache with 15-second timeout, 5 MB cap, and conditional revalidation with
      304 reuse, sent with User-Agent `Beacon/1.0 (+https://beacon.jmrecondo.com)`.
      Each real request logs one `[brownoutba] request` line with duration,
      status, bytes, and ETag/Last-Modified presence (failures included);
      `bytes` is the decoded UTF-8 body length after `response.text()` for
      successful HTML, 0 for 304 and network errors, and for responses rejected
      before reading the body the valid `Content-Length` header when present,
      otherwise 0. After polling, each run that polled at least one brownoutba
      utility after schedule filtering logs one `[brownoutba] parse total_ms=...`
      line (failed-fetch runs log 0; runs with no brownoutba utility polled log
      none). The parser runs per utility and
     reads Next.js flight `outages` arrays (scheduled/cancelled/restored/ongoing)
     and scheduled `utilityAdvisories` for the slugified provider name (plus
     `meralcoAdvisories` only when the provider slug is `meralco`), up to 200
     rows with deterministic hash ids, with an HTML
     `<section id="provider-<slug>">` card fallback. These advisories have no
     feeder mapping (`feeder: null`, `capabilities.feeders=false`), periods
     `["this_week"]`.
2. **Normalize and attribute** — each advisory gets start and end instants
   (Philippine time) and its `feeder` normalized to a mapping id. Only changed
   advisories, coverage, gaps, and the daily feeder–barangay pairs are written to
   D1; the poller also deletes content-equivalent legacy-id duplicates (and their
   placements). Pre-computed `advisory_placements` are saved for fast reads.
   - The code area matcher runs first. LLM area fallback is created per outcome
     only when `capabilities.feeders` is enabled and notices were fetched (no
     active utility currently enables feeders): unique unread/unsaved area keys
     newest-first, at most 20 per run (`LLM_MAX_PER_POLL`, 0 disables),
     concurrency 3, failed keys retried after 1 hour. It focuses on unread-only
     names when code left unexplained names, otherwise the whole text.
   - The cause classifier runs once when any outcome fetched:
     `LLM_MAX_CAUSES_PER_POLL` default 40 (0 disables), batches of 20
     newest-first pending unscheduled cause wordings, 1-hour retry backoff.
   - Both LLM tasks are awaited (`Promise.all`) before placements are computed;
     LLM is optional (`LLM_API_KEY` absent disables both; default provider
     OpenRouter).
   - The poller reuses a saved placement when `areaKey`, `gazetteerVersion`,
     and `rulesVersion` (`MATCHING_RULES_VERSION`) match and the saved placement
     is not older than a newer AI `resolvedAt` answer; the read path
     (`isFreshPlacement`) checks only `areaKey` and `rulesVersion`. If no feeder
     is mapped and
     rules matched municipalities, the partial rules resolution is kept;
     feeder-backed utilities otherwise fall back to every barangay on the mapped
     feeder (approximate); non-feeder utilities stay partial-rules or unresolved.
3. **Display** — the Worker at `beacon.jmrecondo.com` serves the app and the
   read-only Open Data API `/api/v1/utilities`, `/api/v1/outages`, and
   `/api/v1/uptime` (defaults: utility `beneco`, period `today`, uptime window
   `30d` with 7d/30d/90d only; errors 400 `INVALID_UTILITY`, `INVALID_PERIOD`,
   `INVALID_WINDOW`, `INVALID_PCODE`, 404 `NOT_FOUND`, 500 `INTERNAL_ERROR`; CORS;
   success cache `public, max-age=60, s-maxage=300, stale-while-revalidate=600`,
   utilities `max-age=3600, s-maxage=86400`; whole/excluded municipality scopes
   expand barangay pcodes). `getOutageOverlay` returns map shading from saved
   placements and falls back to live code matching when missing or stale; the
   area sheet and AG Grid list read `getOutageFeed`; a scheduled advisory and the
   unscheduled report of the same event show once. `getBarangayUptime` uses a
   fresh saved placement first, then the code matcher; `listUptimeBarangays`
   returns served barangays once (non-feeder utilities get gazetteer barangays
   with `feeders: []`); with no utility it covers every active utility.
   Internal server functions treat omitted or empty `utilityId` as all active
   utilities (the internal `*` sentinel), while the public `/api/v1` Open Data
   API retains its `beneco` default. In the web app, an explicit `u` wins,
   otherwise the `localStorage` choice is restored, otherwise pages open in All
   utilities scope (the map goes national and the list adds a utility column).
   `getUtilityGeo` returns `{bounds, cityNames,
   provinceNames, barangaysByCity}` (empty collections when unavailable, never
   centroids). Geo bundles (`geo/national-index.json`,
   `geo/utilities/<id>.json`) and PMTiles are static on `assets.jmrecondo.com`
   (`GEO_BUNDLE_BASE_URL`, default
   `https://assets.jmrecondo.com/ph-administrative-boundaries/q2-2024`); the
   basemap is OpenFreeMap and boundary tiles are external. `deploy.yml` applies
   migrations with `wrangler` and deploys with `cf deploy`; `backup.yml` exports
   D1 to `beacon-YYYY-MM-DD.sql.gz` on R2. D1 (`beacon-db`, migration
   `migrations/0001_initial.sql`) holds `advisories`, `advisory_placements`,
   `pairs`, `gaps`, `area_resolutions`, `cause_categories`, and `meta`;
   `advisory_placements` stores `utility_id`, `kind`, `id`, `area_key`,
   `gazetteer_version`, `data` JSON, and `updated_at` (`placedBy`, affected
   scopes, AI pcodes, and unresolved live in `data`), with at most 90 bound
   params per query. Dev-only pieces (`resolverDevPage`, `resolverInspector`,
   `goldenEval`, `seedMock`, `pendingAliases`, and the Vite golden middleware
   `/__beacon/dev/resolver/golden`): the `/dev/resolver` route and resolver dev
   server functions return 404 outside dev builds; the Vite golden middleware is
   registered only in serve mode (`apply: "serve"`).

Local CLI and eval scripts still accept `SQLITE_FILE` for a standalone SQLite
copy; the deployed Worker always uses the `DB` D1 binding.

## External dependencies

| System | Role | Notes |
| --- | --- | --- |
| BENECO public outage API | Dormant legacy adapter only | No active poller uses it; BENECO is polled through brownoutba.com |
| brownoutba.com | Advisories for all 133 active utilities, including BENECO | One run-scoped promise per URL per poll run wraps the module-level 2-minute TTL cache for `https://brownoutba.com/` (root): within the TTL a run can make zero real requests, a stale entry triggers conditional ETag/Last-Modified revalidation with 304 reuse, and at most one real request is made per run per URL (even when the run outlasts the TTL). Failure shared in the run (each utility records a gap) and retried next run; direct client calls retain the module-level cache. One request log line per real fetch and one parse total per run that polls at least one brownoutba utility after schedule filtering; `bytes` is decoded UTF-8 body length on successful reads, 0 for 304/network errors, else valid `Content-Length` or 0 when rejected before reading; no feeder mapping |
| BetterGov (PSGC) | Admin codes and gazetteer provenance | PSA Q2_2024 PSGC via `statistics.bettergov.ph`; used by utility provenance and geo slices |
| BENECO barangay mapping | Dormant legacy feeder mapping | Historical data retained; BENECO `capabilities.feeders` is false |
| LLM provider | Area fallback (feeder-enabled utilities only; none active) and cause classification | OpenRouter (default), Gemini, DeepSeek, Together; optional, off without `LLM_API_KEY` |
| GitHub Actions | Poller, CI/CD deploy, nightly backup | `poll.yml`, `deploy.yml`, `backup.yml` |
| Assets host (`assets.jmrecondo.com`) | Static geo JSON bundles and PMTiles | `geo/national-index.json`, `geo/utilities/<id>.json` built by `pnpm geo:slice`; default `GEO_BUNDLE_BASE_URL` `ph-administrative-boundaries/q2-2024`; PMTiles hosted here too |
| Backup bucket (R2) | Nightly D1 SQL export | `beacon-YYYY-MM-DD.sql.gz`; write-only key |
| Boundary tiles (PMTiles) | Admin boundaries by pcode | Static file on `assets.jmrecondo.com`; needs CORS and range requests |
| OpenFreeMap | Basemap style and labels | Positron / Dark |

## Model conventions

- `#overview` tags the system/container-level summary edges. Detailed views
  exclude them so the component diagrams only show the real data path.
- `#dormant` marks code that still exists but is not called: the legacy BENECO
  adapter, the ADMS advisory/mapping clients, and the two BENECO API systems.
- `#external` marks outside systems, `#llm` the LLM provider and client, `#dev`
  dev-only pieces (resolver dev page, inspector, golden records/eval, seed mock,
  pending aliases, golden middleware), and `#resolver` the resolution path.
- The provider seam is the `AdvisorySource` interface together with `sourceType`
  in `src/data/utilities.json`. All active utilities, including BENECO, select
  `BrownoutbaClient`; new utilities add a source adapter/entry without changing
  the map or list. Before the first Brownoutba poll, run `pnpm cutover:beneco`
  (dry-run by default; pass `--apply`) once to close live ADMS records and record
  the source-transition gap.
