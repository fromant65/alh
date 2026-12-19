# Task 0040 — Evaluator A (Docker, one-way, hidden tests inside image) + worktree patch snapshot

## Goal

Create the external benchmark evaluator (`harness-bench` side, never part of the
runtime) implementing the Evaluator A contract from
`docs/benchmark-protocol.md` §4 and the one-way tree snapshot from §4.1:

1. **Worktree patch snapshot**: from an agent worktree + base commit, produce a
   binary-safe git patch (tracked + untracked, excluding `.git`/artifact store)
   plus `diff_sha256` and git `tree_hash`.
2. **Container-side entrypoint** (runs inside the task image, hidden tests
   baked into the image): clean base checkout copy in a writable scratch
   workspace, apply the patch (`git apply --binary`), copy hidden test files
   from the image into the workspace, run the configured gate commands, write
   `result.json` with gate/apply/commands/timings. Apply failure is a task
   `fail`; missing/malformed/command-infra setup is a hard error (non-zero exit
   -> host `gate_error`).
3. **Host-side Docker runner**: validate an immutable digest-pinned image,
   copy only the patch into a temp input dir (mounted read-only) and mount a
   temp output dir writable; run `docker run --rm --network none --read-only`
   with non-root user, `--cap-drop ALL`, `--security-opt no-new-privileges`,
   tmpfs scratch, optional limits; never mount the agent worktree or Docker
   socket; read/validate the container result, distinguish `pass` / `fail` /
   `gate_error` (infra), and write `evaluator_result.json` to the caller's
   output dir atomically. No network calls in the evaluator; no hidden tests on
   the host.
4. **Tests** with injected fake Docker runner and direct container-entrypoint
   logic (no real Docker build/run in tests) plus real git repositories for the
   snapshot/apply tests.
5. **README + draft Dockerfile** documenting the contract, assumptions and
   TODOs (`T08`/`T09`/`T11` remain open; do not present draft choices as final
   decisions).

This is setup for the benchmark (D-09 pilot not run here). Do not add
dependencies; use Bun/`node:` builtins only. Do not modify the runtime `src/`
or existing harness behavior.

## Scope (allowed paths)

- `benchmark/evaluator/snapshot.ts` (new)
- `benchmark/evaluator/container/evaluate.ts` (new)
- `benchmark/evaluator/container/Dockerfile` (new)
- `benchmark/evaluator/run.ts` (new)
- `benchmark/evaluator/README.md` (new)
- `tests/evaluator.test.ts` (new)

Do not edit anything else (no `src/`, no `package.json`, no docs outside
`benchmark/evaluator/`, no other tests). If typecheck needs `tsconfig.json`
changes, report it instead of editing; imported files under
`benchmark/evaluator/` should still be checked through the tests' imports.

## Contracts and behavior

### 1. `benchmark/evaluator/snapshot.ts`

```ts
export interface WorktreePatch {
  patch: Uint8Array;
  diff_sha256: string; // sha256 hex of patch bytes
  tree_hash: string;   // git tree object id of the final worktree tree
}
export function createWorktreePatch(input: {
  worktree: string;
  baseCommit: string;
}): WorktreePatch;
```

- Use a temporary index file outside the worktree (`GIT_INDEX_FILE` under
  `os.tmpdir()`), `git add -A`, `git write-tree` (same approach as
  `src/gate/tree.ts`) to get `tree_hash` covering tracked changes + untracked
  non-ignored files; respect `.gitignore`; never include `.git/` or the
  artifact store inside `.git/`.
- Validate `baseCommit` resolves to a commit (`git rev-parse --verify
  <base>^{commit}`), failing with a clear `Error`.
- Patch = raw bytes from `git diff --binary --full-index --no-color
  <baseCommit> <tree_hash>` from the worktree (no `encoding: "utf8"` so binary
  bytes are preserved; `maxBuffer` generous ~256 MiB). Empty diff is allowed
  (0-byte patch).
- `diff_sha256` = sha256 of the patch bytes.
- Must not modify the worktree/index (temp index only) and must clean the temp
  index directory in `finally`.

