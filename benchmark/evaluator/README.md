# Evaluator A (Docker, one-way)

Draft implementation of the external benchmark evaluator from
`docs/benchmark-protocol.md` §4 / §4.1. It lives on the `harness-bench` side
and is never imported by the runtime.

> **Status: draft scaffolding, not a pilot decision.** The C-02 hardening
> (integrity baseline, hidden-source protection, non-root gate commands,
> stdout result without an `/output` mount, timeout cleanup, bounded tmpfs,
> symlink-preserving copy, snapshot exclusions) and the audit-remediation
> hardening (dev-0086: post-order workspace ownership under dropped
> capabilities, structured hidden-target violations, bounded command output,
> stricter `baseCommit`/image/`container_user` validation, and
> `pyproject.toml`/`setup.cfg` test-infra coverage) are implemented and
> covered by direct/fake tests. No real Docker build/run has been exercised
> yet. Items marked `TODO`/`ASSUMPTION` below are open; do not treat them as
> finalized.

## Files

- `snapshot.ts` — host-side one-way worktree snapshot (`createWorktreePatch`),
  excluding untracked secret/backup patterns while keeping tracked base files.
- `container/evaluate.ts` — container entrypoint that applies the patch to a
  clean base checkout, freezes/verifies test and test-infrastructure integrity,
  protects hidden sources, copies baked hidden tests, runs gate commands as a
  non-root command identity, and (in container mode) prints `ContainerResult`
  JSON to stdout. Direct tests can still request a result file
  (`writeResultFile` option, default `true`).
- `container/Dockerfile` — provisional base image with Bun + git.
- `run.ts` — host Docker runner, validation, stdout result parsing, result
  classification, timeout cleanup, host `evaluator_result.json` writing, and
  CLI.

## One-way and isolation invariants

- The agent worktree, ledger, and hidden tests are never mounted into the
  container. The host copies only patch bytes into a temp input directory and
  mounts it read-only at `/input`. There is **no writable `/output` mount**:
  the container entrypoint prints `ContainerResult` JSON to stdout, and the
  host parses/validates it and writes `evaluator_result.json` itself.
- No network (`--network none`), read-only root filesystem,
  `--security-opt no-new-privileges`, and `--cap-drop ALL` plus only
  `SETUID`, `SETGID`, and `CHOWN` for the root entrypoint. The entrypoint runs
  as root so it can read root-only hidden sources and drop privileges for gate
  commands; gate commands run as non-root `EVALUATOR_COMMAND_USER` (default
  `65534:65534`). The host input `container_user` is validated as non-root
  numeric `uid:gid` with **both** `uid` and `gid` non-zero and passed as
  `EVALUATOR_COMMAND_USER`.
- Hidden source protection: task images must
  `chown -R root:root /evaluator/hidden && chmod -R go-rwx /evaluator/hidden`.
  Running as root, the entrypoint fails closed unless `/evaluator/hidden` and
  every hidden source file are root-owned and not group/other accessible;
  after copying hidden files into the workspace it chowns the workspace to
  the command identity so untrusted commands cannot read hidden sources. The
  ownership preparation is post-order: it adds owner access bits and reads
  directory children **before** `lchown` (bottom-up), and `lchown`s symlinks
  without following or chmodding their targets, so it works with dropped caps
  (no `CAP_FOWNER`/`CAP_DAC_OVERRIDE`). In
  direct non-root entrypoint tests, hidden sources are restricted with
  `chmod 000` before commands run.
- Tmpfs scratch is bounded: `/workspace` at 512m and `/tmp` at 128m; the base
  checkout copy preserves symlinks verbatim (`verbatimSymlinks: true`).
- The host names the container with `--name alh-eval-<uuid>` and cleans it up
  via `docker rm -f` on timeout, Docker/spawn error, non-zero exit, or thrown
  runner error (best-effort cleanup that never masks the result); clean exits
  are removed by `--rm`. Host temp cleanup is non-fatal so writing
  `evaluator_result.json` always occurs.
- The host never reads hidden tests; they are baked into the task image under
  `/evaluator/`.
- The evaluator result (the host-validated container stdout result) is the
  truth. Harness logs are not consulted to decide `pass`/`fail`.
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
  `image` (`Repository@sha256:<64 lowercase hex>`, rejecting option-like
  leading `-` and whitespace), readable file `patch_path`, non-empty
  `output_dir` (host-side result location; it is not mounted into the
  container).
