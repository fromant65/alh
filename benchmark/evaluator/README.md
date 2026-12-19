# Evaluator A (Docker, one-way)

Draft implementation of the external benchmark evaluator from
`docs/benchmark-protocol.md` §4 / §4.1. It lives on the `harness-bench` side
and is never imported by the runtime.

> **Status: draft scaffolding, not a pilot decision.** Items marked
> `TODO`/`ASSUMPTION` below are open; do not treat them as finalized.

## Files

- `snapshot.ts` — host-side one-way worktree snapshot (`createWorktreePatch`).
- `container/evaluate.ts` — container entrypoint that applies the patch to a
  clean base checkout, copies baked hidden tests, runs gate commands, and
  writes `/output/result.json`.
- `container/Dockerfile` — provisional base image with Bun + git.
- `run.ts` — host Docker runner, validation, result classification, and CLI.

## One-way and isolation invariants

- The agent worktree, ledger, and hidden tests are never mounted into the
  container. The host copies only patch bytes into a temp input directory and
  mounts it read-only at `/input`; a separate temp output directory is mounted
  at `/output`.
- No network (`--network none`), read-only root filesystem, non-root user
  (`--user 65534:65534` by default), `--cap-drop ALL`,
  `--security-opt no-new-privileges`, and tmpfs scratch at `/workspace` and
  `/tmp`.
- The host never reads hidden tests; they are baked into the task image under
  `/evaluator/`.
- The evaluator result is the truth. Harness logs are not consulted to decide
  `pass`/`fail`.
- The image reference must be immutable:
  `Repository@sha256:<64 lowercase hex>`. Mutable tags are rejected.
- The evaluator never writes to the agent worktree.

## Host input (`EvaluationInput`)

```json
{
  "version": 1,
  "run_id": "R-...",
  "task_id": "T-...",
  "image": "registry.example/task@sha256:<64 lowercase hex>",
  "patch_path": "/path/to/patch.diff",
  "output_dir": "/path/to/results",
  "timeout_ms": 600000,
  "container_user": "65534:65534",
  "memory_mb": 1024,
  "cpus": 1.5,
  "pids_limit": 256
}
```

- Required: `version: 1`, non-empty `run_id` and `task_id`, digest-pinned
  `image`, readable file `patch_path`, non-empty `output_dir`.
- Optional: `timeout_ms` (positive safe integer; no default is set — see
  `TODO T30`), `container_user` (non-root numeric `uid:gid`, default
  `65534:65534`), `memory_mb` (positive integer), `cpus` (positive finite
  number), `pids_limit` (positive integer).
- Unknown fields and invalid values are rejected fail-closed.

## Host result (`EvaluatorResult`)

`run.ts` writes `evaluator_result.json` into `output_dir` atomically
(pretty JSON + trailing newline, temp file + rename). The CLI prints the same
JSON and exits `0` for `pass`/`fail`, `2` for `gate_error`, and `1` for
usage/validation errors.

```json
{
  "version": 1,
  "run_id": "R-...",
  "task_id": "T-...",
  "outcome": "pass | fail | gate_error",
  "gate_result": "pass | fail | error",
  "image": "registry.example/task@sha256:<64 lowercase hex>",
  "patch_sha256": "<64 hex>",
  "started_at": "2026-01-01T00:00:00.000Z",
  "ended_at": "2026-01-01T00:00:01.000Z",
  "duration_ms": 1000,
  "container": { "exit_code": 0, "timed_out": false },
  "inner": { "...": "validated ContainerResult when available" },
  "error": { "kind": "docker | timeout | invalid_result | io", "message": "..." }
}
```

Classification:

- Container exit `0` and a valid `result.json` with `gate: "pass"` →
  `outcome: "pass"`, `gate_result: "pass"`.
- Container exit `0` and a valid `result.json` with `gate: "fail"` (command
  failure or apply failure) → `outcome: "fail"`, `gate_result: "fail"`. This is
  a task result, **not** a `gate_error`.
- Timeout, Docker/spawn error, non-zero container exit, missing/malformed/
  semantically invalid container result, or host I/O setup error →
  `outcome: "gate_error"`, `gate_result: "error"` with `error.kind`.

## Worktree snapshot usage

```ts
import { createWorktreePatch } from "./snapshot";

const snapshot = createWorktreePatch({ worktree, baseCommit });
// snapshot.patch       Uint8Array binary-safe git patch
// snapshot.diff_sha256 sha256 hex of patch bytes
// snapshot.tree_hash   git tree object id of the final tree
```

`createWorktreePatch` uses a temporary `GIT_INDEX_FILE` under `os.tmpdir()`
(same approach as `src/gate/tree.ts`): `git add -A` + `git write-tree` to capture
tracked changes and untracked non-ignored files, respecting `.gitignore` and
never including `.git/`. It validates `baseCommit` with
`git rev-parse --verify <base>^{commit}` and produces the patch via
`git diff --binary --full-index --no-color <base> <tree>`. The worktree and its
real index are not modified; the temp index directory is removed in `finally`.
An empty diff produces a 0-byte patch and matching hashes.

