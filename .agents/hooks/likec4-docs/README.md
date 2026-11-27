# LikeC4 docs hook

Model-agnostic agent hook: any harness or model can call
[`hook.mjs`](./hook.mjs). It detects source changes without a
`docs/architecture/` update and returns a reminder; it does not rewrite the
model.

## Modes

| Mode | Behavior |
| --- | --- |
| `--agent` | Working tree; prints a plain reminder; always exits 0 |
| `--claude` | Same check, emitted as Claude Code `PostToolUse` JSON |
| `--all` | Working tree; exits 1 when docs are stale; validates when docs changed |
| `--staged` | Index only; exits 1 when docs are stale; validates when docs changed |

```bash
node .agents/hooks/likec4-docs/hook.mjs --agent
```

## Adapters

- **AGENTS.md-aware agents** (DSH, Codex, etc.) load the rule from the project
  root [`AGENTS.md`](../../../AGENTS.md).
- **Claude Code** wires the hook through
  [`.claude/settings.json`](../../../.claude/settings.json) after `Edit` /
  `Write`.
- **Manual / CI** uses `pnpm c4:check` (the `--all` mode).

`C4_ALLOW_STALE_DOCS=1` bypasses the failing `--all` / `--staged` modes.

Keep this hook free of `likec4 format`: the formatter rewrites `'''` to `"""`,
which creates noise in the docs diff.
