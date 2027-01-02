<!-- architecture-docs:start -->
## Architecture docs (LikeC4)

When a change affects routes, providers, server functions, data stores,
external integrations, or deployment, update `docs/architecture/model.c4` or
`docs/architecture/views.c4` in the same turn and run `pnpm c4:validate`.
If the change has no architectural impact, say so explicitly.

The model-agnostic hook lives in `.agents/hooks/likec4-docs/`; every model can
run it directly. Antigravity wires it through `.agents/hooks.json`, Claude Code
wires it through `.claude/settings.json`, and `pnpm c4:check` is the manual/CI
entry point.
<!-- architecture-docs:end -->

## How we work: project agents

Project subagents are defined once in `.agents/agents/*.md` and generated for Claude Code (`.claude/agents/*.md`) and Codex (`.codex/agents/*.toml`) by `pnpm agents:sync`; Antigravity (`agy`) reads `.agents/agents/*.md` directly. Never hand-edit generated files — edit the source, run `pnpm agents:sync`, and check with `pnpm agents:verify` (CI runs `pnpm agents:sync --check`). The main session orchestrates:
it writes each agent a self-contained brief (goal, files it may touch, rules,
what to report), checks results rather than relaying them, and leaves
decisions on scope, naming, dependencies and anything outward-facing (commits,
pushes) to the user.

| Agent | Role | Edits files |
|---|---|---|
| `backend-engineer` | Builds src/outages, src/resolver, src/providers, src/server, scripts | Yes |
| `frontend-engineer` | Builds src/components and src/routes | Yes |
| `qa-engineer` | Reviews non-trivial changes / branches and runs the checks | No |
| `change-guide` | Explains a set of changes to the user | No |
| `mutation-tester` | Plants bugs in a copy to find gaps in the tests | No |
| `security-tester` | Attacks a local copy and server: prompt injection, inputs, secrets in the bundle, XSS | No |
| `accessibility-tester` | Tests pages in a headless browser against WCAG 2.2 AA | No |

- **QA cadence:** run `qa-engineer` once per branch or non-trivial change
  (skip for tiny 1–2 file fixes, docs, or renames where the lead already read
  the diff). Fixes go back to the engineer who wrote it, never to the reviewer.
- **Reviewers never edit.** `qa-engineer`, `change-guide`, and the testers
  report findings only; restrict their tools where the harness allows it. If a
  reviewer needs a shell anyway, the lead checks `git status` before and after
  the review.
- **On demand:** `change-guide` runs when the user asks for a walkthrough, and
  the testers (`mutation-tester`, `security-tester`, `accessibility-tester`)
  run only when the user asks or before a release.
- **Verify claims:** when an engineer says a surviving mutant is equivalent
  (cannot happen), `mutation-tester` checks the reasoning against the code.
- **Testers never touch the working tree.** They work in a throwaway copy, run
  with `BENECO_FEED_FROZEN=true` and mock data, and make no real LLM or BENECO
  calls. If an agent is blocked by a permission, route the work to the agent
  built for it or ask the user; do not work around the block.

## Delegation by tool

### Claude Code

- Subagent definitions: generated `.claude/agents/*.md` (`pnpm agents:sync`; never hand-edit).
- Delegate via the Agent tool naming the project subagent (for example `qa-engineer`).
- Model: `claude-sonnet-5-6` from the generated frontmatter for every role.
- Read-only roles (`qa-engineer`, `change-guide`, `mutation-tester`, `security-tester`, `accessibility-tester`) are restricted to `Read, Grep, Glob, Bash`; the two engineers are unrestricted.
- Hooks: `.claude/settings.json` (LikeC4 PostToolUse on Edit|Write) and `.claude/settings.local.json` (impeccable/shadcn MCP) stay as configured.

### Codex

- Subagent definitions: generated `.codex/agents/*.toml` (`pnpm agents:sync`; never hand-edit).
- Spawn project subagents by name.
- No model is set in the TOML, so subagents inherit the parent session model.
- `change-guide` has `sandbox_mode = "read-only"`.
- Hooks: `.codex/hooks.json` (impeccable) stays; the LikeC4 rule comes from this file's architecture-docs section.

### Antigravity (`agy`)

- Subagent definitions: `.agents/agents/*.md` directly — edit agents only there.
- **Model in Antigravity (`agy`):** invoke native project subagents with `Model: "Gemini Helium (High)"` by default, and `qa-engineer` with `Model: "Gemini Helium (Medium)"` (escalate to `"Gemini Helium (High)"` only for high-risk diffs or a second round), unless the user asks for another model.
- Tool limits come from each source file's `tools:` list.
- Hooks: `.agents/hooks.json` (LikeC4 Stop) and `.agents/hooks/likec4-docs/` stay; `pnpm c4:check` is the manual/CI entry point.

