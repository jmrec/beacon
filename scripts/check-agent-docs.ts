// Usage: pnpm docs:check
// Reads AGENTS.md, PRODUCT.md and .agents/agents/*.md. Reports stale repo paths,
// missing pnpm scripts and machine-specific paths. It only reports: it never writes.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

export interface DocsDirs {
  root: string;
  agentsDir: string;
}

export const DEFAULT_DIRS: DocsDirs = {
  root: ROOT,
  agentsDir: join(ROOT, ".agents/agents"),
};

export type FindingKind = "missing-path" | "missing-script" | "machine-path";

export interface Finding {
  file: string;
  line: number;
  kind: FindingKind;
  value: string;
  message: string;
}

export interface CheckResult {
  docCount: number;
  agentCount: number;
  findings: Finding[];
}

export interface DocsOutput {
  write(text: string): unknown;
}

type AddFinding = (finding: Finding) => void;

const FIXED_DOCS = ["AGENTS.md", "PRODUCT.md"];

// Root files worth checking even when they are missing: a deleted README should
// not silently turn a reference to it into prose.
const ROOT_REF_NAMES = new Set([
  ".agents",
  ".claude",
  ".codex",
  ".cta.json",
  ".devcontainer",
  ".devpodignore",
  ".dockerignore",
  ".env.example",
  ".github",
  ".gitignore",
  ".impeccable",
  ".mcp.json",
  ".superpowers",
  ".vscode",
  "AGENTS.md",
  "Dockerfile",
  "LICENSE",
  "NOTICE",
  "PRODUCT.md",
  "README.md",
  "biome.json",
  "cloudflare.config.ts",
  "components.json",
  "compose.yml",
  "docs",
  "evals",
  "migrations",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "public",
  "scripts",
  "skills-lock.json",
  "src",
  "tsconfig.json",
  "tsr.config.json",
  "vite.config.ts",
  "vitest.config.ts",
  "vitest.shims.d.ts",
  "worker-configuration.d.ts",
  "wrangler.jsonc",
]);

// Build and dependency outputs are commonly absent before a build runs.
const SKIP_ROOT_SEGMENTS = new Set([
  ".output",
  "dist",
  "build",
  "coverage",
  "node_modules",
  ".wrangler",
  ".tanstack",
  ".cache",
  ".vinxi",
]);

// Directories never walked when resolving bare file names.
const SKIP_WALK_DIRS = new Set([
  ...SKIP_ROOT_SEGMENTS,
  ".git",
  ".cloudflare",
  ".tmp",
]);

// Common placeholder path prefixes in docs (for example path/to/file.ts).
// A real project directory with the same name is still checked.
const PLACEHOLDER_ROOT_SEGMENTS = new Set([
  "path",
  "some",
  "your",
  "example",
  "foo",
  "bar",
  "sample",
  "placeholder",
  "demo",
  "my",
  "temp",
]);

// Bare names that end in a known file extension but are not repo paths.
const NON_PATH_BARE_NAMES = new Set([
  "node.js",
  "next.js",
  "nuxt.js",
  "vue.js",
  "react.js",
  "deno.js",
  "bun.js",
  "three.js",
  "express.js",
  "alpine.js",
  "ember.js",
  "angular.js",
  "backbone.js",
  "d3.js",
  "chart.js",
  "process.env",
  "import.meta.env",
]);

