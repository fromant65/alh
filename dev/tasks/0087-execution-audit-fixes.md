# 0087 — Execution branch audit remediation

## Goal

Fix audit findings M-1, M-2, m-1, m-2, n-1, n-2, n-4 and assess n-3 in the
deterministic execution branch (gate/landing/ledger/artifacts CLI) without
using real sessions or external network access.

- **M-1**: run gate commands in a detached process group and kill the whole
  group with `SIGKILL` before closing the log or re-hashing the tree. Timeout
  behavior (`outcome: invalid`, timeout reason, seal `exit_code: null`) is
  unchanged. Best-effort group cleanup also runs after normal completion so
  background descendants cannot mutate the worktree after the gate returns.
- **M-2**: validate `baseCommit` before lock/worktree side effects (reject
  empty, non-string, and option-like values), resolve it to a full 40/64-hex
  commit OID via `git rev-parse --verify --end-of-options <raw>^{commit}`, and
  use the resolved OID for worktree creation, `commit-tree` parent, fast-forward
  comparison, and the `landed` ledger event (`LandResult.baseCommit`).
- **m-1**: allow empty trailing `command` arguments in v2 seals; require only
  a non-empty program (`command[0]`) and strings for the rest.
- **m-2**: wrap v2 `gate verify` repository/hash computations in
  `safeCompute` so missing tree hashes return structured JSON (`valid: false`,
  `integrity_ok: false`, empty `actual` values) with exit code 0.
- **n-1**: read the ledger once in `log` command; validate and print the same
  text via `parseEventsText`, keeping corrupt-ledger failures free of raw bytes.
- **n-2**: reject empty optional `run_id`/`task_id` metadata and sidecars;
  validate sidecar `created_at` with `Date.parse`.
- **n-4**: import the shared `messageOf` helper in `src/cli.ts`.
- **n-3 (assessed, accepted residual)**: the narrow lock race where a lock
  directory is claimed without `owner.json` fails closed with `ENOENT` and does
  not break mutual exclusion. A safe minimal fix would still require changing
  cleanup/reclaim ownership rules in `src/store/lock.ts`, so the code is left
  unchanged and the nit is documented as accepted residual.

## Scope (allowed paths)

- `src/gate/run.ts`
- `src/gate/seal.ts`
- `src/cli/gate.ts`
- `src/landing/land.ts`
- `src/cli/landing.ts`
- `src/cli/ledger.ts`
- `src/ledger/log.ts`
- `src/artifacts/store.ts`
- `src/cli.ts`
- `tests/gate.test.ts`
- `tests/gate-seal-v2.test.ts`
- `tests/cli-native.test.ts`
- `tests/landing-land.test.ts`
- `tests/artifacts.test.ts`
- `dev/tasks/0087-execution-audit-fixes.md`

## Verification

- `bun test`
- `bun run typecheck`
- `python3 core/schemas/validate.py`

All tests use local temporary repositories and short local shell processes; no
real sessions, containers, or external network access are used.
