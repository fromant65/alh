# Task 0056 — Serialize ledger writes and harden the shared project lock

## Goal

Fix audit finding A-03 (RunLog has no concurrency protection and accepts
events after `run_finished` / mismatched `run_id` / invalid timestamps) and
M-01 (ProjectLock release TOCTOU and dead ticket accumulation). Add a
reusable exclusive run-lock section so long execution commands (`gate run`,
`land`, `publish`) validate the active run and append their event without a
concurrent `run_finished` racing between them.

Work ONLY in the linked worktree `/tmp/opencode/alh-audit-fixes`
(branch `fix/audit-20261219`). The main worktree's dirty `core/models.yaml`
and backup are user-owned; never touch them.

## Verified current bugs (audit A-03, M-01)

- `RunLog` loads `events.jsonl` once in `open()`, then `append()` writes
  `seq = #events.length` without locking/re-reading. Two stale or concurrent
  writers produce duplicate seqs and permanently corrupt the ledger. `append`
  also allows events after `run_finished` even though CLI helpers check only
  before long operations.
- `readEvents`/`RunLog.open` do not verify that every event's `run_id` matches
  the opened run or that `ts` is a valid timestamp.
- `gateRunCommand`, `landCommand`, and `publishCommand` validate an active run
  before long operations and append after; `ledger finish` can race in between.
  If git/landing mutates and the later append fails, state is inconsistent.
- `ProjectLock.release()` reads `owner.json` then calls `rmSync(lockDir)`; a
  TTL-expired live owner can delete a newly reclaimed/created lock. Dead
  `.ticket` files in `<lockDir>.queue/` are ignored but never removed.

## Behavior contract

### 1. `readEvents` / ledger validation (`src/ledger/log.ts`)

- Validate `ts` is a parseable date timestamp in `parseEventLine`.
- `readEvents(file, expectedRunId?)` (keep the optional parameter backward
  compatible) must:
  - reject events whose `run_id` differs from `expectedRunId` when provided;
  - reject files that mix `run_id` values even when no expected id is given;
  - keep existing strict seq/blank-line/JSON behavior and line-numbered
    `LedgerCorruptError` messages.
- `RunLog.open(root, runId)` passes the run id to validation.

### 2. Atomic `RunLog` and exclusive run section (`src/ledger/log.ts`)

- Use the shared `ProjectLock` (moved to `src/store/lock.ts`; see §3) on a
  per-run lock path (e.g. `<storeRoot>/locks/runs/<runId>.lock`, with runId
  already validated by `runLogPath`). Do not place lock dirs inside the repo
  worktree.
- Plain `RunLog.append(input)`:
  - acquires the run lock, re-reads the ledger from disk with the run id,
    validates that the run is still appendable, builds the event with the
    **fresh** next seq and current timestamp, validates, appends with
    `O_APPEND` + fsync, updates its cached events, and releases the lock.
  - Two instances opened before either append (stale snapshots) must append
    sequentially with distinct valid seqs. Concurrent child processes
    appending to one run must produce a valid JSONL ledger with all events.
- Enforce ledger lifecycle state inside the locked append:
  - the first event must be `run_started`;
  - reject a second `run_started`;
  - reject ANY event once `run_finished` exists (including a second
    `run_finished`).
  - Existing callers append `run_started` first; update tests only where they
    intentionally exercised invalid ordering.
- Add an exclusive-section API, e.g. `withExclusive<T>(fn: (locked: RunLog) => T): T`
  (name is your choice; document it): acquires the run lock, reads a fresh
  `RunLog` under the lock, passes that locked log to `fn`, and releases in
  `finally`. Calling `locked.append(...)` inside `fn` must not deadlock or
  reacquire. Nested `withExclusive` on the same instance may either be
  reentrant or clearly throw.
- Update CLI commands (`src/cli/ledger.ts`, `src/cli/gate.ts`,
  `src/cli/landing.ts`) so that:
  - `ledger start` checks emptiness and appends `run_started` inside one
    exclusive section;
  - `ledger finish` checks active and appends `run_finished` inside one
    exclusive section;
  - `gate run` holds the run lock from the fresh active-run check through the
    gate execution and `gate_sealed` append (gate command may be long; prevents
    `ledger finish` from racing);
  - `land` and `publish` hold the run lock from the fresh active-run check
    through the `landed`/`published` append (keeping existing behavior/order;
    seal/chain verification changes are the next slice).
  - Commands must still reject not-started/finished runs with clear errors
    before side effects. Do not hold the project landing lock or artifact store
    locks in conflicting order; run lock is acquired before landing/project
    lock (check existing locking order and avoid deadlock).