function stripUrls(line: string): string {
  return line.replace(/\b(?:https?|ftp):\/\/[^\s\x60'"<>)\]]+/gi, " ");
}

const FILE_EXTENSIONS = new Set([
  "md",
  "mdx",
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "json",
  "jsonc",
  "toml",
  "yml",
  "yaml",
  "c4",
  "css",
  "html",
  "sql",
  "gz",
  "sh",
  "txt",
  "svg",
  "png",
  "jpg",
  "jpeg",
  "webp",
  "ico",
  "xml",
  "csv",
  "db",
  "lock",
  "map",
  "wasm",
  "woff",
  "woff2",
  "ttf",
  "env",
]);

// pnpm built-ins and flags are not package.json scripts.
const PNPM_BUILTINS = new Set([
  "access",
  "add",
  "adduser",
  "approve-builds",
  "audit",
  "bin",
  "bugs",
  "c",
  "cache",
  "cat-file",
  "cat-index",
  "change",
  "ci",
  "clean",
  "clean-install",
  "completion",
  "config",
  "create",
  "dedupe",
  "deploy",
  "deprecate",
  "dislink",
  "dist-tag",
  "dist-tags",
  "dlx",
  "docs",
  "doctor",
  "edit",
  "env",
  "exec",
  "fetch",
  "find",
  "find-hash",
  "get",
  "help",
  "home",
  "i",
  "ic",
  "ignored-builds",
  "import",
  "info",
  "init",
  "install",
  "install-clean",
  "install-test",
  "issues",
  "it",
  "la",
  "lane",
  "licences",
  "licenses",
  "link",
  "list",
  "ll",
  "ln",
  "login",
  "logout",
  "ls",
  "m",
  "multi",
  "outdated",
  "owner",
  "owners",
  "pack",
  "pack-app",
  "patch",
  "patch-commit",
  "patch-remove",
  "peers",
  "ping",
  "pkg",
  "prefix",
  "profile",
  "prune",
  "publish",
  "purge",
  "rb",
  "rebuild",
  "recursive",
  "remove",
  "repo",
  "rm",
  "root",
  "rt",
  "run",
  "run-script",
  "runtime",
  "s",
  "sbom",
  "se",
  "search",
  "self-update",
  "set",
  "set-script",
  "setup",
  "shim",
  "show",
  "ss",
  "stage",
  "star",
  "stars",
  "store",
  "team",
  "token",
  "un",
  "undeprecate",
  "uni",
  "uninstall",
  "unlink",
  "unpublish",
  "unstar",
  "up",
  "update",
  "upgrade",
  "v",
  "version",
  "view",
  "whoami",
  "why",
  "with",
  "xmas",
]);

// Common English words that follow "pnpm" in prose ("pnpm is ...",
// "Use pnpm to ..."), not package scripts.
const PNPM_PROSE_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "been",
  "being",
  "but",
  "by",
  "can",
  "checks",
  "could",
  "creates",
  "did",
  "do",
  "does",
  "executes",
  "for",
  "from",
  "had",
  "handles",
  "has",
  "have",
  "in",
  "includes",
  "installs",
  "into",
  "is",
  "it",
  "its",
  "keeps",
  "manages",
  "may",
  "might",
  "must",
  "not",
  "of",
  "on",
  "or",
  "our",
  "provides",
  "reads",
  "runs",
  "should",
  "supports",
  "that",
  "the",
  "their",
  "them",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "to",
  "use",
  "uses",
  "using",
  "was",
  "we",
  "were",
  "will",
  "with",
  "works",
  "would",
  "writes",
  "you",
  "your",
]);

// pnpm flags that take a value; skip the value when finding the script name.
const PNPM_VALUE_FLAGS = new Set([
  "-C",
  "-F",
  "-c",
  "--changed-files-ignore-pattern",
  "--config",
  "--dir",
  "--filter",
  "--filter-prod",
  "--http-proxy",
  "--https-proxy",
  "--loglevel",
  "--no-proxy",
  "--npmrc-auth-file",
  "--package",
  "--registry",
  "--reporter",
  "--state-dir",
  "--store-dir",
  "--test-pattern",
  "--userconfig",
  "--workspace-concurrency",
  "--workspace-packages",
]);

// Tools commonly invoked as pnpm <binary> in these docs.
const KNOWN_BINARIES = new Set([
  "biome",
  "cf",
  "dsh",
  "eslint",
  "git",
  "likec4",
  "node",
  "npm",
  "npx",
  "playwright",
  "prettier",
  "shadcn",
  "tsc",
  "tsr",
  "tsx",
  "vite",
  "vitest",
  "wrangler",
]);

