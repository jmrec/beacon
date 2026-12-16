# SRS — Beacon: Public Outage Map for BENECO's Service Area

**Document ID:** BEACON-SRS-001
**Version:** 0.7
**Status:** Draft
**Date:** 2026-12-08
**Authors:** Juan Miguel Recondo

---

## Revision History

| Version | Date       | Changes                                                                 |
| ------- | ---------- | ----------------------------------------------------------------------- |
| 0.1     | 2026-12-08 | Initial draft covering the current BENECO system and the planned uptime page |
| 0.2     | 2026-12-08 | Split compound requirements; added full BENECO endpoint URLs; settled performance targets, WCAG level, audience and uptime page entry points |
| 0.3     | 2026-12-08 | Replaced Valkey with a single SQLite file; history is kept indefinitely instead of trimmed or archived |
| 0.4     | 2026-12-08 | Brought back area-text resolution for BENECO: code matcher first, LLM only for unmatched names, verified in code |
| 0.5     | 2026-12-08 | Dropped Neon and the resolver's reference tools; the gazetteer in the prompt replaces them |
| 0.6     | 2026-12-10 | Dropped the ADMS feed (INT-04, FR-008): its payload has been frozen since 2026-09-02 and nothing used it |
| 0.7     | 2026-12-11 | Uptime page judges each notice per barangay (FR-059 – FR-061): only notices that name the barangay count; unreadable ones are possible outages, not counted |

---

## 1. Introduction

### 1.1 Purpose

This document specifies the software requirements for Beacon, an independent public web application that makes BENECO's (Benguet Electric Cooperative) outage data accessible and easy to understand. It is for the developer of Beacon, for future contributors, and for anyone reviewing the system's scope and behavior. It is written according to ISO/IEC/IEEE 29148:2018.

### 1.2 Scope

Beacon collects BENECO's public outage advisories, attributes each advisory to the barangays served by its feeder, keeps a history of advisories, and presents them:

- on a map that shades affected barangays, cities/municipalities and provinces;
- in a list of advisories grouped by status;
- on an uptime page showing a barangay's power history, feeder by feeder.

The goal is that a resident can tell within seconds whether their area is affected and what state the outage is in.

**In scope:** BENECO's service area (Benguet province, including Baguio City); unscheduled and scheduled advisories; the periods `today`, `this_week` and `last_week`; uptime windows of 24 hours, 7, 30 and 90 days; resolving each advisory's free-text area to barangays (planned).

**Out of scope:** user accounts or logins; push, SMS or email notifications; native mobile apps; any write path into BENECO's systems; crew dispatch, billing or customer-support tools; creating new boundary data.

**Future scope (not specified here):** support for other electric cooperatives through cooperative adapters (see `docs/architecture/target.c4`).

### 1.3 Definitions, Acronyms, and Abbreviations

| Term      | Description                                                                                              |
| --------- | -------------------------------------------------------------------------------------------------------- |
| BENECO    | Benguet Electric Cooperative                                                                             |
| LLM       | Large Language Model                                                                                     |
| PHT       | Philippine Time (UTC+8)                                                                                  |
| PMTiles   | A single-file archive format for map tiles, read with HTTP range requests                                |
| pcode     | Philippine Standard Geographic Code identifier of an administrative area (e.g. `adm4_pcode`)             |
| SQLite    | Embedded SQL database stored in a single file                                                            |
| SRS       | Software Requirements Specification                                                                      |
| WAL       | Write-Ahead Logging; SQLite's journal mode for concurrent reads during writes                            |

### 1.4 References

- ISO/IEC/IEEE 29148:2018 — Systems and software engineering — Life cycle processes — Requirements engineering.
- `PRODUCT.md` — product purpose, users, principles.
- `docs/architecture/design-notes.md` — BENECO polling, attribution, uptime and storage design.
- `docs/architecture/model.c4`, `views.c4`, `deployment.c4`, `target.c4` — LikeC4 architecture model.
- `README.md` and `src/data/about.md` — project overview and disclaimer.
- WCAG 2.2 — Web Content Accessibility Guidelines.

### 1.5 Document Overview

Section 2 describes the product context, functions, users, constraints and assumptions. Section 3 lists the specific requirements: external interfaces, functional, usability, performance and data requirements, design constraints, standards, system attributes and verification. Section 4 holds the traceability matrix, glossary, pending items and additional references.

---

## 2. Overall Description

### 2.1 Product Perspective

Beacon is a self-contained web application that sits between BENECO's public APIs and the public. It is not an official BENECO product. It consists of:

- **Web app** (browser): React 19, TanStack Router and Query, MapLibre GL with boundary tiles from a static PMTiles file, AG Grid for the list, Tailwind and shadcn components.
- **Server**: TanStack Start server functions on Nitro, running in one Node container. A Nitro plugin starts a poller at boot.
- **SQLite database**: one file on the server's volume holding advisories, feeder–barangay pairs, poll gaps and coverage. The current code still uses Valkey (see §2.6).

External systems: BENECO's advisory feeds, BENECO's barangay–feeder mapping, the boundary PMTiles file, and the basemap style. The LLM area resolver, currently dormant, is planned to be used again for BENECO through an LLM provider (OpenAI GPT-6 Luna). The Neon database and the resolver's reference tools are to be removed; the gazetteer in the prompt replaces them.

### 2.2 Product Functions

1. Poll BENECO's unscheduled and scheduled advisories every five minutes and keep their history.
2. Attribute each advisory to feeder–barangay pairs using BENECO's barangay–feeder mapping.
3. Narrow each advisory to the barangays named in its area text: code matcher first, LLM only for names the code cannot match (planned).
4. Link a scheduled advisory to the unscheduled report of the same event so it is shown once.
5. Shade affected administrative areas on a map for a selected period.
6. List advisories by status for the same period, with search and filtering.
7. Drill down from an area to the outages affecting it, and from an outage to its affected areas.
8. Report per-feeder and per-barangay uptime over fixed windows.

### 2.3 User Characteristics

| User Type                 | Skills/Profile                                                                                                                                                   |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Resident / BENECO customer | General public in Benguet and Baguio City. Often on a mobile phone, during an outage or planning around a scheduled one. No technical knowledge assumed. Knows their barangay and municipality by name. |
| Operator / developer       | Deploys and maintains Beacon with Docker Compose. Familiar with TypeScript, SQLite and the LikeC4 docs.                                                         |

