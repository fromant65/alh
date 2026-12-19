# Task 0045 — Native execution CLI tools (`alh` gate/verify, ledger, artifacts, land, publish, status) + prompt wiring

## Goal

Expose the deterministic execution operations the native OpenCode Orchestrator
can call via shell (D-30), using the existing gate/ledger/artifacts/landing
kernels and the renamed store/refs:

- `alh ledger start|finish` (native v2 ledger events, active-run lifecycle),
- `alh gate run` (run + seal in the current worktree, store log/seal artifacts,
  record `gate_sealed` in the ledger) and `alh gate verify` (re-derive hashes
  from a seal + log + worktree),
- `alh artifact put|stat|get`,
- `alh land` (verified seal → integration branch landing, record `landed`),
- `alh publish` (explicit publish of a landed commit, record `published`),
- `alh runs`, `alh log --run`, `alh status --run`,
- keep `alh config install-open-code` working unchanged.

All native execution commands print pretty JSON to stdout and exit `0` when the
command itself completes, even when the domain outcome is `fail`, `invalid`, or
`valid: false` (the JSON carries the outcome). Usage/runtime errors print
`error: <message>` to stderr and exit `1` (unknown/missing command prints usage
to stderr and exits `2`). Update the `alh-orchestrator` and `alh-verifier`
prompts to use these tools appropriately. Do NOT touch docs/ or benchmark/ in
this slice.

## Scope (allowed paths)

- `src/cli.ts` (dispatch/help only; keep it thin)
- new `src/cli/**` (argument parsing, execution handlers, shared helpers)
- `src/gate/seal.ts` only if you add a shared seal-JSON parser/validator helper
- `core/opencode/orchestrator.md`
- `core/opencode/verifier.md`
- new `tests/cli-native.test.ts` (main coverage)
- existing `tests/**` only if strictly required by a refactor (do not weaken any
  existing assertions; `tests/opencode-install.test.ts` config CLI behavior must
  stay green)

Do not edit `src/gate/{run,tree}.ts`, `src/ledger/**`, `src/artifacts/**`,
`src/landing/**`, `src/store/**`, `src/config/**`, `core/` other than the two
prompts, or any docs unless strictly required (report instead).

## CLI contracts

Shared: `--cwd <dir>` (valid per command; default `process.cwd()`) selects the
repository/worktree root. File-path flags (`--file`, `--seal`, `--log`,
`--out`) resolve relative to that effective `--cwd`; absolute paths are used
as-is. Support `--flag value` (and `--flag=value` for existing config flags);
missing/invalid flag values throw clear errors. Validate `run` IDs through the
existing store helpers; validate positive integer flags.

### Run lifecycle helpers

- `alh ledger start --run <id> --goal <text> [--cwd <dir>]`
  - Requires non-empty `--run` and `--goal`.
  - If the run log already has events, fail with a clear error (`already` /
    started).
  - Appends `{type:"run_started", goal}` via `RunLog`; prints the appended
    event JSON.
- `alh ledger finish --run <id> --outcome <done|failed|aborted> [--cwd <dir>]`
  - Requires an existing started run (first event `run_started`) and no prior
    `run_finished`; otherwise fail closed.
  - Appends `{type:"run_finished", outcome}`; prints the event JSON.
- Execution commands `gate run`, `land`, `publish` must require an **active**
  run: log exists, first event is `run_started`, and no `run_finished` event.
  Validate this (and all flags) **before** any side effect (before running the
  gate command, landing, or publishing). Error clearly if not started/finished.

### `alh gate run --run <id> --command-id <id> [--task <id>] [--timeout-ms <ms>] [--cwd <dir>] -- <argv...>`

- `--run` and `--command-id` required non-empty; optional `--task` non-empty
  when present; optional `--timeout-ms` positive safe integer (no default
  timeout); require `--` followed by a non-empty argv array (use argv directly
  with `runGate`; no shell parsing by alh — callers pass `sh -c "..."` if
  needed).
- Require active run before executing.
- Run `runGate` with `worktree = cwd`, `command = argv`, `commandId`,
  `timeoutMs?`, and log/seal paths under `<storeRoot>/runs/<runId>/gates/`
  with unique names (must not overwrite previous gate logs/seals; pending
  `gate_sealed` event seq or sanitized command id + unique suffix is fine).
