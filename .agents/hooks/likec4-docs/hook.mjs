#!/usr/bin/env node
/**
 * Architecture-docs hook for coding agents. Model-agnostic: any harness can
 * invoke this file; the per-harness adapters just choose a mode.
 *
 * Modes:
 *   --all      check the working tree, exit 1 when code changed without docs
 *   --staged   check only the index, exit 1 when code changed without docs
 *   --agent    check the working tree, print a reminder, always exit 0
 *   --claude       same as --agent, emitted as Claude Code PostToolUse JSON
 *   --antigravity  Antigravity Stop hook: reads camelCase JSON from stdin, emits Stop decision JSON
 *
 * The hook cannot author the model for you; it makes stale docs visible to the
 * agent while it is still working.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const C4_DIR = "docs/architecture";
const CODE_PREFIXES = ["src/"];
const CODE_FILES = new Set([
  "package.json",
  "vite.config.ts",
  "tsr.config.json",
  "Dockerfile",
  "compose.yml",
  ".env.example",
]);

const args = process.argv.slice(2);
const mode = args.includes("--antigravity")
  ? "antigravity"
  : args.includes("--claude")
    ? "claude"
    : args.includes("--agent")
      ? "agent"
      : args.includes("--staged")
        ? "staged"
        : "all";
const isAgy = mode === "antigravity";
const checkWorktree = mode !== "staged";
const failOnStale = mode === "all" || mode === "staged";

function emitAgy(obj) {
  console.log(JSON.stringify(obj));
  process.exit(0);
}

let repoRoot = process.cwd();
if (isAgy) {
  let payload = {};
  try {
    const raw = readFileSync(0, "utf8").trim();
    if (raw) payload = JSON.parse(raw);
  } catch {
    payload = {};
  }
  if (
    payload.continuationActive === true ||
    (payload.terminationReason && payload.terminationReason !== "NO_TOOL_CALL")
  ) {
    emitAgy({ decision: "allow" });
  }
  if (typeof payload.cwd === "string" && payload.cwd) {
    repoRoot = payload.cwd;
  }
}

const REMINDER =
  "[likec4] Architecture docs may be stale: source changed without a " +
  "docs/architecture update. Update docs/architecture/model.c4 or views.c4 " +
  "if the system changed, then run `pnpm c4:validate`.";

function git(args) {
  return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" }).trim();
}

function lines(value) {
  return value ? value.split("\n").filter(Boolean) : [];
}

if (!existsSync(join(repoRoot, ".git"))) {
  if (isAgy) emitAgy({ decision: "allow" });
  if (!failOnStale) process.exit(0);
  console.log("[likec4] not a git repository; skipping docs check.");
  process.exit(0);
}

let changed;
try {
  changed = checkWorktree
    ? [
        ...lines(git(["diff", "--name-only", "--cached"])),
        ...lines(git(["diff", "--name-only"])),
        ...lines(git(["ls-files", "--others", "--exclude-standard"])),
      ]
    : lines(git(["diff", "--cached", "--name-only", "--diff-filter=ACMR"]));
} catch (error) {
  if (isAgy) emitAgy({ decision: "allow" });
  console.error(`[likec4] could not read git changes: ${error.message}`);
  process.exit(failOnStale ? 1 : 0);
}

changed = [...new Set(changed)];
if (changed.length === 0) {
  if (isAgy) emitAgy({ decision: "allow" });
  process.exit(0);
}

const docs = changed.filter((file) => file.startsWith(`${C4_DIR}/`));
const code = changed.filter(
  (file) =>
    CODE_PREFIXES.some((prefix) => file.startsWith(prefix)) ||
    CODE_FILES.has(file),
);

if (code.length > 0 && docs.length === 0) {
  if (process.env.C4_ALLOW_STALE_DOCS === "1") {
    if (isAgy) emitAgy({ decision: "allow" });
    process.exit(0);
  }

  if (isAgy) {
    emitAgy({ decision: "continue", reason: REMINDER });
  }

  if (!failOnStale) {
    if (mode === "claude") {
      console.log(
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: "PostToolUse",
            additionalContext: REMINDER,
          },
        }),
      );
    } else {
      console.log(REMINDER);
    }
    process.exit(0);
  }

  console.error("\n[likec4] Code changed without a docs/architecture update.\n");
  for (const file of code.slice(0, 12)) console.error(`  - ${file}`);
  if (code.length > 12) console.error(`  ... and ${code.length - 12} more`);
  console.error(`
Update docs/architecture/model.c4 or views.c4 if the system changed, then
run \`pnpm c4:validate\`. To bypass this check:

  C4_ALLOW_STALE_DOCS=1 pnpm c4:check
`);
  process.exit(1);
}

// Agent modes only need the reminder; validation on every edit is too heavy.
if (isAgy) emitAgy({ decision: "allow" });
if (!failOnStale || docs.length === 0) process.exit(0);

const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

function run(commandArgs) {
  const result = spawnSync(pnpm, commandArgs, { stdio: "inherit" });
  if (result.error) {
    console.error(`[likec4] ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}

// Do not run `likec4 format` here: it rewrites quote style and creates churn.
run(["exec", "likec4", "validate", "--no-layout", C4_DIR]);
