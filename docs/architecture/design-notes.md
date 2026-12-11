# Design notes: BENECO polling and uptime

Status: implemented. `model.c4` documents the current system;
[target.c4](./target.c4) (tagged `#planned`) models what comes next.
The multi-cooperative design is on the `docs/multi-coop-target-architecture`
branch.

> Superseded (2026-12-08): storage moves from Valkey to a single SQLite file,
> and history is kept instead of trimmed after 90 days. The Supabase archive is
> dropped. Area-text resolution comes back for BENECO (code matcher first,
> LLM only for unmatched names, every answer checked in code), replacing the
> "No LLM resolution" decision. Neon and the resolver's database tools are
> dropped: the gazetteer is sent in the prompt instead. The Valkey sections below describe the current code. See
> [target.c4](./target.c4) and the SRS in `docs/srs/`.

## Decision

- BENECO only. No LLM resolution, PostGIS, or admin boundaries in the outage
  logic. The resolver stays in the codebase, but BENECO stops calling it.
- Outages come from BENECO's advisory feeds (`wballoutages.php`,
  `wbscheduledoutages.php`): they are live and carry start, restore time,
  status, and feeder. ADMS is frozen (see Payload traps), so it is optional,
  used for the footprint only while its `updated_at` is fresh.
- The TanStack Start server polls the feeds and keeps state in Valkey with AOF.
  Neon is dropped.
- Later, closed outages move to Supabase Postgres as plain tables (no PostGIS);
  Valkey keeps the lock, snapshot, and open outages.
- No spatial queries: attribution is set matching on feeder, and the map shades
  the barangays of the pairs that are out. A fresh ADMS footprint, when there
  is one, is drawn as is.
- The unit of status is a **feeder–barangay pair**. Feeder and barangay views
  are groupings of pairs.
- Uptime is a page inside Beacon, not Gatus or Kener: their UIs assume
  response times and service-health wording.
- Valkey over Redis, Dragonfly, or Garnet: BSD-licensed, drop-in Redis
  clients, and AOF. The workload is too small for throughput to matter.

## Sources

| Source | Gives | Notes |
| --- | --- | --- |
| `api.beneco.com.ph/wballoutages.php?period=&_t=` | Unscheduled: `id`, `feeder`, `timeoff`, `timerestored`, `status`, `duration`, `cause`, free-text `area` | Live. `period` is `today`, `this_week`, or `last_week`; `_t` busts caches. Times are local (PHT) |
| `api.beneco.com.ph/wbscheduledoutages.php?period=&_t=` | Scheduled: `feeder`, `date`, `timeoff`, `timerestored`, `noofcons`, `cancelled`, `purpose`, free-text `areas` | Live. Text carries `<br />` and HTML entities |
| `/adms/outages?mergePolygons=1&includeBarangays=1` | Merged footprint, `feederids`, affected barangays with `affected_consumers` and `overlap_area_m2` | No CORS; server-side only. `mergePolygons=0` gives per-feeder hulls but no barangays |
| `api.beneco.com.ph/cwp/barangay.php` | 267 barangays, comma-separated `feeder` list, 431 pairs | CORS open. Names match ADMS exactly; ids differ from Beacon's current reference ids |

## Attribution

Advisories decide when a feeder is out; the mapping decides which pairs.

- An advisory's `feeder` is normalized to a mapping id: `Feeder 3A ` to
  `FEEDER_03A`, `Circuit 2` to `CIRCUIT_02`, `Dalicno` to `FEEDER_DALICNO`.
  Of the 17 spellings seen across all periods, 15 match. `HEDCOR - Bakun` and
  `Kayapa Line` (4 rows) have no mapping and stay listed with their text.
- Every pair on that feeder is **out** while the advisory is open. This
  over-includes: "Parts of Gallano, Aringay" marks every barangay on the
  feeder. The resolver may refine the free-text area later; until then the
  advisory text is shown beside the pairs.

When ADMS is fresh, it narrows this further.

- Pair (F, B) is **out** when ADMS lists B and F is in `feederids` (needs a
  fresh payload).
- A listed barangay with no mapped feeder out is **affected, feeder unknown**.
- A mapped barangay ADMS does not list stays **up**.

