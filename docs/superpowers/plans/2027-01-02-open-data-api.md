# Open Data API, step 1: implementation plan

**Goal:** a documented API that covers outage history, places and analytics, without changing what today's users get. MCP is step 2 and reuses the queries built here.

**Branch:** `feat/open-data-api`, from `feat/pause-brownoutba` (it needs `updatesPausedSince` and `unconfirmed`).

## Decisions

- **Library:** Hono with `@hono/zod-openapi` (supports Zod 4). One catch-all TanStack route, `src/routes/api/v1/$.ts`, passes requests to the Hono app. The app stays in the same Worker.
- **Queries are separate from HTTP.** They live in `src/server/open-data/`, take plain inputs and return plain objects. The API calls them now and MCP will later.
- **History, CSV and analytics are BENECO-only** until brownoutba.com gives permission. One allowlist by source type controls this, and it is closed by default. Other utilities get `403 HISTORY_NOT_AVAILABLE` with the reason.
- **Still v1.** Existing addresses, defaults, fields, error codes and cache times do not change.
- **No API keys.** Read-only and public, as now.

## Endpoints (all under `/api/v1`)

| Endpoint | Status | Notes |
|---|---|---|
| `/utilities` | unchanged | gains `historyAvailable` |
| `/outages` | unchanged | `utility`, `period` |
| `/uptime` | unchanged | `utility`, `window`, `pcode` |
| `/outages/history` | new | `utility`, `from`, `to` (Philippine dates, both included), `kind`, `state`, `pcode` (province, city or barangay), `limit` (default 50, max 200), `cursor`, `format=json\|csv` |
| `/places` | new | `q`, `limit` (max 20). Name to PSGC code, level and serving utilities. All utilities: it holds no outage data |
| `/analytics` | new | `utility`, `window=7d\|30d\|90d`. Totals, daily counts, causes, areas and coverage. No heatmap points |
| `/openapi.json` | new | generated from the route schemas |
| `/docs/api` (page) | new | readable docs with examples, data limits and credits |

A history request covers at most 90 days. JSON and CSV have the same fields, including PSGC codes, `placedBy` and whether each area is whole or partial. CSV has one row per outage and is not paged within that range.

## Limits to respect

- Workers Free allows 10 ms CPU per request and D1 Free 5M row reads a day. Measure a 90-day BENECO request in task 3. If it is too slow, lower the maximum to 31 days rather than add infrastructure.
- Rate limiting uses a Worker `ratelimits` binding: 60 requests a minute per IP, returning `429 RATE_LIMITED` with `Retry-After`. Confirm it works on the Free plan first. If the binding is missing, as in local dev, requests go through. IPs are neither stored nor logged.

## Tasks

### 1. Lock today's behavior, then move it to Hono (`backend-engineer`)
- [ ] Add contract tests for the three current endpoints: full JSON shape, headers, errors, `OPTIONS`.
- [ ] Add `hono` and `@hono/zod-openapi`. Create the app and the catch-all route, and register the existing handlers.
- [ ] Remove the three old route files. The contract tests must pass unedited.
- [ ] Unknown `/api/v1/*` addresses return a JSON 404.

### 2. Access rule and places (`backend-engineer`)
- [ ] `historyAvailable(utility)` allowlist. Test: BENECO is allowed, every other utility is refused, and a new source type is refused by default.
- [ ] `/places`, using the existing area search.

### 3. Outage history (`backend-engineer`)
- [ ] History query over the read-only (pause-aware) store and saved placements, newest first.
- [ ] Cursor on start time, kind and ID, so ties are never skipped or repeated.
- [ ] `pcode` matches at all three levels, including whole-city outages for a barangay inside that city.
- [ ] CSV: quoted correctly, and text starting with `=`, `+`, `-` or `@` is made safe for spreadsheets.
- [ ] Unclear areas stay in the results, marked `unresolved`, never dropped silently.
- [ ] Measure CPU time and rows read.

### 4. Analytics and rate limits (`backend-engineer`)
- [ ] `/analytics` from the existing service, with its coverage and gap warnings included.
- [ ] Rate limit, with tests for allowed, limited and missing binding.

### 5. Docs page (`frontend-engineer`)
- [ ] `/docs/api`, built from `openapi.json` with Beacon's own components. No third-party docs script.
- [ ] State plainly: unofficial, outages may be late or missing, brownoutba.com is paused and credited, and not for emergencies.
- [ ] Link it from the footer and About.

### 6. Finish
- [ ] Update README, PRODUCT.md, NOTICE if needed, and LikeC4. Run `pnpm c4:validate`.
- [ ] `pnpm test`, `pnpm biome check`, `pnpm exec tsc --noEmit`, `pnpm build`. Check the Worker size.
- [ ] One `qa-engineer` review. `security-tester` and `accessibility-tester` before release, if the user agrees.
- [ ] No commit, push or deploy without the user's word.

## What could go wrong

1. The current API changes by accident and breaks Aldrich's dashboard. Task 1's contract tests guard this.
2. BrownoutBA history leaks through a new endpoint. The allowlist is checked in the query itself, not only in the route, so MCP gets the same rule.
3. Paging skips or repeats outages when new ones arrive. The cursor is tested with ties and inserts.
4. A long range exceeds the CPU limit. Measured in task 3.

## Decided by the user

CSV ships switched on (BENECO only, like the rest of the history). The maximum range is 90 days.

## Not in this step

MCP, API keys, webhooks or alerts, other utilities' history, and the shared utility-to-Beacon format in `docs/outage-format/`.
