# Beacon architecture

LikeC4 model of the system **as it exists today**: BENECO and the other active
utilities' public advisories are polled every five minutes, each advisory is
placed on the barangays named in its area text or its feeder's barangays, the
history is kept in Cloudflare D1, and the map and list are served by a
Cloudflare Worker at `beacon.jmrecondo.com`.

`model.c4` is current-state. The code area matcher reads each advisory's area
text; the GitHub Actions poller calls the LLM resolver only for names it cannot
read, checks the answers in code, saves them, and pre-computes
`advisory_placements` so read requests do not repeat the work. The Worker's
Cron Trigger dispatches `poll.yml` every five minutes; `deploy.yml` checks pull
requests and deploys `main` after applying D1 migrations; `backup.yml` exports
D1 to R2 every night. Pre-sliced per-utility geo JSON is loaded from R2 by the
Worker. `target.c4` holds the one planned piece, adapters for other
cooperatives, tagged `#planned`. [design-notes.md](./design-notes.md) records
the reasoning. The multi-cooperative design lives on the
`docs/multi-coop-target-architecture` branch.

## Run

```bash
pnpm c4:dev       # preview at http://localhost:5173
pnpm c4:build     # static build
pnpm c4:validate  # syntax + semantic check
pnpm c4:check     # run the docs guard against the working tree
```

If Graphviz is not installed (e.g. the devcontainer), append `--no-use-dot` to
the LikeC4 commands; the model then uses LikeC4's WASM layouter.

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
| `containers` | Web app, Cloudflare Worker, GitHub Actions poller, D1, R2 geo/backups, and external systems |
| `components` | Client components, Worker services, poller components, workflows, and D1 |
| `resolver` | Area resolution: code matcher first, LLM for the rest in `poll.yml` |
| `map-data` | How the map gets its shading, placements, geo slices, and boundaries |
| `open-data` | Read-only `/api/v1` routes and the Worker services they expose |
| `poll-cycle` | Sequence: one poll cycle from Cron Trigger to D1 writes |
| `read-map` | Sequence: opening the map |
| `browse-area` | Sequence: client-side area drill-down |
| `deployment-production` | Cloudflare Worker + D1, GitHub Actions workflows, and external APIs |
| `multi-coop` | Planned: adapters for other cooperatives |

## Current flow

1. **Poll** — the Worker's Cron Trigger (`*/5 * * * *`) dispatches GitHub
   Actions `poll.yml` with `workflow_dispatch`; the workflow's `beacon-poll`
   concurrency group allows one poll at a time. It runs `pnpm poll:once` on
   Node 24 against the D1 HTTP API, fetching the `this_week` and `last_week`
   advisories from `wballoutages.php` and `wbscheduledoutages.php` (and the
   brownoutba.com page for the active brownoutba utilities).
2. **Normalize** — each advisory gets start and end instants (Philippine time)
   and its `feeder` normalized to a mapping id. Only changed advisories,
   coverage, gaps, and the daily feeder–barangay pairs are written to D1; the
   poller also deletes content-equivalent legacy-id duplicates (and their
   placements) when the feed carries a new id. A poll with no changes performs no
   advisory writes or deletes.
3. **Attribute** — the code matcher reads the advisory's area text into
   barangays; names it cannot read go to the LLM after the poll, and its checked
   answer is saved. Pre-computed `advisory_placements` rows are written only
   when an advisory is new/changed, lacks a placement, or changes its area key
   or gazetteer version. With no reading at all, every barangay on the feeder
   is shown as approximate. Scheduled outages count as downtime only inside
   their window.
4. **Display** — the Worker at `beacon.jmrecondo.com` serves the app and
   `/api/v1`. `getOutageOverlay` returns the shading the map aggregates into
   barangay/city/province fills, reusing saved placements from D1 and falling
   back to live code matching when missing or stale; the area sheet and AG Grid
   list read `getOutageFeed`. A scheduled advisory and the unscheduled report of
   the same event show once. Pre-sliced per-utility geo JSON is lazily loaded
   from R2. `deploy.yml` applies migrations with `wrangler` and deploys with
   `cf deploy`; `backup.yml` exports D1 to `beacon-YYYY-MM-DD.sql.gz` on R2.

Local CLI and eval scripts still accept `SQLITE_FILE` for a standalone SQLite
copy; the deployed Worker always uses the `DB` D1 binding.

## External dependencies

| System | Role | Notes |
| --- | --- | --- |
| BENECO public outage API | Advisories: feeder, times, status, area text | Empty days return `{"error": "No results available"}` instead of `[]` |
| brownoutba.com | Advisories for other active utilities | HTML page parsed by the brownoutba adapter |
| BENECO barangay mapping | Feeder to barangay pairs | 267 barangays, 431 pairs; CORS open |
| LLM provider | Names the code matcher cannot read | OpenRouter (default), Gemini, DeepSeek, Together |
| GitHub Actions | Poller, CI/CD deploy, nightly backup | `poll.yml`, `deploy.yml`, `backup.yml` |
| Cloudflare R2 (geo) | Pre-sliced per-utility geo JSON and national geo bundle | `assets.jmrecondo.com/ph-administrative-boundaries/q2-2024`; built by `pnpm geo:slice` |
| Backup bucket (R2) | Nightly D1 SQL export | `beacon-YYYY-MM-DD.sql.gz`; write-only key |
| Boundary tiles (PMTiles) | Admin boundaries by pcode | Static file on assets.jmrecondo.com; needs CORS and range requests |
| OpenFreeMap | Basemap style and labels | Positron / Dark |

## Model conventions

- `#overview` tags the system/container-level summary edges. Detailed views
  exclude them so the component diagrams only show the real data path.
- `#planned` marks what is not built yet (other cooperatives).
- `#dormant` marks code that still exists but is not called: the old BENECO
  outage provider.
- The `beneco` adapter is the provider seam; other cooperatives can add an
  adapter without changing the map or list.
