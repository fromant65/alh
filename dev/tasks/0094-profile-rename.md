# 0094 — Rename harness profiles `sequential`/`parallel` to `deep`/`batch`

## Goal

Rename the two harness profile IDs from `sequential`/`parallel` to `deep`/`batch`
across code, CLI usage/errors, TUI, config, prompt addendum, fixtures, and tests.
Reject legacy profile IDs without aliases; keep the existing
`orchestrator_prompt_addendum` field and path validation for now.

## Scope (allowed paths)

- `src/config/profiles.ts`
- `src/config/validation.ts`
- `src/config/opencode-install.ts`
- `src/config/management.ts`
- `src/cli/config.ts`
- `src/cli/usage.ts`
- `src/config/tui/app.ts` (only if needed; IDs are inherited)
- `core/profiles.yaml`
- `tests/fixtures/core/profiles.yaml`
- `core/opencode/profiles/batch-orchestrator.md` (renamed from `parallel-orchestrator.md`)
- `tests/opencode-install.test.ts`
- `tests/config-cli.test.ts`
- `tests/config-validation.test.ts`
- `tests/config-tui.test.ts`
- `tests/config-yaml-edge.test.ts`
- `tests/tui-robustness.test.ts`
- `dev/tasks/0094-profile-rename.md`

## Non-goals

- No dev-0095 work: no `prompt_addenda` role map, no legacy
  `orchestrator_prompt_addendum` rejection, no new addenda schema.
- No dev-0096 work: no rewrite of batch addendum rules or base prompt
  contradiction fixes.
- No documentation closure (dev-0097); do not update `README.md`,
  `docs/NEXT-SESSION.md`, `docs/OPEN-DECISIONS.md`, `docs/tui-spec.md`, or
  other current docs.
- Do not touch `core/policies/profiles.yaml` or its fixtures: `parallel: 1/4`
  are unrelated local-inference fields.
- Do not touch `core/models.yaml` or local checkout state.
- No real provider/model/network probes, no Docker, no real
  `alh config install-open-code` against `~/.config/opencode`, and no commits
  or `alh gate` runs in this slice.

## Verification

- `bun test` (all tests pass; record pass/fail/expect-call/file counts)
- `bun run typecheck`
- `python3 core/schemas/validate.py`
- `git diff --check`
- `git status --short` and `git diff --stat`
- Grep audit for `sequential|parallel` in `src`, `tests`, `core/profiles.yaml`,
  `tests/fixtures/core/profiles.yaml`, and `core/opencode/profiles`; only
  unrelated uses (legacy-ID rejection tests, parallel delegation/backups,
  local-inference `policies` fields, ledger wording) may remain.