interface PackageInfo {
  scripts: Set<string>;
  binaries: Set<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readPackageInfo(root: string): PackageInfo {
  const packagePath = join(root, "package.json");
  let raw: string;
  try {
    raw = readFileSync(packagePath, "utf8");
  } catch {
    throw new Error("Cannot read package.json in " + root);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      "Invalid package.json: " + (error instanceof Error ? error.message : String(error)),
    );
  }
  if (!isRecord(parsed)) throw new Error("package.json must contain an object");
  if (!isRecord(parsed.scripts)) throw new Error("package.json is missing a scripts object");
  const scripts = new Set(Object.keys(parsed.scripts));
  const binaries = new Set(KNOWN_BINARIES);
  for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    const dependencies = parsed[field];
    if (!isRecord(dependencies)) continue;
    for (const name of Object.keys(dependencies)) {
      binaries.add(name);
      const slash = name.lastIndexOf("/");
      binaries.add(slash === -1 ? name : name.slice(slash + 1));
    }
  }
  return { scripts, binaries };
}

interface DocSource {
  file: string;
  content: string;
}

function collectDocs(dirs: DocsDirs): DocSource[] {
  const sources: DocSource[] = [];
  for (const file of FIXED_DOCS) {
    let content: string;
    try {
      content = readFileSync(join(dirs.root, file), "utf8");
    } catch {
      throw new Error("Cannot read " + file + " in " + dirs.root);
    }
    sources.push({ file, content });
  }
  if (!existsSync(dirs.agentsDir)) {
    throw new Error("Cannot read agent docs directory " + dirs.agentsDir);
  }
  const agentFiles = readdirSync(dirs.agentsDir)
    .filter((name) => name.endsWith(".md"))
    .sort();
  if (agentFiles.length === 0) {
    throw new Error("No agent docs found in " + dirs.agentsDir);
  }
  for (const name of agentFiles) {
    const path = join(dirs.agentsDir, name);
    sources.push({
      file: relative(dirs.root, path).split(sep).join("/"),
      content: readFileSync(path, "utf8"),
    });
  }
  return sources;
}

function collectBareFileNames(root: string): Set<string> {
  const names = new Set<string>();
  const walk = (dir: string): void => {
    let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIP_WALK_DIRS.has(entry.name)) continue;
        walk(join(dir, entry.name));
      } else if (entry.isFile()) {
        names.add(entry.name);
      }
    }
  };
  walk(root);
  return names;
}

function cleanToken(raw: string): string {
  let token = raw;
  // Markdown link labels arrive wrapped in square brackets.
  if (token.startsWith("[")) token = token.slice(1);
  if (token.endsWith("]")) token = token.slice(0, -1);
  token = token.replace(/[.,;:]+$/g, "");
  // Support path:line and path:start-end suffixes.
  token = token.replace(/:\d+(?:[:\-]\d+)*$/g, "");
  token = token.replace(/[.,;:]+$/g, "");
  return token;
}

function hasRecognizedExtension(lastSegment: string): boolean {
  const dot = lastSegment.lastIndexOf(".");
  if (dot <= 0) return false;
  return FILE_EXTENSIONS.has(lastSegment.slice(dot + 1).toLowerCase());
}

function isBareFileNameCandidate(token: string): boolean {
  if (token.startsWith(".")) return false;
  if (!hasRecognizedExtension(token)) return false;
  return !NON_PATH_BARE_NAMES.has(token.toLowerCase());
}

