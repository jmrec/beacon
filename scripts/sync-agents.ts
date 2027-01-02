// Usage: pnpm agents:sync [--check]
// Source of truth: .agents/agents/*.md (Antigravity / agy reads these directly).
// Generates .claude/agents/*.md and .codex/agents/*.toml; never edit generated files.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

export interface SyncDirs {
  root: string;
  sourceDir: string;
  claudeDir: string;
  codexDir: string;
}

export const DEFAULT_DIRS: SyncDirs = {
  root: ROOT,
  sourceDir: join(ROOT, ".agents/agents"),
  claudeDir: join(ROOT, ".claude/agents"),
  codexDir: join(ROOT, ".codex/agents"),
};

interface ClaudePolicy {
  model: "claude-sonnet-5-6";
  tools?: readonly string[];
}

interface CodexPolicy {
  sandboxMode?: "read-only";
}

// Claude Code only knows its own tool names. Map each project role explicitly
// instead of forwarding the source tools list (read_file, edit_file, ...).
// Unknown roles fail loudly so a new role cannot silently get the wrong tools.
const CLAUDE_POLICY: Record<string, ClaudePolicy> = {
  "accessibility-tester": { model: "claude-sonnet-5-6", tools: ["Read", "Grep", "Glob", "Bash"] },
  "backend-engineer": { model: "claude-sonnet-5-6" },
  "change-guide": { model: "claude-sonnet-5-6", tools: ["Read", "Grep", "Glob", "Bash"] },
  "frontend-engineer": { model: "claude-sonnet-5-6" },
  "mutation-tester": { model: "claude-sonnet-5-6", tools: ["Read", "Grep", "Glob", "Bash"] },
  "qa-engineer": { model: "claude-sonnet-5-6", tools: ["Read", "Grep", "Glob", "Bash"] },
  "security-tester": { model: "claude-sonnet-5-6", tools: ["Read", "Grep", "Glob", "Bash"] },
};

// No model is set for Codex: subagents inherit the parent session model.
const CODEX_POLICY: Record<string, CodexPolicy> = {
  "accessibility-tester": {},
  "backend-engineer": {},
  "change-guide": { sandboxMode: "read-only" },
  "frontend-engineer": {},
  "mutation-tester": {},
  "qa-engineer": {},
  "security-tester": {},
};

const VALID_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface Agent {
  name: string;
  description: string;
  body: string;
}

export function parseScalar(raw: string, context: string): string | boolean {
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "string") throw new Error(context + ": expected a string");
    return parsed;
  }
  if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) {
    return raw.slice(1, -1).replace(/''/g, "'");
  }
  if (raw === "true") return true;
  if (raw === "false") return false;
  return raw;
}

export function parseAgent(fileName: string, source: string): Agent {
  const lines = source.split("\n");
  if (lines[0] !== "---") throw new Error(fileName + ": missing opening frontmatter delimiter");
  const close = lines.indexOf("---", 1);
  if (close === -1) throw new Error(fileName + ": missing closing frontmatter delimiter");
  const fields = new Map<string, string | boolean | string[]>();
  let listKey: string | null = null;
  for (const line of lines.slice(1, close)) {
    if (line.trim() === "") continue;
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item) {
      if (listKey === null) throw new Error(fileName + ": list item without a key: " + line);
      const current = fields.get(listKey);
      if (!Array.isArray(current)) throw new Error(fileName + ": " + listKey + " is not a list");
      const value = parseScalar(item[1] ?? "", fileName + " " + listKey);
      if (typeof value !== "string") throw new Error(fileName + ": " + listKey + " must contain strings");
      current.push(value);
      continue;
    }
    listKey = null;
    const pair = /^([A-Za-z][A-Za-z0-9_-]*):(?:\s+(.*))?$/.exec(line);
    if (!pair) throw new Error(fileName + ": unsupported frontmatter line: " + line);
    const key = pair[1] ?? "";
    if (fields.has(key)) throw new Error(fileName + ": duplicate frontmatter key: " + key);
    const raw = (pair[2] ?? "").trim();
    if (raw === "") {
      fields.set(key, []);
      listKey = key;
    } else {
      fields.set(key, parseScalar(raw, fileName + " " + key));
    }
  }
  const name = fields.get("name");
  if (typeof name !== "string" || !VALID_NAME.test(name)) {
    throw new Error(fileName + ": frontmatter name must be a kebab-case string");
  }
  const stem = fileName.replace(/\.md$/, "");
  if (name !== stem) {
    throw new Error(fileName + ': frontmatter name "' + name + '" must match the file name "' + stem + '"');
  }
  const description = fields.get("description");
  if (typeof description !== "string" || description.trim() === "") {
    throw new Error(fileName + ": frontmatter description must be a non-empty string");
  }
  const body = lines.slice(close + 1).join("\n");
  if (body.trim() === "") throw new Error(fileName + ": body is empty");
  return { name, description, body };
}