### 2. `benchmark/evaluator/container/evaluate.ts` (runs inside image)

Draft gate config contract (documented as an assumption pending `T08`/`T11`;
keep minimal):

```ts
export interface GateCommandConfig {
  id: string;        // unique non-empty
  argv: string[];    // non-empty array of non-empty strings; no shell parsing
  cwd?: string;      // optional relative dir inside workspace (default ".")
}
export interface HiddenTestCopy {
  source: string;    // relative path under <evaluatorDir> (e.g. "hidden/foo.test.ts"); no escape/absolute
  target: string;    // relative path inside workspace repo (e.g. "tests/hidden/foo.test.ts"); no escape/absolute/.git
}
export interface GateConfig {
  version: 1;
  base_commit: string;
  commands: GateCommandConfig[]; // non-empty
  hidden_tests?: HiddenTestCopy[];
}
export interface ContainerCommandResult {
  id: string;
  argv: string[];
  exit_code: number | null;
  started_at: string;
  ended_at: string;
  duration_ms: number;
  stdout: string;
  stderr: string;
  error?: string;
}
export interface ContainerResult {
  version: 1;
  gate: "pass" | "fail";
  apply: "applied" | "failed";
  base_commit: string;
  commands: ContainerCommandResult[];
  started_at: string;
  ended_at: string;
  duration_ms: number;
  error?: string;
}
export function runContainerEvaluation(options?: {
  inputDir?: string;      // default "/input" (contains patch.diff)
  outputDir?: string;     // default "/output" (writes result.json)
  evaluatorDir?: string;  // default "/evaluator" (contains gate.json, base/, hidden/...)
  workspaceDir?: string;  // default "/workspace/repo" (writable scratch)
  env?: Record<string, string | undefined>; // tests only; defaults to process.env
}): ContainerResult;
```

Behavior:
- Defaults match the container layout; tests pass temp paths. `if
  (import.meta.main)` CLI: call `runContainerEvaluation()`, print nothing (or
  JSON) and exit 0; on thrown setup error print message to stderr and exit 1
  (host treats nonzero/no result as `gate_error`).
- Strict config validation (throw `Error` on invalid): `version===1`,
  non-empty `base_commit`, non-empty `commands`, unique non-empty ids,
  non-empty string argv elements, `hidden_tests` shape; resolve `cwd` inside
  workspace (reject escape); hidden `source` must stay inside `evaluatorDir`
  (resolve relative; no `..` escape; must exist as a file); hidden `target`
  stays inside workspace and not under `.git`.
- Copy `<evaluatorDir>/base` recursively to `workspaceDir` (recreate an empty
  workspace first; `fs.cpSync`). Verify `git -C workspaceDir rev-parse HEAD`
  equals `base_commit`; mismatch throws setup error (non-zero CLI exit).
- Patch: read `<inputDir>/patch.diff` (must exist). If non-empty, run `git
  apply --binary --whitespace=nowarn <patchPath>` in workspace (direct argv,
  no shell). Apply failure is NOT an exception: return `ContainerResult`
  `{gate:"fail", apply:"failed", commands:[], error:"git apply failed:
  <stderr/stdout excerpt>"}` and write it to `<outputDir>/result.json`.
  Empty patch is a successful no-op apply.
- Hidden tests: copy each `source` (relative to `evaluatorDir`) to `target`
  inside workspace after the patch applies (create parent dirs; overwrite any
  file the agent created at that target path).
- Run each command sequentially with `spawnSync(argv[0], argv.slice(1),
  {cwd, env: minimalEnv, encoding:"utf8", maxBuffer: 256 MiB})`; minimal env =
  `{PATH: env.PATH ?? process.env.PATH, HOME: "/tmp", LANG: "C.UTF-8",
  LC_ALL: "C.UTF-8", TZ: "UTC"}` (never pass host secrets env vars). Capture
  timestamps/duration/stdout/stderr; `exit_code` = status ?? null; spawn
  error -> `error` message and null exit code; gate fails if any command is not
  exit 0 or has an error. Commands keep running sequentially even after a fail
  (record all outcomes).
