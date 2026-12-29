# 0095 — Per-role `prompt_addenda` validation and projection

## Goal

Replace the legacy `orchestrator_prompt_addendum` profile field with a strict
per-role `prompt_addenda` mapping keyed by the five installed agent roles
(`orchestrator`, `builder`, `verifier`, `researcher`, `architect`). Validate
paths/files rigorously, reject the legacy field with a migration hint, and
project each addendum only to its matching installed `alh-*` agent. The batch
profile declares the four addenda; `deep` declares none. Create minimal
non-empty placeholder files for the new batch addenda so the config validates
at this slice.

## Scope (allowed paths)

- `core/profiles.yaml`
- `core/opencode/profiles/batch-builder.md`
- `core/opencode/profiles/batch-verifier.md`
- `core/opencode/profiles/batch-researcher.md`
- `src/config/profiles.ts`
- `src/config/validation.ts`
- `src/config/opencode-install.ts`
- `src/config/tui/app.ts`
- `tests/opencode-install.test.ts`
- `tests/config-validation.test.ts`
- `dev/tasks/0095-prompt-addenda.md`

## Non-goals

- No dev-0096 content: no real short batch addenda text, no base prompt
  contradiction fixes, no new content tests beyond minimal placeholders.
- No dev-0097 documentation closure: do not update `README.md`,
  `docs/NEXT-SESSION.md`, `docs/OPEN-DECISIONS.md`, `docs/tui-spec.md`,
  `dev/README.md`, `core/README.md`, or `core/policies/README.md`.
- Do not touch `core/models.yaml` or `core/policies/profiles.yaml`.
- No TUI addenda editing; keep active/model editing and validation behavior.
- No real provider/network/model probes, no Docker, no real
  `alh config install-open-code` against `~/.config/opencode`, and no commits
  or `alh gate` runs in this slice.

## Verification

- `bun test` (all tests pass; record pass/fail/counts)
- `bun run typecheck`
- `python3 core/schemas/validate.py`
- `bun src/cli.ts config validate --core core` (ok, 0 findings)
- `git diff --check`
- `git status --short` and `git diff --stat`
- Grep audit: only legacy-rejection messages/tests mention
  `orchestrator_prompt_addendum`.