export function renderClaude(agent: Agent): string {
  const policy = CLAUDE_POLICY[agent.name];
  if (!policy) {
    throw new Error(
      "No Claude Code policy for agent \"" + agent.name + "\". Add it to CLAUDE_POLICY in scripts/sync-agents.ts.",
    );
  }
  // JSON double-quoted strings are valid YAML scalars, so descriptions such as
  // "true", "42" or values ending with ":" are never reinterpreted.
  const header = [
    "---",
    "name: " + agent.name,
    "description: " + JSON.stringify(agent.description),
    "model: " + policy.model,
  ];
  if (policy.tools) header.push("tools: " + policy.tools.join(", "));
  header.push("---");
  header.push("<!-- Generated from .agents/agents/" + agent.name + ".md by pnpm agents:sync; do not edit. -->");
  return header.join("\n") + "\n" + agent.body;
}

export function renderCodex(agent: Agent): string {
  const policy = CODEX_POLICY[agent.name];
  if (!policy) {
    throw new Error(
      "No Codex policy for agent \"" + agent.name + "\". Add it to CODEX_POLICY in scripts/sync-agents.ts.",
    );
  }
  const lines = [
    "# Generated from .agents/agents/" + agent.name + ".md by pnpm agents:sync; do not edit.",
    "name = " + JSON.stringify(agent.name),
    "description = " + JSON.stringify(agent.description),
  ];
  if (policy.sandboxMode) lines.push("sandbox_mode = " + JSON.stringify(policy.sandboxMode));
  lines.push("developer_instructions = " + JSON.stringify(agent.body));
  return lines.join("\n") + "\n";
}

export interface Targets {
  agentCount: number;
  claude: Map<string, string>;
  codex: Map<string, string>;
}

export function buildTargets(dirs: SyncDirs = DEFAULT_DIRS): Targets {
  const sourceFiles = readdirSync(dirs.sourceDir)
    .filter((file) => file.endsWith(".md"))
    .sort();
  if (sourceFiles.length === 0) {
    throw new Error("No agent sources found in " + relative(dirs.root, dirs.sourceDir));
  }
  const claude = new Map<string, string>();
  const codex = new Map<string, string>();
  const names = new Set<string>();
  for (const file of sourceFiles) {
    const agent = parseAgent(file, readFileSync(join(dirs.sourceDir, file), "utf8"));
    if (names.has(agent.name)) throw new Error("Duplicate agent name: " + agent.name);
    names.add(agent.name);
    claude.set(agent.name + ".md", renderClaude(agent));
    codex.set(agent.name + ".toml", renderCodex(agent));
  }
  for (const name of Object.keys(CLAUDE_POLICY)) {
    if (!names.has(name)) {
      throw new Error('CLAUDE_POLICY lists "' + name + '", but .agents/agents/' + name + ".md does not exist");
    }
  }
  for (const name of Object.keys(CODEX_POLICY)) {
    if (!names.has(name)) {
      throw new Error('CODEX_POLICY lists "' + name + '", but .agents/agents/' + name + ".md does not exist");
    }
  }
  return { agentCount: sourceFiles.length, claude, codex };
}

// Finder writes .DS_Store into opened folders; it is not a generated agent file.
function entries(dir: string): string[] {
  return existsSync(dir)
    ? readdirSync(dir)
        .filter((file) => file !== ".DS_Store")
        .sort()
    : [];
}

export interface CheckResult {
  agentCount: number;
  claudeCount: number;
  codexCount: number;
  problems: string[];
}

