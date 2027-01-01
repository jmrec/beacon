# Design notes: Beacon polling and uptime

Status: implemented in production. `model.c4` documents the current system.
The earlier multi-cooperative target (`target.c4`, tagged `#planned`) has been
removed; it shipped as the 132 active brownoutba utilities. The SRS in
`docs/srs/` is the reference for behaviour.

> Updated 2027-01-01: production is a Cloudflare Worker (TanStack Start app,
> server functions and the `/api/v1` Open Data API) backed by Cloudflare D1
> (`beacon-db`). The Worker's Cron Trigger (`*/5 * * * *`) dispatches GitHub
> Actions `poll.yml`, which runs `pnpm poll:once` on Node 24 and writes to D1
> over HTTPS. There are 133 active utilities: BENECO (`beneco-adms`, the
> advisory feeds plus feeder mapping) and 132 nationwide brownoutba utilities
> (feederless). Area text is placed by the code matcher first, then a saved
> LLM answer, then the feeder fallback. The
> result is pre-computed and stored in `advisory_placements`. Uptime reads a
> fresh saved placement before the code matcher. The selected utility is kept
> in the URL and saved in `localStorage` through a TanStack Store; with no
> saved choice (or URL utility) the app uses All utilities nationwide and
> does not prompt. The map opens its national view, the outage list adds a
> utility column, and analytics and uptime aggregate every tracked utility.
> History is never deleted except stored duplicate advisories
> removed by the poller's content reconciliation. A daily GitHub
> Actions job exports D1 to gzip and uploads it to an S3-compatible bucket (R2)
> via SigV4. The earlier Node/Nitro + single SQLite file design is kept as
> history below.

## Decision

- Production is a Cloudflare Worker (`src/server.ts`, custom domain
  `beacon.jmrecondo.com`) serving the TanStack Start app, its server
  functions and the `/api/v1` Open Data API. State is in Cloudflare D1
  (`beacon-db`, binding `DB`, migrations in `migrations/`). The Worker's
  Cron Trigger only dispatches GitHub Actions `poll.yml`; polling and LLM
  calls run in Actions, never in the Worker.
- Multi-utility: 133 active utilities from `src/data/utilities.json`, each
  with a `sourceType` and a UTC cron `schedule`. BENECO is the only utility
  with mapped feeders; the other 132 (brownoutba) have no feeder mapping, no
  feeders and `capabilities.feeders: false`. BENECO was switched to brownoutba
  for a few hours on 2027-01-01 and switched back: brownoutba only relays what
  utilities post publicly and misses most of BENECO's unscheduled outages.
- Utility scope: root `u` is optional. A valid explicit `u` wins; otherwise
  the browser restores the saved choice from a TanStack Store backed by
  `localStorage`; otherwise the app uses All utilities. Internal server
  functions validate a missing or empty `utilityId` to the internal `*`
  sentinel; services translate it to unscoped store queries, one national
  area reference over the union of active utilities, and the full national
  geo bundle (the per-utility slices and seeded defaults remain for a specific
  utility). `loadCoverageStartAll` returns the earliest coverage start across
  utilities. The public `/api/v1` Open Data API still defaults to `beneco`.
  Explicit choices from the header, utilities directory, or national map are
  saved; area- and geolocation-derived utility selection does not overwrite
  the saved choice.
- No PostGIS or spatial queries in the outage logic.
- BENECO outages come from its advisory feeds (`wballoutages.php`,
  `wbscheduledoutages.php`): they are live and carry start, restore time,
  status and feeder. The BENECO ADMS payload is frozen (see Payload traps) and
  is not used. The legacy BENECO provider adapter stays in
  `src/providers/beneco` as `#dormant`; the live seam is `AdvisorySource`
  selected by the utility's `sourceType` (`AdvisoryClient` for `beneco-adms`,
  `BrownoutbaClient` for `brownoutba`).
