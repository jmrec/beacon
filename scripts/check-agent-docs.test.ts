import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkDocs,
  DEFAULT_DIRS,
  type DocsDirs,
  type DocsOutput,
  runDocsCheck,
} from "./check-agent-docs";

const tempRoots: string[] = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface FixtureOptions {
  files?: Record<string, string | null>;
  dirs?: string[];
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
}

const DEFAULT_FILES: Record<string, string> = {
  "AGENTS.md": "# Agents\n\nRead README.md and run pnpm test.\n",
  "PRODUCT.md": "# Product\n\nSee [docs/guide.md](docs/guide.md).\n",
  ".agents/agents/backend-engineer.md": "# Backend\n\nEdit src/app.ts.\n",
  "README.md": "# Beacon\n",
  "docs/guide.md": "# Guide\n",
  "src/app.ts": "export const ok = true;\n",
};

function createRepo(options: FixtureOptions = {}): { root: string; dirs: DocsDirs } {
  const root = mkdtempSync(join(tmpdir(), "beacon-docs-test-"));
  tempRoots.push(root);
  const scripts = {
    test: "vitest run",
    build: "vite build",
    "agents:sync": "tsx scripts/sync-agents.ts",
    ...options.scripts,
  };
  const packageJson: Record<string, unknown> = { name: "fixture", private: true, scripts };
  if (options.dependencies) packageJson.devDependencies = options.dependencies;
  writeFileSync(join(root, "package.json"), JSON.stringify(packageJson, null, 2));
  const files = { ...DEFAULT_FILES, ...options.files };
  for (const [relativePath, content] of Object.entries(files)) {
    if (content === null) continue;
    const target = join(root, relativePath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  for (const dir of options.dirs ?? []) mkdirSync(join(root, dir), { recursive: true });
  return { root, dirs: { root, agentsDir: join(root, ".agents/agents") } };
}

function capture(): {
  out: DocsOutput;
  err: DocsOutput;
  outText: () => string;
  errText: () => string;
} {
  let outText = "";
  let errText = "";
  return {
    out: {
      write(text: string) {
        outText += text;
        return true;
      },
    },
    err: {
      write(text: string) {
        errText += text;
        return true;
      },
    },
    outText: () => outText,
    errText: () => errText,
  };
}

function snapshotTree(root: string): Record<string, string> {
  const snapshot: Record<string, string> = {};
  const entries = (readdirSync(root, { recursive: true }) as string[]).sort();
  for (const entry of entries) {
    const full = join(root, entry);
    let stat: ReturnType<typeof statSync>;
    try {
      stat = statSync(full);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    snapshot[entry] = String(stat.mtimeMs) + "\n" + readFileSync(full, "utf8");
  }
  return snapshot;
}

describe("checkDocs", () => {
  it("passes for valid docs", () => {
    const { dirs } = createRepo();
    const result = checkDocs(dirs);
    expect(result.findings).toEqual([]);
    expect(result.docCount).toBe(3);
    expect(result.agentCount).toBe(1);
  });

  it("reports a missing root-anchored path with file and line", () => {
    const { dirs } = createRepo({ files: { "PRODUCT.md": "# Product\n\nSee docs/missing.md.\n" } });
    expect(checkDocs(dirs).findings).toEqual([
      {
        file: "PRODUCT.md",
        line: 3,
        kind: "missing-path",
        value: "docs/missing.md",
        message: 'missing repo path "docs/missing.md"',
      },
    ]);
  });

  it("supports ./ paths and path:line suffixes", () => {
    const { dirs } = createRepo({
      files: {
        "AGENTS.md": "# Agents\n\nSee src/app.ts:12 and ./src/missing.ts:3-5.\n",
      },
    });
    const findings = checkDocs(dirs).findings;
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      file: "AGENTS.md",
      line: 3,
      kind: "missing-path",
      value: "./src/missing.ts",
    });
  });

  it("reports missing directories and deduplicates markdown link labels", () => {
    const { dirs } = createRepo({
      files: {
        "PRODUCT.md": "# Product\n\nUse [docs/missing](docs/missing) and src/missing-dir/.\n",
      },
    });
    const findings = checkDocs(dirs).findings;
    expect(findings.map((finding) => finding.value)).toEqual(["docs/missing", "src/missing-dir/"]);
    expect(findings.every((finding) => finding.file === "PRODUCT.md" && finding.line === 3)).toBe(true);
  });

  it("flags missing known root files", () => {
    const { dirs } = createRepo({
      files: {
        "AGENTS.md": "# Agents\n\nSee README.md.\n",
        "README.md": null,
      },
    });
    expect(checkDocs(dirs).findings).toEqual([
      {
        file: "AGENTS.md",
        line: 3,
        kind: "missing-path",
        value: "README.md",
        message: 'missing repo path "README.md"',
      },
    ]);
  });

  it("skips globs, placeholders, routes, URLs, packages, build outputs and harness paths", () => {
    const { dirs } = createRepo({
      files: {
        "AGENTS.md": [
          "# Agents",
          "",
          "Read docs/*.md, src/**/*.ts and .agents/agents/<role>.md.",
          "Placeholders: $SRC/file.ts, src/$DIR/file.ts, docs/beacon-YYYY-MM-DD.sql.gz, src/... .",
          "Routes: /api/v1, /map, /summary, /outages, /map?scope=national.",
          "URLs: https://example.com/docs/missing.md and https://example.com?path=docs/missing.md.",
          "Packages and prose: @tanstack/ai#ai-core, Node.js/Docker, NAMRIA/OCHA, I/O, onEnd/onFinish, path:line.",
          "Runtimes: Node.js, Next.js, process.env and import.meta.env are not files.",
          "Harness: ~/.dsh/models/deepseek-v4.1-flash-low.yml and /tmp/beacon-a11y/.",
          "Build outputs: .output/ and dist/assets/app.js and node_modules/pkg/index.js.",
          "",
        ].join("\n"),
      },
    });
    expect(checkDocs(dirs).findings).toEqual([]);
  });

  it("reports a missing pnpm script with file and line", () => {
    const { dirs } = createRepo({
      files: { "AGENTS.md": "# Agents\n\nRun pnpm missing:script.\n" },
    });
    expect(checkDocs(dirs).findings).toEqual([
      {
        file: "AGENTS.md",
        line: 3,
        kind: "missing-script",
        value: "missing:script",
        message: 'pnpm script "missing:script" is not in package.json scripts',
      },
    ]);
  });

  it("reports missing scripts after pnpm run", () => {
    const { dirs } = createRepo({
      files: { "AGENTS.md": "# Agents\n\nRun pnpm run missing:script.\n" },
    });
    expect(checkDocs(dirs).findings).toEqual([
      {
        file: "AGENTS.md",
        line: 3,
        kind: "missing-script",
        value: "missing:script",
        message: 'pnpm script "missing:script" is not in package.json scripts',
      },
    ]);
  });

  it("does not report built-ins, binaries, flags or declared scripts", () => {
    const { dirs } = createRepo({
      dependencies: { "my-bin": "1.0.0" },
      files: {
        "AGENTS.md": [
          "# Agents",
          "",
          "Run pnpm test, pnpm build, pnpm agents:sync --check and pnpm run test.",
          "Tooling: pnpm dlx @tanstack/intent@latest load @tanstack/ai#ai-core, pnpm exec tsc --noEmit, pnpm biome check, pnpm audit --prod, pnpm install --frozen-lockfile and pnpm my-bin --flag.",
          "Flags: pnpm --filter web test and pnpm -C docs test.",
          "",
        ].join("\n"),
      },
    });
    expect(checkDocs(dirs).findings).toEqual([]);
  });

  it("does not report pnpm built-in commands and aliases", () => {
    const { dirs } = createRepo({
      files: {
        "AGENTS.md": [
          "# Agents",
          "",
          "Aliases: pnpm i, pnpm it, pnpm remove foo, pnpm rm foo, pnpm un foo, pnpm uni foo, pnpm uninstall foo, pnpm view react, pnpm info react, pnpm show react, pnpm v react.",
          "Commands: pnpm m test, pnpm multi test, pnpm recursive test, pnpm c get, pnpm clean, pnpm purge, pnpm prefix, pnpm deploy, pnpm set-script x y, pnpm ss x y, pnpm runtime list, pnpm rt list.",
          "",
        ].join("\n"),
      },
    });
    expect(checkDocs(dirs).findings).toEqual([]);
  });

  it("ignores prose that mentions pnpm without invoking a script", () => {
    const { dirs } = createRepo({
      files: {
        "AGENTS.md": [
          "# Agents",
          "",
          "pnpm is the package manager.",
          "Use pnpm to run the tests.",
          "pnpm installs dependencies and works with Node.js.",
          "",
        ].join("\n"),
      },
    });
    expect(checkDocs(dirs).findings).toEqual([]);
  });

  it("reports start, stop, restart and test when they are not declared as scripts", () => {
    const { root, dirs } = createRepo({
      files: {
        "AGENTS.md": [
          "# Agents",
          "",
          "Run pnpm start.",
          "Run pnpm stop.",
          "Run pnpm restart.",
          "Run pnpm test.",
          "Run pnpm --filter web start.",
          "",
        ].join("\n"),
      },
    });
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ name: "fixture", private: true, scripts: {} }, null, 2),
    );
    expect(checkDocs(dirs).findings).toEqual(
      [
        { line: 3, value: "start" },
        { line: 4, value: "stop" },
        { line: 5, value: "restart" },
        { line: 6, value: "test" },
        { line: 7, value: "start" },
      ].map(({ line, value }) => ({
        file: "AGENTS.md",
        line,
        kind: "missing-script",
        value,
        message: 'pnpm script "' + value + '" is not in package.json scripts',
      })),
    );
  });

  it("does not report start, stop, restart or test when declared as scripts", () => {
    const { dirs } = createRepo({
      scripts: { start: "vite", stop: "true", restart: "true" },
      files: {
        "AGENTS.md": [
          "# Agents",
          "",
          "Run pnpm start, pnpm stop, pnpm restart, pnpm test and pnpm --filter web start.",
          "",
        ].join("\n"),
      },
    });
    expect(checkDocs(dirs).findings).toEqual([]);
  });

  it("reports a missing script after the boolean -w flag", () => {
    const { dirs } = createRepo({
      files: { "AGENTS.md": "# Agents\n\nRun pnpm -w missing.\n" },
    });
    expect(checkDocs(dirs).findings).toEqual([
      {
        file: "AGENTS.md",
        line: 3,
        kind: "missing-script",
        value: "missing",
        message: 'pnpm script "missing" is not in package.json scripts',
      },
    ]);
  });

  it("skips generic placeholder path prefixes", () => {
    const { dirs } = createRepo({
      files: {
        "AGENTS.md": [
          "# Agents",
          "",
          "Edit path/to/file.ts, some/dir/file.md, your/app.ts, example/app.ts, foo/bar.ts and bar/baz.ts.",
          "",
        ].join("\n"),
      },
    });
    expect(checkDocs(dirs).findings).toEqual([]);
  });

  it("still checks real project directories named like placeholders", () => {
    const { dirs } = createRepo({
      files: {
        "some/keep.ts": "export const ok = true;\n",
        "path/existing.ts": "export const ok = true;\n",
        "AGENTS.md": "# Agents\n\nSee some/missing.ts and path/to/missing.ts.\n",
      },
    });
    const findings = checkDocs(dirs).findings;
    expect(findings.map((finding) => finding.value)).toEqual([
      "some/missing.ts",
      "path/to/missing.ts",
    ]);
  });

  it("reports missing bare root files that are not in the allowlist", () => {
    const { dirs } = createRepo({
      files: { "AGENTS.md": "# Agents\n\nSee CONTRIBUTING.md.\n" },
    });
    expect(checkDocs(dirs).findings).toEqual([
      {
        file: "AGENTS.md",
        line: 3,
        kind: "missing-path",
        value: "CONTRIBUTING.md",
        message: 'missing repo path "CONTRIBUTING.md"',
      },
    ]);
  });

  it("checks the full set of root files even when they are deleted", () => {
    const references = [
      "components.json",
      "tsr.config.json",
      "vitest.shims.d.ts",
      "worker-configuration.d.ts",
      "skills-lock.json",
      ".env.example",
    ];
    const { dirs } = createRepo({
      files: { "AGENTS.md": "# Agents\n\nSee " + references.join(", ") + ".\n" },
    });
    const findings = checkDocs(dirs).findings;
    expect(findings.map((finding) => finding.value)).toEqual(references);
  });

  it("resolves bare filenames that exist elsewhere in the repo", () => {
    const { dirs } = createRepo({
      files: {
        "src/routeTree.gen.ts": "export {};\n",
        "AGENTS.md": "# Agents\n\nSee routeTree.gen.ts.\n",
      },
    });
    expect(checkDocs(dirs).findings).toEqual([]);
  });

  it("reports machine-specific paths", () => {
    const { dirs } = createRepo({
      files: {
        "AGENTS.md": [
          "# Agents",
          "",
          "Copy to /workspaces/beacon/AGENTS.md.",
          "Home: /Users/jmrecondo/projects/beacon.",
          "CI: /home/runner/beacon.",
          "Win: C:\\Users\\jm\\beacon.",
          "Win2: C:/Users/jm/beacon.",
          "",
        ].join("\n"),
      },
    });
    const findings = checkDocs(dirs).findings;
    expect(findings).toEqual([
      {
        file: "AGENTS.md",
        line: 3,
        kind: "machine-path",
        value: "/workspaces/beacon/AGENTS.md",
        message: 'machine-specific path "/workspaces/beacon/AGENTS.md"',
      },
      {
        file: "AGENTS.md",
        line: 4,
        kind: "machine-path",
        value: "/Users/jmrecondo/projects/beacon",
        message: 'machine-specific path "/Users/jmrecondo/projects/beacon"',
      },
      {
        file: "AGENTS.md",
        line: 5,
        kind: "machine-path",
        value: "/home/runner/beacon",
        message: 'machine-specific path "/home/runner/beacon"',
      },
      {
        file: "AGENTS.md",
        line: 6,
        kind: "machine-path",
        value: "C:\\Users\\jm\\beacon",
        message: 'machine-specific path "C:\\Users\\jm\\beacon"',
      },
      {
        file: "AGENTS.md",
        line: 7,
        kind: "machine-path",
        value: "C:/Users/jm/beacon",
        message: 'machine-specific path "C:/Users/jm/beacon"',
      },
    ]);
  });

  it("ignores placeholder machine paths, URLs, tilde config and temp paths", () => {
    const { dirs } = createRepo({
      files: {
        "AGENTS.md": [
          "# Agents",
          "",
          "Template paths: /workspaces/<name>, /Users/$USER/beacon, /home/{user}/beacon and C:\\Users\\<name>\\beacon.",
          "URLs: https://example.com/Users/foo and https://example.com/home/runner/beacon.",
          "Harness and scratch: ~/.dsh/models/deepseek-v4.1-flash-low.yml and /tmp/beacon-a11y/.",
          "",
        ].join("\n"),
      },
    });
    expect(checkDocs(dirs).findings).toEqual([]);
  });

  it("is report-only and never writes or creates files", () => {
    const { root, dirs } = createRepo({
      files: {
        "AGENTS.md": "# Agents\n\nSee docs/missing.md and /workspaces/beacon, then run pnpm missing:script.\n",
      },
    });
    const before = snapshotTree(root);
    const result = checkDocs(dirs);
    expect(result.findings.length).toBe(3);
    expect(snapshotTree(root)).toEqual(before);
  });

  it("reports findings through runDocsCheck and returns exit code 1", () => {
    const { root, dirs } = createRepo({
      files: { "AGENTS.md": "# Agents\n\nSee docs/missing.md.\n" },
    });
    const before = snapshotTree(root);
    const streams = capture();
    const code = runDocsCheck([], dirs, streams.out, streams.err);
    expect(code).toBe(1);
    expect(streams.outText()).toBe("");
    expect(streams.errText()).toContain("Documentation check failed (1 findings)");
    expect(streams.errText()).toContain("AGENTS.md:3: missing repo path \"docs/missing.md\"");
    expect(snapshotTree(root)).toEqual(before);
  });

  it("prints a summary and returns exit code 0 when docs pass", () => {
    const { dirs } = createRepo();
    const streams = capture();
    const code = runDocsCheck([], dirs, streams.out, streams.err);
    expect(code).toBe(0);
    expect(streams.errText()).toBe("");
    expect(streams.outText()).toBe(
      "Documentation check passed (3 files: AGENTS.md, PRODUCT.md, 1 agent docs).\n",
    );
  });

  it("rejects unexpected CLI arguments without touching docs", () => {
    const { root, dirs } = createRepo();
    const before = snapshotTree(root);
    const streams = capture();
    const code = runDocsCheck(["--fix"], dirs, streams.out, streams.err);
    expect(code).toBe(2);
    expect(streams.outText()).toBe("");
    expect(streams.errText()).toBe("Usage: pnpm docs:check\n");
    expect(snapshotTree(root)).toEqual(before);
  });

  it("passes on the repository's current docs", () => {
    const agentDocs = readdirSync(DEFAULT_DIRS.agentsDir).filter((name) => name.endsWith(".md"));
    const result = checkDocs(DEFAULT_DIRS);
    expect(result.findings).toEqual([]);
    expect(result.agentCount).toBe(agentDocs.length);
    expect(result.docCount).toBe(agentDocs.length + 2);
  });
});
