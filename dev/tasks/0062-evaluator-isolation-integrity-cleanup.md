# Task 0062 — Evaluator A isolation, integrity freeze, timeout cleanup and snapshot exclusions

## Goal

Fix audit critical finding C-02 in Evaluator A:
- Freeze existing test files and test-infrastructure files at the base checkout
  (hash comparison) and fail the gate on integrity violations without running
  commands.
- Prevent untrusted test/code commands from reading baked hidden test sources;
  run commands with a separated non-root child identity and fail closed if
  hidden sources are not restricted.
- Stop mounting a writable `/output` directory into the untrusted container:
  the container emits the result JSON on stdout; the host parses/validates it
  and writes `evaluator_result.json` itself.
- Kill/remove timed-out containers (`--name` + `docker rm -f` cleanup).
- Limit tmpfs sizes, preserve symlinks in base copy, and make host temp cleanup
  non-fatal so result writing always occurs.
- Exclude untracked secrets and legacy backups from worktree snapshots.

Work ONLY in the linked worktree `/tmp/opencode/alh-audit-fixes`
(branch `fix/audit-20261219`). The main worktree's dirty `core/models.yaml` is
user-owned; never touch it or the main worktree. Do NOT run real Docker; tests
use injected/fake runners and direct entrypoint calls.

## Current verified gaps

- `evaluate.ts` applies the agent patch then runs commands without checking
  existing test files or test infra (`package.json`, `bunfig.toml`,
  `tsconfig.json`, etc.). A patch can change/delete existing tests or add a
  bunfig preload to fake passes; `tests/` fixtures can be altered.
- Commands run with the same UID as the evaluator and can read
  `/evaluator/hidden/...`; `/output` is bind-mounted writable by the same UID
  and can be modified/chmodded by test code. Host `runEvaluator` does
  `rmSync(tempRoot)` in `finally` before writing the host result, so a chmodded
  output tree can throw EACCES and lose `evaluator_result.json`.
- `defaultDockerRunner` uses `spawnSync("docker", ["run", "--rm", ...],
  {timeout, killSignal:"SIGKILL"})` without a container name; timeout kills
  only the Docker CLI and leaves the container running.
- `buildDockerArgs` uses `--tmpfs /workspace:rw,nosuid,nodev` and `/tmp` with no
  `size=`, and keeps a writable `/output` bind mount.
- `evaluate.ts` uses `cpSync(baseDir, workspaceDir, {recursive:true})` without
  `verbatimSymlinks: true`.
- `snapshot.ts` runs `git add -A` into a temp index and includes untracked
  secrets/backups (`.env*`, keys, `*.bak-pre-alh-*`) in patch/tree hash.

## Behavior contract

### 1. Pre-patch/test-infra integrity (`benchmark/evaluator/container/evaluate.ts`)