- Optional: `timeout_ms` (positive safe integer; no default is set — see
  `TODO T30`), `container_user` (non-root numeric `uid:gid` with neither uid
  nor gid `0`, default `65534:65534`; exported as
  `EVALUATOR_COMMAND_USER`), `memory_mb` (positive
  integer), `cpus` (positive finite number), `pids_limit` (positive integer).
- Unknown fields and invalid values are rejected fail-closed.

## Host result (`EvaluatorResult`)

`run.ts` writes `evaluator_result.json` into host `output_dir` atomically
(pretty JSON + trailing newline, temp file + rename) after temp cleanup. The
CLI prints the same JSON and exits `0` for `pass`/`fail`, `2` for
`gate_error`, and `1` for usage/validation errors.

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
  "inner": { "...": "validated ContainerResult parsed from container stdout when available" },
  "error": { "kind": "docker | timeout | invalid_result | io", "message": "..." }
}
```

Classification:

- Container exit `0` and a valid `ContainerResult` JSON on stdout with
  `gate: "pass"` → `outcome: "pass"`, `gate_result: "pass"`. A passing result
  must not include `integrity_violations` (host validation rejects it as
  `invalid_result`).
- Container exit `0` and a valid `ContainerResult` with `gate: "fail"`
  (command failure, apply failure, test-integrity violation, or hidden-target
  collision violation) → `outcome: "fail"`, `gate_result: "fail"`. This is a
  task result, **not** a `gate_error`.
- Timeout, Docker/spawn error, non-zero container exit, empty/malformed/
  semantically invalid container stdout result, or host I/O setup error →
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
never including `.git/`. Before `write-tree`, untracked additions matching
conservative secret/backup patterns are force-removed from the temp index:
`.env`, `.env.*` except `.env.example`, `*.pem`/`*.key`/`*.p12`/`*.pfx`,
`id_rsa`/`id_ed25519`, ssh/aws/gnupg/secrets/credentials directories,
credential dotfiles (`.git-credentials`, `.netrc`, `.npmrc`, `.pypirc`), and
`*.bak-pre-alh-*` files or directory segments. Tracked base files are never
removed, even when their names match (for example a committed `.env`). It
validates `baseCommit` by rejecting leading `-` values and resolving via
`git rev-parse --verify --end-of-options <base>^{commit}` to a full 40- or
64-hex commit OID, and produces the patch via `git diff --binary --full-index
--no-color <resolved-base> <tree>`. The worktree and its real index are not
modified; the temp index directory is removed in `finally`. An empty diff
produces a 0-byte patch and matching hashes.

## Container layout, integrity baseline, and draft `gate.json`

Container defaults: input `/input` (read-only bind), evaluator `/evaluator`,
scratch workspace `/workspace/repo` (tmpfs, 512m), scratch `/tmp` (tmpfs,
128m). There is no `/output` mount; the container writes result JSON to stdout
and the host writes `evaluator_result.json`.

- `/input/patch.diff` — patch bytes copied by the host (read-only mount).
- `/evaluator/gate.json` — draft gate config baked into the image.
- `/evaluator/base/` — clean git checkout at `base_commit` baked into the
  image. The entrypoint copies it into `/workspace/repo` with
  `verbatimSymlinks: true` and verifies `git rev-parse HEAD` equals
  `base_commit`.
- `/evaluator/hidden/...` — hidden test files baked into the image; task
  images must make them root-owned and not group/other accessible (see above).
- `/workspace/repo` — writable scratch workspace (tmpfs, 512m).
- `/tmp` — writable scratch (tmpfs, 128m).

Direct tests can call `runContainerEvaluation` with explicit
`inputDir`/`outputDir`/`evaluatorDir`/`workspaceDir` and `writeResultFile:
true` (the default) to write `/output/result.json`; the container `main`
entrypoint calls `runContainerEvaluation({ writeResultFile: false })` and
prints the JSON result to stdout.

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
  `LANG`/`LC_ALL=C.UTF-8`, `TZ=UTC`; host secrets are not forwarded). When the
  entrypoint runs as root, each command runs with the non-root
  `EVALUATOR_COMMAND_USER` uid/gid, and workspace ownership preparation runs
  post-order before commands. All commands are recorded even after one fails.
- Command output is bounded and truncated per stream and across the whole
  result: at most 1 MiB of stdout and 1 MiB of stderr per command, with a
  shared 4 MiB serialized budget across all captured output, and a 16 MiB
  per-stream capture ceiling. Truncated streams end with an explicit
  `[evaluator: output truncated]` marker; exceeding the hard capture ceiling
  marks the command with an error and fails the gate.
- `cwd` defaults to `.` and must stay inside the workspace (no absolute path
  or `..` escape).
- Hidden `source` paths are relative to `/evaluator` and must resolve to an
  existing file inside it. Hidden `target` paths are relative to the workspace,
  must stay inside it, and must not be under `.git`. Hidden files are copied
  **after** the patch applies and integrity passes, overwriting an existing
  regular file at the target path. Agent-induced collisions at a hidden target
  (symlink, directory, other non-regular file, parent/path escape, or `.git`
  segment) return a structured `gate: "fail"` result with
  `integrity_violations` and no commands instead of an uncaught error. If the
  patch does not apply, the container returns `gate: "fail"`,
  `apply: "failed"`, no commands, and never copies hidden tests.
- **Test-integrity freeze:** before applying the patch, the entrypoint scans
  and freezes hashes/modes/targets of existing test files (broad multi-language
  test dirs/patterns) and test-infrastructure files (for example
  `package.json`, `bunfig.toml`, `.bunfig.toml`, `tsconfig.json`,
  `pyproject.toml`, `setup.cfg`, known
  lockfiles, pytest/tox/conftest, jest/vitest configs/setup, karma/mocha
  configs, and CI workflow files). After the patch applies, it re-scans; if any
  frozen test or test-infra file was modified/deleted/replaced or test infra
  was added, it returns `gate: "fail"`, `apply: "applied"`, `commands: []`,
  `error`, and optional `integrity_violations` (the gate remains a task fail,
  not `gate_error`). Hidden tests are not copied on integrity failure.
- Empty patches are a successful no-op apply.
- Setup/config errors throw and exit non-zero from the CLI/container; the host
  maps that to `gate_error`.

Container `ContainerResult` records `version: 1`, `gate`, `apply`,
`base_commit`, per-command `argv`/`exit_code`/timestamps/duration/stdout/
stderr/optional `error`, overall timings, optional top-level `error`, and
optional `integrity_violations`. Captured stdout/stderr stay within the
bounded/truncated limits above. The host validates the result's shape and
semantics before trusting it.

## Building a task image

The Dockerfile here is a provisional evaluator base with Bun + git and the
entrypoint `["bun", "/evaluator/evaluate.ts"]`; it runs as root at container
start with capability dropping/reserved capabilities configured by the host.
Task images extend the built evaluator image and bake:

- `/evaluator/base` — clean git checkout at the task `base_commit`;
- `/evaluator/gate.json` — the task gate config;
- `/evaluator/hidden/...` — hidden tests, protected with
  `RUN chown -R root:root /evaluator/hidden && chmod -R go-rwx /evaluator/hidden`
  (or equivalent).

Sketch (draft):

```dockerfile
FROM <evaluator-image-pinned-by-digest>
COPY base /evaluator/base
COPY gate.json /evaluator/gate.json
COPY hidden /evaluator/hidden
RUN chown -R root:root /evaluator/hidden && chmod -R go-rwx /evaluator/hidden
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
  decision. The real Docker root entrypoint + non-root child UID path with
  protected hidden sources has **not** been exercised in a real container/CI
  yet; tests use direct calls/fake Docker runners.
