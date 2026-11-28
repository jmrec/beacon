# Beacon architecture

LikeC4 model of the system **as it exists today**. It documents the current
BENECO-only pipeline: public advisories → LLM area resolution → durable cache →
map overlay and outage list.

`model.c4` is intentionally current-state. The proposed BENECO refactor —
poll ADMS from the server, attribute outages to feeder–barangay pairs, keep
uptime history in Valkey — is modelled in `target.c4` and tagged `#planned`.
[design-notes.md](./design-notes.md) records the reasoning. The multi-cooperative
design lives on the `docs/multi-coop-target-architecture` branch.
`benecoGisApi` still appears in the current-state context view as a dashed,
not-yet-integrated candidate.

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
| `containers` | Web app, server, Neon data store, and external systems |
| `components` | Client components, server services, and data stores |
| `resolver` | The LLM resolution path, its tools, and the durable cache |
| `map-data` | The cache-hit path that feeds the map and area sheet |
| `resolve-flow` | Sequence: cold-cache resolution from feed to rendered map |
| `browse-area` | Sequence: client-side area drill-down |
| `deployment-production` | Current Docker/Compose deployment, managed Neon, and external APIs |
| `target-containers` | Target: poller, clients, Valkey, map and uptime reads |
| `target-poll` | Sequence: one poll cycle |
| `target-read` | Sequence: map and uptime reads |

## Current flow

1. **Collect** — `getOutages` / `getResolvedOutageAreas` fetch
   `wballoutages.php` and `wbscheduledoutages.php` for the selected period.
2. **Normalize** — the BENECO adapter strips HTML, collapses whitespace, and
   maps status/schedule fields into `OutageFeed`.
3. **Resolve** — for each outage missing from the store, or whose area text
   fingerprint changed, the LLM resolver maps the free-text area into
   municipalities, barangays, and sub-areas. It may call
   `list_municipalities` and `list_barangays_in_municipality`, which read the
   `beneco` reference schema.
4. **Store** — resolutions are upserted into `resolved_outages` with a
   fingerprint and `resolved_at`.
5. **Display** — the map aggregates pcodes into barangay/city/province fills;
   the area sheet and the AG Grid list read the same feed.

## External dependencies

| System | Role | Notes |
| --- | --- | --- |
| BENECO public outage API | Advisory text and status | Empty days return `{"error": "No results available"}` instead of `[]` |
| BENECO GIS / ADMS API | Exact outage geometry, lines, substations | Not integrated yet; see the design notes |
| LLM provider | Area resolution | Gemini / DeepSeek / Together / OpenRouter |
| Neon Postgres | Reference areas + resolution cache | `beneco.*` and `resolved_outages` |
| Boundary tiles (PMTiles) | Admin boundaries by pcode | Static file on assets.jmrecondo.com; needs CORS and range requests |
| OpenFreeMap | Basemap style and labels | Positron / Dark |

## Model conventions

- `#overview` tags the system/container-level summary edges. Detailed views
  exclude them so the component diagrams only show the real data path.
- `#planned` marks the dashed ADMS candidate edge; it is not part of the
  running system.
- The `beneco` adapter is the provider seam; other cooperatives can add an
  adapter without changing the map or list.
