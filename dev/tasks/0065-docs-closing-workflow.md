# Task 0065 — Documentation closure stage and builder handoff docs field

## Goal

Implement the pending documentation-closing adjustment from
`docs/NEXT-SESSION.md` §6.8 in the native agent workflow:

- add an explicit documentation closure step to the orchestrator workflow
  after verification and before the final response;
- add a `docs` field to the builder handoff: `updated` with paths or
  `not required` with a reason;
- have the verifier check affected documentation when the change alters
  documented behavior, workflows, configuration, or decisions, without
  inventing decisions.

Work ONLY in the linked worktree `/tmp/opencode/alh-workflow-adjustments`
(branch `feat/native-workflow-adjustments`). Never touch the main worktree's
dirty `core/models.yaml`, the old backup, or the real OpenCode config.

## Scope (allowed paths)

- `core/opencode/orchestrator.md`
- `core/opencode/builder.md`
- `core/opencode/verifier.md`
- `tests/opencode-install.test.ts`
- `dev/tasks/0065-docs-closing-workflow.md`

Do not edit other prompts, code, config, or docs in this slice. The quality
tool-use guidance, shell-context discipline, and safe parallel delegation are
separate slices. Final documentation updates are a separate docs slice.

## Behavior contract

1. `orchestrator.md` workflow has a documentation closure step after
   verification/repair and before the final response:
   - use the builder handoff `docs` field as input;
   - verify affected docs updated by the builder or confirm `not required`
     with a valid reason;
   - if behavior, commands, configuration, workflow, or decisions changed and
     docs are stale/missing, dispatch a bounded `alh-builder` docs update and
     verify it;
   - do not invent decisions or document unimplemented behavior;
   - mention affected docs updated/not required in the final summary.
2. `builder.md` handoff includes `docs: updated (paths...) or not required
   (reason)`. If docs need changes outside allowed paths, report them under
   open questions instead of editing out of scope. Builder updates affected
   docs within allowed paths without inventing decisions.
3. `verifier.md` verification approach includes checking affected
   documentation for accuracy when the change affects documented behavior,
   workflow, configuration, or decisions; flag stale or invented claims; do
   not demand docs for internal-only changes.
4. Prompt hardening tests cover the new contract.

## Constraints

- Test-first: add failing assertions, observe RED, then edit prompts.
- English prompt artifacts, concise style consistent with existing prompts.
- No new dependencies, no network, no local model calls, no secrets.
- Do not commit, stage, or push? The orchestrator owns commits in this repo
  flow; this slice is implemented directly in the isolated worktree and
  committed only after the gate passes.

## Acceptance

- A1 Orchestrator workflow includes explicit docs closure and final summary
  mention.
- A2 Builder handoff includes `docs` field semantics and out-of-scope docs
  reporting.
- A3 Verifier checks affected docs without inventing decisions.
- A4 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass;
  only allowed files changed.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
python3 core/schemas/validate.py
bun test
bun run typecheck
```
