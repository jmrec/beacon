# Design notes: BENECO polling and uptime

Status: proposal, not implemented. `model.c4` documents the current system;
[target.c4](./target.c4) (tagged `#planned`) models this direction. The
multi-cooperative design is on the `docs/multi-coop-target-architecture`
branch.

## Decision

- BENECO only. No LLM resolution, PostGIS, or admin boundaries in the outage
  logic. The resolver stays in the codebase, but BENECO stops calling it.
- The TanStack Start server polls ADMS and keeps state in Valkey with AOF.
  Neon is dropped.
- Later, closed outages move to Supabase Postgres as plain tables (no PostGIS);
  Valkey keeps the lock, snapshot, and open outages.
- No spatial queries: the map renders the ADMS footprint as is, and
  attribution is set matching.
- The unit of status is a **feeder–barangay pair**. Feeder and barangay views
  are groupings of pairs.
- Uptime is a page inside Beacon, not Gatus or Kener: their UIs assume
  response times and service-health wording.
- Valkey over Redis, Dragonfly, or Garnet: BSD-licensed, drop-in Redis
  clients, and AOF. The workload is too small for throughput to matter.

## Sources

| Source | Gives | Notes |
| --- | --- | --- |
| `/adms/outages?mergePolygons=1&includeBarangays=1` | Merged footprint, `feederids`, affected barangays with `affected_consumers` and `overlap_area_m2` | No CORS; server-side only. `mergePolygons=0` gives per-feeder hulls but no barangays |
| `api.beneco.com.ph/cwp/barangay.php` | 267 barangays, comma-separated `feeder` list, 431 pairs | CORS open. Names match ADMS exactly; ids differ from Beacon's current reference ids |

## Attribution

ADMS decides whether a barangay is out; the mapping decides which pair.

- Pair (F, B) is **out** when ADMS lists B and F is in `feederids`.
- A listed barangay with no mapped feeder out is **affected, feeder unknown**.
- A mapped barangay ADMS does not list stays **up**.

Against the sampled outage: 47 barangays listed, 40 attribute cleanly (54
pairs), 7 have consumers out but no mapped feeder out (e.g. Caponga, 917
consumers), and 4 FEEDER_14 barangays are mapped but not listed.

`overlap_area_m2` is shown as is, never as a ratio: the footprint is a buffer
around lines, and ADMS gives no served area per barangay (Ampucao: 107 km²
overlap, 23 consumers). `affected_consumers` is shown as a count.

## Valkey

```text
pairs          mapping, refreshed daily
snapshot       latest footprint + barangays (map)
open:{pair}    start, consumers, feeders
closed:{pair}  sorted set by start: start, end
gaps           sorted set: poll failures and stale payloads
```

AOF persistence on; trim to the retention window. A `SET NX` lock keeps one
poller across instances.

## Uptime

- States: powered, outage, no data. No partial state per pair.
- Uptime % excludes no-data time.
- Resolution is the poll interval; shorter outages are not seen.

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

## Open

- Poll interval and retention window.
- Scheduled outages have no geometry in ADMS: list only, or keep the resolver
  for them.
