# Task 0068 — Safe parallel delegation on disjoint paths

## Goal

Implement the pending parallel-delegation adjustment from
`docs/NEXT-SESSION.md` §6.7: allow the orchestrator to delegate independent
tasks in parallel when the plan calls for it, including concurrent read-only
subagents and multiple builders with strictly disjoint allowed paths, without
breaking the single-writer-per-path rule or allowing overlapping/shared-state
writes.

Work ONLY in the linked worktree `/tmp/opencode/alh-workflow-adjustments`
(branch `feat/native-workflow-adjustments`). Never touch the main worktree's
dirty `core/models.yaml`, the old backup, or the real OpenCode config.

## Scope (allowed paths)

- `core/opencode/orchestrator.md`
- `core/opencode/builder.md`
- `tests/opencode-install.test.ts`
- `dev/tasks/0068-safe-parallel-delegation.md`

Do not edit other prompts, code, config, or docs in this slice.

## Behavior contract

1. `orchestrator.md` replaces the unconditional "at most one `alh-builder` at
   a time per workspace" rule with:
   - one writer per file/path; never parallel writers with overlapping paths;
   - concurrent `alh-builder` tasks only when the plan explicitly partitions
     independent work with disjoint allowed paths, no shared mutable files,
     generated artifacts, or resources, and no dependency between tasks;
   - otherwise serialize, and serialize whenever paths overlap or you are
     unsure;
   - read-only subagents may run concurrently when their scopes are
     independent; verifier still runs on the work it verifies (after that work
     exists).
2. Delegation and workflow steps explain when/how to dispatch independent
   tasks in parallel and to inspect each/combined result and scope afterward.
3. `builder.md` describes the builder as the single writer for its bounded
   task's allowed paths (not the whole workspace), and warns not to touch
   unrelated concurrent changes or overwrite shared generated files/resources.
4. Prompt hardening tests cover the new parallel-delegation contract and the
   removal of the old unconditional single-builder-at-a-time sentence.

## Constraints

- Test-first: add failing assertions, observe RED, then edit prompts.
- Keep prompts concise English matching existing style.
- No new dependencies, no network, no local model calls, no secrets.

## Acceptance

- A1 Orchestrator prompt allows safe parallel delegation with disjoint paths
  and independent read-only subagents, and retains serialization as the
  default on overlap/uncertainty/shared state.
- A2 Builder prompt scopes single-writer ownership to its allowed paths and
  protects unrelated concurrent work.
- A3 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass;
  only allowed files changed.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
python3 core/schemas/validate.py
bun test
bun run typecheck
```