- Timings ISO timestamps + `duration_ms`; write `result.json` as pretty JSON
  + trailing newline (mkdir outputDir recursive; write temp+rename in same dir
  as simple atomic step).
- `gate` = `apply==="applied"` and every command succeeded.

### 3. `benchmark/evaluator/run.ts` (host runner + CLI)

```ts
export interface EvaluationInput {
  version: 1;
  run_id: string;
  task_id: string;
  image: string;        // MUST be immutable digest `Repository@sha256:<64 lowercase hex>`
  patch_path: string;
  output_dir: string;
  timeout_ms?: number;  // positive safe integer; only set when provided (T30 open; no default)
  container_user?: string; // default "65534:65534"; must be `uid:gid` numeric and non-root (uid !== 0)
  memory_mb?: number;   // positive int -> --memory <n>m
  cpus?: number;        // positive finite number -> --cpus <n>
  pids_limit?: number;  // positive int -> --pids-limit <n>
}
export interface EvaluatorError { kind: "docker" | "timeout" | "invalid_result" | "io"; message: string; }
export interface EvaluatorResult {
  version: 1;
  run_id: string;
  task_id: string;
  outcome: "pass" | "fail" | "gate_error";
  gate_result: "pass" | "fail" | "error";
  image: string;
  patch_sha256: string;
  started_at: string;
  ended_at: string;
  duration_ms: number;
  container: { exit_code: number | null; timed_out: boolean };
  inner?: ContainerResult;
  error?: EvaluatorError;
}
export interface DockerRunOptions { timeoutMs?: number; }
export interface DockerRunResult { status: number | null; stdout: string; stderr: string; timed_out?: boolean; error?: string; }
export interface DockerRunner { run(args: string[], options: DockerRunOptions): DockerRunResult; }
export const defaultDockerRunner: DockerRunner; // spawnSync("docker", args, {encoding:"utf8", maxBuffer:32MiB, timeout only if options.timeoutMs !== undefined, killSignal:"SIGKILL"}); set timed_out on ETIMEDOUT, capture error.message
export function validateEvaluationInput(input: unknown): EvaluationInput;
export function validateContainerResult(value: unknown): ContainerResult; // strict semantic/schema check; throws Error
export function buildDockerArgs(input: EvaluationInput, paths: {inputDir: string; outputDir: string}): string[];
export function runEvaluator(input: EvaluationInput, options?: {runner?: DockerRunner; dockerArgsBuilder?: typeof buildDockerArgs; now?: () => Date}): EvaluatorResult;
export function writeEvaluatorResult(result: EvaluatorResult, outputDir: string): string;
```

Host behavior:
- `validateEvaluationInput`: strict object/shape; non-empty `run_id`,
  `task_id`; `image` matches `^[^\s@]+@sha256:[a-f0-9]{64}$` (reject tags,
  missing digest, whitespace, empty repo); `patch_path` resolves to a readable
  file; `output_dir` non-empty; optional fields validated as above;
  `container_user` non-root numeric `uid:gid` (reject `0:0`/`0:...`); reject
  unknown? Be strict enough (check required types; do not silently accept
  invalid values).
- Temp dirs via `mkdtempSync(path.join(os.tmpdir(), "harness-evaluator-"))`;
  inside: `input/patch.diff` (copy patch bytes, `chmodSync 0o444`),
  `out/` (created, `chmodSync 0o777` so the non-root container can write),
  final logs not persistent. Read/copy patch bytes first; `patch_sha256` =
  sha256 of bytes. Cleanup temp root in `finally` (`rmSync recursive force`).
