# Design notes: BENECO polling and uptime

Status: implemented. `model.c4` documents the current system;
[target.c4](./target.c4) (tagged `#planned`) models what comes next.
The multi-cooperative design is on the `docs/multi-coop-target-architecture`
branch.

> Updated 2026-12-17: storage is a single SQLite file and history is never
> deleted except stored duplicate advisories removed by the poller's content
> reconciliation (see `model.c4`). Area-text resolution is back for BENECO: code matcher first, LLM
> only for names it cannot read, every answer checked in code. ADMS and the
> Supabase archive are dropped. The decisions below are rewritten to match;
> the SRS in `docs/srs/` is the reference for behaviour.

## Decision

- BENECO only. No PostGIS or spatial queries in the outage logic.
- Outages come from BENECO's advisory feeds (`wballoutages.php`,
  `wbscheduledoutages.php`): they are live and carry start, restore time,
  status, and feeder. ADMS is frozen (see Payload traps) and no longer used.
- The TanStack Start server polls the feeds and keeps state in one SQLite file
  (`node:sqlite`, WAL) on a volume. History is never deleted except stored
  duplicate advisories removed by the poller's content reconciliation
  (`model.c4`). One server copy only; a nightly copy of the file goes to an
  S3-compatible bucket.
- Area text is read by the code matcher first (gazetteer: tile barangays,
  BENECO's pairs, `aliases.json`). Only names it cannot read go to the LLM,
  whose answer is checked in code. With no reading at all, the map falls back
  to every barangay on the feeder, marked approximate.
- The unit of status is a **feeder–barangay pair**. Feeder and barangay views
  are groupings of pairs.
- Uptime is a page inside Beacon, not Gatus or Kener: their UIs assume
  response times and service-health wording.
- SQLite over Valkey: one file, no extra service, real indexes for time-range
  reads, and kept history is cheap at this size. The built-in `node:sqlite`
  needs no native addon.

## Sources

| Source | Gives | Notes |
| --- | --- | --- |
| `api.beneco.com.ph/wballoutages.php?period=&_t=` | Unscheduled: `id`, `feeder`, `timeoff`, `timerestored`, `status`, `duration`, `cause`, free-text `area` | Live. `period` is `today`, `this_week`, or `last_week`; `_t` busts caches. Times are local (PHT) |
| `api.beneco.com.ph/wbscheduledoutages.php?period=&_t=` | Scheduled: `feeder`, `date`, `timeoff`, `timerestored`, `noofcons`, `cancelled`, `purpose`, free-text `areas` | Live. Text carries `<br />` and HTML entities |
| `api.beneco.com.ph/cwp/barangay.php` | 267 barangays, comma-separated `feeder` list, 431 pairs | CORS open. Mapped to PMTiles `adm4_pcode` via `src/outages/crosswalk/` |

## Attribution

Advisories decide when a feeder is out; the mapping decides which pairs.

- An advisory's `feeder` is normalized to a mapping id: `Feeder 3A ` to
  `FEEDER_03A`, `Circuit 2` to `CIRCUIT_02`, `Dalicno` to `FEEDER_DALICNO`.
  Of the 17 spellings seen across all periods, 15 match. `HEDCOR - Bakun` and
  `Kayapa Line` (4 rows) have no mapping and stay listed with their text.
- Each advisory's free-text area is placed in three tiers:
  1. **Code matcher (`rules`)** — `src/outages/areas/` reads the text first
     against the gazetteer (tile barangays, BENECO pairs, and `aliases.json`).
     When it understands the whole text and the feeder is mapped, only the
     named barangays and their scopes are shaded.
  2. **LLM resolver (`ai`)** — names the matcher cannot read are sent to the
     LLM in the background after each poll (one call per unique area key,
     newest first). Every proposed barangay is checked in code against the
     gazetteer, named municipality, feeder membership, and notice text before
     saving to `area_resolutions`. At read time, the saved AI answer is merged
     with the matcher's reading; barangays placed only by AI are labelled
     AI-matched.
  3. **Feeder fallback (`feeder`)** — while an advisory has no resolved
     barangays (or when the LLM is off or unavailable), every pair on the
     normalized feeder is shaded as `partial` / `medium` (marked approximate).
     Unmapped feeders and unmatched names remain listed as `unresolved`.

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

`getOutageOverlay({ from, to, range })` (legacy `period` still accepted) returns the shape the map already consumes
(`AreaOverlayOutage`), one entry per advisory:

- `ongoing` is true while the advisory is downtime now. This includes a
  scheduled advisory inside its window. `resolvedRecently` is true for a
  restored unscheduled advisory overlapping the selected date range; completed scheduled
  ones are not shaded.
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

## SQLite

```text
advisories        (kind, id) key; JSON row; indexes on starts_at, ends_at, state
pairs             feeder-barangay pairs, replaced on each daily refresh
gaps              failed fetches, indexed by time
meta              pairs refresh time; coverage start (only moves earlier)
area_resolutions  saved AI answers keyed by area key, with gazetteer version
cause_categories  saved LLM cause category per normalized wording (editable by hand)
```

An advisory is rewritten whenever it changes, so `ongoing` becomes `restored`
in place. `ends_at` is the effective end (open-ended while ongoing), so range
reads filter in SQL. Nothing is ever deleted. The store sits behind
`OutageStore`; `InMemoryOutageStore` and `SqliteOutageStore` run the same
contract tests. With no `SQLITE_FILE` the server uses the in-memory store and
logs that history is lost on restart.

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
- Windows: `24h` (24 hourly bars), `7d` (28 six-hour bars), `30d` and `90d`
  (daily bars). Bars end at now. Weeks are Monday to Sunday in Philippine time,
  matching the feeds' `this_week` and `last_week`.
- The per-feeder report (`getUptime`) has one row per feeder plus the pair
  list; the Summary page (`/summary`) uses it to rank the least reliable
  feeders.
- A barangay's view (`getBarangayUptime`, the `/uptime` page) is one row built
  from the notices on its feeders, judged by the code area matcher: a notice
  that names the barangay is an outage; one whose area text the matcher cannot
  fully read is a possible outage; one that names only other places is
  ignored. Possible-outage time counts as neither downtime nor observed time.
  Before this, every outage on a feeder counted against every barangay on it,
  so Salud Mitra (Feeder 5 and 5A) showed outages that were all elsewhere.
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

`OutagePoller` runs inside the Nitro server (`src/server/poller-plugin.ts`) and
starts at boot. At most one run at a time: a run that comes due while the
previous one is still going is skipped. Each run:

1. Fetch the `this_week` and `last_week` advisories (`today` is a subset) and
   upsert them. A failed period records an `advisories` gap and the other
   period is still stored.
2. Refresh the feeder-barangay pairs when older than 24 hours. A failure keeps
   the old pairs and records a `mapping` gap.
3. Withdraw stored ongoing advisories that are no longer in the feeds. A
   missing advisory is no longer applicable, so it becomes `withdrawn`: not
   downtime, not shaded, and its past hours do not count against uptime. This
   only happens after a poll where every period was fetched; a failed fetch
   withdraws nothing. Restored advisories that age out of the feeds are kept.
4. After the advisories are stored, send notices the code matcher cannot fully
   read to the LLM (at most `LLM_MAX_PER_POLL`, newest first), and save each
   checked answer under its area key so the same text is never sent twice.
5. Also in the background, the cause classifier sorts distinct unscheduled
   cause wordings into fixed categories in batches (at most
   `LLM_MAX_CAUSES_PER_POLL` per poll) and saves them in `cause_categories`.

Default interval: every 5 minutes.