- Persist the gate outputs in the artifact store (`ArtifactStore`) when they
  exist: log as kind `log`, producer `alh-gate`, `run_id` + optional `task_id`;
  seal as kind `evidence`, producer `alh-gate`, `run_id` + optional `task_id`.
  Keep both `ref`s in the ledger event when present. If the seal is `null`
  (pin failure), no seal/log file may exist: record no refs.
- If `runGate` returns `seal === null` (pin failure, `outcome: "invalid"`):
  throw a clear error with the reason (stderr, exit 1), print no JSON, and do
  not append a `gate_sealed` event (never invent a tree hash). Otherwise (seal
  present, result `pass`/`fail`/`invalid`) append `gate_sealed` to the active
  run: `{type:"gate_sealed", task_id?, command_id, tree_hash: seal.tree_hash,
  result: seal.result, seal_ref?, log_ref?}` and print the JSON output below
  with `outcome = seal.result`.
- Output JSON:
  ```json
  {
    "run_id": "...", "task_id": "...", "command_id": "...",
    "outcome": "pass | fail | invalid",
    "reason": "...",            // only when runGate gave a reason
    "seal": { ... } | null,
    "log_path": "<abs path>",   // when the log file exists
    "seal_path": "<abs path>",  // when seal exists
    "log_ref": "artifact://...",// when stored
    "seal_ref": "artifact://..."// when stored
  }
  ```
  Optional fields omitted when absent. Exit 0 for completed gate executions
  (pass/fail/invalid).

### `alh gate verify --seal <path> --log <path> [--cwd <dir>]`

- Requires `--seal` and `--log`; resolve paths relative to effective cwd.
- Parse seal JSON strictly (object, `version === 1`, required fields: command_id,
  tree_hash, test_files_hash, env_hash, cache_key, log_sha256 non-empty strings;
  result in `pass|fail|invalid`; created_at non-empty string). Missing/malformed
  seal or unreadable log/not-a-repo → error exit 1 (stderr).
- Re-derive from the worktree (`--cwd`) and files:
  - `tree`: actual `gitTreeHash(cwd)` equals `seal.tree_hash`;
  - `test_files`: actual `testFilesHash(cwd, seal.tree_hash)` equals
    `seal.test_files_hash`;
  - `env`: actual `environmentHash(cwd)` equals `seal.env_hash`;
  - `cache_key`: recomputed `gateCacheKey({treeHash: seal.tree_hash,
    testFilesHash: seal.test_files_hash, commandId: seal.command_id,
    envHash: seal.env_hash})` equals `seal.cache_key`;
  - `log`: `sha256File(logPath)` equals `seal.log_sha256`.
- Output JSON:
  ```json
  {
    "valid": true,
    "checks": {
      "tree": { "ok": true, "expected": "...", "actual": "..." },
      "test_files": { "ok": true, "expected": "...", "actual": "..." },
      "env": { "ok": true, "expected": "...", "actual": "..." },
      "cache_key": { "ok": true, "expected": "...", "actual": "..." },
      "log": { "ok": true, "expected": "...", "actual": "..." }
    }
  }
  ```
  `valid` is the AND of all check `ok`; exit 0 even when `valid: false`.
  A missing pinned tree (`testFilesHash` failing because the tree object is
  absent) should be reported as a failed `test_files` check or thrown error
  rather than crashing silently; prefer error if `gitTreeHash`/`testFilesHash`
  cannot compute (e.g. not a repo), and normal mismatch handling otherwise.

### `alh artifact put --file <path> --kind <kind> --producer <name> [--run <id>] [--task <id>] [--media-type <type>] [--cwd <dir>]`

- Requires `--file`, `--kind` (existing artifact kinds: diff|file|report|log|
  screenshot|design|evidence), `--producer` non-empty; optional `--run`/`--task`/
  `--media-type` non-empty when present. Missing/unreadable file or invalid
  kind → error exit 1. Store via `ArtifactStore.open(storeRoot(cwd)).putFile`
  and print the `ArtifactStat` JSON.

### `alh artifact stat --ref <ref> [--cwd <dir>]`