- `buildDockerArgs`: direct argv array:
  `["run","--rm","--network","none","--read-only","--cap-drop","ALL",
  "--security-opt","no-new-privileges","--user",user,
  "--tmpfs","/workspace:rw,nosuid,nodev","--tmpfs","/tmp:rw,nosuid,nodev",
  "--mount",`type=bind,source=${inputDir},target=/input,readonly`,
  "--mount",`type=bind,source=${outDir},target=/output`,
  ...(memory_mb? per flags), image]`.
  Mounts only these two temp dirs; never mount the worktree, repo, ledger,
  hidden tests, or Docker socket; reject temp dir paths containing `,` or
  newline defensively (or build safe paths under os.tmpdir; fail closed if
  unsafe).
- Run runner with `{...(timeout_ms!==undefined?{timeoutMs:timeout_ms}:{})}`.
  Interpret:
  - outcome pass/fail when container exit is 0 AND `<tempOut>/result.json`
    exists, parses, and validates via `validateContainerResult`; `gate_result`
    equals inner.gate; outcome = inner.gate === "pass" ? "pass" : "fail".
  - otherwise `outcome:"gate_error"`, `gate_result:"error"`,
    `error:{kind,message}`: timeout (`timed_out` or ETIMEDOUT error), docker
    runner error/non-zero exit, invalid/missing result, or I/O error. Do not
    classify a task gate fail as gate_error (inner valid result with gate
    "fail" -> outcome "fail").
  - Record host `started_at`/`ended_at`/`duration_ms`, container exit_code/
    timed_out; write final result JSON via `writeEvaluatorResult` (pretty JSON
    + newline, temp+rename in outputDir, mkdir recursive). Return result.
- CLI (`if (import.meta.main)`): accepts exactly one arg `<input.json>`; read
  JSON, `validateEvaluationInput`, `runEvaluator`, print
  `writeEvaluatorResult` result/JSON, exit 0 when outcome is `pass` or `fail`,
  exit 2 when `gate_error`; validation/usage/JSON errors print to stderr and
  exit 1.
- `defaultDockerRunner` sync spawn using `node:child_process` (no shell);
  timeout only when provided.

### 4. Dockerfile + README

- `benchmark/evaluator/container/Dockerfile`: base image with Bun + git
  (`FROM oven/bun:1` provisional, `apt-get install git ca-certificates`),
  copies `evaluate.ts` to `/evaluator/evaluate.ts`, sets entrypoint
  `["bun","/evaluator/evaluate.ts"]`. Mark in README that task images extend
  it and bake `/evaluator/base` (clean git checkout at base_commit),
  `/evaluator/gate.json`, `/evaluator/hidden/...`, and must be pinned by
  digest when built/pushed; the base tag itself is provisional.
- `benchmark/evaluator/README.md`: concise contract for host input/output,
  container layout/gate.json draft, one-way/no-network/read-only/digest
  invariants, snapshot usage, how to build a task image, and a registry of
  assumptions/TODOs (e.g., gate manifest schema `T08`, isolation/retry policy
  `T09`, severity ladder `T11`, safety ceiling `T30`, flake count `T10`,
  image base pinning, hidden-test copy semantics) explicitly marked as draft/
  TODO/ASSUMPTION, not decisions.

## Tests (test-first; `tests/evaluator.test.ts`)

Add failing tests first and record the observed RED before implementing.
No real Docker calls; no network. Use temp dirs under `os.tmpdir()` and clean
them up in `afterEach`. Cover at least:

1. `createWorktreePatch`:
   - temp git repo base commit; modify tracked file, add untracked file, delete
     another, add an ignored file (`.gitignore`); patch bytes non-empty,
     `diff_sha256` matches sha256, `tree_hash` matches `git write-tree` of the
     final tree / expected; apply patch with `git apply --binary` to a fresh
     clone/worktree at base and verify final contents match (binary bytes
     preserved too); worktree itself unchanged (status/index untouched).
   - empty diff returns 0-byte patch + matching hashes; invalid baseCommit
     throws clear Error.
