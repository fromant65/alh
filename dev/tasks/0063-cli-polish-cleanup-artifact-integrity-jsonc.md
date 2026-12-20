# Task 0063 — CLI polish, artifact integrity, JSONC install support and cleanup

## Goal

Close audit findings M-06, B-01, N-01 and remaining small CLI/robustness gaps:
- Unknown `config` (and `config backups`) subcommands exit 2 with usage, like
  other unknown subcommands.
- Reject duplicate CLI/config flags; allow values starting with `--` (e.g.
  `--goal "--fix bug"`) when the token is not another known option, and keep
  `--flag=value` working.
- `alh log --run <id>` fails clearly on a missing/corrupt run instead of
  printing empty output with exit 0, and validates the ledger before printing.
- Complete `USAGE` with all real options (`artifact put --run/--task/--media-type`,
  land/publish post-gate flags, etc.).
- `ArtifactStore.stat()` verifies blob bytes/size/hash against ref/sidecar;
  `putBytes()` verifies an existing blob instead of accepting corruption.
- `install-open-code` parses JSONC (comments/trailing commas) via Bun's JSONC
  parser without failing (unrelated keys preserved; comments canonicalized on
  rewrite is acceptable, note it).
- Remove unused `ajv` dependency from `package.json` and `bun.lock`
  (including transitive-only packages), add `benchmark` to `tsconfig.json`,
  ignore Python bytecode and remove tracked `__pycache__` `.pyc`, update
  `.gitignore`.
- Do not run network/package installs.

Work ONLY in the linked worktree `/tmp/opencode/alh-audit-fixes`
(branch `fix/audit-20261219`). The main worktree's dirty `core/models.yaml` is
user-owned; never touch it or the main worktree.

## Current verified gaps

- `src/cli.ts` catches all errors -> exit 1; `runConfigCommand` throws
  `unknown config command` (exit 1), unlike ledger/gate/artifact/unknown
  top-level -> usage + exit 2. `alh config backups bogus` similar.
- `parseFlags`/`parseConfigArgs` silently overwrite repeated flags and reject
  next-token values starting with `--` even when it is not a known flag.
- `logCommand` writes `""` for missing run and raw bytes without validating
  JSONL; `statusCommand` fails on missing and validates.
- `USAGE` omits artifact put `--run/--task/--media-type/--cwd`, land/publish
  `--post-gate-*` and some `--cwd`/options; verify all real flags documented.
- `ArtifactStore.stat()` never validates blob size/hash; `putBytes()` skips
  writing an existing blob without checking its content.
- `opencode-install` uses `JSON.parse`, rejecting OpenCode JSONC comments/
  trailing commas. Bun 1.4.5 provides `Bun.JSONC.parse` (typed in bun-types).
- `package.json` has unused `ajv` (and `bun.lock` has ajv plus four
  transitive-only packages); `tsconfig.json` excludes `benchmark`;
  `.gitignore` lacks `__pycache__/`/`*.pyc`; tracked
  `core/schemas/__pycache__/validate.cpython-314.pyc` exists. `dist/harness` is
  an ignored stale binary the orchestrator can delete separately.

## Behavior contract

### 1. CLI exit codes and argument parsing

- `runConfigCommand`/`runConfigBackupsCommand`: unknown or missing config
  subcommand writes `USAGE` to stderr and returns 2 (no stdout). Other config
  option/validation errors keep exit 1 with `error: ...`. Update existing
  test expecting old exit 1; add backups-unknown test.
- `parseFlags` (`src/cli/args.ts`):
  - reject repeated option names (`--run a --run b`, `--flag=x --flag=x`) with
    a clear duplicate-option error;
  - next-token values may start with `--` when the token is not another known
    option/terminator (e.g. `--goal "--fix bug"` accepted); if it matches a
    known allowed flag (`--goal --run`) or `--` terminator, report missing
    value as before; `--flag=value` still accepts values starting with `--`.
- `parseConfigArgs` (`src/config/args.ts`):
  - reject duplicate value/boolean/allow-empty options;
  - same known-option lookahead for values starting with `--` (boolean flags
    and value flags both known); keep `--fallbacks ""`/`--fallbacks=` empty
    behavior and `--core <dir>` validation; unknown options still error.
- Add tests in `tests/cli-native.test.ts` and `tests/config-cli.test.ts` for
  duplicate flags (both syntaxes), `--goal "--fix bug"`, `--goal=--fix`, known
  flag missing value detection, config duplicate flags and unknown config/
  backups subcommand exit 2 + usage.

### 2. `log` command and USAGE (`src/cli/ledger.ts`, `src/cli/usage.ts`)

- `logCommand`: if run log file does not exist -> throw `run <id> not found`
  (exit 1); validate `readEvents(file, runId)` before printing; corrupt ledger
  throws exit 1; valid ledger prints raw JSONL unchanged. Add tests missing
  run and corrupt ledger (valid existing raw-log test stays).
