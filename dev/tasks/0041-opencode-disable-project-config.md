# Task 0041 — Ignore project-local OpenCode config in role runs

## Goal

Apply the setup hardening item from the review/runtime spec: role runs must
ignore untrusted project-local OpenCode config/plugins/skills by setting
`OPENCODE_DISABLE_PROJECT_CONFIG=1` in the environment passed to the spawned
`opencode run --standalone` process. Per-run managed agent config continues to
come from `OPENCODE_CONFIG_CONTENT` (V2 agents shape from D-27).

## Context

- `src/adapter/run.ts` `runRole` builds `env = {...process.env,
  OPENCODE_CONFIG_CONTENT: JSON.stringify(input.agentConfig)}` and passes it
  to the command runner; `buildRunCommand` already uses `--standalone`.
- Verified on installed OpenCode v2.3.0 with `opencode debug agents
  --standalone` in a temp dir containing `.opencode/agents/probe-agent.md`:
  without the env var the project agent is listed (count 2); with
  `OPENCODE_DISABLE_PROJECT_CONFIG=1` it is absent (count 0). No model call
  was needed; no secret printed.
- `docs/runtime-spec.md` Phase 1 setup and `docs/reviews/consolidated-review.md`
  B-04 require `OPENCODE_DISABLE_PROJECT_CONFIG=1` + managed config for worker
  isolation; the per-run `OPENCODE_CONFIG_CONTENT` remains the managed agent
  config for the private standalone server.

## Scope (allowed paths)

- `src/adapter/run.ts`
- `tests/adapter-run.test.ts`

Do not edit anything else.

## Changes

1. In `runRole`, always set `OPENCODE_DISABLE_PROJECT_CONFIG: "1"` in the
   spawned env, alongside `OPENCODE_CONFIG_CONTENT`. Do not remove/override
   the caller's ability to pass other env vars; keep `OPENCODE_CONFIG_CONTENT`
   and existing behavior otherwise unchanged.
2. Tests (test-first; capture RED before implementation):
   - In the happy-path adapter test, assert the spawned env includes
     `OPENCODE_DISABLE_PROJECT_CONFIG: "1"` and still includes
     `OPENCODE_CONFIG_CONTENT: JSON.stringify(AUDIT_CONFIG)`.
   - Keep all existing tests green.

## Acceptance

- A1 Every `runRole` spawn receives `OPENCODE_DISABLE_PROJECT_CONFIG=1` and
  the per-run `OPENCODE_CONFIG_CONTENT`.
- A2 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass;
  only the allowed files changed; no new dependencies.

## Constraints

- Test-first: add the failing assertion first and record the observed RED.
- Never commit, stage, or push. Never edit outside Scope. Never print secrets.
- No new dependencies.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
python3 core/schemas/validate.py
bun test
bun run typecheck
```

## Handoff (return exactly this)

```text
status: completed | partial | blocked
summary: <what changed and why>
files_changed:
  - <path>: <change>
tdd:
  - RED: <observed failing test>
  - GREEN: <observed pass>
validation:
  - bun test: <result>
  - bun run typecheck: <result>
  - python3 core/schemas/validate.py: <result>
risks:
  - <remaining risk or none>
```