- brownoutba utilities read the shared `https://brownoutba.com/` page (not
  `/advisories`): within a poll run all brownoutba utilities share one
  run-scoped promise per URL. That run attempt wraps the module-level
  single-flight + 2-minute TTL HTML cache, so within the TTL a run can make
  zero real requests, a stale cached entry triggers conditional revalidation
  with `304` reuse, and at most one real request is made per run per URL
  (including when the run outlasts the TTL). A failure is shared in that run
  (each utility records a gap) and retried next run. Direct client calls retain
  the module-level 2-minute TTL HTML cache with conditional revalidation, 15 s
  timeout and 5 MB cap. Each real request logs one line; a run that polls at
  least one brownoutba utility after schedule filtering logs one total parse
  time after polling (a failed-fetch run logs `total_ms=0`; runs with no
  brownoutba utility polled log none).
- Area text is read by the code matcher first (gazetteer: tile barangays,
  BENECO's pairs, `aliases.json`). Only names it cannot read go to the LLM,
  whose answer is checked in code. With no reading at all, feeder-backed
  utilities fall back to every barangay on the feeder (marked approximate);
  utilities without feeders stay partial-rules or unresolved.
- The unit of status is a **feeder–barangay pair** for feeder-backed
  utilities; feederless utilities are read at barangay level. Feeder and
  barangay views are groupings of pairs.
- Uptime is a page inside Beacon, not Gatus or Kener: their UIs assume
  response times and service-health wording.
- The store sits behind `OutageStore`. In the Worker the binding-backed
  `D1OutageStore` is used; with no D1 binding the Worker falls back to
  `InMemoryOutageStore` and logs that history is lost on restart. The poller
  uses `D1OutageStore` over the D1 HTTP API, or `SqliteOutageStore` for local
  runs (`SQLITE_FILE` / `--local`).

## Sources

| Source | Gives | Notes |
| --- | --- | --- |
| `api.beneco.com.ph/wballoutages.php?period=&_t=` | Unscheduled: `id`, `feeder`, `timeoff`, `timerestored`, `status`, `duration`, `cause`, free-text `area` | Live. `period` is `today`, `this_week`, or `last_week`; `_t` busts caches. Times are local (PHT) |
| `api.beneco.com.ph/wbscheduledoutages.php?period=&_t=` | Scheduled: `feeder`, `date`, `timeoff`, `timerestored`, `noofcons`, `cancelled`, `purpose`, free-text `areas` | Live. Text carries `<br />` and HTML entities |
| `api.beneco.com.ph/cwp/barangay.php` | 267 barangays, comma-separated `feeder` list, 431 pairs | CORS open. Mapped to PMTiles `adm4_pcode` via `src/outages/crosswalk/` |
| `https://brownoutba.com/` | Nationwide brownoutba.com page: Next.js flight payload with unscheduled/ongoing `outages`, scheduled `utilityAdvisories`, and `meralcoAdvisories` (read only when `providerSlug === "meralco"`); provider matched by slugified name; up to 200 rows per utility with deterministic hash ids; HTML `<section id="provider-<slug>">` card fallback when the payload is absent or lacks the arrays | Shared by the 132 brownoutba utilities: one run-scoped promise per URL per poll run wraps the module-level single-flight + 2-minute TTL cache, so within the TTL a run can make zero real requests, a stale entry triggers conditional revalidation with `304` reuse, and at most one real request is made per run per URL (including when the run outlasts the TTL). A failure is shared in the run (each utility records a gap) and retried next run. Direct client calls retain the module-level cache with 15 s timeout, 5 MB cap, conditional `If-None-Match`/`If-Modified-Since` with `304` reuse, and UA `Beacon/1.0 (+https://beacon.jmrecondo.com)`. Each real fetch logs one `[brownoutba] request` line (duration, status, bytes, ETag/Last-Modified presence, failures included); a run that polls at least one brownoutba utility after schedule filtering logs one `[brownoutba] parse total_ms=...` line after polling (failed-fetch runs log 0; no brownoutba utility polled logs none). Feed is `this_week` only; the raw period argument is ignored |

For brownoutba `[brownoutba] request` lines, `bytes` is the decoded UTF-8 body
length after `response.text()` for successful HTML, 0 for `304` and network
errors, and for a response rejected before its body is read the `Content-Length`
header value when it is present and a valid non-negative integer, otherwise 0.

## Attribution

Advisories decide when a feeder is out; the mapping decides which pairs.

- An advisory's `feeder` is normalized to a mapping id: `Feeder 3A ` to
  `FEEDER_03A`, `Circuit 2` to `CIRCUIT_02`, `Dalicno` to `FEEDER_DALICNO`.
  Of the 17 spellings seen across all periods, 15 match. `HEDCOR - Bakun` and
  `Kayapa Line` (4 rows) have no mapping and stay listed with their text.
- Each advisory's free-text area is placed in three tiers, then frozen in
  `advisory_placements` for reuse:
  1. **Code matcher (`rules`)** — `src/outages/areas/` reads the text first
     against the gazetteer (tile barangays, BENECO pairs, and `aliases.json`).
     When it understands the whole text and the feeder is mapped, only the
     named barangays and their scopes are shaded.
  2. **LLM resolver (`ai`)** — names the matcher cannot read are sent to the
     LLM during the poll, before placements are saved (one call per unique area
     key, newest first). Only `beneco-adms` utilities with fetched advisories are
     sent (`AreaFallback`). At most 20 per poll by default (`LLM_MAX_PER_POLL`,
     0 disables), concurrency 3; a failed key is retried after 1 hour. The
     resolver is asked about only the unread names when the code matcher left
     unexplained names, otherwise about the whole text (its system prompt
     still hardcodes "Map BENECO outage..."). Every proposed barangay is
     checked in code against the gazetteer, named municipality, feeder
     membership, and notice text before saving to `area_resolutions`. At read
     time, the saved AI answer is merged with the matcher's reading;
     barangays placed only by AI are labelled AI-matched.
  3. **Feeder fallback (`feeder`)** — while an advisory has no resolved
     barangays (or when the LLM is off or unavailable), feeder-backed
     utilities shade every pair on the normalized feeder as `partial` /
     `medium` (marked approximate). If the utility has no mapped feeders
     (`reference.mappedFeeders.size === 0`) and the rules gave municipalities,
     the partial rules resolution is kept instead. Non-feeder utilities stay
     partial-rules or `unresolved`. Unmapped feeders and unmatched names
     remain listed as `unresolved`.
- Placement freshness: the poller recomputes a stored placement only when it
  is missing, the area key, `gazetteerVersion`, or `rulesVersion`
  (`MATCHING_RULES_VERSION`, `src/outages/areas/matcher.ts:100`) differs, or
  the saved AI answer is newer (`saved.updatedAt < resolution.resolvedAt`).
  It saves only when the stable placement (ignoring `updatedAt`) differs. On
  reads a saved placement is used directly when its area key and
  `rulesVersion` match (`isFreshPlacement`); otherwise the read path computes
  a live placement.

## One event, two advisories

BENECO often logs one event twice: a scheduled advisory and an unscheduled
report with the same feeder and the same area text (for example `55385` and
`69295`, "Kapangan: Parts of Poblacion Central"). They are linked, not
doubled:

- A scheduled advisory and an unscheduled one are twins when the feeder is the
  same, the area text is equal after lower-casing and stripping punctuation,
  and the unscheduled one started no more than an hour before the window and
  ended no more than an hour after it (still ongoing counts as ending now).
  The same feeder alone is not enough: many unrelated outages happen on a
  feeder during a planned one, and only about 19 of 23 same-feeder candidates
  in a live week had matching text.
- The unscheduled twin is hidden from the list, the area sheet, and the map
  overlay. The scheduled entry stays and carries the twin's id.
- If the outage outlasts the window, the twin is no longer linked and both show:
  the scheduled one as completed, the unscheduled one as ongoing.

The list and area sheet read the same store as the map (`getOutageFeed`), not
a separate live fetch, so all three agree. A scheduled outage's status follows
the downtime rule: scheduled before its window, ongoing inside it, completed
after, cancelled if cancelled.

## Map overlay and crosswalk

The map shades by `adm4_pcode` from the PMTiles file, but the mapping API only
gives BENECO's own `barangayid`. `src/outages/crosswalk/` bridges them:
`tile-barangays.json` holds the 269 barangays in the tiles (pcode, name, city),
and `overrides.json` pins 34 names that do not match.

- Match by city and barangay name, ignoring case, punctuation, word order, and
  `Sto.`/`Sta.`. `Poblacion XX` matches the city's single poblacion tile.
- All 267 BENECO barangays match. A barangay that matches no tile is shown
  as unresolved text, not shaded. A name that matches two tiles is also left
  unmatched.
- Judgement calls in the overrides: Sto. Rosario Valley to Santo Rosario,
  Phil-Am Compound to Phil-Am, DPS Compound to DPS Area. Revisit if wrong.
- Confirmed by the owner: Bakakeng Norte/Sur is Bakakeng North; Suyoc is the
  old name of Palasaan (Mankayan). Sto. Nino-Slaughter Compound is the tile's
  Slaughter House Area (Santo Niño Slaughter).
- Regenerate `tile-barangays.json` when the tiles change: decode the `barangay`
  layer of every tile at zoom 11, 13, and 14 with `@maplibre/mlt` and collect
  `adm4_pcode`, `adm4_name`, `adm3_pcode`, `adm3_name`.

`getOutageOverlay({ from, to, range })` (legacy `period` still accepted) returns
the shape the map already consumes (`AreaOverlayOutage`), one entry per
advisory. Reads reuse a saved placement from `advisory_placements` when fresh
(same area key and rules version) and otherwise place live:

- `ongoing` is true while the advisory is downtime now. This includes a
  scheduled advisory inside its window. `resolvedRecently` is true for a
  restored unscheduled advisory overlapping the selected date range; completed
  scheduled ones are not shaded.
- Each entry carries `placedBy`: `rules` (code matcher read the full area
  text and shades only the named barangays with their scope), `ai` (saved AI
  answer merged with what the matcher read, with `aiPcodes` marking areas
  placed only by AI), or `feeder` fallback (every barangay on the feeder as
  scope `partial` and confidence `medium`, marked approximate). Unmapped
  feeders and unmatched names go to `unresolved`.
- The selected date range is in Philippine time as inclusive calendar days:
  no `from`/`to` means Today; `from` alone is open into the future; `to` alone
  is open into the past; `range: "all"` covers all time. Presets are Today,
  Last 7 days, Last 14 days, Last month, Last year, and All. Scheduled
  advisories are included when they overlap the selected range.

## Reads and Open Data API

- The list, map and area sheet read the same store through server functions:
  `getOutageFeed` and `getOutageOverlay` (plus `getUtilitiesOverview` for the
  per-utility summary). They never fetch the upstream feeds.
- `/api/v1` Open Data API (`src/server/open-data-api.ts`):
  - `GET /api/v1/outages` — defaults `utility=beneco`, `period=today`
    (`today`, `this_week`, `last_week`); returns advisories, resolved areas
    and an unresolved count. Whole or excluded municipality scopes expand to
    barangay pcodes.
  - `GET /api/v1/uptime` — defaults `utility=beneco`, `window=30d` (`7d`,
    `30d`, `90d` only); optional `pcode` for a barangay view. `outageRecord`
    is `complete` or `partial`; when partial, `uptimePct` is null and no bar is
    `powered`.
  - `GET /api/v1/utilities` — the active utilities.
- Errors: `400` `INVALID_UTILITY`, `INVALID_PERIOD`, `INVALID_WINDOW` or
  `INVALID_PCODE`; `404` `NOT_FOUND`; `500` `INTERNAL_ERROR`.
- Cache: `public, max-age=60, s-maxage=300, stale-while-revalidate=600`;
  `/api/v1/utilities` uses `public, max-age=3600, s-maxage=86400`.
- Geo bundles and PMTiles are static files on `assets.jmrecondo.com`
  (`GEO_BUNDLE_BASE_URL`), not a Worker R2 binding. The basemap is OpenFreeMap.
- `getUtilityGeo` returns `{ bounds, cityNames, provinceNames, barangaysByCity }`
  (empty on failure) and never centroids. It reads a per-utility geo slice
  first, then the full bundle.
- Dev-only resolver tooling: the Vite middleware
  `/__beacon/dev/resolver/golden` serves golden records for the resolver
  evaluation; it is never in production.

## Storage

D1 schema (`migrations/0001_initial.sql`), database `beacon-db`:

```text
advisories           (utility_id, kind, id) key; state, starts_at, ends_at,
                     JSON data; indexes on (utility_id, starts_at), ends_at,
                     state
advisory_placements  (utility_id, kind, id) key; area_key, gazetteer_version,
                     JSON data, updated_at
pairs                feeder-barangay pairs, replaced on each daily refresh
gaps                 failed fetches with utility_id, indexed by
                     (utility_id, at)
meta                 pairs refresh time; coverage start (only moves earlier)
area_resolutions     saved AI answers keyed by area key, with gazetteer
                     version
cause_categories     saved LLM cause category per normalized wording
                     (editable by hand)
```

- The `data` JSON on `advisory_placements` holds `placedBy`, `affected`
  scopes, `rulesComplete`, `resolution`, `unresolved` and the AI pcodes.
- An advisory is rewritten whenever it changes, so `ongoing` becomes
  `restored` in place. `ends_at` is the effective end (open-ended while
  ongoing), so range reads filter in SQL. Nothing is ever deleted except
  stored duplicate advisories removed by content reconciliation (see Poller).
- `D1OutageStore` bounds every statement to at most 90 bound parameters
  (`MAX_BOUND_PARAMS`), splitting `IN (...)` lists into chunks. The D1 store,
  `SqliteOutageStore` and `InMemoryOutageStore` run the same contract tests.
- Backups: a daily GitHub Actions job (`.github/workflows/backup.yml`, 19:00
  UTC) runs `wrangler d1 export beacon-db --remote`, gzips to
  `beacon-YYYY-MM-DD.sql.gz`, and PUTs it to an S3-compatible R2 bucket via
  SigV4 (`aws4fetch`, `BACKUP_S3_*` secrets).

## Uptime

- States: powered, outage, possible outage, no data. No partial state per
  pair. Possible outage only appears in a barangay's view.
- Planned outages are not downtime. A scheduled advisory is downtime only while
  it is not cancelled and now is within `startsAt` to `endsAt`; before that it
  is listed as planned, after that as completed, and cancelled ones never count.
  A scheduled advisory without a full window is never downtime.
- An unscheduled advisory is downtime from `timeoff` until `timerestored`, or
  until now while ongoing. A `withdrawn` one is never downtime. One whose times contradict each other
  (`timesConsistent: false`) is not counted.
- A scheduled advisory that has finished still counts as downtime for the time
  it ran; it is only "completed" for display.
- No data: time before coverage, and time inside poll gaps (a gap covers the
  poll interval before it). Coverage starts at the earliest period fetched, e.g.
  the Monday of last week, because a successful `last_week` fetch covers that
  whole week. It only ever moves earlier. A known outage stays visible even
  where there is no coverage.
- A bar is no data when at least half of it is no data and it has no downtime;
  any downtime makes it an outage bar.
- Uptime % is `1 - downtime / observed time`, where observed time excludes
  no-data time. It is null when nothing was observed.
- Uptime % needs a complete outage record. `outageRecordOf` (`utilities.ts`)
  says `complete` for `beneco-adms` and `partial` for everything else:
  brownoutba only relays what utilities post publicly, so silence there doesn't
  mean power was on. For partial records `UptimeService` returns a null
  percentage and turns powered bars into no data, and the pages show "N outages
  reported. Some may be missing." In All utilities scope a barangay served by a
  complete-record utility gets that utility's own report; any other barangay
  counts only notices from the utilities that serve its city.
- Places are never ranked across utilities, because each source reports a
  different share of its outages. Analytics hides its map, feeder ranking and
  barangay ranking in All utilities scope.
- Windows: `24h` (24 hourly bars), `7d` (28 six-hour bars), `30d` and `90d`
  (daily bars). Bars end at now. Weeks are Monday to Sunday in Philippine time,
  matching the feeds' `this_week` and `last_week`.
- The per-feeder report (`getUptime`) has one row per feeder plus the pair
  list; the Summary page (`/summary`) uses it to rank the least reliable
  feeders.
- A barangay's view (`getBarangayUptime`, the `/uptime` page) is one row built
  from the notices on its feeders: a fresh saved placement is used first
  (`placementReach`), falling back to the code area matcher (`reachOf`). A
  notice that names the barangay is an outage; one whose area text is not
  fully read is a possible outage; one that names only other places is
  ignored. Possible-outage time counts as neither downtime nor observed time.
  Before this, every outage on a feeder counted against every barangay on it,
  so Salud Mitra (Feeder 5 and 5A) showed outages that were all elsewhere.
- `listUptimeBarangays({ utilityId? })` lists each served barangay once; for
  non-feeder utilities it returns gazetteer barangays with `feeders: []`.
- The Uptime page has its own `24h` / `7d` / `30d` / `90d` windows; the header
  `DateRangePickerNav` is hidden on `/uptime`.
- History comes from advisory intervals (`timeoff` to `timerestored`), not
  from polling alone; a poll only finds new and still-open advisories and keeps
  history past the three periods the feeds serve.
- Resolution is the advisory's own timestamps, to the second. A poll gap only
  delays when we learn about an outage.

## Payload traps

- `wballoutages.php` returns an error object instead of `[]` on empty days.
- Historical ADMS notes (why it was dropped in SRS 0.6): its payload froze at
  `updated_at = 2026-09-02` while the public feed stayed current, `outage_id`
  was an unstable row number (`..._feeder_protection_1..4`), `outage_details`
  was duplicated feed-wide, and primary lines (~19 MB) were not needed.

## Poller

- The Worker (wrangler `triggers.crons: ["*/5 * * * *"]`, `src/server.ts`)
  dispatches `poll.yml` through the GitHub REST API
  (`POST /repos/jmrec/beacon/actions/workflows/poll.yml/dispatches`, ref
  `main`) every 5 minutes. It logs `poll_dispatch` / `poll_cron` JSON lines and
  never throws when the token is missing or GitHub fails.
- `poll.yml` has no schedule of its own: it is `workflow_dispatch` only, with
  concurrency group `beacon-poll` (`cancel-in-progress: false`), a 10-minute
  timeout, Node 24, and runs `pnpm poll:once` (`scripts/poll-once.ts`). The
  poller talks to D1 over the HTTP API (`CLOUDFLARE_ACCOUNT_ID`,
  `CLOUDFLARE_D1_DATABASE_ID`, `CLOUDFLARE_API_TOKEN`) or to a local SQLite
  file (`SQLITE_FILE` / `--local`).
- `BENECO_FEED_FROZEN=true` returns `{ frozen: true, utilitiesPolled: 0 }`
  before any fetch.
- Schedule gating: each active utility (133 in `src/data/utilities.json`) is
  polled only when a cron occurrence of its UTC `schedule` falls in the
  preceding 5-minute window (`DEFAULT_SCHEDULE_WINDOW_MS`). BENECO is
  `*/5 * * * *`; the 132 brownoutba utilities are `*/15 * * * *`. `--force`
  bypasses gating for manual runs; an invalid expression warns and is still
  polled.
- Each utility gets an `OutagePoller`:
  - `beneco-adms` (BENECO): `AdvisoryClient` for both feeds +
    `BenecoMappingClient`; periods `this_week` and `last_week` (`today` is a
    subset).
  - `brownoutba`: `BrownoutbaClient`; no mapping; period `["this_week"]`;
    feederless. All brownoutba utilities in a run share one run-scoped promise
    per URL that wraps the module-level TTL cache: within the TTL a run can
    make zero real requests, a stale entry triggers conditional revalidation
    with `304` reuse, and at most one real request is made per run per URL
    (failure shared in the run and retried next run; still one attempt even
    when the run outlasts the TTL), with one request log per real fetch and one
    parse total logged after polling when at least one brownoutba utility was
    polled after schedule filtering.
  - A failing utility records an `advisories` gap with its `utilityId` and the
    other utilities still poll.
- One poll at a time: the `OutagePoller` `polling` guard skips a run that finds
  the previous one still going. Each `runOnce`:
  1. Fetch the utility's periods (`Promise.allSettled`); a failed period
     records an `advisories` gap and the other period is still stored.
  2. Reconcile and upsert only changed advisories (`diffAdvisories`); fetched
     rows are content-deduped (`dedupeAdvisories`), the chosen row is written
     before stored duplicate advisories with the same content key (utility,
     kind, state, normalized area/reason/feeder, time window) and their
     placements are deleted. All other history is kept.
  3. Extend coverage from the earliest successfully fetched period start.
  4. Refresh feeder-barangay pairs when older than 24 hours (mapped utilities
     only). A failure keeps the old pairs and records a `mapping` gap.
  5. Withdraw stored ongoing advisories no longer in the feeds, but only after
     a poll where every period was fetched. A missing advisory becomes
     `withdrawn`: not downtime, not shaded, and its past hours do not count
     against uptime. Restored advisories that age out of the feeds are kept.
     A brownoutba page that loads but can't be read (a maintenance page, a
     missing list, renamed fields) throws `BrownoutbaPageError`, so it counts
     as a failed period: a gap is recorded and nothing is withdrawn.
