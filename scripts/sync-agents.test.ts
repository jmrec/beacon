import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Agent, SyncDirs } from "./sync-agents.ts";
import {
  checkAgents,
  parseAgent,
  renderClaude,
  renderCodex,
  runSync,
  writeAgents,
} from "./sync-agents.ts";

const ALL_ROLES = [
  "accessibility-tester",
  "backend-engineer",
  "change-guide",
  "frontend-engineer",
  "mutation-tester",
  "qa-engineer",
  "security-tester",
];
const READ_ONLY_ROLES = [
  "accessibility-tester",
  "change-guide",
  "mutation-tester",
  "qa-engineer",
  "security-tester",
];
const ENGINEER_ROLES = ["backend-engineer", "frontend-engineer"];
const tempRoots: string[] = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function makeAgent(name: string, overrides: Partial<Agent> = {}): Agent {
  return {
    name,
    description: "Role for " + name,
    body: "\nYou are " + name + ".",
    ...overrides,
  };
}

function sourceFor(name: string, description = "Role for " + name, body = "You are " + name + "."): string {
  return [
    "---",
    "name: " + name,
    "description: " + JSON.stringify(description),
    "tools:",
    "  - read_file",
    "---",
    "",
    body,
  ].join("\n");
}

function makeFixture(): SyncDirs {
  const root = mkdtempSync(join(tmpdir(), "beacon-sync-test-"));
  tempRoots.push(root);
  const dirs: SyncDirs = {
    root,
    sourceDir: join(root, ".agents/agents"),
    claudeDir: join(root, ".claude/agents"),
    codexDir: join(root, ".codex/agents"),
  };
  mkdirSync(dirs.sourceDir, { recursive: true });
  for (const name of ALL_ROLES) writeFileSync(join(dirs.sourceDir, name + ".md"), sourceFor(name));
  return dirs;
}

function capture(): { stream: { write(text: string): boolean }; text: string } {
  let text = "";
  return {
    stream: {
      write(chunk: string) {
        text += chunk;
        return true;
      },
    },
    get text() {
      return text;
    },
  };
}

describe("parseAgent", () => {
  it("parses quoted frontmatter, lists, and the body", () => {
    const source = [
      "---",
      'name: "qa-engineer"',
      'description: "Reviews: changes"',
      "tools:",
      "  - read_file",
      "  - run_command",
      "---",
      "",
      "Body line.",
      "",
    ].join("\n");
    expect(parseAgent("qa-engineer.md", source)).toEqual({
      name: "qa-engineer",
      description: "Reviews: changes",
      body: "\nBody line.\n",
    });
  });

  it("rejects duplicate frontmatter keys", () => {
    const source = "---\nname: qa-engineer\ndescription: One\nname: qa-engineer\n---\nBody.\n";
    expect(() => parseAgent("qa-engineer.md", source)).toThrow(/duplicate frontmatter key: name/);
  });

  it("rejects a name that does not match the file stem", () => {
    expect(() => parseAgent("qa-engineer.md", sourceFor("backend-engineer"))).toThrow(
      /must match the file name "qa-engineer"/,
    );
  });

  it("rejects an empty body", () => {
    const source = "---\nname: qa-engineer\ndescription: Reviews\n---\n\n   \n";
    expect(() => parseAgent("qa-engineer.md", source)).toThrow(/body is empty/);
  });

  it("rejects missing frontmatter delimiters", () => {
    expect(() => parseAgent("qa-engineer.md", "name: qa-engineer\n---\nBody")).toThrow(
      /missing opening frontmatter delimiter/,
    );
    expect(() => parseAgent("qa-engineer.md", "---\nname: qa-engineer\nBody")).toThrow(
      /missing closing frontmatter delimiter/,
    );
  });

  it("rejects unsupported frontmatter lines", () => {
    const source = "---\nname: qa-engineer\ndescription: Reviews\nnot a pair\n---\nBody.\n";
    expect(() => parseAgent("qa-engineer.md", source)).toThrow(/unsupported frontmatter line/);
  });
});