- Requires `--ref`; prints `ArtifactStat` JSON (not found/invalid ref → error
  exit 1).

### `alh artifact get --ref <ref> --out <path> [--cwd <dir>]`

- Requires `--ref` and `--out`; write retrieved bytes to the resolved out path
  (create parent directories if needed, do not print binary to stdout); print
  JSON `{ ref, sha256, bytes, out_path }` (absolute out_path) and exit 0.

### `alh land --run <id> --task <id> --base <commit> --seal <path> --message <text> [--post-gate-command <shell> --post-gate-command-id <id> [--post-gate-timeout-ms <ms>]] [--cwd <dir>]`

- Require all of `--run`, `--task`, `--base`, `--seal`, `--message` non-empty;
  require active run before side effects.
- Parse seal strictly; require `seal.result === "pass"`; otherwise fail closed
  with clear error (do not land).
- Resolve worktree root: `ALH_WORKTREE_ROOT` env override when non-empty
  (resolved path), else `$XDG_STATE_HOME` (or `~/.local/state`) +
  `alh/worktrees`; compute `storeRoot(cwd)` and `projectId(cwd)`.
- Post-gate flags: `--post-gate-command` (shell string) and
  `--post-gate-command-id` must be given together; `--post-gate-command`
  expands to `["sh", "-c", value]`; `--post-gate-timeout-ms` positive integer
  only with a post-gate command. Any partial/mismatched combination → error
  before landing.
- Call `landTask` with `projectRoot: cwd`, `storeRoot`, `worktreeRoot`,
  `projectId`, `baseCommit`, `verifiedTree: seal.tree_hash`, `taskId`, `message`,
  and optional `postGate`. Append ledger event
  `{type:"landed", task_id, base_commit, tree_hash: result.treeHash,
  landed_commit: result.landedCommit, integration_ref: result.integrationRef}`
  to the active run. Print the `LandResult` JSON. Exit 0 on success; landing
  conflicts/post-gate failures throw → stderr error exit 1 (do not append the
  `landed` event on failure).

### `alh publish --run <id> --to <branch> --commit <landedCommit> [--post-gate-command <shell> --post-gate-command-id <id> [--post-gate-timeout-ms <ms>]] [--cwd <dir>]`

- Require `--run`, `--to`, `--commit` non-empty; active run required before side
  effects; post-gate flags same pairing rules as `land`.
- Call `publish` with `projectRoot: cwd`, `storeRoot`, `worktreeRoot`,
  `projectId`, `targetBranch: to`, `landedCommit: commit`, optional `postGate`.
- Append `{type:"published", target_branch: result.targetBranch,
  landed_commit: commit, published_commit: result.publishedCommit,
  method: result.method}`; print `PublishResult` JSON. On publish failure do
  not append the event.

### `alh runs [--cwd <dir>]`, `alh log --run <id> [--cwd <dir>]`, `alh status --run <id> [--cwd <dir>]`

- `runs`: existing `{ store, runs: sorted dirs }`.
- `log`: raw JSONL file contents (empty if missing), as before.
- `status`: require `--run`; read events; missing log file → error exit 1
  (`run <id>` not found). Print summary:
  ```json
  {
    "run_id": "...",
    "event_count": 4,
    "started": true,
    "goal": "..." | null,
    "finished": "done | failed | aborted" | null,
    "gates": [{ "task_id": "...", "command_id": "...", "tree_hash": "...", "result": "...", "seal_ref": "...", "log_ref": "..." }],
    "lands": [{ "task_id": "...", "base_commit": "...", "tree_hash": "...", "landed_commit": "...", "integration_ref": "..." }],
    "publishes": [{ "target_branch": "...", "landed_commit": "...", "published_commit": "...", "method": "..." }]
  }
  ```
  Optional event fields omitted per item when absent; `started` is true iff the
  first event is `run_started`; `goal` is its goal or null; `finished` is the
  `run_finished` outcome or null. Arrays in ledger order.

## Prompt updates

