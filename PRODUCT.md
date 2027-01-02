# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
- **Primary:** Residents and businesses across the Philippines checking whether a power outage affects their home, barangay, municipality, or province, when power is expected back, and how reliable their local electric utility is. They are often on a phone, mid-outage or planning around a scheduled one.
- **Secondary:** Civic-data developers, researchers, and partner projects consuming Beacon's read-only `/api/v1` Open Data JSON API (PSGC-mapped utilities, outages, and uptime).

## Product Purpose
Make Philippine power outage data across **133 electric cooperatives and distribution utilities** more accessible and easier to understand. Utility feeds and advisories are fragmented and written as free-text area notices that are hard for the public to interpret. Beacon turns raw advisories into area status summaries, shaded maps, filterable outage lists, barangay power history, and downtime analytics. Success: a resident can tell within seconds whether their area is affected, what state the outage is in, and how often their area loses power.

## Positioning
An independent, public-facing translation and reliability layer over Philippine power outage advisories: free-text areas and feeders become 10-digit PSGC (`Q2_2024`) places a resident recognizes, backed by persistent history and a public Open Data API (`/api/v1`). Not an official utility or government product.

## Operating Context
- System architecture and data flows live in [docs/architecture](docs/architecture/README.md) (LikeC4 model in `docs/architecture/model.c4`).
- Original specification is in [docs/srs/2026-12-08-beacon-outage-map.md](docs/srs/2026-12-08-beacon-outage-map.md) (pre-nationwide expansion).
- Production runs at `https://beacon.jmrecondo.com` (read-only Cloudflare Worker over D1 and pre-sliced R2 geo JSON, with polling and LLM resolution running in GitHub Actions `poll.yml`).

## Capabilities and Constraints
- **Stack:** React 19, TanStack Start/Router/Query/Table/Store, Tailwind CSS, shadcn components, MapLibre GL (PMTiles boundaries), AG Grid, Recharts; Cloudflare Workers + D1 + R2; GitHub Actions poller.
- **Data sources:** Outage data from direct utility feeds (BENECO direct ADMS) and `brownoutba.com` (unscheduled and scheduled); administrative codes and boundaries from PSA / BetterGov `Q2_2024` PSGC and NAMRIA/OCHA administrative boundaries; basemap from OpenFreeMap / OpenStreetMap contributors.
- **Coverage & capability split:** 133 active electric utilities nationwide. BENECO (utility id `beneco`, `beneco-adms` direct feed) has direct ADMS polling (every 5 minutes), feeder–barangay mapping, and optional LLM area fallback. The 132 utilities backed by `brownoutba.com` poll every 15 minutes with rules-only area placement and no feeder mapping. Polling of `brownoutba.com` is paused since 3 January 2027: those utilities keep their history but never show a current status ("ongoing", "restored now" or "no outage").
- **Surfaces:** `/` redirects to `/summary` by default (user-configurable via cookie), alongside `/map` (utility view, feeder view, and `?scope=national`), `/outages`, `/uptime`, `/analytics` (downtime choropleth, HRSL heatmap, causes, daily/hourly charts), `/feeders`, `/utilities`, `/about`, `/docs/api`, and `/api/v1` (`/utilities`, `/outages`, `/outages/history`, `/uptime`, `/places`, `/analytics`, `/openapi.json`). API history, CSV and analytics are BENECO-only until brownoutba.com gives permission. `/mcp` is a read-only MCP server for AI assistants, with four tools (places, current outages, history, uptime) and the same history rule.
- **Geo & open data:** Uses 10-digit `Q2_2024` PSGC codes (PSA / BetterGov), NAMRIA/OCHA PMTiles boundaries, and pre-sliced per-utility JSON + HRSL centroids on R2.
- **Storage & history:** Cloudflare D1 database `beacon-db` bound to the Worker as `DB`; Cloudflare R2 for pre-sliced per-utility geo JSON and nightly D1 backup exports (`beacon-YYYY-MM-DD.sql.gz`, 03:00 PHT); browser `localStorage` for current/pinned areas and preferences. No user accounts or public write paths. History is never deleted, except exact content-equivalent duplicate advisories (and their placements) removed by the poller's id-churn reconciliation or `pnpm dedupe:advisories`. The Worker is read-only over D1 and R2; polling and LLM resolution run in GitHub Actions `poll.yml`.
- **Map semantics:** Ongoing outages vs. recently restored outages within the selected PHT date range, plus labelled AI-matched and feeder-approximate placements.

## Brand Commitments
- The name "Beacon" stays (derived from BENECO; carried over from the University of the Cordilleras capstone project).
- Must read as independent and non-commercial — unaffiliated with, unendorsed by, and unsponsored by any electric cooperative or distribution utility (including BENECO), `brownoutba.com`, `BetterGov.ph`, or the University of the Cordilleras (matching the README disclaimer).

## Evidence on Hand
Real BENECO advisory payloads and resolved outputs are shown in [README.md](README.md). No testimonials, usage metrics, or formal user research exist; do not invent them.

## Product Principles
- **Answer "is my area affected?" first:** Summary and Map lead; outage lists, uptime history, feeders, and analytics support them.
- **Honest about uncertainty:** Confidence, AI-matched labels, feeder-approximate placements, partial coverage, polling gaps, and `unresolved` areas are shown, not hidden.
- **Grounded in real advisories and official codes:** Stick to observed utility advisories and versioned PSGC (`Q2_2024`) reference data; never fabricate reliability figures.
- **Never imply official status.**

## Accessibility & Inclusion
- Status indicators (ongoing, scheduled, restored, power on/outage/possible outage) must not rely on color alone (color-blind safe, targeting WCAG 2.2 AA).
- Mobile web use during active outages (including low-bandwidth / one-handed phone use) is a primary scenario.