describe("renderClaude", () => {
  it.each(ALL_ROLES)("keeps model: claude-sonnet-5-6 for %s", (name) => {
    const rendered = renderClaude(makeAgent(name));
    expect(rendered).toMatch(/^---\n/);
    expect(rendered).toContain("\nmodel: claude-sonnet-5-6\n");
    expect(rendered).toContain("name: " + name + "\n");
  });

  it.each(READ_ONLY_ROLES)("restricts %s to Read, Grep, Glob, Bash", (name) => {
    const rendered = renderClaude(makeAgent(name));
    expect(rendered).toContain("\ntools: Read, Grep, Glob, Bash\n");
  });

  it.each(ENGINEER_ROLES)("leaves %s unrestricted with no tools field", (name) => {
    const rendered = renderClaude(makeAgent(name));
    expect(rendered).not.toContain("\ntools:");
  });

  it("marks the file as generated and preserves the body", () => {
    const agent = makeAgent("change-guide", { body: "\nGuide the user through the change.\n" });
    const rendered = renderClaude(agent);
    expect(rendered).toContain(
      "<!-- Generated from .agents/agents/change-guide.md by pnpm agents:sync; do not edit. -->",
    );
    expect(rendered.endsWith(agent.body)).toBe(true);
  });

  it.each(["true", "false", "null", "42", "2026-01-01", "ends with:", "a: b", 'quote " and \\ backslash', "line\nbreak"])(
    "quotes description %j so YAML reads it as a string",
    (description) => {
      const rendered = renderClaude(makeAgent("qa-engineer", { description }));
      const line = rendered.split("\n").find((candidate) => candidate.startsWith("description: ")) ?? "";
      expect(line).toBe("description: " + JSON.stringify(description));
      expect(JSON.parse(line.slice("description: ".length))).toBe(description);
    },
  );

  it("rejects an agent with no Claude Code policy", () => {
    expect(() => renderClaude(makeAgent("unknown-role"))).toThrow(/No Claude Code policy/);
  });
});

describe("renderCodex", () => {
  it.each(ALL_ROLES)("emits the required top-level keys for %s without a model", (name) => {
    const agent = makeAgent(name);
    const rendered = renderCodex(agent);
    const lines = rendered.split("\n");
    expect(lines[0]).toBe("# Generated from .agents/agents/" + name + ".md by pnpm agents:sync; do not edit.");
    expect(rendered).toContain("name = " + JSON.stringify(name) + "\n");
    expect(rendered).toContain("description = " + JSON.stringify(agent.description) + "\n");
    expect(rendered).toContain("developer_instructions = " + JSON.stringify(agent.body) + "\n");
    expect(rendered).not.toMatch(/^model = /m);
  });

  it.each(ALL_ROLES)("sets sandbox_mode = read-only only for change-guide (%s)", (name) => {
    const rendered = renderCodex(makeAgent(name));
    if (name === "change-guide") {
      expect(rendered).toContain('sandbox_mode = "read-only"\n');
    } else {
      expect(rendered).not.toContain("sandbox_mode");
    }
  });

  it("escapes quotes, backslashes, tabs, newlines and unicode in TOML strings", () => {
    const agent = makeAgent("change-guide", {
      description: 'Walk "through": changes\\path',
      body: '\n## Steps\n- "quote" \\ backslash\n\ttab\nUnicode: é — 日本語\n',
    });
    const rendered = renderCodex(agent);
    const descriptionLine = rendered.split("\n").find((line) => line.startsWith("description = ")) ?? "";
    const instructionsLine =
      rendered.split("\n").find((line) => line.startsWith("developer_instructions = ")) ?? "";
    expect(JSON.parse(descriptionLine.slice("description = ".length))).toBe(agent.description);
    expect(JSON.parse(instructionsLine.slice("developer_instructions = ".length))).toBe(agent.body);
    expect(rendered).toContain('\\"quote\\"');
    expect(rendered).toContain("\\n");
    expect(rendered).toContain("\\t");
  });

  it("rejects an agent with no Codex policy", () => {
    expect(() => renderCodex(makeAgent("unknown-role"))).toThrow(/No Codex policy/);
  });
});

