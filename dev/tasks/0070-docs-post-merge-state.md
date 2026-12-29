# Task 0070 — Documentation update after merge and installer reapply

## Goal

Update active documentation after D-34 was merged to `master` and the updated
prompts were applied to the real OpenCode config on 2026-12-28, so docs no
longer claim merge/reinstall are pending. Keep measurement and re-smoke
pending explicitly visible.

Work ONLY in the linked worktree `/tmp/opencode/alh-workflow-adjustments`
(branch `docs/post-merge-adjustments`). Never touch the main worktree's dirty
`core/models.yaml`, the old backup, or the real OpenCode config.

## Scope (allowed paths)

- `README.md`
- `dev/README.md`
- `docs/NEXT-SESSION.md`
- `docs/OPEN-DECISIONS.md`
- `docs/tui-spec.md`
- `dev/tasks/0070-docs-post-merge-state.md`

## Required updates

- Record that dev-0065..dev-0068 were merged to `master` (tip `b07ef01`) and
  prompts were re-applied to `~/.config/opencode/opencode.json` on 2026-12-28
  with external backup
  `.../opencode.json-14a489b771aa/20261228T234910Z-d2a2277d368e.bak` and
  dry-run `changed:false`.
- Update README/dev README/NEXT-SESSION/tui-spec/D-34 state accordingly.
- Keep pending: real before/after context measurement (protocol in
  `dev/probes/0067-orchestrator-shell-context.md`) and native re-smoke in new
  sessions with installed prompts; no invented results.

## Constraints

- Docs-only; no code/tests/prompts/config changes.
- Keep languages/styles per document; no secrets.

## Acceptance

- A1 No stale claim that merge/reinstall of D-34 prompts is pending.
- A2 Pending measurement/re-smoke and dirty `core/models.yaml` preservation
  remain explicit.
- A3 `python3 core/schemas/validate.py`, `bun test` (445 pass), and
  `bun run typecheck` pass; only allowed files changed.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
python3 core/schemas/validate.py
bun test
bun run typecheck
```
