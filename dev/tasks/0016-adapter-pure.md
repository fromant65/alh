# Task 0016 — Adapter pure parts: agent config, command builder, handoff validation (0.6a)

## Goal

Implement the adapter's pure pieces: one OpenCode agent config per role, the
`opencode run` command builder, and handoff validation against `handoff.v1.1`.
No real OpenCode execution in this slice; 0.6b does that.

## Context

- Decisions: `docs/driver-design.md` §5 (D-20): CLI-first, one agent per role,
  `steps = max_steps`, never `--auto`, handoff at `temp_dir/handoff.json`.
- Roles and limits: `core/roles.yaml` (builder 60, verifier 30, researcher 25,
  architect 25; permissions).
- Charters: `core/charters/<role>.md`; the agent prompt is the charter text.
- Handoff schema: `core/schemas/handoff.v1.1.json` + `common.v1.json`.
- OpenCode CLI surface (verified earlier): `opencode run --format json --agent
  <name> --model <provider/model#variant> --session <id> --archived <message>`.

## Scope (allowed paths)

- `src/adapter/agents.ts` (new)
- `src/adapter/command.ts` (new)
- `src/adapter/handoff.ts` (new)
- `src/adapter/schema.ts` (new)
- `tests/adapter.test.ts` (new)

Do not edit anything else.

## API

```ts
// src/adapter/agents.ts
export type HarnessRole = "builder" | "verifier" | "researcher" | "architect";

export interface AgentInput {
  role: HarnessRole;
  charter: string;
  model: string;              // provider/model
  variant?: string;
  steps: number;
  description?: string;
}

export interface AgentConfig {
  description: string;
  mode: "primary";
  model: string;
  variant?: string;
  steps: number;
  permission: { edit: "allow" | "deny"; write: "allow" | "deny";
                bash: "allow" | "deny"; task: "deny" };
  prompt: string;
}

export function buildAgent(role: HarnessRole, input: AgentInput): AgentConfig;
export function buildConfigFragment(agents: Record<string, AgentConfig>): {
  $schema: "https://opencode.ai/config.json";
  agent: Record<string, AgentConfig>;
};

// src/adapter/command.ts
export interface RunCommandInput {
  role: HarnessRole;
  message: string;
  sessionId?: string;
  model?: string;
}
export function buildRunCommand(input: RunCommandInput): string[];

// src/adapter/handoff.ts
export class HandoffInvalidError extends Error {
  constructor(message: string, readonly errors: readonly string[]);
}
export function validateHandoff(value: unknown, schemaDir?: string): Record<string, unknown>;
export function readHandoff(file: string, schemaDir?: string): Record<string, unknown>;
```

## Behavior

### Agents

- Agent names: `harness-builder`, `harness-verifier`, `harness-researcher`,
  `harness-architect`.
- `mode: "primary"` (headless selected agent; 0.6b verifies it works).
- `model` = input model; `variant` only when provided; `steps` = input steps.
- Permissions by role:
  - builder: edit allow, write allow, bash allow, task deny.
  - verifier: edit deny, write deny, bash allow, task deny.
  - researcher: edit deny, write deny, bash allow, task deny.
  - architect: edit deny, write deny, bash deny, task deny.
- `prompt` = charter text; `description` default
  `Harness <role> (local)`.
- `buildConfigFragment` returns the exact OpenCode config shape with the
  `$schema` and `agent` map.

### Command

- Always: `["opencode", "run", "--format", "json", "--agent", `harness-${role}`,
  "--archived", ...]`.
- Add `--session <id>` when provided, `--model <model>` when provided.
- The message is the last argument, as one string.
- Never add `--auto`, `--worktree`, `-w`, or `--continue`.
- The caller sets `cwd` to the worktree.

### Handoff

- `validateHandoff`: Ajv 2020 against `handoff.v1.1.json`, registering
  `common.v1.json` first. Return the value on success; throw
  `HandoffInvalidError` with `instancePath: message` strings on failure.
- `readHandoff`: read the file, parse JSON, validate. Missing/unreadable file or
  invalid JSON -> `HandoffInvalidError`.
- Reject an unknown top-level property (the schema already does).

## Acceptance

- A1 All four agents build with the right permissions, model, steps and prompt;
  no agent allows `task`.
- A2 The config fragment has the OpenCode `$schema` and the `agent` map.
- A3 The command includes `--format json`, the role agent, `--archived`, the
  optional session/model, and the message last; it never includes `--auto`,
  `--worktree`, `-w` or `--continue`.
- A4 `core/examples/builder-handoff.valid.json` and
  `verifier-handoff.valid.json` validate; a handoff missing a required field
  fails with that field in the errors.
- A5 A missing file and malformed JSON raise `HandoffInvalidError`.
- A6 `bun test` and `bun run typecheck` pass; no new dependencies.
- A7 Only the allowed files are added.

## Constraints

- Test-first: write `tests/adapter.test.ts` first, capture the observed RED.
- No real OpenCode calls; no network.
- Never commit, stage, or push.
- Bun APIs or `node:` builtins; Ajv is already installed.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
bun test
bun run typecheck
```

## Handoff

Same format as task 0001.