function checkPathReferences(
  file: string,
  lineNo: number,
  line: string,
  root: string,
  rootEntries: Set<string>,
  bareFileNames: Set<string>,
  add: AddFinding,
): void {
  const tokens = stripUrls(line).match(/[A-Za-z0-9_.$@:+*?<>{}[\]~\/-]+/g) ?? [];
  for (const raw of tokens) {
    const token = cleanToken(raw);
    if (token === "") continue;
    if (token.includes("://")) continue;
    if (/^(?:mailto:|https?:|ftp:)/i.test(token)) continue;
    if (
      token.startsWith("@") ||
      token.startsWith("~") ||
      token.startsWith("$") ||
      token.startsWith("/") ||
      token.startsWith("\\") ||
      token.startsWith("../") ||
      token === "." ||
      token === ".."
    ) {
      continue;
    }
    if (token.includes("\\")) continue;
    if (/[*?<>{}[\]$]|YYYY|MM-DD|\.\.\./.test(token)) continue;
    const relative = token.startsWith("./");
    const withoutDot = relative ? token.slice(2) : token;
    const firstSegment = withoutDot.split("/")[0] ?? "";
    if (SKIP_ROOT_SEGMENTS.has(firstSegment)) continue;
    if (
      !relative &&
      token.includes("/") &&
      PLACEHOLDER_ROOT_SEGMENTS.has(firstSegment.toLowerCase()) &&
      !rootEntries.has(firstSegment)
    ) {
      continue;
    }
    let rel: string;
    if (relative) {
      if (withoutDot === "") continue;
      rel = withoutDot;
    } else if (!token.includes("/")) {
      if (rootEntries.has(token) || ROOT_REF_NAMES.has(token)) {
        rel = token;
      } else if (!isBareFileNameCandidate(token)) {
        continue;
      } else if (bareFileNames.has(token)) {
        continue;
      } else {
        rel = token;
      }
    } else {
      const last = token.slice(token.lastIndexOf("/") + 1);
      const anchored = rootEntries.has(firstSegment);
      const directoryLike = token.endsWith("/");
      if (!anchored && !directoryLike && !hasRecognizedExtension(last)) continue;
      rel = token;
    }
    if (!existsSync(join(root, rel))) {
      add({
        file,
        line: lineNo,
        kind: "missing-path",
        value: token,
        message: 'missing repo path "' + token + '"',
      });
    }
  }
}

function addMissingScripts(
  file: string,
  lineNo: number,
  tokens: string[],
  scripts: Set<string>,
  binaries: Set<string>,
  add: AddFinding,
): void {
  const args: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] ?? "";
    if (token.startsWith("-")) {
      const flag = token.includes("=") ? token.slice(0, token.indexOf("=")) : token;
      if (!token.includes("=") && PNPM_VALUE_FLAGS.has(flag)) i += 1;
      continue;
    }
    args.push(token);
  }
  const first = args[0];
  if (!first) return;
  let script = first;
  let explicitRun = false;
  if (first === "run" || first === "run-script") {
    explicitRun = true;
    const next = args[1];
    if (!next) return;
    script = next;
  }
  if (scripts.has(script)) return;
  if (!explicitRun) {
    if (PNPM_BUILTINS.has(script) || binaries.has(script)) return;
    if (PNPM_PROSE_WORDS.has(script.toLowerCase())) return;
  }
  add({
    file,
    line: lineNo,
    kind: "missing-script",
    value: script,
    message: 'pnpm script "' + script + '" is not in package.json scripts',
  });
}

