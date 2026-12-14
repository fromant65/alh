# Task 0019 — Landing: project lock and integration land (0.6c1)

## Goal

Implement the project lock (mkdir + owner + stale reclaim) and `landTask`: create
the integration branch/worktree, commit the verified tree, fast-forward or merge
it, re-gate when the merge changes the tree, and roll back on failure. The
user's worktree is never touched.

## Context

- Decision: `docs/OPEN-DECISIONS.md` D-05; `core/policies/landing.yaml`.
- Integration branch `harness/integration`, one per project. The worktree lives
  **outside** the repo: `<worktreeRoot>/<projectId>/integration`
  (`worktreeRoot` default `${XDG_STATE_HOME:-~/.local/state}/local-harness/worktrees`).
- Lock: `<storeRoot>/locks/<projectId>` via `mkdir` (atomic); owner
  `{pid, ticket, acquired_at}`; reclaim when the pid is dead or TTL 1h exceeded;
  tickets give FIFO order. The lock is released in `finally`.
- `tree_hash` is a git tree object id (40/64). `commit-tree <tree> -p <base>`
  creates the task commit. If the integration tip equals the base, fast-forward;
  otherwise merge and, if the resulting tree differs, run the caller's post-gate.
- No silent merge: a conflict or a missing/failing post-gate aborts and restores
  the previous integration tip (the integration worktree is harness-owned, so a
  reset there is safe).
- D-05: the user's checked-out branch/worktree is never modified.

## Scope (allowed paths)

- `src/landing/lock.ts` (new)
- `src/landing/land.ts` (new)
- `tests/landing-lock.test.ts` (new)
- `tests/landing-land.test.ts` (new)

Do not edit anything else.

## Lock API

```ts
export interface LockOwner {
  pid: number;
  ticket: number;          // monotonic ms timestamp + counter
  acquired_at: string;
}

export class LockTimeoutError extends Error {}

export class ProjectLock {
  static acquire(input: {
    lockDir: string;
    timeoutMs?: number;    // default 30_000
    pollMs?: number;       // default 50
    ttlMs?: number;        // default 3_600_000
  }): ProjectLock;
  readonly owner: LockOwner;
  release(): void;
}
```

- Acquire: write a ticket file `<lockDir>.queue/<ticket>-<pid>.ticket`; poll:
  - If the lock dir is absent and no earlier live ticket exists, create it with
    `owner.json` (`wx` write). Creating the dir is the atomic claim.
  - If it exists: read `owner.json`; if the pid is dead or the TTL expired,
    remove the stale owner/lock safely and retry.
  - If a live owner or an earlier ticket exists, wait `pollMs` up to `timeoutMs`
    then throw `LockTimeoutError`.
  - Remove your ticket on success/failure/throw.
- `release`: only if the owner file matches your pid/ticket; remove the lock dir.
  Releasing someone else's lock is a no-op/error, not a removal.
- Sleep via `Atomics.wait` on a shared buffer (sync) or `Bun.sleepSync` if
  available; keep it small and documented.
- Dead pid check: `process.kill(pid, 0)`; EPERM counts as alive.

## Land API

```ts
export class LandingConflictError extends Error {}
export class PostGateFailedError extends Error {
  constructor(message: string, readonly outcome: "fail" | "invalid", readonly logPath: string);
}

export interface LandResult {
  landedCommit: string;
  integrationRef: string;      // "refs/heads/harness/integration"
  treeHash: string;
  reusedGate: boolean;
  postGate?: { commandId: string; result: "pass"; treeHash: string; logPath: string; sealPath: string };
}

export function landTask(input: {
  projectRoot: string;         // repo whose common dir owns the branch
  storeRoot: string;           // locks
  worktreeRoot: string;        // outside the repo
  projectId: string;
  baseCommit: string;
  verifiedTree: string;
  taskId: string;
  message: string;
  postGate?: { command: string[]; commandId: string; timeoutMs?: number };
}): LandResult;
```

Behavior:

1. Acquire the lock; release in `finally`.
2. Integration ref `refs/heads/harness/integration`; worktree
   `<worktreeRoot>/<projectId>/integration`.
   - If the worktree is missing: create the branch from `baseCommit` if absent
     (`git worktree add -b harness/integration <path> <baseCommit>`), else
     `git worktree add <path> harness/integration`.
   - If the path exists, verify it is a worktree of the project and briefly
     clean (`git status --porcelain` must be empty) before landing; otherwise
     fail closed.
3. `taskCommit = git commit-tree <verifiedTree> -p <baseCommit> -m <message>`;
   pin it with `git update-ref refs/harness/landing/<taskId> <taskCommit>`.
4. Read the integration tip.
   - tip == baseCommit: `git merge --ff-only <taskCommit>`; the tree must equal
     `verifiedTree` (assert); `reusedGate: true`.
   - tip != baseCommit: `git merge --no-ff <taskCommit> -m "land <taskId>"`; on
     conflict: `git merge --abort`, throw `LandingConflictError` (tip unchanged).
     Compute the new tree. If it differs from `verifiedTree`, require
     `postGate`; without it, abort and fail closed. Run `runGate` in the
     integration worktree with the post-gate command; on `fail`/`invalid`,
     record the log/seal paths, `git reset --hard <preMergeTip>`, throw
     `PostGateFailedError`. On pass, `reusedGate: false` with the seal details.
5. `landedCommit` = the integration tip after merge (`git rev-parse HEAD` in the
   integration worktree); `treeHash` = `git rev-parse HEAD^{tree}`; it must equal
   the verified tree (ff) or the post-gated tree.
6. The user's worktree (wherever it is) must not be touched; the function only
   operates in the integration worktree and refs.

## Tests

- Lock: acquire/release; a live holder makes a second acquire time out; a dead
  pid reclaims; an expired TTL reclaims; an earlier ticket blocks a later one
  until removed; release does not remove another owner's lock.
- Land: temp repo with an initial commit; create a task worktree/branch, modify
  files, compute its tree; land with tip==base -> ff, integration tree equals
  the task tree, gate reused; a second task on top -> merge; without postGate
  when the tree changes -> error and tip unchanged; with a passing postGate ->
  landed; with a failing postGate -> rollback and `PostGateFailedError`; a
  conflict -> `LandingConflictError` and tip unchanged.
- Assert the main worktree HEAD and status are unchanged.
- Real `runGate` in the integration worktree for the post-gate tests.
- Temp dirs and worktrees cleaned (`git worktree remove --force` or rm + prune).
  Use local `user.email`/`user.name` in the temp repos.

## Acceptance

- A1 Lock acquire/release, timeout, dead-pid and TTL reclaim, ticket order.
- A2 Land ff path, merge path, post-gate requirement, post-gate pass/fail
  rollback, conflict abort.
- A3 The integration branch tip and tree are correct; the user's worktree is
  untouched.
- A4 `bun test` and `bun run typecheck` pass; no new dependencies.
- A5 Only the allowed files are added.

## Constraints

- Test-first: write both test files first, capture the observed RED.
- Use `execFileSync`/`spawnSync` with clear errors; quote-free argv arrays only.
- Never force-push, never `reset` a user worktree; resets only in the
  harness-owned integration worktree.
- Never commit, stage, or push.
- Bun APIs or `node:` builtins.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
bun test
bun run typecheck
```

## Handoff

Same format as task 0001.