Against the sampled outage: 47 barangays listed, 40 attribute cleanly (54
pairs), 7 have consumers out but no mapped feeder out (e.g. Caponga, 917
consumers), and 4 FEEDER_14 barangays are mapped but not listed.

`overlap_area_m2` is shown as is, never as a ratio: the footprint is a buffer
around lines, and ADMS gives no served area per barangay (Ampucao: 107 km²
overlap, 23 consumers). `affected_consumers` is shown as a count.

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

`getOutageOverlay({ period })` returns the shape the map already consumes
(`AreaOverlayOutage`), one entry per advisory:

- `ongoing` is true while the advisory is downtime now. This includes a
  scheduled advisory inside its window. `resolvedRecently` is true for a
  restored unscheduled advisory overlapping the period; completed scheduled
  ones are not shaded.
- Every barangay on the advisory's feeder is listed with scope `partial` and
  confidence `medium`, because a feeder does not mean the whole barangay is out.
  Unmapped feeders and unmatched barangays go to `unresolved`.
- The period is the selected range in Philippine time (`today`, Monday-based
  `this_week`, previous Monday to Sunday for `last_week`).

## Valkey

```text
advisory:{kind}:{id}  JSON advisory (kind is unscheduled or scheduled)
advisories:index      sorted set, score = start time ms (0 if unknown)
advisories:open       set of ongoing advisory ids
coverage:start        earliest time the feeds cover; only moves earlier
pairs                 feeder-barangay pairs + refreshedAt, refreshed daily
snapshot              latest ADMS payload (optional footprint)
gaps                  sorted set, score = time: failed or stale fetches
lock                  SET NX PX, value = owner
```

Keys are prefixed `beacon:`. An advisory is rewritten whenever it changes, so
`ongoing` becomes `restored` in place. AOF persistence is on (`everysec`);
`trim(before)` drops completed advisories and gaps older than the retention
window and never drops open ones. Advisories with no parseable start are kept
only while ongoing. Range queries read the index up to the range end, then
filter by overlap. The lock is released with a compare-and-delete script so
one poller cannot free another's lock.

The store sits behind `OutageStore` (advisories, reference data, gaps, lock).
`InMemoryOutageStore` and `ValkeyOutageStore` run the same contract tests; set
`VALKEY_URL` to run them against a real server.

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
  list. No page shows it.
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

- **Freshness.** A payload had `updated_at = 2026-09-02` while the public feed
  was current to 2026-11-17. Stale payloads become gaps, not uptime.
- `outage_details` is feed-level, identical across features.
- `outage_id` is a row number (`..._feeder_protection_1..4`), not a stable id;
  key open outages by pair.
- `wballoutages.php` returns an error object instead of `[]` on empty days.
- Primary lines (~19 MB for the service area) are not needed by this design.
  `adms_energized` is the reliable flag if they are used later; `energized`
  disagrees on ~2.8k rows.

## Poller

`OutagePoller` runs inside the Nitro server (`src/server/poller-plugin.ts`) and
starts at boot. With `VALKEY_URL` it uses Valkey; without it, an in-memory
store and a logged warning, so history is lost on restart. Each run, under the
lock:

1. Fetch the `this_week` and `last_week` advisories (`today` is a subset) and
   upsert them. A failed period records an `advisories` gap and the other
   period is still stored.
2. Refresh the feeder-barangay pairs when older than 24 hours. A failure keeps
   the old pairs and records a `mapping` gap.
3. Fetch ADMS. It is saved only when its newest `updated_at` is within 1 hour;
   otherwise it is ignored. This is not a gap, because advisories carry the
   outage data and ADMS only adds a footprint.
4. Withdraw stored ongoing advisories that are no longer in the feeds. A
   missing advisory is no longer applicable, so it becomes `withdrawn`: not
   downtime, not shaded, and its past hours do not count against uptime. This
   only happens after a poll where every period was fetched; a failed fetch
   withdraws nothing. Restored advisories that age out of the feeds are kept.
5. Trim advisories and gaps older than 90 days. Open advisories are kept.

Defaults: every 5 minutes, 90 days of retention. The lock TTL equals the
interval, so a crashed poller is replaced within one cycle.

## Open

- Scheduled outages have no geometry in ADMS: list only, or keep the resolver
  for them.
