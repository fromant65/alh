# Task 0057 — Verify gate seal chain in land/publish and harden landing refs/artifacts

## Goal

Finish audit finding C-01 (land/publish trusted JSON seals/arbitrary commits)
and fix A-08 (taskId path traversal, landing refs left dangling after failed
merge/post-gate, overwritten post-gate logs, post-gate logs/seals not stored
or referenced). Depends on dev-0055 v2 seals and dev-0056 run locking.

Work ONLY in the linked worktree `/tmp/opencode/alh-audit-fixes`
(branch `fix/audit-20261219`). The main worktree's dirty `core/models.yaml`
and backup are user-owned; never touch them.

## Resolved contract / current state

- `GateSeal` v2 (`src/gate/seal.ts`) includes command/exit/signal/timestamps,
  sorted `env_allow`, strict hash validation; v1 is read-only legacy and MUST
  NOT be usable to land or publish.
- `gate run` stores its log and seal in `ArtifactStore` and emits a
  `gate_sealed` event with `seal_ref`, `log_ref`, `tree_hash`, `command_id`,
  `result`. Seal/log artifacts are content-addressed:
  `artifact://sha256/<sha256>`.
- `gate verify` helpers exist (`readGateSeal`, `gitTreeHash`,
  `pinnedGateTreeTarget`, `testFilesHash`, `environmentHash`, `gateCacheKey`,
  `artifactRef`/`ArtifactStore`).
- `RunLog.withExclusive`, `assertActiveRun`, and `readEvents` are now strict.

## Behavior contract

### 1. Seal verification before land (`src/cli/landing.ts`, optional helper module `src/landing/evidence.ts`)

`land` must accept only a valid **v2** seal that is authentic evidence for the
run. Inside the run's exclusive section (after `assertActiveRun(locked)`),
before calling `landTask`:

- Reject v1 seals (`seal.version !== 2`) with a clear error: legacy seals
  cannot be used to land.
- Reject `seal.result !== "pass"`.
- Verify the seal is recorded in the run ledger and artifact store:
  - compute the hash of the seal file bytes; its artifact ref
    `artifact://sha256/<hash>` must exist in `ArtifactStore` and retrieve the
    same bytes;
  - find a `gate_sealed` event in this run with `result === "pass"`,
    `tree_hash === seal.tree_hash`, `command_id === seal.command_id`, and
    `seal_ref === <seal file artifact ref>`;
  - that event must have `log_ref` equal to
    `artifact://sha256/<seal.log_sha256>` and the log artifact must exist in
    `ArtifactStore` and hash to `seal.log_sha256` (use `store.get` which
    verifies content);
  - fail if no matching event/artifact exists (a forged JSON seal with a real
    tree hash must be rejected).
- Verify complete seal contents against the repository/tree:
  - `refs/alh/gates/<seal.tree_hash>` is pinned to `seal.tree_hash`;
  - `testFilesHash(projectRoot, seal.tree_hash) === seal.test_files_hash`;
  - `environmentHash(projectRoot, seal.tree_hash, seal.env_allow) === seal.env_hash`;
  - `gateCacheKey({ treeHash: seal.tree_hash, testFilesHash: seal.test_files_hash, commandId: seal.command_id, envHash: seal.env_hash }) === seal.cache_key`.
  - The log hash is verified via the artifact store above.
- Any verification failure throws before mutating git/landing refs/ledger.

### 2. Publish chain verification (`src/cli/landing.ts`, `src/landing/publish.ts`)

- In `publishCommand`, inside the exclusive run section after
  `assertActiveRun(locked)`:
  - Resolve `--commit` to a full commit id in the project repo; reject missing
    or non-commit values.
  - Find a `landed` event in this run whose `landed_commit` equals the
    resolved commit; reject if none.
  - Verify that commit's tree equals that event's `tree_hash`.
  - Verify the tree is pinned at `refs/alh/gates/<tree_hash>`.
  - Require gate evidence for that tree in the run: either a `gate_sealed`
    event with `result === "pass"` and matching `tree_hash` (with valid
    `seal_ref`/`log_ref` artifacts), or the landed event carries
    `post_gate_seal_ref`/`post_gate_log_ref` whose artifacts exist and hash
    correctly. Reject otherwise.
  - Verify the commit is reachable from `refs/heads/alh/integration` (the ref
    must exist and `git merge-base --is-ancestor <commit> <integration tip>`
    must succeed). Reject arbitrary repo commits or commits not in integration.
- In the library `publish()` also verify that `landedCommit` is an ancestor of
  the current `refs/heads/alh/integration` tip before touching the target
  branch (defense in depth for direct library callers). Existing tests that
  create landed commits on `alh/integration` should satisfy this; add a test
  rejecting a commit not on integration.
- `publish()` keeps its other safety behavior (target validation, CAS,
  checked-out target worktree, post-gate for divergence, cleanup).

### 3. A-08 landing taskId/ref/log/artifact fixes (`src/landing/land.ts`, `src/landing/publish.ts`, ledger events)

- Validate `taskId` strictly everywhere it is accepted for landing:
  `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` (no `/`, no leading dot/dash/underscore,
  max 64 chars). Reject path-traversal/empty/overlong ids before any git/store
  mutation; export a helper if useful. Add CLI-level rejection test for e.g.
  `../escape` (no refs/logs/artifacts/ledger event created).