- Update `USAGE` to include all supported flags:
  - `artifact put --file <path> --kind <kind> --producer <name> [--run <id>] [--task <id>] [--media-type <type>]` (and cwd global docs);
  - `land`/`publish` `[--post-gate-command <cmd> --post-gate-command-id <id> [--post-gate-timeout-ms <ms>]]` (show pairing requirement);
  - `gate run`/verify/artifact/log/status/runs and config options already
    present; ensure `--allow-env`, `--clear-fallbacks`, backups commands, cwd
    remain. Add a test asserting new flag names appear in help.

### 3. ArtifactStore integrity (`src/artifacts/store.ts`)

- `stat(ref)`: after parsing sidecar and checking files exist, read blob;
  if missing -> ArtifactNotFoundError; if blob length != sidecar.bytes or
  sha256(blob) != ref hex/sidecar.sha256 -> throw ArtifactCorruptError(ref).
- `putBytes(bytes, meta)`: when blob path already exists, verify its bytes
  hash equals expected hex; if corrupted throw ArtifactCorruptError (do not
  silently accept/overwrite). Valid existing blob keeps dedupe behavior/new
  sidecar repair works. Then existing stat validation applies.
- Add tests: corrupt blob -> both `get` and `stat` throw ArtifactCorruptError;
  truncated/size mismatch -> stat throws; `putBytes` same content after blob
  corruption throws ArtifactCorruptError and leaves corrupt blob untouched
  (does not silently create valid data); existing repair-missing-sidecar test
  keeps passing.

### 4. JSONC config parsing in installer (`src/config/opencode-install.ts`)

- `readExistingConfig`: parse existing config with `Bun.JSONC.parse`
  (comments, trailing commas) while still rejecting non-object roots/invalid
  syntax. Keep error messages mentioning invalid JSON/JSONC. Writing remains
  pretty JSON via `JSON.stringify` (unrelated keys preserved; comments are
  normalized away — note in handoff/comment, docs later). Missing config
  behavior unchanged.
- Add tests with `//`, `/* */`, trailing comma, and `//` inside string values:
  install merges agents preserving existing keys; invalid JSONC still errors
  without modifying file; existing filename/content behavior unchanged.

### 5. Dependency/tsconfig/ignore cleanup

- Remove `"ajv"` from `package.json` dependencies; update `bun.lock`
  consistently without running network/installs: remove root workspace
  dependency entry, `ajv` package entry, and transitive-only packages
  `fast-deep-equal`, `fast-uri`, `json-schema-traverse`, `require-from-string`
  (verify via `rg` no other package references them; preserve JSONC-ish lock
  formatting/trailing commas and other entries). Do not touch `node_modules`
  or run `bun install`.
- `tsconfig.json`: include `"benchmark"`; `bun run typecheck` must pass with
  benchmark files included.
- `.gitignore`: add `__pycache__/` and `*.pyc` (keep existing patterns);
  delete tracked `core/schemas/__pycache__/validate.cpython-314.pyc` (file
  removal; do not commit/stage). Python validation during gate may recreate
  ignored `__pycache__`; that's fine.
- Do not delete/modify `.atl/**` or `dist/**` in this slice.

## Scope (allowed paths)

- `src/cli.ts`
- `src/cli/config.ts`
- `src/cli/args.ts`
- `src/cli/usage.ts`
- `src/cli/ledger.ts`
- `src/artifacts/store.ts`
- `src/config/args.ts`
- `src/config/opencode-install.ts`
- `package.json`
- `bun.lock`
- `tsconfig.json`
- `.gitignore`
- `core/schemas/__pycache__/validate.cpython-314.pyc` (deletion)
- `tests/cli-native.test.ts`
- `tests/config-cli.test.ts`
- `tests/artifacts.test.ts`
- `tests/opencode-install.test.ts`

Do NOT edit `core/**` (except the pyc deletion), `docs/**`, `benchmark/**`,
other `src/**`, or other tests. No new dependencies. Do not run network,
package installs, real installer against user config, or Docker.

## Constraints

- Work ONLY in `/tmp/opencode/alh-audit-fixes`; never touch the main worktree or
  its dirty config/backup.
- Test-first: observe and record actual RED failures before implementing.
- No new dependencies, no network, no local model calls, no secrets printed,
  no commit/stage/push. English artifacts.
- Commands with `export PATH="$HOME/.bun/bin:$PATH"`.

## Acceptance

- A1 Unknown config/backups subcommands exit 2 with usage; duplicate flags
  rejected; values starting with `--` accepted via lookahead/equals; `log`
  validates/fails on missing/corrupt runs; USAGE complete.
- A2 ArtifactStore stat/put detect corrupted/truncated blobs without silent
  accept/overwrite.
- A3 Installer accepts JSONC comments/trailing commas preserving unrelated
  keys; invalid JSONC still errors no-write.
- A4 `ajv` removed from package/lock, tsconfig includes benchmark, pycache
  ignored/untracked file deleted, `.gitignore` updated.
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
