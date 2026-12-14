# Task 0020 — Publish to a target branch (0.6c2)

## Goal

Implement explicit `publish`: move the landed commit to a target branch without
ever rewriting history, touching a dirty worktree, or advancing a checked-out
branch in a way that desyncs it. Fast-forward when possible; 3-way merge with a
re-gate only in a disposable publish worktree when the branch is not checked out;
refuse when a checked-out target has diverged.

## Context

- Decision: `docs/OPEN-DECISIONS.md` D-05 (publish) and `core/policies/landing.yaml`.
- `ProjectLock` and `landTask` exist (`src/landing/`). Reuse the same lock.
- The landed commit is reachable from `harness/integration` (or pinned by
  `refs/harness/landing/<taskId>`).
- Rules: never force, never rewrite (`update-ref` compare-and-swap with the old
  tip), never reset a user worktree; resets/merges only in the harness-owned
  disposable publish worktree.

## Scope (allowed paths)

- `src/landing/publish.ts` (new)
- `tests/landing-publish.test.ts` (new)

Do not edit anything else.

## API

```ts
export class PublishError extends Error {}
export class PublishConflictError extends PublishError {}

export interface PublishResult {
  targetBranch: string;
  targetRef: string;
  publishedCommit: string;
  previousTip: string;
  method: "update-ref" | "ff-merge" | "merge";
  postGate?: {
    commandId: string;
    result: "pass";
    treeHash: string;
    logPath: string;
    sealPath: string;
  };
}

export function publish(input: {
  projectRoot: string;
  storeRoot: string;
  worktreeRoot: string;
  projectId: string;
  targetBranch: string;
  landedCommit: string;
  postGate?: { command: string[]; commandId: string; timeoutMs?: number };
}): PublishResult;
```

## Behavior

1. Acquire the project lock; release in `finally`.
2. Validate: `targetBranch` non-empty and not the current integration ref;
   `landedCommit` exists and is a `commit`; `refs/heads/<target>` exists.
   Otherwise `PublishError`.
3. Find the target worktree: parse `git worktree list --porcelain`; a worktree
   whose `branch` is `refs/heads/<target>`.
4. **Target not checked out:**
   - If `previousTip` is an ancestor of `landedCommit` (fast-forward):
     `git update-ref -m "publish <target>" refs/heads/<target> <landedCommit>
     <previousTip>` (CAS); method `update-ref`.
   - Else (diverged): require `postGate`; on a missing postGate, refuse.
     - Create a disposable worktree `<worktreeRoot>/<projectId>/publish-<rand>`
       at `previousTip` on a temp branch `harness/publish-<rand>`.
     - `git merge --no-ff <landedCommit> -m "publish <target>"`. On conflict:
       `git merge --abort`, remove the worktree/branch, throw
       `PublishConflictError` (target unchanged).
     - Compute the merged tree. Run `runGate` in the disposable worktree with
       the postGate command. On `fail`/`invalid` or a seal mismatch: remove the
       worktree/branch, throw `PublishError` with log/seal paths (target
       unchanged).
     - `git update-ref` the target to the merge commit with CAS on
       `previousTip`; then remove the worktree and delete the temp branch.
       Method `merge`, include the postGate details.
5. **Target checked out:**
   - The worktree must be clean (`git status --porcelain` empty); otherwise
     `PublishError`.
   - Only fast-forward is allowed: `previousTip` must be an ancestor of
     `landedCommit`; then `git -C <worktree> merge --ff-only <landedCommit>`.
     Method `ff-merge`. Never run a 3-way merge or reset there.
   - Diverged -> `PublishError` telling the user to integrate manually; do not
     touch the worktree.
6. Never `--force`, never `reset`, never `checkout` a user branch.
7. On any failure, the target ref and the user worktree are unchanged; the
   disposable publish worktree is removed.

## Tests

- Temp repo with `main`; create a target branch `release` not checked out, a
  landed commit ahead -> `update-ref` fast-forward; target tip matches.
- Diverged `release` (extra commit) + a passing postGate -> merge commit, target
  contains both changes, method `merge`, postGate recorded, disposable worktree
  removed.
- Diverged + a failing postGate -> target unchanged, worktree removed, error
  with log/seal.
- Diverged without postGate -> refuse.
- Target checked out and clean + fast-forward -> `ff-merge`, clean status.
- Target checked out + diverged -> refuse; the checked-out tip and status are
  unchanged.
- Target checked out + dirty -> refuse.
- Missing target branch, missing landed commit, landed not a commit ->
  `PublishError`.
- The main worktree is untouched in every not-checked-out case.
- Cleanup of disposable worktrees/branches on success and failure.
- Real git only; local user identity; temp dirs cleaned.

## Acceptance

- A1 Fast-forward via `update-ref` when not checked out, with CAS.
- A2 3-way merge + post-gate only in a disposable worktree; success advances the
  target, failure leaves it unchanged.
- A3 A checked-out target only accepts fast-forward in a clean worktree.
- A4 No force/rewrite; the user worktree is never reset.
- A5 Conflicts and missing post-gates refuse with the target unchanged.
- A6 `bun test` and `bun run typecheck` pass; no new dependencies.
- A7 Only the allowed files are added.

## Constraints

- Test-first: write `tests/landing-publish.test.ts` first, capture the RED.
- Use `execFileSync`/`spawnSync` with argv arrays.
- Never commit, stage, or push the dev repo.
- Bun APIs or `node:` builtins.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
bun test
bun run typecheck
```

## Handoff

Same format as task 0001.