- Move `git update-ref refs/alh/landing/<taskId> <taskCommit>` from before the
  merge to **after** merge, post-gate, tree checks, and post-gate artifact
  persistence succeed. A merge conflict or failing/invalid post-gate must not
  create or move `refs/alh/landing/<taskId>` to the failed/unlanded commit.
- Make post-gate log/seal paths unique so repeated land/publish attempts do not
  overwrite previous evidence (include run id if provided and/or a random
  suffix; keep `post-gate` in basename). `landTask` and `publish` inputs gain
  optional `runId?: string` used only for artifact metadata/naming; direct
  callers may omit it.
- Store post-gate logs and seals in `ArtifactStore` on success:
  - land: log kind `log`, producer `alh-land`, `task_id`, optional `run_id`;
    seal kind `evidence`, producer `alh-land`, same metadata;
  - publish: log kind `log`, producer `alh-publish`, optional `run_id`; seal
    kind `evidence`, producer `alh-publish`, optional `run_id`.
  - Extend `LandResult.postGate` and `PublishResult.postGate` with
    `logRef: string` and `sealRef: string`.
  - If artifact persistence fails after a merge, roll back the integration
    worktree/refs as appropriate and throw (do not return success).
- Extend ledger schema/parser (`src/ledger/events.ts`, `src/ledger/log.ts`) with
  optional fields on `landed` and `published`:
  - `post_gate_seal_ref?: string`
  - `post_gate_log_ref?: string`
  They must be validated as non-empty strings when present (optionalFieldString)
  and accepted in `NewEvent`/`LedgerEvent`. CLI `land`/`publish` pass them from
  `result.postGate` when present. Add parser/round-trip tests.
- `landCommand`/`publishCommand` pass `runId` to library functions.

## Scope (allowed paths)

- `src/cli/landing.ts`
- `src/landing/land.ts`
- `src/landing/publish.ts`
- optional new `src/landing/evidence.ts`
- `src/ledger/events.ts`
- `src/ledger/log.ts`
- `tests/landing-land.test.ts`
- `tests/landing-publish.test.ts`
- `tests/cli-native.test.ts`
- `tests/ledger.test.ts`
- optional new focused test file(s) under `tests/` (e.g.
  `tests/landing-chain.test.ts`)

Do NOT edit `src/gate/**`, `src/config/**`, `src/store/**`, `src/cli/gate.ts`,
`src/cli/ledger.ts`, `core/**`, `docs/**`, `benchmark/**`, package files, or
out-of-scope tests. No new dependencies. Do not implement project test-pattern
override, evaluator fixes, or docs here.

## Required tests (test-first; record observed RED)

Add/update tests for:
- Land rejects: v1 legacy seal; fake JSON seal with real tree hash; seal not
  recorded in run ledger; missing/tampered seal/log artifact; wrong log hash;
  tampered test/env/cache key; unpinned tree; non-pass result; missing run.
  All reject before any integration/landing ref mutation or ledger event.
- Land succeeds with a genuine gate-run v2 seal (existing CLI happy path
  updated if needed) and records landed event; post-gate landing stores
  post-gate log/seal artifacts and includes `post_gate_log_ref`/
  `post_gate_seal_ref` in the `landed` event.
- Publish rejects: commit not recorded as landed in `--run`; commit/tree
  mismatch; unpinned tree; missing gate/post-gate evidence; commit not ancestor
  of `alh/integration`; v1/unverified seal chain. No target branch mutation or
  published event on rejection. `publish()` direct rejects commit not on
  integration.
- Publish succeeds for a landed commit in `alh/integration` with genuine
  evidence; post-gate publish records artifact refs in `published` event when
  post-gate ran.
- A-08: invalid taskIds rejected at library and CLI (no traversal, no files
  outside expected landing dir, no refs/events); failed merge/post-gate leaves
  `refs/alh/landing/<taskId>` absent/unchanged (not pointing at failed commit);
  repeated post-gate runs produce distinct log/seal paths and artifacts are
  stored in ArtifactStore with metadata.
- Ledger parser accepts/round-trips optional post-gate refs on landed/published
  and rejects non-string/empty values.
- Keep existing landing/publish/CLI tests green (update setup where it bypassed
  real gate evidence or expected old ref timing/paths).

## Constraints

- Work ONLY in `/tmp/opencode/alh-audit-fixes`; never touch the main worktree or
  its dirty config/backup.
- No new dependencies, no network, no local model calls, no secrets printed,
  no commit/stage/push. English artifacts.
- Commands with `export PATH="$HOME/.bun/bin:$PATH"`.

## Acceptance

- A1 Land verifies a full v2 seal against run ledger + artifact store + repo
  hashes/pin before landing; forged/legacy/failed seals rejected with no side
  effects.
- A2 Publish requires a landed commit in the run, matching pinned tree/gate
  evidence, and membership in `alh/integration`; arbitrary commits rejected.
- A3 taskId strict validation, landing ref updated only after full success,
  unique post-gate evidence paths stored in ArtifactStore and optional refs
  recorded in ledger events.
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