## Container layout and draft `gate.json`

Container defaults: input `/input`, output `/output`, evaluator `/evaluator`,
scratch workspace `/workspace/repo`.

- `/input/patch.diff` — patch bytes copied by the host (read-only mount).
- `/evaluator/gate.json` — draft gate config baked into the image.
- `/evaluator/base/` — clean git checkout at `base_commit` baked into the
  image. The entrypoint copies it into `/workspace/repo` and verifies
  `git rev-parse HEAD` equals `base_commit`.
- `/evaluator/hidden/...` — hidden test files baked into the image.
- `/workspace/repo` — writable scratch workspace (tmpfs).
- `/output/result.json` — container result written atomically.

Draft `gate.json` shape (provisional; see `T08`/`T11`):

```json
{
  "version": 1,
  "base_commit": "<40-hex commit id>",
  "commands": [
    { "id": "typecheck", "argv": ["bun", "run", "typecheck"], "cwd": "." }
  ],
  "hidden_tests": [
    {
      "source": "hidden/regression.test.ts",
      "target": "tests/hidden/regression.test.ts"
    }
  ]
}
```

- `commands` is non-empty with unique non-empty ids and non-empty string
  `argv` arrays; commands run directly via `spawnSync` (no shell parsing),
  sequentially, with a minimal environment (`PATH`, `HOME=/tmp`,
  `LANG`/`LC_ALL=C.UTF-8`, `TZ=UTC`; host secrets are not forwarded). All
  commands are recorded even after one fails.
- `cwd` defaults to `.` and must stay inside the workspace (no absolute path
  or `..` escape).
- Hidden `source` paths are relative to `/evaluator` and must resolve to an
  existing file inside it. Hidden `target` paths are relative to the workspace,
  must stay inside it, and must not be under `.git`. Hidden files are copied
  **after** the patch applies, overwriting any file the agent created at the
  target path. If the patch does not apply, the container returns
  `gate: "fail"`, `apply: "failed"`, no commands, and never copies hidden tests.
- Empty patches are a successful no-op apply.
- Setup/config errors throw and exit non-zero from the CLI; the host maps that
  to `gate_error`.

Container `result.json` (`ContainerResult`) records `version: 1`,
`gate`, `apply`, `base_commit`, per-command `argv`/`exit_code`/timestamps/
duration/stdout/stderr/optional `error`, and overall timings. The host
validates its shape and semantics before trusting it.

## Building a task image

The Dockerfile here is a provisional evaluator base with Bun + git and the
entrypoint `["bun", "/evaluator/evaluate.ts"]`. Task images extend the built
evaluator image and bake:

- `/evaluator/base` — clean git checkout at the task `base_commit`;
- `/evaluator/gate.json` — the task gate config;
- `/evaluator/hidden/...` — hidden tests.

Sketch (draft):

```dockerfile
FROM <evaluator-image-pinned-by-digest>
COPY base /evaluator/base
COPY gate.json /evaluator/gate.json
COPY hidden /evaluator/hidden
```

After building/pushing, task images must be referenced by digest
(`Repository@sha256:...`). The `oven/bun:1` base tag and the task image base
digest are provisional and must be pinned before any real evaluation.

## Assumptions and open TODOs

These are **not** decided by this code:

- `TODO (T08)` — gate manifest schema. The `gate.json` shape above and the
  `GateConfig`/`HiddenTestCopy` types are draft assumptions pending the final
  manifest schema and alignment with `core/schemas/`.
- `TODO (T09)` — isolation details and retry policy for `gate_error` (the
  container emits the error classification; retry/backoff policy is open). The
  hardening flags implement draft `ASSUMPTION (A9)`, not a fixed handoff
  decision.
- `TODO (T11)` — severity ladder (`S0`–`S3`) is not implemented here; the
  evaluator currently reports only gate/apply/commands. The exact mapping from
  checks to severity and policy is open (`ASSUMPTION A10`).
- `TODO (T10)` — flake probe count/calibration repetitions are not set.
- `TODO (T30)` — safety ceiling values. `timeout_ms` is optional with no
  default; wall-clock/token/GPU ceilings and the exact external ceiling rule
  are open (`ASSUMPTION A20`).
- Image base pinning — `oven/bun:1` is provisional; task image bases must be
  digest-pinned when built/pushed.
- Hidden-test copy semantics — the current literal copy-after-apply, overwrite
  behavior is a draft implementation choice; final test integrity/hash and
  hidden-test placement rules depend on `T08`/`T11`.

## Tests

`tests/evaluator.test.ts` uses real temporary git repositories for snapshot and
apply behavior, and an injected fake Docker runner plus direct entrypoint calls
for the host/container logic. It performs no real Docker builds/runs and makes
no network calls.