### 3. Shared lock module and M-01 (`src/store/lock.ts`, `src/landing/lock.ts`)

- Move the `ProjectLock`, `LockOwner`, `LockTimeoutError` implementation into
  `src/store/lock.ts`; keep `src/landing/lock.ts` as a re-export shim so
  existing imports/tests continue working.
- Fix `ProjectLock.release()` so it cannot delete a lock owned by a newer
  process/owner: atomically rename the lock directory to a unique tombstone,
  inspect the moved `owner.json`, delete the tombstone only when it matches
  this owner's pid+ticket, otherwise attempt to restore it if the lockDir path
  is absent and never delete another live owner's lock. Handle ENOENT cleanly.
- Clean dead `.ticket` files from `<lockDir>.queue/` during acquisition
  (ignore leftovers only for liveness checks, remove tickets whose pid is not
  alive); keep live earlier-ticket ordering intact.
- Keep existing `ProjectLock` test behavior (atomic acquire, timeout, dead pid
  reclaim, TTL expiry reclaim, earlier live ticket wait, release other owner).
- Avoid changing lock public API incompatibly.

## Scope (allowed paths)

- `src/store/lock.ts` (new; moved lock implementation)
- `src/landing/lock.ts` (compatibility re-export)
- `src/ledger/log.ts`
- `src/cli/ledger.ts`
- `src/cli/gate.ts`
- `src/cli/landing.ts`
- `src/store/paths.ts` (only if a small lock-path helper is needed)
- `tests/ledger.test.ts`
- `tests/landing-lock.test.ts`
- `tests/cli-native.test.ts`
- optional new focused test file(s) under `tests/` (e.g.
  `tests/ledger-concurrency.test.ts`)

Do NOT edit `src/landing/land.ts`, `src/landing/publish.ts`, `src/gate/**`,
`src/config/**`, `core/**`, `docs/**`, `benchmark/**`, package files, or
out-of-scope tests. Do not add dependencies. Do not implement upcoming
land/publish seal-chain checks or taskId/ref fixes here.

## Required tests (test-first; record observed RED)

Add/update tests for:
- `readEvents`/`RunLog.open`: run_id mismatch (expected and mixed), invalid
  `ts`, duplicate/out-of-order seq unchanged, valid v2 events still round-trip.
- Lifecycle enforcement inside `append`: first event not `run_started` rejected,
  second `run_started` rejected, any event after `run_finished` rejected,
  second `run_finished` rejected; invalid event never writes.
- Stale snapshot: two `RunLog.open` instances; append from A then B produces
  seq 0,1 and fresh contents, no `LedgerCorruptError`. Concurrent processes
  (spawn several child Bun processes appending to the same active run) result
  in a valid ledger with unique seqs and all events.
- Exclusive section: `withExclusive` holds the run lock; a second append/CLI
  writer waits or times out; `append` inside the callback works; lock is
  released on throw. CLI race test (if practical): `ledger finish` while a
  gate run is in flight either waits and appends after the gate event or fails
  cleanly without corrupting the ledger/event ordering; no `gate_sealed` after
  `run_finished`.
- `ProjectLock`: existing tests pass; dead ticket file removed on acquire;
  release does not remove a replaced owner's lock; release with missing lock
  is safe; tombstone directories do not remain after normal release.
- All existing ledger/CLI-native/landing tests behavior preserved (update only
  if strict ordering intentionally changes a previously accepted case).

## Constraints

- Work ONLY in `/tmp/opencode/alh-audit-fixes`; never touch the main worktree or
  its dirty config/backup.
- No new dependencies, no network, no local model calls, no secrets printed,
  no commit/stage/push. English artifacts.
- Commands with `export PATH="$HOME/.bun/bin:$PATH"`.

## Acceptance

- A1 `readEvents`/`RunLog` validate run_id/ts and forbid invalid lifecycle
  transitions; append is atomic across stale/concurrent writers.
- A2 CLI mutating commands use exclusive run sections around active checks and
  side-effect+append so `run_finished` cannot race; ledger always valid JSONL.
- A3 Shared lock module works and landing shim preserves imports; release
  TOCTOU/dead-ticket cleanup implemented.
- A4 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass;
  only allowed files changed.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
python3 core/schemas/validate.py
bun test
bun run typecheck
```

## Handoff (return exactly this)

```text
status: completed | partial | blocked
summary: <what changed and why>
files_changed:
  - <path>: <change>
tdd:
  - RED: <observed failing tests/evidence before implementation>
  - GREEN: <observed passing tests/evidence>
validation:
  - bun test: <result>
  - bun run typecheck: <result>
  - python3 core/schemas/validate.py: <result>
risks:
  - <remaining risk or none>
```