- After all utilities are polled, two LLM steps are awaited before placements:
  - **Area fallback** — only for outcomes with
    `utility.sourceType === "beneco-adms"` and `fetched.length > 0`, and only
    with `LLM_API_KEY` and `LLM_MAX_PER_POLL > 0` (default 20; 0 disables).
    Unique unread/unsaved area keys, newest first, up to the cap; concurrency
    3; a failed key is retried after 1 hour.
  - **Cause classifier** — shared once when any outcome fetched advisories,
    with `LLM_API_KEY` and `LLM_MAX_CAUSES_PER_POLL > 0` (default 40; 0
    disables). Pending unscheduled cause wordings newest first, batches of 20,
    in-memory 1-hour retry backoff, saving only valid categories in
    `cause_categories`.
- Placements: for each utility's outcome, `savePlacementsFor` recomputes the
  stale set (see Attribution) and saves only placements that differ from the
  stored one (ignoring `updatedAt`).
- `OutagePoller` still exposes a scheduled `start()` mode, but production
  calls `runOnce` from `scripts/poll-once.ts`.

## History

These decisions were real and shaped the current design; they are kept for
context, not as current behaviour.

- **Node/Nitro server + single SQLite file (superseded).** Before the
  Cloudflare migration, a TanStack Start server ran on Node/Nitro, polled the
  BENECO feeds in-process (`OutagePoller` started at boot from
  `src/server/poller-plugin.ts`, one run at a time, a due run skipped while
  the previous one was going), and kept state in one SQLite file
  (`node:sqlite`, WAL) on a volume. Beacon was BENECO-only. A nightly copy of
  the file went to an S3-compatible bucket. The chosen trade-off ("SQLite over
  Valkey") was: one file, no extra service, real indexes for time-range reads,
  cheap kept history at this size, and the built-in `node:sqlite` needs no
  native addon. Replaced by the Cloudflare Worker + D1 design: the Worker
  serves reads, D1 is the store (with a daily D1 export to R2), and a Cron
  Trigger dispatches GitHub Actions `poll.yml` where the poller and LLM calls
  run. `SqliteOutageStore` remains for local development/tests and `--local`
  polling; `poller-plugin.ts` was removed.
- **BENECO-only → multi-utility.** Beacon started with BENECO only and now
  polls 133 active utilities (BENECO plus 132 brownoutba utilities,
  feederless). The earlier multi-cooperative target (`coopSource`, `target.c4`)
  has been removed; multi-cooperation shipped as the 132 brownoutba utilities.
- **ADMS dropped.** See Payload traps for why the ADMS payload was abandoned.
