# MCP server, step 2: implementation plan

**Goal:** let AI assistants look up outages through Beacon. Small, read-only and public. It reuses the queries built for the Open Data API (step 1).

**Branch:** `feat/mcp-server`, from `feat/open-data-api`.

## Decisions

- **Library:** `@tanstack/ai-mcp` 1.6.0 (`createMCPServer` from `@tanstack/ai-mcp/server`), the owner's choice. It wraps the official `@modelcontextprotocol/server`.
  - It needs `@tanstack/ai` ^1.17.0, so this branch also updates TanStack AI from 1.13.1 and its adapters, and removes the `openai-base` override, whose reason is gone. All tests passed with the new versions in a trial copy, with no code changes.
  - The area resolver uses TanStack AI too, and its tests use fake AI replies. Run `pnpm resolver:eval` before deploying: it makes paid AI calls, so ask the owner first.
- **Address:** `/mcp`, a TanStack server route in the same Worker. It loads on first use, like the API.
- **Stateless:** `sessions: 'stateless'`, the default. No sessions, no stored data, no sign-in.
- **Same access rule:** history stays BENECO-only through `requireHistory()`. The tools call the query functions, never the store directly.
- **Own request limit:** a second binding, `MCP_LIMITER`, 300 a minute per IP. Hosted assistants may send many people's requests from a few shared addresses, so the API's 60 could block unrelated users. Declare it in both `cloudflare.config.ts` and `wrangler.jsonc`.

## Tools (all marked `readOnlyHint: true`)

| Tool | Input | Returns |
|---|---|---|
| `find_place` | `query` | Up to 20 places: name, level, PSGC code, serving utilities |
| `current_outages` | `utility` and/or `pcode` (at least one) | Ongoing, upcoming and unconfirmed outages |
| `outage_history` | `from`, `to`, `utility` (default BENECO), `kind`, `pcode`, `limit` (default 20, max 50), `cursor` | One page and the total. 90 days at most |
| `uptime` | `utility`, `pcode`, `window` | The same figures as `/uptime`, without the daily bars |

Each answer has short structured data, Philippine times, when the data was last updated, the source credit and a link to the matching Beacon page.

## Rules for answers

- **Never turn "unknown" into "no outage".** If a utility's updates are paused or stale, say so in the answer, including when the list is empty. Say too that BENECO often lists unplanned outages only after power returns.
- Say that Beacon is unofficial and not for emergencies.
- Advisory text comes from other sites. Return it as quoted data in its own field, never in tool descriptions or instructions.
- Errors reuse the API's messages and come back as tool errors. Internal details are never shown.

## Tasks

### 1. Server and tools (`backend-engineer`)
- [x] Update TanStack AI and add `@tanstack/ai-mcp`.
- [ ] Create `src/server/mcp/` and `src/routes/mcp.ts`.
- [ ] Build the four tools on the existing queries. Move shared logic out of the HTTP handlers where needed, with the API contract tests passing unedited.
- [ ] Add `MCP_LIMITER` to both config files. It lets requests through when missing, as the API's does.
- [ ] Tests: each tool, bad input, a non-BENECO history refusal, paused and empty answers, rate limit, `GET` returning 405, browser (CORS) requests.

### 2. Docs (`frontend-engineer` for the page, lead for the rest)
- [ ] Add a short "Use with AI assistants" section to `/docs/api`: the address, the tools, and how to add it to Claude.
- [ ] Update `README.md`, `PRODUCT.md` and LikeC4; run `pnpm c4:validate`.

### 3. Check
- [ ] Run the built Worker locally and call every tool with a real MCP client. Check the compressed Worker size against the 3 MB Free limit.
- [ ] One `qa-engineer` review, then fixes.
- [ ] Ask the user before committing, pushing or deploying.

## Risks

- **CPU:** Workers Free allows 10 ms. History pages are capped at 50 to help. Measure after the first deploy.
- **Database reads:** the whole site shares 5M row reads a day. The limit and the step 1 index keep this low, but 300 a minute is per address, so watch usage after launch.
- **Repeated questions:** MCP calls are `POST`, so Cloudflare does not cache them as it can API replies.

## Not included

Analytics and CSV tools, sign-in, writing or reporting outages, alerts, and the listing of Beacon in MCP directories.