- `TODO (T11)` — severity ladder (`S0`–`S3`) is not implemented here; the
  evaluator reports gate/apply/commands and raw `integrity_violations`. The
  exact mapping from checks to severity and policy is open (`ASSUMPTION A10`).
- `TODO (T10)` — flake probe count/calibration repetitions are not set.
- `TODO (T30)` — safety ceiling values. `timeout_ms` is optional with no
  default; wall-clock/token/GPU ceilings and the exact external ceiling rule
  are open (`ASSUMPTION A20`).
- Image base pinning — `oven/bun:1` is provisional; task image bases must be
  digest-pinned when built/pushed.
- Hidden-test copy semantics — the current literal copy-after-apply, overwrite
  behavior (after integrity freeze, rejecting symlink/directory targets) is a
  draft implementation choice; final hidden-test placement/hash rules depend on
  `T08`/`T11`.

## Tests

`tests/evaluator.test.ts` uses real temporary git repositories for snapshot and
apply behavior, and an injected fake Docker runner plus direct entrypoint calls
for the host/container logic. It covers the integrity baseline/violations
contract, hidden-source protection paths, post-order ownership preparation with
injectable filesystem operations, structured hidden-target collision failures,
bounded/truncated command output, stricter `baseCommit`/image/`container_user`
validation, `pyproject.toml`/`setup.cfg` test-infra detection, stdout result
parsing, timeout cleanup via `docker rm -f`, snapshot exclusions, and
tmpfs/flag arguments. It performs no real Docker builds/runs and makes no
network calls.