Residents are the only target audience. Others (cooperative staff, journalists, other cooperatives' customers) may use Beacon, but the design does not target them.

### 2.4 Constraints

- Beacon shall not present itself as an official BENECO product; it must read as unaffiliated with BENECO and the University of the Cordilleras.
- Beacon depends only on BENECO's public endpoints; it cannot change their format or availability.
- BENECO feed timestamps are in PHT and carry no time zone.
- The boundary data is the existing public administrative boundaries; no new boundary data is created.
- The system has no user accounts and no write path from users.
- Only advisory text (no personal data) is sent to the LLM provider.

### 2.5 Assumptions and Dependencies

- BENECO's `wballoutages.php` and `wbscheduledoutages.php` remain publicly reachable and keep their current fields.
- BENECO's `cwp/barangay.php` remains the source of feeder–barangay pairs (267 barangays, 431 pairs at time of writing).
- An advisory's feeder means every barangay on that feeder may be affected; this over-includes partially affected barangays.
- The boundary PMTiles file at `assets.jmrecondo.com` remains available and keeps its `adm2_pcode`, `adm3_pcode` and `adm4_pcode` attributes.
- Weeks are Monday to Sunday in PHT, matching the feeds' `this_week` and `last_week`.
- When the LLM provider is unavailable, advisories still appear on the map through the feeder fallback (FR-055).

### 2.6 Apportioning of Requirements

| Release        | Requirements                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------------ |
| Current        | FR-001 – FR-009, FR-011 – FR-041 (except FR-028, retired), FR-059 – FR-061, all usability and performance requirements except UR-006 and PR-005 |
| Next (planned) | SQLite store: FR-010, DBR-001 – DBR-010, INT-08 (the current code uses Valkey and deletes history after 90 days) |
| Next (planned) | Area resolution: FR-042 – FR-058, UR-006, PR-005, DBR-011, DBR-012, INT-09. Partly built: the overlay already runs the code matcher on each read and shades only the named barangays when it understands the whole text (FR-044, FR-054), else the feeder (FR-055, not yet marked approximate). No storage, no AI yet. |
| Future         | Multi-cooperative support (out of this document's scope)                                         |

---

## 3. Specific Requirements

### 3.1 External Interfaces

#### INT-01 — BENECO unscheduled advisory feed

**Description:** HTTPS/JSON, `GET https://api.beneco.com.ph/wballoutages.php?period={today|this_week|last_week}&_t={cache-buster}`. Returns `id`, `feeder`, `area`, `cause`, `timeoff`, `timerestored`, `duration`, `status`. Returns an error object instead of `[]` when there are no outages. Configured by `BENECO_UNSCHEDULED_OUTAGE_URL`.

#### INT-02 — BENECO scheduled advisory feed

**Description:** HTTPS/JSON, `GET https://api.beneco.com.ph/wbscheduledoutages.php?period={today|this_week|last_week}&_t={cache-buster}`. Returns `feeder`, `date`, `timeoff`, `timerestored`, `noofcons`, `cancelled`, `purpose`, `areas`. Text fields may contain `<br />` tags or HTML entities. Configured by `BENECO_SCHEDULED_OUTAGE_URL`.

#### INT-03 — BENECO barangay–feeder mapping

**Description:** HTTPS/JSON, `GET https://api.beneco.com.ph/cwp/barangay.php`. Returns `barangayid`, `barangay`, `municipality` and a comma-separated `feeder` list. Configured by `BENECO_BARANGAY_MAPPING_URL`.

#### INT-04 — Removed

Removed in 0.6. BENECO's ADMS outages endpoint is no longer used.

#### INT-05 — Boundary tiles

**Description:** Static PMTiles file (layers `province`, `city`, `barangay`; zoom 0–14) read by the browser over HTTP range requests. Configured by `VITE_BOUNDARY_PMTILES_URL`.

#### INT-06 — Basemap style

**Description:** OpenFreeMap Positron (light) or Dark style, chosen by the active theme, loaded by the browser.

#### INT-07 — Server functions

**Description:** Internal RPC from the web app to the server: `getOutageOverlay({ period })`, `getOutageFeed({ period })`, `getUptime({ window })`. Inputs are validated with Zod.

#### INT-08 — SQLite database file

**Description:** A local SQLite file on the server's persistent volume, opened by the server process only. No network access.

#### INT-09 — LLM provider (planned)

**Description:** OpenAI API, model GPT-6 Luna, called server-side through `@tanstack/ai` with structured output. Configured by `LLM_PROVIDER`, `LLM_MODEL` and `LLM_API_KEY`. Receives the gazetteer as a fixed prompt prefix plus one advisory's unmatched mentions.

### 3.2 Functional Requirements

#### FR-001 — Periodic advisory polling

The system shall fetch the unscheduled and scheduled advisories for the `this_week` and `last_week` periods every five minutes.

- **Priority:** High
- **Dependencies:** INT-01, INT-02
- **Verification Method:** Test

#### FR-002 — Single active poller

The system shall run at most one poll at a time, skipping a scheduled poll while the previous one is still running.

- **Priority:** High
- **Dependencies:** FR-001, INT-08
- **Verification Method:** Test

#### FR-003 — Advisory normalization

The system shall parse each advisory's PHT timestamps into start and end instants.

- **Priority:** High
- **Dependencies:** FR-001
- **Verification Method:** Test

#### FR-004 — Feeder normalization

The system shall normalize each advisory's `feeder` text to a mapping id (for example `Feeder 3A ` to `FEEDER_03A`, `Circuit 2` to `CIRCUIT_02`).

- **Priority:** High
- **Dependencies:** FR-003
- **Verification Method:** Test

#### FR-005 — Advisory storage

The system shall store each fetched advisory that is not yet stored.

- **Priority:** High
- **Dependencies:** FR-001, DBR-001
- **Verification Method:** Test

#### FR-025 — Advisory update in place

The system shall overwrite a stored advisory when its fetched copy differs, so that an ongoing advisory becomes restored in place.

- **Priority:** High
- **Dependencies:** FR-005
- **Verification Method:** Test

#### FR-006 — Poll gap recording

The system shall record an `advisories` gap with the failure time when a period's advisory fetch fails.

- **Priority:** High
- **Dependencies:** FR-001, DBR-003
- **Verification Method:** Test

#### FR-024 — Partial poll storage

The system shall store the advisories of every period fetched successfully in a poll, even when another period's fetch in the same poll fails.

- **Priority:** High
- **Dependencies:** FR-001, FR-005, FR-006
- **Verification Method:** Test

#### FR-007 — Feeder–barangay pair refresh

The system shall refresh the feeder–barangay pairs from INT-03 when the stored pairs are older than 24 hours.

- **Priority:** High
- **Dependencies:** INT-03, DBR-002
- **Verification Method:** Test

#### FR-026 — Pair retention on refresh failure

The system shall keep the previously stored feeder–barangay pairs when a pair refresh fails.

- **Priority:** High
- **Dependencies:** FR-007
- **Verification Method:** Test

#### FR-027 — Mapping gap recording

The system shall record a `mapping` gap with the failure time when a pair refresh fails.

- **Priority:** Medium
- **Dependencies:** FR-007, DBR-003
- **Verification Method:** Test

#### FR-008 — Removed

Removed in 0.6. The ADMS footprint is no longer fetched or stored.

#### FR-009 — Withdrawal of vanished advisories

The system shall mark a stored ongoing advisory as `withdrawn` when it is absent from the feeds after a poll in which every period was fetched successfully.

- **Priority:** High
- **Dependencies:** FR-001, FR-005
- **Verification Method:** Test

#### FR-010 — History retention (planned)

The system shall never delete a stored advisory or gap.

- **Priority:** Medium
- **Dependencies:** DBR-001, DBR-003
- **Verification Method:** Test

> ⚠️ Quality issue: Correct — the current poller deletes completed advisories and gaps after 90 days; until FR-010 is built, that history is lost.

FR-028 (ongoing advisory protection) is retired: FR-010 now covers every advisory.

#### FR-011 — Feeder attribution

The system shall attribute an open advisory to every feeder–barangay pair on its normalized feeder, with scope `partial` and confidence `medium`.

- **Priority:** High
- **Dependencies:** FR-004, FR-007
- **Verification Method:** Test

#### FR-012 — Unresolved areas

The system shall list an advisory's area text as `unresolved` when its feeder has no mapping or when a barangay has no matching boundary pcode.

- **Priority:** High
- **Dependencies:** FR-011, FR-013
- **Verification Method:** Test

#### FR-013 — Barangay crosswalk

The system shall map each BENECO `barangayid` to an `adm4_pcode` in the boundary tiles by matching the (city, barangay) name pair, applying the explicit overrides in `overrides.json`.

- **Priority:** High
- **Dependencies:** INT-03, INT-05
- **Verification Method:** Test

#### FR-014 — Scheduled/unscheduled twin linking

The system shall link an unscheduled advisory to a scheduled advisory as its twin when all of these conditions hold:

1. Both advisories name the same feeder.
2. Their area texts are equal after lower-casing and removing punctuation.
3. The unscheduled advisory started no more than one hour before the scheduled window.
4. The unscheduled advisory ended no more than one hour after the scheduled window; an ongoing one counts as ending now.

- **Priority:** Medium
- **Dependencies:** FR-005
- **Verification Method:** Test

#### FR-029 — Twin hiding

The system shall hide a linked unscheduled twin in every view (list, area sheet, map overlay), showing only the scheduled entry with the twin's id.

- **Priority:** Medium
- **Dependencies:** FR-014
- **Verification Method:** Test

#### FR-015 — Status derivation

The system shall derive each advisory's displayed status from these rules:

1. A cancelled scheduled advisory is `cancelled`.
2. Any other scheduled advisory is `scheduled` before its window, `ongoing` inside it, `completed` after it.
3. An unscheduled advisory is `ongoing` until restored, then `restored`.

- **Priority:** High
- **Dependencies:** FR-003
- **Verification Method:** Test

#### FR-016 — Ongoing shading

The system shall shade each administrative area (barangay, city/municipality, province) that has an ongoing advisory in the selected period as "ongoing".

- **Priority:** High
- **Dependencies:** FR-011, FR-013, FR-015, INT-05
- **Verification Method:** Demonstration

#### FR-030 — Recently restored shading

The system shall shade each administrative area that has an unscheduled advisory restored within the selected period as "recently restored".

- **Priority:** High
- **Dependencies:** FR-016
- **Verification Method:** Demonstration

#### FR-017 — Period selection

The system shall let the user select the period `today`, `this_week` or `last_week`.

- **Priority:** High
- **Dependencies:** None
- **Verification Method:** Demonstration

#### FR-031 — Period in URL

The system shall keep the selected period in the URL search parameters, so that a shared or reloaded link shows the same period.

- **Priority:** Medium
- **Dependencies:** FR-017
- **Verification Method:** Demonstration

#### FR-032 — Shared period

The system shall apply the selected period to both the map and the list.

- **Priority:** High
- **Dependencies:** FR-016, FR-017, FR-018
- **Verification Method:** Demonstration

#### FR-018 — Outage list

The system shall list the selected period's advisories with these columns: status, feeder, area text, start time, restore or end time.

- **Priority:** High
- **Dependencies:** FR-014, FR-015
- **Verification Method:** Demonstration

#### FR-019 — Area drill-down

The system shall open an area sheet listing the advisories that affect an area when the user selects that area on the map.

- **Priority:** High
- **Dependencies:** FR-016
- **Verification Method:** Demonstration

#### FR-033 — Advisory drill-down

The system shall list an advisory's affected sub-areas when the user selects that advisory in the area sheet.

- **Priority:** Medium
- **Dependencies:** FR-019
- **Verification Method:** Demonstration

#### FR-020 — Uptime bars

The system shall compute, for a window of `24h`, `7d`, `30d` or `90d`, per-feeder bars in the states `powered`, `outage` or `no data`.

- **Priority:** Medium
- **Dependencies:** FR-005, FR-006, FR-015
- **Verification Method:** Test

#### FR-034 — Uptime percentage

The system shall compute each feeder's uptime percentage as 1 − downtime ÷ observed time, where observed time excludes no-data time.

- **Priority:** Medium
- **Dependencies:** FR-020
- **Verification Method:** Test

#### FR-041 — Uptime with no observed time

The system shall report a feeder's uptime percentage as null when the window contains no observed time.

- **Priority:** Low
- **Dependencies:** FR-034
- **Verification Method:** Test

#### FR-021 — Unscheduled downtime

The system shall count an unscheduled advisory as downtime from `timeoff` until `timerestored`, or until now while it is ongoing.

- **Priority:** Medium
- **Dependencies:** FR-015
- **Verification Method:** Test

#### FR-035 — Scheduled downtime

The system shall count a non-cancelled scheduled advisory as downtime only within its scheduled window.

- **Priority:** Medium
- **Dependencies:** FR-015
- **Verification Method:** Test

#### FR-036 — Downtime exclusions

The system shall not count a withdrawn advisory, or an advisory whose times contradict each other, as downtime.

- **Priority:** Medium
- **Dependencies:** FR-009, FR-021
- **Verification Method:** Test

#### FR-022 — Uptime page

The system shall provide an uptime page at `/uptime` that shows a selected barangay's power history as one row of bars for the barangay, built from the notices on the feeders that serve it.

- **Priority:** Medium
- **Dependencies:** FR-059, FR-060
- **Verification Method:** Demonstration

#### FR-038 — Barangay search

The uptime page shall let the user find a barangay by searching its name.

- **Priority:** Medium
- **Dependencies:** FR-022
- **Verification Method:** Demonstration

#### FR-039 — Area sheet to uptime link

The area sheet shall link a selected barangay to its view on the uptime page.

- **Priority:** Medium
- **Dependencies:** FR-019, FR-022
- **Verification Method:** Demonstration

#### FR-040 — Uptime to map link

The uptime page shall link a barangay back to that area on the map.

- **Priority:** Low
- **Dependencies:** FR-022
- **Verification Method:** Demonstration

#### FR-023 — Disclaimer

The system shall display a disclaimer stating that Beacon is not affiliated with BENECO or the University of the Cordilleras.

- **Priority:** High
- **Dependencies:** None
- **Verification Method:** Inspection

#### FR-037 — Official source links

The system shall link the disclaimer to BENECO's official channels (website, Facebook page).

- **Priority:** Medium
- **Dependencies:** FR-023
- **Verification Method:** Inspection

#### FR-042 — Area key (planned)

The system shall identify each advisory's area text by a key computed from the normalized area text together with the normalized feeder.

- **Priority:** High
- **Dependencies:** FR-004
- **Verification Method:** Test

#### FR-043 — Resolution reuse (planned)

The system shall reuse the stored resolution for an area key instead of resolving the same key again.

- **Priority:** High
- **Dependencies:** FR-042, DBR-011
- **Verification Method:** Test

#### FR-044 — Code matcher first (planned)

The system shall match each place mention in a new area text against the gazetteer before making any AI call.

- **Priority:** High
- **Dependencies:** FR-042
- **Verification Method:** Test

#### FR-045 — AI only for unmatched mentions (planned)

The system shall send to the LLM only the place mentions that the code matcher could not match.

- **Priority:** High
- **Dependencies:** FR-044, INT-09
- **Verification Method:** Test

#### FR-046 — One advisory per AI call (planned)

The system shall include the unmatched mentions of exactly one area key in each LLM call.

- **Priority:** Medium
- **Dependencies:** FR-045
- **Verification Method:** Test

#### FR-047 — Cacheable gazetteer prefix (planned)

The system shall place the gazetteer at the start of every LLM prompt, unchanged between calls, so that the provider can cache it.

- **Priority:** Medium
- **Dependencies:** FR-045, INT-09
- **Verification Method:** Inspection

#### FR-048 — Check: barangay exists (planned)

The system shall reject an AI-proposed barangay whose pcode is not in the gazetteer.

- **Priority:** High
- **Dependencies:** FR-045
- **Verification Method:** Test

#### FR-049 — Check: correct municipality (planned)

The system shall reject an AI-proposed barangay that does not belong to the municipality named in its mention.

- **Priority:** High
- **Dependencies:** FR-045
- **Verification Method:** Test

#### FR-050 — Check: on the feeder (planned)

The system shall reject an AI-proposed barangay that is not served by the advisory's feeder, when the feeder is mapped.

- **Priority:** High
- **Dependencies:** FR-045, FR-007
- **Verification Method:** Test

#### FR-051 — Check: mention appears in text (planned)

The system shall reject an AI-proposed mention whose text does not appear in the advisory's area text.

- **Priority:** High
- **Dependencies:** FR-045
- **Verification Method:** Test

#### FR-052 — Retry with hint (planned)

The system shall resend a rejected LLM answer's mentions with the failed checks as a hint, up to `LLM_MAX_VALIDATION_RETRIES` times (default 2).

- **Priority:** Medium
- **Dependencies:** FR-048, FR-049, FR-050, FR-051
- **Verification Method:** Test

#### FR-053 — Give up as unresolved (planned)

The system shall mark a mention as unresolved when it still fails a check after the last retry.

- **Priority:** High
- **Dependencies:** FR-052
- **Verification Method:** Test

#### FR-054 — Shade resolved barangays (planned)

The system shall shade only the barangays in an advisory's resolution, instead of every barangay on its feeder, once a resolution exists.

- **Priority:** High
- **Dependencies:** FR-016, FR-043
- **Verification Method:** Demonstration

#### FR-055 — Feeder fallback (planned)

The system shall shade every barangay on the advisory's feeder, marked approximate, while the advisory has no resolution.

- **Priority:** High
- **Dependencies:** FR-011, FR-054
- **Verification Method:** Test

#### FR-056 — AI-matched marking (planned)

The system shall mark a barangay matched by the LLM as AI-matched until its name is added to `aliases.json`.

- **Priority:** Medium
- **Dependencies:** FR-045, FR-054
- **Verification Method:** Demonstration

#### FR-057 — Pending matches list (planned)

The system shall provide a script that lists the AI matches whose names are not yet in `aliases.json`.

- **Priority:** Medium
- **Dependencies:** FR-056
- **Verification Method:** Test

#### FR-058 — Re-match after gazetteer change (planned)

The system shall re-run the code matcher, without AI, on every stored resolution that has unmatched mentions when the gazetteer version changes.

- **Priority:** Medium
- **Dependencies:** FR-044, DBR-012
- **Verification Method:** Test

#### FR-059 — Barangay outage attribution

The system shall count an outage notice as an outage for a barangay only when the code matcher understands the notice's whole area text and the text names that barangay.

- **Priority:** High
- **Dependencies:** FR-044, FR-021, FR-035, FR-036
- **Verification Method:** Test

#### FR-060 — Possible outages

The system shall show an outage notice on one of a barangay's feeders as a "possible outage" for that barangay when the code matcher cannot understand the notice's whole area text. Possible-outage time shall count as neither downtime nor observed time in the barangay's uptime percentage.

- **Priority:** High
- **Dependencies:** FR-059
- **Verification Method:** Test

#### FR-061 — Notices behind the history

The uptime page shall list the notices behind a barangay's history and its planned outages, each labeled in text as naming the barangay (whole or part) or as unclear. Notices that name only other places shall not be listed.

- **Priority:** Medium
- **Dependencies:** FR-059, FR-060
- **Verification Method:** Demonstration

### 3.3 Usability Requirements

#### UR-001

Neither the map legend nor the area shading shall rely on color alone to distinguish "ongoing" from "recently restored" (for example, by pattern, label or icon), so that color-blind users can tell them apart.

#### UR-002

All map, list and area-sheet functions shall be usable on a 360 px wide mobile viewport without horizontal page scrolling.

#### UR-003

The map shall show unresolved area text beside the shaded areas, so that uncertainty is visible rather than hidden.

#### UR-004

The uptime page shall label each bar state in text (tooltip or legend), not by color alone.

#### UR-005

The interface shall support light and dark themes.

#### UR-006

The area sheet shall label each AI-matched or approximate barangay in text, not by color alone.

### 3.4 Performance Requirements

#### PR-001

The home page map shall be interactive within 3 seconds on a mid-range phone over a 4G connection (Lighthouse "Slow 4G" profile).

#### PR-002

The server functions `getOutageOverlay`, `getOutageFeed` shall each respond within 500 ms at the 95th percentile, measured at the server.

#### PR-003

A new or changed advisory in BENECO's feeds shall appear in Beacon within 10 minutes (two poll intervals).

#### PR-004

Switching the period shall keep the previous period's map visible until the new period's data has loaded.

#### PR-005

A poll shall store new advisories before resolving their area text, so that an LLM delay or failure never delays an outage appearing on the map.

### 3.5 Database Requirements

#### DBR-001

Advisories shall be stored in an `advisories` table keyed by kind and advisory id.

#### DBR-006

The `advisories` table shall have an index on start time, so that a time range is read without a full scan.

#### DBR-007

The `advisories` table shall have an index on status, so that ongoing advisories are listed without a full scan.

#### DBR-002

Feeder–barangay pairs shall be stored with the time of their last refresh.

#### DBR-003

Poll gaps shall be stored in a `gaps` table indexed by time.

#### DBR-008

The stored coverage start shall only ever move earlier.

#### DBR-004

The SQLite database file shall live on a persistent volume, in WAL journal mode.

#### DBR-005

When no database file is configured, the server shall use an in-memory store.

#### DBR-009

When the server falls back to the in-memory store, it shall log a warning that history is lost on restart.

#### DBR-010

A copy of the SQLite database file shall be saved off the server at least once a day.

#### DBR-011

Area resolutions shall be stored in an `area_resolutions` table keyed by area key (FR-042).

#### DBR-012

Each stored resolution shall record the gazetteer version it was matched against.

### 3.6 Design Constraints

- TypeScript on TanStack Start (React 19) with Nitro; Vite build; Biome for formatting and linting.
- MapLibre GL with mapcn components; AG Grid Community for the list; Tailwind and shadcn for UI.
- SQLite is the only database; no Postgres, spatial database or spatial queries.
- The LLM gets place names only from the gazetteer in its prompt; it has no database tools.
- The unit of status is a feeder–barangay pair; feeder and barangay views are groupings of pairs.
- The store sits behind the `OutageStore` interface; in-memory and SQLite implementations pass the same contract tests.
- Deployment as one Node 24 container via Docker Compose, with the database file on a volume. Beacon runs as a single server copy; it does not target multiple instances or serverless hosting.
- Architecture changes are recorded in `docs/architecture/*.c4` and validated with `pnpm c4:validate`.

### 3.7 Standards Compliance

- ISO/IEC/IEEE 29148:2018 for this specification.
- WCAG 2.2 level AA for the web interface.

- Philippine Data Privacy Act of 2012 (RA 10173): Beacon processes no personal data; this shall remain true.

### 3.8 System Attributes

| Attribute       | Specification                                                                                                                                                                                                 |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reliability     | A failed fetch never deletes or withdraws data; it records a gap. A crashed server restarts its poller on boot; history survives in the database file. No availability target is committed; the service is run on a best-effort basis. |
| Security        | No user accounts or personal data. Server function inputs are validated with Zod. Secrets come from environment variables and are never shipped to the client (only `VITE_` variables are public). |
| Maintainability | Domain logic (attribution, crosswalk, downtime, uptime, store) is covered by Vitest unit and contract tests. Architecture is documented in LikeC4 and validated in CI. Biome enforces formatting and linting.  |
| Portability     | Runs anywhere Docker Compose runs (Node 24 image, one volume). Works in current evergreen browsers on desktop and mobile.                                                                                    |

### 3.9 Verification

Each requirement above is tagged with one of four verification methods per ISO/IEC/IEEE 29148:

| Method        | When to use                                                      |
| ------------- | ---------------------------------------------------------------- |
| Inspection    | Static check (visual/document review), cheap, no execution       |
| Analysis      | Simulation/calculation when Test is infeasible or unaffordable   |
| Demonstration | Practical run showing behavior qualitatively, no instrumentation |
| Test          | Formal execution with instrumentation, measurable pass/fail      |

- FR-001 – FR-015, FR-020, FR-059, FR-060, FR-021, FR-024 – FR-029, FR-034 – FR-036, FR-041: Vitest tests against fixtures (`src/outages/**/fixtures`) and the in-memory store; store contract tests also run against SQLite.
- FR-016 – FR-019, FR-022, FR-030 – FR-033, FR-038 – FR-040: demonstration in the running app with real or fixture data.
- FR-023, FR-037: inspection of the About page and footer.
- FR-042 – FR-046, FR-048 – FR-053, FR-055, FR-057, FR-058: Vitest tests with a stubbed LLM returning fixed answers, including wrong ones.
- FR-047: inspection of the prompt builder.
- FR-054, FR-056, UR-006: demonstration with a resolved advisory and an AI-matched barangay.
- UR-001, UR-004: inspection with a color-blindness simulator.
- UR-002: demonstration at 360 px viewport width.
- PR-001: Lighthouse run with the mobile "Slow 4G" profile.
- PR-002: server timing logs or load test.
- PR-003: analysis of the poll interval.
- PR-005: test with the LLM stubbed to fail or time out.

### 3.10 Supporting Information

- `docs/architecture/design-notes.md` — attribution rules, twin linking, crosswalk statistics, storage design (Valkey, being replaced by SQLite), uptime rules, payload traps.
- LikeC4 views (`pnpm c4:dev`): context, container, component and deployment views.
- `src/outages/**/fixtures` — real advisory and mapping payloads used in tests.
- Other BENECO GIS endpoints, known but not used by Beacon:
  - `GET https://gis.beneco.com.ph/api/gis/adms/primary-lines?mode=outage&zoom={z}&bbox={minLon},{minLat},{maxLon},{maxLat}` — primary lines (~19 MB for the service area); `adms_energized` is the reliable energized flag.
  - `GET https://gis.beneco.com.ph/api/gis/substations?company=BENECO` — substations.
  - `GET https://gis.beneco.com.ph/api/gis/crew` — crew locations.

---

## 4. Appendices

### 4.1 Traceability Matrix

| User Story                                                                    | Related Requirements                                |
| ----------------------------------------------------------------------------- | --------------------------------------------------- |
| US-01 As a resident, I want to see if my barangay has an outage now           | FR-001, FR-011, FR-013, FR-015, FR-016, FR-030, UR-001, PR-001 |
| US-02 As a resident, I want to know when power is expected back               | FR-003, FR-015, FR-018                              |
| US-03 As a resident, I want to see planned outages for this week              | FR-015, FR-017, FR-018, FR-031, FR-032               |
| US-04 As a resident, I want to see every outage affecting my area             | FR-014, FR-019, FR-029, FR-033, UR-003              |
| US-05 As a resident, I want to see how reliable power has been in my barangay | FR-020, FR-021, FR-022, FR-059, FR-060, FR-061, FR-034, FR-035, FR-036, FR-038, FR-039, FR-040, FR-041, UR-004 |
| US-06 As an operator, I want history to survive restarts and failed fetches   | FR-002, FR-006, FR-024, FR-025, FR-026, FR-027, FR-009, FR-010, DBR-004, DBR-005, DBR-009, DBR-010             |
| US-07 As a resident, I want only the barangays named in the advisory shaded, not the whole feeder | FR-042, FR-044, FR-048 – FR-051, FR-053, FR-054, FR-055, UR-006 |
| US-08 As an operator, I want the AI used only when code cannot match a name | FR-043, FR-045, FR-046, FR-047, FR-057, FR-058, PR-005, DBR-011, DBR-012 |

### 4.2 Glossary

| Term                  | Definition                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------------ |
| Advisory              | One outage notice from BENECO's feeds, either unscheduled or scheduled                           |
| Barangay              | The smallest administrative division in the Philippines                                          |
| Coverage              | The time span for which Beacon has fetched advisories; earlier time is "no data"                 |
| Feeder                | A distribution line from a substation; BENECO advisories name the feeder that is out             |
| Feeder–barangay pair  | One barangay served by one feeder; the unit of outage status                                     |
| Gap                   | A failed or stale fetch; the poll interval before it counts as "no data"                         |
| Twin                  | An unscheduled advisory that reports the same event as a scheduled one                           |
| Area key              | Hash of the normalized area text together with the normalized feeder; one resolution per key      |
| Gazetteer             | Known place names mapped to pcodes: the boundary tiles' barangays, BENECO's mapping and `aliases.json` |
| Mention               | One place named in an advisory's area text                                                        |
| Withdrawn             | An ongoing advisory that disappeared from the feeds; not counted as downtime                     |

### 4.3 Pending Items and Ambiguities

1. Resolved: the uptime page shows one row for the barangay, the notices behind it, and its upcoming planned outages (next 14 days). Before a barangay is chosen it shows only the search. The per-feeder report (FR-020) stays on the server but no page shows it.
2. Scheduled outages have no geometry in ADMS: list-only, or resolve their text.
3. `HEDCOR - Bakun` and `Kayapa Line` advisories have no feeder mapping; they stay as unresolved text.
4. Resolved: every BENECO barangay matches a boundary tile. Suyoc is pinned to Palasaan, Bakakeng Norte/Sur to Bakakeng North, and Sto. Nino-Slaughter Compound to Slaughter House Area (Santo Niño Slaughter).
5. `README.md` and `src/data/about.md` describe the LLM resolving every area. Once area resolution is built they should say: code matcher first, LLM only for unmatched names.
6. The store must move from Valkey to SQLite (FR-010, DBR-001 – DBR-010). The SQLite driver and the backup tool are not chosen.
7. Neon (`src/db.ts`, `drizzle/`, `drizzle.config.ts`, `neon-vite-plugin.ts`, `DATABASE_URL`) is still in the code and must be removed. The resolver's reference tools are already removed.

### 4.4 Additional References

- BENECO official website: https://beneco.com.ph/
- OpenFreeMap: https://openfreemap.org/
- PMTiles specification: https://github.com/protomaps/PMTiles
- SQLite: https://sqlite.org/