function checkPnpmScripts(
  file: string,
  lineNo: number,
  line: string,
  packageInfo: PackageInfo,
  add: AddFinding,
): void {
  for (const match of line.matchAll(/\bpnpm\b/g)) {
    const after = line.slice((match.index ?? 0) + match[0].length);
    const tick = after.indexOf("\x60");
    const segment = tick === -1 ? after : after.slice(0, tick);
    if (!/^\s/.test(segment)) continue;
    const tokens = segment
      .split(/\s+/)
      .map((token) => token.replace(/^[("'\x60]+|[)"'\x60.,;:\[\]]+$/g, ""))
      .filter((token) => token !== "");
    if (tokens.length === 0) continue;
    addMissingScripts(file, lineNo, tokens, packageInfo.scripts, packageInfo.binaries, add);
  }
}

function checkMachinePaths(file: string, lineNo: number, line: string, add: AddFinding): void {
  const withoutUrls = stripUrls(line);
  const unixPattern = /(?<![\w.~:-])\/(?:workspaces|Users|home)\/[^\s\x60'")\]},;]*/g;
  for (const match of withoutUrls.matchAll(unixPattern)) {
    const value = (match[0] ?? "").replace(/[.,;:]+$/g, "");
    if (value === "") continue;
    if (
      value.includes("<") ||
      value.includes(">") ||
      value.includes("$") ||
      value.includes("{") ||
      value.includes("}") ||
      value.includes("YYYY") ||
      value.includes("...")
    ) {
      continue;
    }
    add({
      file,
      line: lineNo,
      kind: "machine-path",
      value,
      message: 'machine-specific path "' + value + '"',
    });
  }
  const windowsPattern =
    /(?<![A-Za-z0-9_])(?:[A-Za-z]:[\\/](?:Users|Documents and Settings)[\\/][^\s\x60'")\]},;]*)/gi;
  for (const match of withoutUrls.matchAll(windowsPattern)) {
    const value = (match[0] ?? "").replace(/[.,;:]+$/g, "");
    if (value === "") continue;
    if (
      value.includes("<") ||
      value.includes(">") ||
      value.includes("$") ||
      value.includes("{") ||
      value.includes("}") ||
      value.includes("YYYY") ||
      value.includes("...")
    ) {
      continue;
    }
    add({
      file,
      line: lineNo,
      kind: "machine-path",
      value,
      message: 'machine-specific path "' + value + '"',
    });
  }
}

export function checkDocs(dirs: DocsDirs = DEFAULT_DIRS): CheckResult {
  const sources = collectDocs(dirs);
  const rootEntries = new Set(readdirSync(dirs.root));
  const bareFileNames = collectBareFileNames(dirs.root);
  const packageInfo = readPackageInfo(dirs.root);
  const findings: Finding[] = [];
  const seen = new Set<string>();
  const add: AddFinding = (finding) => {
    const key = [finding.kind, finding.file, String(finding.line), finding.value].join("\u0000");
    if (seen.has(key)) return;
    seen.add(key);
    findings.push(finding);
  };
  for (const source of sources) {
    const lines = source.content.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] ?? "";
      const lineNo = index + 1;
      checkPathReferences(source.file, lineNo, line, dirs.root, rootEntries, bareFileNames, add);
      checkPnpmScripts(source.file, lineNo, line, packageInfo, add);
      checkMachinePaths(source.file, lineNo, line, add);
    }
  }
  return {
    docCount: sources.length,
    agentCount: sources.length - FIXED_DOCS.length,
    findings,
  };
}

export function runDocsCheck(
  args: readonly string[] = process.argv.slice(2),
  dirs: DocsDirs = DEFAULT_DIRS,
  out: DocsOutput = process.stdout,
  err: DocsOutput = process.stderr,
): number {
  if (args.length > 0) {
    err.write("Usage: pnpm docs:check\n");
    return 2;
  }
  let result: CheckResult;
  try {
    result = checkDocs(dirs);
  } catch (error) {
    err.write(
      "Documentation check failed: " + (error instanceof Error ? error.message : String(error)) + "\n",
    );
    return 1;
  }
  if (result.findings.length > 0) {
    err.write(
      "Documentation check failed (" +
        result.findings.length +
        " findings):\n" +
        result.findings.map((finding) => "  " + finding.file + ":" + finding.line + ": " + finding.message).join("\n") +
        "\n",
    );
    return 1;
  }
  out.write(
    "Documentation check passed (" +
      result.docCount +
      " files: AGENTS.md, PRODUCT.md, " +
      result.agentCount +
      " agent docs).\n",
  );
  return 0;
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : undefined;
if (entry === import.meta.url) {
  process.exitCode = runDocsCheck(process.argv.slice(2));
}