- Before applying the patch, scan the clean copied workspace (excluding `.git`)
  and record SHA-256/metadata for:
  - **existing test files**: paths under `tests/`, `test/`, `__tests__/`,
    `spec/` or matching `*.test.*`, `*.spec.*`, `*.test.tsx/jsx/mjs/cjs`,
    `*_test.go`, `test_*.py`, `*_test.py`, `*_test.rs`, `test_*.rs`,
    `*Test.java`/`*Tests.java`, `*_test.rb`/`*_spec.rb`. (Same broad pattern
    family used by the gate.)
  - **test infrastructure**: basenames `package.json`, `bunfig.toml`,
    `.bunfig.toml`, `tsconfig.json`, `bun.lock`, `bun.lockb`,
    `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `go.sum`,
    `Cargo.lock`, `uv.lock`, `poetry.lock`, `Pipfile.lock`, `Gemfile.lock`,
    `pytest.ini`, `conftest.py`, `tox.ini`, `jest.config.*`,
    `vitest.config.*`, `jest.setup.*`, `vitest.setup.*`, `setupTests.*`,
    `.mocharc*`, `karma.conf.*`; and paths under `.github/workflows/`,
    `.circleci/`, plus `.gitlab-ci.yml` / `azure-pipelines.yml`.
    Treat symlinks as their link target text, and directories/regular files
    safely; exclude `.git`.
- After `git apply` succeeds (and BEFORE copying hidden tests or running
  commands), rescan:
  - any baseline existing test file that is missing, changed, or converted to
    a non-regular file -> integrity violation (message with path);
  - any baseline infrastructure file changed/removed, OR any new
    infrastructure path added (e.g. adding `bunfig.toml` or `package.json`
    where absent) -> violation.
  - adding new non-protected tests is allowed.
- If violations exist, return/write a `ContainerResult` with `gate: "fail"`,
  `apply: "applied"`, `commands: []`, `error: "test integrity violation: ..."`,
  and new optional `integrity_violations: string[]` (non-empty, paths/reasons
  only, no hidden test content). Do not copy hidden tests or run commands.
  Extend `ContainerResult` and host `validateContainerResult` to allow/validate
  `integrity_violations` (array of non-empty strings; non-empty array requires
  `gate:"fail"`; gate fail with violations may have empty commands; gate pass
  must not have violations). Host classification of a valid gate fail remains
  `outcome:"fail"` (not gate_error).

### 2. Hidden-test source protection and command privilege separation

- Copy hidden test targets into the workspace *after* integrity check; ensure
  copied hidden target files are readable by the command user (mode 0644 in
  root mode) and never symlink target.
- Hidden source protection:
  - When running as root (real container entrypoint; `process.getuid?.()===0`):
    maintain container entrypoint as root (see §4) while running untrusted
    gate commands as a non-root child identity. Require every resolved hidden
    test source file AND `/evaluator/hidden` (if present) to be root-owned with
    no group/other permissions (`mode & 0o077 === 0`, e.g. 0600 files / 0700
    dir); fail closed with a clear error if not (so host maps to gate_error)
    before running commands. Task images must `COPY` hidden tests then
    `chown -R root:root /evaluator/hidden && chmod -R go-rwx /evaluator/hidden`
    (documented later).
  - When running non-root (direct tests): after copying hidden files, chmod
    each resolved source file to 0o000 (owner test user) so test commands in
    direct-process tests cannot read `/evaluator/hidden/...`; throw if chmod
    fails. (Workspace copies remain readable to run tests.)
- Commands execution identity:
  - Parse `EVALUATOR_COMMAND_USER` env (default `65534:65534`; validate
    non-root numeric uid:gid). When process uid is 0, spawn each gate command
    with `SpawnSyncOptions.uid`/`gid` set to that child identity and ensure
    workspace files/dirs (including base copy, patched/added files, hidden
    target copies, `.git`) are owned by/writable by that child identity
    (`chownSync` recursively; root container has CHOWN capability, see §4).
  - When not root (direct tests), run commands as current user without
    chown/uid options.
  - Hidden source files remain root-owned/restricted and unreadable to child
    commands; verify with a test command attempting to `cat` the source path
    and observing non-zero/gate fail (or setup fail if perms invalid).

### 3. Container result via stdout, no `/output` mount

- Remove the writable `/output` bind mount from `buildDockerArgs` and from
  `runEvaluator` temp setup. Keep only the read-only `/input` patch mount.
- `container/evaluate.ts`:
  - Add optional `writeResultFile?: boolean` (default true for direct
    entrypoint calls/tests) so direct tests can keep checking
    `outputDir/result.json`.
  - In `if (import.meta.main)`, run with `writeResultFile: false` and print
    exactly the final `ContainerResult` JSON to stdout (no other stdout
    output); errors go to stderr/exit 1.
- Host `runEvaluator`:
  - Parse `runner.run(...).stdout` as JSON and validate via
    `validateContainerResult`; non-zero docker exit, timeout, spawn error,
    missing/malformed/invalid stdout JSON -> existing `gate_error` kinds.
  - Keep writing host `evaluator_result.json` to `input.output_dir` atomically.
  - Remove output temp dir/chmod logic; wrap tempRoot cleanup in try/catch so
    cleanup failure never skips `writeEvaluatorResult`; result still written.
- Update `tests/evaluator.test.ts` fake runner/tests to supply stdout JSON and
  drop `/output` mount assertions; keep direct container result-file tests.

### 4. Docker hardening, timeout cleanup, tmpfs, base copy

- `buildDockerArgs`:
  - Add `--name alh-eval-<uuid>` (valid deterministic container name per run)
    before the image; include it in the returned args for tests.
  - Limit tmpfs sizes: `--tmpfs /workspace:rw,nosuid,nodev,size=512m` and
    `--tmpfs /tmp:rw,nosuid,nodev,size=128m` (documented draft limits).
  - Run container entrypoint as root so it can read root-only hidden sources
    and drop child commands: remove `--user <container_user>`; pass child id
    via `--env EVALUATOR_COMMAND_USER=<uid:gid>` (still default
    `65534:65534`). Keep `--read-only`, `--network none`, `--cap-drop ALL`
    plus only the capabilities needed for privilege drop/ownership:
    `--cap-add SETUID --cap-add SETGID --cap-add CHOWN` (all other caps remain
    dropped), `--security-opt no-new-privileges`, read-only input mount.
    Keep input `container_user` validation non-root numeric uid:gid.
- `defaultDockerRunner`/`runEvaluator` timeout cleanup:
  - Extend `DockerRunner` with optional `remove?(containerName: string)`
    implemented by default runner using `spawnSync("docker", ["rm","-f",name])`.
  - `runEvaluator` extracts the generated `--name` from args and calls
    `runner.remove?.(name)` when the run times out or errors (and ideally for
    non-zero docker exit too), so no orphan containers remain. Tests with fake
    runner assert `remove` called on timeout/error and not needed on clean exit
    (or safe if called; choose defined behavior and test it).
- `evaluate.ts` base copy uses `cpSync(baseDir, workspaceDir, {recursive:true,
  verbatimSymlinks:true})` (plus root-mode ownership adjustment after copy).
- No real Docker build/run in tests.

### 5. Snapshot excludes untracked secrets/backups (`benchmark/evaluator/snapshot.ts`)

- Using the temp `GIT_INDEX_FILE` approach, exclude untracked (not present in
  base commit) paths matching sensitive/backup patterns before `write-tree`:
  - `.env`, `.env.*` (except `.env.example`), `*.pem`, `*.key`, `*.p12`,
    `*.pfx`, `*id_rsa*`, `*id_ed25519*`,
  - `.ssh/**`, `.aws/**`, `.gnupg/**`, `.git-credentials`, `.netrc`, `.npmrc`,
    `.pypirc`, credentials/secret directory patterns (`secrets/**`? keep
    conservative/documented), and `*.bak-pre-alh-*` anywhere.
  - Do not remove tracked base files from the tree; only untracked additions
    matching the patterns are excluded. `.git/` remains excluded inherently.
- Tests: add untracked `.env`, `.env.example` (allowed?), `id_rsa`,
  `core/models.yaml.bak-pre-alh-...`, `secrets/token.txt` if pattern included;
  verify they are absent from patch/tree_hash and worktree/index untouched;
  normal untracked `added.txt` still included; tracked base secret-like file
  unchanged remains included (not turned into deletion).

## Scope (allowed paths)

- `benchmark/evaluator/snapshot.ts`
- `benchmark/evaluator/run.ts`
- `benchmark/evaluator/container/evaluate.ts`
- `benchmark/evaluator/container/Dockerfile` (only if needed for clarification)
- `tests/evaluator.test.ts`

Do NOT edit `docs/**`, `benchmark/evaluator/README.md`, `core/**`, `src/**`,
package files, or other tests here (docs/benchmark docs follow in a later
slice). No new dependencies. Do not add real Docker runs.

## Constraints

- Work ONLY in `/tmp/opencode/alh-audit-fixes`; never touch the main worktree or
  its dirty config.
- Test-first: add/update tests and observe/record actual RED failures before
  implementing.
- No new dependencies, no network, no local model calls, no secrets printed or
  leaked in artifacts, no commit/stage/push. English artifacts.
- Commands with `export PATH="$HOME/.bun/bin:$PATH"`.

## Acceptance

- A1 Existing test/test-infra modifications/deletions/additions of infra are
  detected post-apply and fail the task gate with `integrity_violations` and
  no commands/hidden tests; new tests allowed.
- A2 Hidden sources are unreadable by untrusted commands (root-mode permission
  validation + child uid/gid drop; direct-test chmod), result comes via stdout
  with no `/output` mount, and task images/setup documented in code comments
  where needed.
- A3 Timed-out/failed containers are removed via `--name`/`docker rm -f`;
  tmpfs size limits, verbatim symlinks, and non-fatal host cleanup implemented.
- A4 Snapshot excludes untracked secrets/backups while keeping normal files.
- A5 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass;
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
