# Task 0069 — Documentation closure for native workflow adjustments

## Goal

Update all affected documentation for the workflow adjustments shipped in
dev-0065..dev-0068 (D-34): quality-oriented tool selection, documentation
closure with builder handoff `docs` field, orchestrator shell-context
discipline + measurement protocol, and safe parallel delegation on disjoint
paths. Docs-only slice; no code, tests, prompts, config, or real installer
changes.

Work ONLY in the linked worktree `/tmp/opencode/alh-workflow-adjustments`
(branch `feat/native-workflow-adjustments`). Never touch the main worktree's
dirty `core/models.yaml`, the old backup, or the real OpenCode config.

## Scope (allowed paths)

- `README.md`
- `dev/README.md`
- `docs/NEXT-SESSION.md`
- `docs/OPEN-DECISIONS.md`
- `docs/tui-spec.md`
- `core/README.md`
- `dev/tasks/0069-docs-workflow-adjustments.md`

Nothing else.

## Required updates

- Record D-34 with the four user-requested adjustments, commits
  dev-0065..dev-0068, gate/test state (445 tests / 19 files / 6360 expect
  calls) and pending merge/reinstall/measurement.
- Update README/dev README/tui-spec/core README descriptions of prompts,
  workflow, roles, handoff `docs`, shell context discipline, parallel
  delegation, tests count and dev probes list.
- Update NEXT-SESSION date/state (§2.1, §2.3, §4, §6 item 7, §7, §8): mark
  the prior §6.7–§6.9 observations implemented on the branch, keep merge,
  `alh config install-open-code`, real before/after context measurement and
  re-smoke visibly pending, and state that the real config still carries the
  pre-dev-0065 prompts.
- Preserve all open TODO/ASSUMPTION registries and product decisions; do not
  invent decisions or claim real-session measurement/reinstall was run.

## Constraints

- Docs-only; no code/tests/prompts/config changes.
- Keep language/style per document (English README/dev/tui/core; Spanish
  NEXT-SESSION/OPEN-DECISIONS narrative).
- No network, no local model calls, no secrets.

## Acceptance

- A1 All affected docs describe D-34 behavior and current state accurately,
  including pending merge/reinstall/measurement.
- A2 Open TODO registries remain untouched; no invented decisions.
- A3 `python3 core/schemas/validate.py`, `bun test` (445 pass), and
  `bun run typecheck` pass; only allowed files changed.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
python3 core/schemas/validate.py
bun test
bun run typecheck
```