### DeepSeek harness

The following applies only when delegating through the DeepSeek harness:

- **Executor:** `delegate-dsh`
- **Routing & escalation:**
  - **Backend (`backend-engineer`):** `~/.dsh/models/deepseek-v4.1-flash-low.yml` → escalate to `~/.dsh/models/deepseek-v4.1-flash-high.yml`
  - **Frontend (`frontend-engineer`):** `~/.dsh/models/deepseek-v4.1-flash-low.yml` + `--patch ~/.dsh/mcp/shadcn.yml` → escalate to parent session
  - **Code/QA review (`qa-engineer`):** `~/.dsh/models/deepseek-v4.1-flash-low.yml` → escalate to `~/.dsh/models/deepseek-v4.1-flash-high.yml` (or verify directly in the parent session) only for high-risk diffs or unresolved Must-fix rounds
  - **Testers (`mutation-tester`, `security-tester`, `accessibility-tester`):** `~/.dsh/models/deepseek-v4.1-flash-high.yml` (prepare a `mktemp -d` throwaway copy and launch `dsh --profile headless` with `cwd` inside that copy so `dsh`'s sandbox blocks writes to the repo; run with `BENECO_FEED_FROZEN=true` and mock data only; kill dev servers and remove `/tmp` dirs when done; parent verifies `git status` is clean)
- **Escalation trigger:** escalate after 2 failed attempts (stop-loss) or upfront for complex cross-cutting state, concurrency, auth, or security changes.
- **Role rule:** when delegating a project role (`.agents/agents/<role>.md`), instruct the executor to follow that role file directly and not delegate or invoke subagents.
- **Hooks:** LikeC4 runs through the model-agnostic `.agents/hooks/likec4-docs/` hook and the AGENTS.md rule (architecture-docs section above).

### Shared delegation rules

- **Review cadence:** run one whole-branch QA review at the end of a multi-task plan (one review/fix round by default; a second round or escalation to `high`/parent only for unresolved Must-fix/Critical findings), rather than per-task QA loops.
- **Delegate for:** implementation plans, non-trivial edits/refactors, test-fix loops, read-only diff/QA reviews, and throwaway-copy testing (roles: `backend-engineer`, `frontend-engineer`, `qa-engineer`, `mutation-tester`, `security-tester`, `accessibility-tester`)
- **Keep native:** planning, architecture, final diff verification, `change-guide`, and browser/MCP/visual verification

### Good enough: definition of done

Aim for done, not perfect. A change is done when:

1. **It works.** The requested behavior exists; `pnpm test`, `pnpm biome check`
   and `pnpm exec tsc --noEmit` pass.
2. **It can't break production.** No new way for the poller, the map or a
   deploy to fail.
3. **The core is tested.** At least one test per fix or feature that fails
   without it. Not every edge case.
4. **No must-fix from `qa-engineer`.**
5. **Architecture docs are current** (see above).

Not blocking: qa "should fix" items and nits (note them, fix when next in
that code), extra edge-case tests (only for risky logic such as resolver
checks or time math), surviving mutants (one `mutation-tester` pass to find
big gaps, not 100%), and hardening findings (batch them as their own task).

**Stop rule:** one review/fix round, then merge. A second round only for
must-fix findings.

<!-- intent-skills:start -->
# TanStack Intent - before editing files, run the matching guidance command.
tanstackIntent:
  - id: "@tanstack/ai#ai-core"
    run: "pnpm dlx @tanstack/intent@latest load @tanstack/ai#ai-core"
    for: "Entry point for TanStack AI skills. Routes to chat-experience, tool-calling, media-generation, structured-outputs, adapter-configuration, ag-ui-protocol, middleware, locks, custom-backend-integration, and debug-logging, plus the skills shipped by companion packages (@tanstack/ai-persistence, @tanstack/ai-code-mode). Use chat() not streamText(), openaiText() not createOpenAI(), toServerSentEventsResponse() not manual SSE, middleware hooks not onEnd callbacks."
  - id: "@tanstack/ai#ai-core/adapter-configuration"
    run: "pnpm dlx @tanstack/intent@latest load @tanstack/ai#ai-core/adapter-configuration"
    for: "Provider adapter selection and configuration: openaiText, anthropicText, geminiText, ollamaText, grokText, groqText, openRouterText, bedrockText, byteplusText, openaiCompatible. Per-model type safety with modelOptions, reasoning/thinking configuration, runtime adapter switching, extendAdapter() for custom models, createModel(). Generic OpenAI-compatible providers (DeepSeek, Together, Fireworks, etc.) via openaiCompatible({ baseURL, apiKey, models }) from @tanstack/ai-openai/compatible. API key env vars: OPENAI_API_KEY, ANTHROPIC_API_KEY, GOOGLE_API_KEY/GEMINI_API_KEY, XAI_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY, OLLAMA_HOST, BEDROCK_API_KEY (or AWS_BEARER_TOKEN_BEDROCK). BytePlus needs TWO keys: ARK_API_KEY (ModelArk — chat/video/image) and BYTEPLUS_VOICE_API_KEY (Seed Speech — TTS/transcription); neither is a fallback for the other."
  - id: "@tanstack/ai#ai-core/middleware"
    run: "pnpm dlx @tanstack/intent@latest load @tanstack/ai#ai-core/middleware"
    for: "Chat lifecycle middleware hooks: onConfig, onStart, onChunk, onBeforeToolCall, onAfterToolCall, onUsage, onFinish, onAbort, onError. Use for analytics, event firing, tool caching (toolCacheMiddleware), logging, and tracing. Middleware array in chat() config, left-to-right execution order. NOT onEnd/onFinish callbacks on chat() — use middleware."
  - id: "@tanstack/ai#ai-core/structured-outputs"
    run: "pnpm dlx @tanstack/intent@latest load @tanstack/ai#ai-core/structured-outputs"
    for: "Type-safe JSON schema responses from LLMs using outputSchema on chat() and useChat(). Supports Zod, ArkType, and Valibot schemas. The adapter handles provider-specific strategies transparently — never configure structured output at the provider level. Pass stream:true alongside outputSchema for incremental JSON deltas + a completed typed object via the `structured-output.complete` event. Each successfully completed structured-output run adds a typed `StructuredOutputPart` to message history. partial/final derive from the most recent structured-output part after the latest user message. convertSchemaToJsonSchema() for manual schema conversion."
  - id: "@tanstack/react-start#react-start"
    run: "pnpm dlx @tanstack/intent@latest load @tanstack/react-start#react-start"
    for: "React bindings for TanStack Start: createStart, StartClient, StartServer, React-specific imports, re-exports from @tanstack/react-router, full project setup with React, useServerFn hook."
  - id: "@tanstack/react-table#getting-started"
    run: "pnpm dlx @tanstack/intent@latest load @tanstack/react-table#getting-started"
    for: "Create and render a TanStack React Table v9 table with useTable, tableFeatures, stable data and columns, row/header models, and table.FlexRender. Load for a first React table, headless rendering, or when v8 useReactTable examples are producing the wrong setup."
  - id: "@tanstack/router-core#router-core"
    run: "pnpm dlx @tanstack/intent@latest load @tanstack/router-core#router-core"
    for: "Framework-agnostic core concepts for TanStack Router: route trees, createRouter, createRoute, createRootRoute, createRootRouteWithContext, addChildren, Register type declaration, route matching, route sorting, file naming conventions. Entry point for all router skills."
  - id: "@tanstack/router-core#router-core/navigation"
    run: "pnpm dlx @tanstack/intent@latest load @tanstack/router-core#router-core/navigation"
    for: "Link component, useNavigate, Navigate component, router.navigate, ToOptions/NavigateOptions/LinkOptions, from/to relative navigation, activeOptions/activeProps, preloading (intent/viewport/render), preloadDelay, navigation blocking (useBlocker, Block), createLink, linkOptions helper, scroll restoration, MatchRoute."
  - id: "@tanstack/router-core#router-core/not-found-and-errors"
    run: "pnpm dlx @tanstack/intent@latest load @tanstack/router-core#router-core/not-found-and-errors"
    for: "notFound() function, notFoundComponent, defaultNotFoundComponent, notFoundMode (fuzzy/root), errorComponent, CatchBoundary, CatchNotFound, isNotFound, NotFoundRoute (deprecated), route masking (mask option, createRouteMask, unmaskOnReload)."
  - id: "@tanstack/router-core#router-core/search-params"
    run: "pnpm dlx @tanstack/intent@latest load @tanstack/router-core#router-core/search-params"
    for: "validateSearch, search param validation with Zod/Valibot/ArkType adapters, fallback(), search middlewares (retainSearchParams, stripSearchParams), custom serialization (parseSearch, stringifySearch), search param inheritance, loaderDeps for cache keys, reading and writing search params."
  - id: "@tanstack/router-core#router-core/ssr"
    run: "pnpm dlx @tanstack/intent@latest load @tanstack/router-core#router-core/ssr"
    for: "Non-streaming and streaming SSR, RouterClient/RouterServer, renderRouterToString/renderRouterToStream, createRequestHandler, defaultRenderHandler/defaultStreamHandler, HeadContent/Scripts components, head route option (meta/links/styles/scripts), ScriptOnce, automatic loader dehydration/hydration, memory history on server, data serialization, document head management."
  - id: "@tanstack/router-core#router-core/type-safety"
    run: "pnpm dlx @tanstack/intent@latest load @tanstack/router-core#router-core/type-safety"
    for: "Full type inference philosophy (never cast, never annotate inferred values), Register module declaration, from narrowing on hooks and Link, strict:false for shared components, getRouteApi for code-split typed access, addChildren with object syntax for TS perf, LinkProps and ValidateLinkOptions type utilities, as const satisfies pattern."
  - id: "@tanstack/start-client-core#start-core"
    run: "pnpm dlx @tanstack/intent@latest load @tanstack/start-client-core#start-core"
    for: "Core overview for TanStack Start: tanstackStart() Vite plugin, getRouter() factory, root route document shell (HeadContent, Scripts, Outlet), client/server entry points, routeTree.gen.ts, tsconfig configuration. Entry point for all Start skills."
  - id: "@tanstack/start-client-core#start-core/deployment"
    run: "pnpm dlx @tanstack/intent@latest load @tanstack/start-client-core#start-core/deployment"
    for: "Deploy to Cloudflare Workers, Netlify, Vercel, Node.js/Docker, Bun, Railway. Selective SSR (ssr option per route), SPA mode, static prerendering, ISR with Cache-Control headers, SEO and head management."
  - id: "@tanstack/start-client-core#start-core/execution-model"
    run: "pnpm dlx @tanstack/intent@latest load @tanstack/start-client-core#start-core/execution-model"
    for: "Isomorphic-by-default principle, environment boundary functions (createServerFn, createServerOnlyFn, createClientOnlyFn, createIsomorphicFn), ClientOnly component, useHydrated hook, import protection, dead code elimination, environment variable safety (VITE_ prefix, process.env)."
  - id: "@tanstack/start-client-core#start-core/server-functions"
    run: "pnpm dlx @tanstack/intent@latest load @tanstack/start-client-core#start-core/server-functions"
    for: "createServerFn (GET/POST), validator (Zod or function), useServerFn hook, server context utilities (getRequest, getRequestHeader, setResponseHeader, setResponseStatus), error handling (throw errors, redirect, notFound), streaming, FormData handling, file organization (.functions.ts, .server.ts)."
  - id: "@tanstack/start-client-core#start-core/server-routes"
    run: "pnpm dlx @tanstack/intent@latest load @tanstack/start-client-core#start-core/server-routes"
    for: "Server-side API endpoints using the server property on createFileRoute, HTTP method handlers (GET, POST, PUT, DELETE), createHandlers for per-handler middleware, handler context (request, params, context), request body parsing, response helpers, file naming for API routes."
  - id: "@tanstack/table-core#core"
    run: "pnpm dlx @tanstack/intent@latest load @tanstack/table-core#core"
    for: "Use TanStack Table v9 as a headless data-grid state and row-processing engine. Load for first-table architecture, stable data and columns, row numbering with getDisplayIndex, semantic rendering, framework adapter choice, or deciding what Table owns versus the renderer."
  - id: "@tanstack/table-core#table-features"
    run: "pnpm dlx @tanstack/intent@latest load @tanstack/table-core#table-features"
    for: "Register TanStack Table v9 tableFeatures, feature plugins, create*RowModel factories, and function registries in prerequisite order. Load when an option, state slice, or instance API is missing, or when choosing explicit features versus stockFeatures."
  - id: "@tanstack/table-core#typescript"
    run: "pnpm dlx @tanstack/intent@latest load @tanstack/table-core#typescript"
    for: "Preserve TanStack Table v9 inference with createColumnHelper, columns(), tableOptions, tableFeatures, and metaHelper. Load for ColumnDef errors, reusable tables, typed meta, named registries, or unnecessary manual feature generics."
<!-- intent-skills:end -->
