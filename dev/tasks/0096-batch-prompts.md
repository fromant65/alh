# 0096 — Batch prompt addenda and base prompt compatibility

## Goal

Write the four short, direct batch-profile addenda and adjust the base
orchestrator/builder prompts so they no longer contradict batch check cadence
or read scope. Prompts only: no new FSM/state tooling.

## Scope (allowed paths)

- `core/opencode/profiles/batch-orchestrator.md`
- `core/opencode/profiles/batch-builder.md`
- `core/opencode/profiles/batch-verifier.md`
- `core/opencode/profiles/batch-researcher.md`
- `core/opencode/orchestrator.md`
- `core/opencode/builder.md`
- `tests/opencode-install.test.ts`
- `dev/tasks/0096-batch-prompts.md`

## Non-goals

- No FSM/state tooling or installer/config code changes; `core/profiles.yaml`,
  `core/roles.yaml`, `core/models.yaml`, and policies stay untouched.
- No dev-0097 documentation closure: do not update `README.md`,
  `docs/NEXT-SESSION.md`, `docs/OPEN-DECISIONS.md`, `docs/tui-spec.md`,
  `dev/README.md`, `core/README.md`, or `core/policies/README.md`.
- Do not remove security/untrusted-input/tool-selection/context-discipline/docs/
  evidence sections from the base prompts.
- No real provider/network/model probes, no Docker, no real
  `alh config install-open-code` against `~/.config/opencode`, and no commits
  or `alh gate` runs in this slice.

## Verification

- `bun test` (all pass; record pass/fail/counts)
- `bun run typecheck`
- `python3 core/schemas/validate.py`
- `bun src/cli.ts config validate --core core` (ok, 0 findings)
- `git diff --check`
- `git status --short` and `git diff --stat`