export function checkAgents(dirs: SyncDirs = DEFAULT_DIRS): CheckResult {
  const { agentCount, claude, codex } = buildTargets(dirs);
  const problems: string[] = [];
  const targets: Array<{ dir: string; expected: Map<string, string> }> = [
    { dir: dirs.claudeDir, expected: claude },
    { dir: dirs.codexDir, expected: codex },
  ];
  for (const { dir, expected } of targets) {
    const present = entries(dir);
    const presentSet = new Set(present);
    for (const [file, content] of expected) {
      const path = join(dir, file);
      if (!presentSet.has(file)) {
        problems.push("missing: " + relative(dirs.root, path));
        continue;
      }
      const stat = statSync(path);
      if (!stat.isFile() || readFileSync(path, "utf8") !== content) {
        problems.push("out of date: " + relative(dirs.root, path));
      }
    }
    for (const file of present) {
      if (!expected.has(file)) problems.push("extra: " + relative(dirs.root, join(dir, file)));
    }
  }
  return { agentCount, claudeCount: claude.size, codexCount: codex.size, problems };
}

export interface WriteResult {
  agentCount: number;
  claudeCount: number;
  codexCount: number;
  written: number;
  removed: number;
  removedPaths: string[];
}

export function writeAgents(dirs: SyncDirs = DEFAULT_DIRS): WriteResult {
  const { agentCount, claude, codex } = buildTargets(dirs);
  const targets: Array<{ dir: string; expected: Map<string, string> }> = [
    { dir: dirs.claudeDir, expected: claude },
    { dir: dirs.codexDir, expected: codex },
  ];
  let written = 0;
  let removed = 0;
  const removedPaths: string[] = [];
  for (const { dir, expected } of targets) {
    mkdirSync(dir, { recursive: true });
    for (const file of entries(dir)) {
      if (expected.has(file)) continue;
      const path = join(dir, file);
      if (!statSync(path).isFile()) {
        throw new Error("Refusing to remove non-file entry: " + relative(dirs.root, path));
      }
      rmSync(path);
      removed += 1;
      removedPaths.push(relative(dirs.root, path));
    }
    for (const [file, content] of expected) {
      const path = join(dir, file);
      const exists = existsSync(path);
      if (exists && !statSync(path).isFile()) {
        throw new Error("Refusing to overwrite non-file entry: " + relative(dirs.root, path));
      }
      if (exists && readFileSync(path, "utf8") === content) continue;
      writeFileSync(path, content, "utf8");
      written += 1;
    }
  }
  return {
    agentCount,
    claudeCount: claude.size,
    codexCount: codex.size,
    written,
    removed,
    removedPaths,
  };
}

export interface SyncOutput {
  write(text: string): unknown;
}

export function runSync(
  args: readonly string[] = process.argv.slice(2),
  dirs: SyncDirs = DEFAULT_DIRS,
  out: SyncOutput = process.stdout,
  err: SyncOutput = process.stderr,
): number {
  if (args.length === 0) {
    const result = writeAgents(dirs);
    for (const path of result.removedPaths) out.write("Removed extra: " + path + "\n");
    out.write(
      "Agent sync complete (" +
        result.agentCount +
        " sources): wrote " +
        result.written +
        " files, removed " +
        result.removed +
        " extra files (" +
        result.claudeCount +
        " Claude Code, " +
        result.codexCount +
        " Codex).\n",
    );
    return 0;
  }
  if (args.length === 1 && args[0] === "--check") {
    const result = checkAgents(dirs);
    if (result.problems.length > 0) {
      err.write(
        "Agent sync check failed:\n" +
          result.problems.map((problem) => "  - " + problem).join("\n") +
          "\n\nRun pnpm agents:sync to regenerate, then check again.\n",
      );
      return 1;
    }
    out.write(
      "Agent sync check passed (" +
        result.agentCount +
        " sources: " +
        result.claudeCount +
        " Claude Code, " +
        result.codexCount +
        " Codex).\n",
    );
    return 0;
  }
  err.write("Usage: pnpm agents:sync [--check]\n");
  return 2;
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : undefined;
if (entry === import.meta.url) {
  process.exitCode = runSync(process.argv.slice(2));
}