2. `runContainerEvaluation`:
   - valid base git repo + patch (modifies file + adds file) + hidden test
     file copied into target + gate.json commands (e.g., `["sh","-c",...]` or
     `["test","-f",...]` checks hidden test + patched content) -> gate pass,
     apply applied, commands recorded with exit 0, timings, hidden file
     present, result.json written.
   - failing command -> gate fail, apply applied, command exit code nonzero,
     stdout/stderr captured.
   - apply failure (patch does not apply) -> gate fail, apply failed,
     commands empty, result.json written, error mentions git apply; hidden
     tests not copied/run.
   - hidden tests overwrite an agent-created file at target path; hidden source
     escape/absent and target escape/`.git` rejected; command cwd escape
     rejected; malformed gate.json (wrong version/missing commands/duplicate
     ids/empty argv/bad base_commit) rejected; base HEAD != base_commit
     rejected.
   - empty patch succeeds and runs commands on base.
3. `buildDockerArgs`/`runEvaluator` with `FakeDockerRunner`:
   - rejects mutable image tag / missing digest / malformed digest, root user
     (`0:0`), invalid timeout/limits, missing patch; accepts digest image and
     defaults (`--network none`, `--read-only`, `--cap-drop ALL`,
     `--security-opt no-new-privileges`, `--user 65534:65534`, tmpfs
     workspace/tmp, return code from docker runner zero).
   - args mount only generated temp input dir read-only and temp output dir
     writable; fake runner parses `--mount` args, verifies patch copy matches
     input bytes and there is no mount of a caller worktree path; includes
     optional `--memory/--cpus/--pids-limit` only when provided; image last;
     timeout passed only when input sets it.
   - fake runner writes a valid inner pass result -> outcome pass,
     gate_result pass, `evaluator_result.json` written to requested output
     dir with container exit 0, inner present, temp dirs cleaned; same for
     inner gate fail -> outcome fail (not gate_error); apply failed inner ->
     outcome fail.
   - gate_error cases: runner timeout (`timed_out:true`), nonzero exit without
     result, missing result file, malformed/invalid result JSON, spawn error
     -> outcome gate_error, gate_result error, error.kind correct, result JSON
     still written; no false pass.
   - IO/setup error (e.g., unreadable patch moved before run?) -> throws or
     returns gate_error per contract; test chosen path.
   - `validateContainerResult` valid/invalid shapes; `writeEvaluatorResult`
     atomic overwrite behavior.
4. CLI `if (import.meta.main)` maybe test via `spawnSync(bun, [run.ts,
   tmpInput])` with fake? No Docker injection via CLI; skip real docker; test
   usage error (missing args -> exit 1) only if no Docker needed. Container
   entrypoint CLI can be tested via spawnSync `bun container/evaluate.ts` with
   env? It uses default `/input` etc.; skip CLI or test exported function.
5. Existing 523 tests stay green; typecheck/schema validator pass.

## Acceptance

- A1 `createWorktreePatch` produces a binary-safe patch (tracked + untracked
  minus `.git`/ignored), `diff_sha256`, `tree_hash`, and never touches the
  worktree.
- A2 Container entrypoint applies patch to a clean base copy in scratch,
  copies image-hidden tests after apply, runs argv commands sequentially
  without host-secret env, writes valid `result.json`; apply failure is gate
  fail; setup errors are hard errors (exit nonzero -> host gate_error);
  paths/config validated fail-closed.
- A3 Host runner requires digest-pinned image, uses non-root/read-only/
  no-network/cap-drop/no-new-privileges/tmpfs, mounts only temp input ro and
  temp output rw (never worktree/hidden tests/socket), handles optional
  limits/timeout, classifies pass/fail/gate_error correctly (valid inner fail
  is not gate_error), and writes `evaluator_result.json` atomically.
- A4 README/Dockerfile document the draft contract and open TODO/ASSUMPTION
  items without presenting them as decided; no runtime code changed.
- A5 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass;
  no new dependencies; only the allowed files changed.

## Constraints

- Test-first: add failing tests first and record the observed RED.
- Never commit, stage, or push. Never edit outside Scope. Never print secrets.
- No real Docker runs/builds/network in tests; no new dependencies.
- Use Bun APIs or `node:` builtins only; English artifacts/comments; wrap
  errors clearly.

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
