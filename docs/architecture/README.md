# Beacon architecture

LikeC4 model of the system **as it exists today**: BENECO's public advisories
are polled every five minutes, each advisory's feeder is mapped to the
barangays it serves, the history is kept in SQLite, and the map and list read
from there.

`model.c4` is current-state. The code area matcher reads each advisory's area
text; the poller calls the LLM resolver only for names it cannot read, checks
the answers in code and saves them, and the map adds them to what the matcher
reads. A copy of the database goes to a bucket every night. `target.c4` holds
the one planned piece, adapters for other cooperatives, tagged `#planned`. [design-notes.md](./design-notes.md) records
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
| `index` | System context: user, Beacon, and external dependencies |
| `containers` | Web app, server, SQLite, and external systems |
| `components` | Client components, server services, and the store |
| `resolver` | Area resolution: code matcher first, LLM for the rest |
| `map-data` | How the map gets its shading and boundaries |
| `poll-cycle` | Sequence: one poll cycle |
| `read-map` | Sequence: opening the map |
| `browse-area` | Sequence: client-side area drill-down |
| `deployment-production` | Node container with the poller, SQLite, and external APIs |
| `multi-coop` | Planned: adapters for other cooperatives |

## Current flow

1. **Poll** — a Nitro plugin starts the poller at boot. Every five minutes,
   one poll at a time, it fetches the `this_week` and `last_week` advisories
   from `wballoutages.php` and `wbscheduledoutages.php`.
2. **Normalize** — each advisory gets start and end instants (Philippine time)
   and its `feeder` normalized to a mapping id. Advisories are upserted into
   SQLite; coverage, gaps, and the daily feeder–barangay pairs are kept too.
3. **Attribute** — the code matcher reads the advisory's area text into
   barangays; names it cannot read go to the LLM after the poll, and its checked
   answer is saved. With no reading at all, every barangay on the feeder is
   shown as approximate. Scheduled outages count as downtime only inside their
   window.
4. **Display** — `getOutageOverlay` returns the shading the map aggregates
   into barangay/city/province fills; the area sheet and the AG Grid list read
   `getOutageFeed` from the same store. A scheduled advisory and the unscheduled
   report of the same event show once.

Without `SQLITE_FILE` the server uses an in-memory store and logs a warning.

## External dependencies

| System | Role | Notes |
| --- | --- | --- |
| BENECO public outage API | Advisories: feeder, times, status, area text | Empty days return `{"error": "No results available"}` instead of `[]` |
| BENECO barangay mapping | Feeder to barangay pairs | 267 barangays, 431 pairs; CORS open |
| LLM provider | Names the code matcher cannot read | OpenRouter by default; Gemini / OpenAI adapters |
| Backup bucket | Nightly copy of the database | Any S3-compatible store; write-only key |
| Boundary tiles (PMTiles) | Admin boundaries by pcode | Static file on assets.jmrecondo.com; needs CORS and range requests |
| OpenFreeMap | Basemap style and labels | Positron / Dark |

## Model conventions

- `#overview` tags the system/container-level summary edges. Detailed views
  exclude them so the component diagrams only show the real data path.
- `#planned` marks what is not built yet (other cooperatives).
- `#dormant` marks code that still exists but is not called: the old outage
  providers.
- The `beneco` adapter is the provider seam; other cooperatives can add an
  adapter without changing the map or list.