### `core/opencode/orchestrator.md`
Add a concise section (e.g. `## Harness evidence tools (alh)`) explaining that
when the `alh` CLI is available, the orchestrator can record deterministic
evidence: `alh ledger start --run <id> --goal "<text>"` /
`alh ledger finish --run <id> --outcome done|failed|aborted`,
`alh gate run --run <id> --command-id <id> -- sh -c "<command>"` (prints JSON
with outcome/seal/paths/refs), `alh gate verify --seal <path> --log <path>`,
`alh artifact put ...`, and only when the user explicitly asks to integrate/
publish, `alh land ...` / `alh publish ...`. State commands print JSON and
non-zero exit means a tool/usage error; inspect outputs and report observed
evidence; if `alh` is unavailable, run the checks directly and say so. Preserve
all existing rules (single writer, question tool, background subagents, no
commit/push unless asked; add "Do not land or publish unless the user explicitly
asks."). Do not reference local_harness repo paths.

### `core/opencode/verifier.md`
Add a concise bullet: when `alh` is available, use `alh gate verify --seal
<path> --log <path>` to re-derive sealed tree/test/env/cache/log hashes before
trusting gate evidence; report mismatches as blocking findings. Keep existing
read-only/verdict rules and do not write handoff files.

## Tests (test-first; record observed RED)

Create `tests/cli-native.test.ts` spawning the real CLI via
`process.execPath` (`bun src/cli.ts ...`) against temporary real git
repositories (`--cwd <tmpRepo>`, never the real user config/repo store). Cover:

- help includes native commands and exits 0; unknown command exits 2.
- ledger start/finish lifecycle: JSON/event shape, ledger line v2, duplicate
  start error, finish before start error, duplicate finish error, invalid
  outcome error.
- gate run: pass path (`sh -c "true"` or echo) → exit 0, JSON outcome pass,
  seal result pass/tree hash equals `gitTreeHash`, log/seal paths exist,
  `log_ref`/`seal_ref` artifacts exist in `ArtifactStore` with expected kind/
  producer/run_id, ledger has `gate_sealed`; failing command → outcome/seal
  fail still exit 0; worktree-mutating command → outcome/seal invalid; missing
  active run → error exit 1 and command side effect not executed; empty argv /
  missing `--` / bad timeout errors.
- gate verify: valid seal+log → `valid: true` with all five checks ok; tampered
  log → `valid: false` log check false; tampered seal field (e.g. env_hash or
  test_files_hash) → `valid: false`; missing/malformed seal/log → exit 1.
- artifact put/stat/get: roundtrip bytes, JSON shapes, invalid kind/missing file
  errors.
- land CLI in a temp repo with a base commit and modified worktree: start run,
  gate pass, seal, `land --run ... --task T-1 --base <base> --seal <path>
  --message "land T-1"` → exit 0, `integrationRef` `refs/heads/alh/integration`,
  landed commit/tree matches, `alh/integration` ref points to landed commit,
  ledger has `landed`; wrong seal result (use failed gate seal) → error exit 1
  and no landing ref created; post-gate flag mismatch errors before landing;
  land without active run errors. Then create another branch at base (not
  checked out) and run `publish --run ... --to <branch> --commit <landed>` →
  exit 0, target branch points to published commit, ledger has `published`
  event.
- runs/log/status: summary shape after events (gates/lands/publishes,
  started/goal/finished/event_count), raw log matches file, missing run status
  error, `runs` lists the run dir.
- config `install-open-code` existing tests stay green (no behavior change).

## Constraints

- Test-first: write failing tests first and record observed RED; then implement.
- Do not modify ledger/gate/landing/artifacts/store algorithms beyond allowed
  helper in `src/gate/seal.ts`; do not weaken existing tests.
- No new dependencies; use Bun + `node:` builtins.
- Do not touch real `~/.config/opencode/opencode.json`, never print secrets,
  never commit/stage/push.
- English artifacts; commands with `export PATH="$HOME/.bun/bin:$PATH"`.

## Acceptance

- A1 All commands/flags/JSON/exit behavior above work, with active-run
  enforcement before side effects; `alh config install-open-code` keeps
  working.
- A2 Prompts updated with alh evidence-tool usage and no repo-local paths.
- A3 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass;
  only in-scope files changed.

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
  - RED: <observed failing test>
  - GREEN: <observed pass>
validation:
  - bun test: <result>
  - bun run typecheck: <result>
  - python3 core/schemas/validate.py: <result>
risks:
  - <remaining risk or none>
```