describe("checkAgents and writeAgents", () => {
  it("writes 7 Claude Code and 7 Codex files and then checks clean", () => {
    const dirs = makeFixture();
    const written = writeAgents(dirs);
    expect(written).toEqual({
      agentCount: 7,
      claudeCount: 7,
      codexCount: 7,
      written: 14,
      removed: 0,
      removedPaths: [],
    });
    for (const name of ALL_ROLES) {
      const source = sourceFor(name);
      const agent = parseAgent(name + ".md", source);
      expect(readFileSync(join(dirs.claudeDir, name + ".md"), "utf8")).toBe(renderClaude(agent));
      expect(readFileSync(join(dirs.codexDir, name + ".toml"), "utf8")).toBe(renderCodex(agent));
    }
    expect(checkAgents(dirs)).toEqual({
      agentCount: 7,
      claudeCount: 7,
      codexCount: 7,
      problems: [],
    });
  });

  it("reports missing, out-of-date and extra files without writing", () => {
    const dirs = makeFixture();
    writeAgents(dirs);
    const missingPath = join(dirs.claudeDir, "qa-engineer.md");
    const stalePath = join(dirs.codexDir, "change-guide.toml");
    const extraPath = join(dirs.claudeDir, "extra-agent.md");
    rmSync(missingPath);
    writeFileSync(stalePath, readFileSync(stalePath, "utf8") + "stale\n");
    writeFileSync(extraPath, "extra\n");
    const staleContent = readFileSync(stalePath, "utf8");

    const result = checkAgents(dirs);

    expect(result.problems.sort()).toEqual(
      [
        "extra: " + join(".claude", "agents", "extra-agent.md"),
        "missing: " + join(".claude", "agents", "qa-engineer.md"),
        "out of date: " + join(".codex", "agents", "change-guide.toml"),
      ].sort(),
    );
    expect(existsSync(missingPath)).toBe(false);
    expect(readFileSync(stalePath, "utf8")).toBe(staleContent);
    expect(existsSync(extraPath)).toBe(true);
  });

  it("removes extra files and restores missing and out-of-date files", () => {
    const dirs = makeFixture();
    writeAgents(dirs);
    const missingPath = join(dirs.claudeDir, "qa-engineer.md");
    const stalePath = join(dirs.codexDir, "change-guide.toml");
    const extraPath = join(dirs.claudeDir, "extra-agent.md");
    rmSync(missingPath);
    writeFileSync(stalePath, readFileSync(stalePath, "utf8") + "stale\n");
    writeFileSync(extraPath, "extra\n");

    const result = writeAgents(dirs);

    expect(result).toEqual({
      agentCount: 7,
      claudeCount: 7,
      codexCount: 7,
      written: 2,
      removed: 1,
      removedPaths: [join(".claude", "agents", "extra-agent.md")],
    });
    expect(existsSync(extraPath)).toBe(false);
    expect(existsSync(missingPath)).toBe(true);
    expect(checkAgents(dirs).problems).toEqual([]);
  });

  it("ignores .DS_Store while still flagging and removing unknown files", () => {
    const dirs = makeFixture();
    writeAgents(dirs);
    writeFileSync(join(dirs.claudeDir, ".DS_Store"), "finder metadata");
    writeFileSync(join(dirs.codexDir, ".DS_Store"), "finder metadata");
    writeFileSync(join(dirs.codexDir, "notes.txt"), "unknown");

    expect(checkAgents(dirs).problems).toEqual(["extra: " + join(".codex", "agents", "notes.txt")]);
    const result = writeAgents(dirs);
    expect(result).toEqual({
      agentCount: 7,
      claudeCount: 7,
      codexCount: 7,
      written: 0,
      removed: 1,
      removedPaths: [join(".codex", "agents", "notes.txt")],
    });
    expect(existsSync(join(dirs.claudeDir, ".DS_Store"))).toBe(true);
    expect(existsSync(join(dirs.codexDir, ".DS_Store"))).toBe(true);
    expect(existsSync(join(dirs.codexDir, "notes.txt"))).toBe(false);
    expect(checkAgents(dirs).problems).toEqual([]);
  });
});

describe("runSync", () => {
  it("writes, checks, reports problems and usage through the returned exit code", () => {
    const dirs = makeFixture();

    const badArgs = capture();
    const badArgsErr = capture();
    expect(runSync(["--bogus"], dirs, badArgs.stream, badArgsErr.stream)).toBe(2);
    expect(badArgs.text).toBe("");
    expect(badArgsErr.text).toBe("Usage: pnpm agents:sync [--check]\n");

    const writeOut = capture();
    const writeErr = capture();
    expect(runSync([], dirs, writeOut.stream, writeErr.stream)).toBe(0);
    expect(writeErr.text).toBe("");
    expect(writeOut.text).toBe(
      "Agent sync complete (7 sources): wrote 14 files, removed 0 extra files (7 Claude Code, 7 Codex).\n",
    );

    const passOut = capture();
    const passErr = capture();
    expect(runSync(["--check"], dirs, passOut.stream, passErr.stream)).toBe(0);
    expect(passErr.text).toBe("");
    expect(passOut.text).toBe("Agent sync check passed (7 sources: 7 Claude Code, 7 Codex).\n");

    rmSync(join(dirs.claudeDir, "qa-engineer.md"));
    const failOut = capture();
    const failErr = capture();
    expect(runSync(["--check"], dirs, failOut.stream, failErr.stream)).toBe(1);
    expect(failOut.text).toBe("");
    expect(failErr.text).toBe(
      "Agent sync check failed:\n  - missing: " +
        join(".claude", "agents", "qa-engineer.md") +
        "\n\nRun pnpm agents:sync to regenerate, then check again.\n",
    );
  });
});
