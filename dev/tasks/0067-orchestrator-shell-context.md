# Task 0067 — Orchestrator shell-output context discipline

## Goal

Implement the pending orchestrator context optimization from
`docs/NEXT-SESSION.md` §6.7: reduce large shell outputs in the orchestrator
context (post-builder inspections, git diff/logs/tests, verification commands)
by preferring bounded reads/searches, targeted summaries, filters and compact
`alh` evidence instead of dumping raw output, without skipping essential checks
or losing observed evidence.

Also add a measurement protocol note so the impact on context and quality can
be compared before/after in real sessions after the prompt is installed.

Work ONLY in the linked worktree `/tmp/opencode/alh-workflow-adjustments`
(branch `feat/native-workflow-adjustments`). Never touch the main worktree's
dirty `core/models.yaml`, the old backup, or the real OpenCode config.

## Scope (allowed paths)

- `core/opencode/orchestrator.md`
- `tests/opencode-install.test.ts`
- `dev/probes/0067-orchestrator-shell-context.md`
- `dev/tasks/0067-orchestrator-shell-context.md`

Do not edit other prompts, code, config, or docs in this slice.

## Behavior contract

1. `orchestrator.md` includes a concise context-discipline section:
   - keep shell output proportional to the evidence needed; avoid dumping full
     diffs, logs, test output, or large files when a summary/targeted slice
     answers the question;
   - prefer bounded reads/searches (`read` offsets/ranges, targeted
     `grep`/`rg`), `git status --porcelain`, `git diff --stat`/`--numstat`,
     scoped/bounded `git diff` (for example `git diff -- <path>`), filters
     (heads/tails/counts), or redirecting verbose output to a file and reading
     only relevant slices;
   - use `alh gate run` compact JSON outcome/seal/log refs instead of printing
     sealed logs unless debugging a failure;
   - these practices do not permit skipping essential checks: retain enough
     observed evidence to verify scope, correctness, failures, and test
     results, and run required checks before claiming success.
2. Workflow step 4 and the post-builder inspection section use scoped/bounded
   diff inspection while keeping the required `git status --porcelain`,
   `git diff --stat`, `git diff`, and `git rev-parse HEAD` checks.
3. Measurement protocol note documents how to compare context share by tool
   and quality outcomes before/after without treating tokens as a hard budget;
   actual before/after real-session measurement is pending reinstall/new
   sessions.
4. Prompt hardening tests cover the new contract.

## Constraints

- Test-first: add failing assertions, observe RED, then edit prompt.
- Keep prompts concise English matching existing style.
- No new dependencies, no network, no local model calls, no secrets.

## Acceptance

- A1 Orchestrator prompt contains bounded shell-output/context-discipline
  guidance and scoped post-builder diff inspection without weakening checks.
- A2 Measurement protocol probe exists with concrete collectable metrics and
  quality guardrails.
- A3 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass;
  only allowed files changed.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
python3 core/schemas/validate.py
bun test
bun run typecheck
```
