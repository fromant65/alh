# Task 0059 — Move config backups outside the repo, add list/restore, harden atomic writes

## Goal

Implement the resolved Q3 decision and audit A-05/A-06 backup/atomic-write
findings:
- Config backups live outside the repository under
  `$XDG_STATE_HOME/alh/backups` (default `~/.local/state/alh/backups`), keyed
  by target path, using original read bytes, preserving mode, collision-safe.
- Backups never pollute `core/` or `git status`; add a legacy `.gitignore`
  pattern for `*.bak-pre-alh-*`.
- Add `alh config backups list` and `alh config backups restore`.
- Make config writes and backups durable (fsync temp + rename + fsync dir),
  preserve file mode, and resolve symlinked target files without replacing the
  symlink (installer + management).
- OpenCode installer backups also move to the shared backup store and use the
  original config bytes read once.

Work ONLY in the linked worktree `/tmp/opencode/alh-audit-fixes`
(branch `fix/audit-20261219`). The main worktree's dirty `core/models.yaml`
and backup are user-owned; never touch them. The user granted permission for
this run to touch config, but tests must NEVER write to the real user state
directory (isolate `XDG_STATE_HOME` / pass a temp backup root).

## Current verified gaps

- `src/config/management.ts:finishMutation()` copies `context.filePath` to
  `${file}.bak-pre-alh-${timestamp}` next to the target (inside `core/`), uses
  `copyFileSync` (TOCTOU vs `originalBytes`), has 1-second name collisions,
  and `writeAtomically` has no fsync/file mode race.
- `src/config/opencode-install.ts` writes `${configPath}.bak-pre-alh-...`
  next to `~/.config/opencode/opencode.json` with `copyFileSync`; its
  `writeAtomically` loses original mode (0600 becomes umask default), does not
  fsync, and `renameSync` over a symlink replaces the symlink.
- No backup listing/restore commands exist; `TODO-TUI-04`/operation 8 open.
- Existing backup tests assert `.bak-pre-alh-*` inside `core/`; they must move
  to the new external location (and never touch real `~/.local/state`).

## Behavior contract

### 1. Backup store (`src/config/backups.ts`, optional `src/config/atomic.ts`)

- `resolveBackupRoot(env = process.env)`: if `XDG_STATE_HOME` is non-empty use
  `path.resolve(XDG_STATE_HOME, "alh", "backups")`, otherwise
  `~/.local/state/alh/backups`. Allow an optional explicit root/`backupRoot`
  option in APIs for tests, but CLI/installer defaults use the env rule.
- `createBackup({targetPath, bytes, mode, timestamp?, backupRoot?})`:
  - Canonical target path: `realpathSync(targetPath)` when it exists (resolves
    symlinks), otherwise `path.resolve(targetPath)`.
  - Directory per target, e.g. `<root>/<safe-basename>-<sha256(targetPath).slice(0,12)>/`.
  - Backup id unique/collision-safe (timestamp UTC compact + random hex or
    similar; never overwrite an existing backup even with same timestamp).
  - Write the provided `bytes` (original bytes read once, never re-read target)
    to `<id>.bak` atomically (temp + fsync + rename/exclusive creation) and a
    sidecar `<id>.json` describing the record:
    `{version:1, id, targetPath, backupPath?, createdAt, bytes, sha256, mode}`
    (store id relative to backup root; do not embed file contents/secrets).
  - Preserve the original numeric mode on the backup file (e.g., 0600 stays
    0600; 0640 stays 0640); verify content sha/bytes.
  - `BackupRecord` returned by create/list: `{id, targetPath, backupPath,
    metadataPath, createdAt, bytes, sha256, mode}` with absolute paths; no
    target contents in metadata.
- `readBackup(id, {backupRoot?})`: reject invalid ids (absolute, `..`, slash
  traversal, NUL), missing metadata/backup, malformed sidecar fields, or
  content whose bytes/sha256/size disagree with metadata.
- `listBackups({backupRoot?, targetPaths?})`: read valid records sorted
  deterministically (e.g. targetPath then createdAt/id); missing root -> empty
  list; ignore non-metadata files; do not create directories.

### 2. Management backups and restore

- `finishMutation` keeps `originalBytes`/mode; backup via `createBackup` with
  those bytes/mode before writing; result `backupPath` is the external absolute
  backup path. `--no-backup`/dry-run/no-op create no backup. If backup fails,
  target must not be modified.
- `writeAtomically` in management: write temp with exact target mode (explicit
  chmod after creation if needed so umask does not alter it), fsync fd, rename,
  fsync parent directory; clean temp on failure.
- Restore (library helper + CLI):
  - Target scope is explicit:
    `alh config backups restore <id> --core <dir> [--dry-run] [--no-backup]`
    for core YAML (`roles.yaml`, `models.yaml`, `providers.yaml`), or
    `alh config backups restore <id> --config <path> [--dry-run] [--no-backup]`
    for an OpenCode JSON config target (default `--config` path if flag given
    with value; resolve symlink to real target).
  - Validate the target record matches the requested scope target path:
    core: record.targetPath must equal the canonical path of one of the three
    files under `--core`; config: record.targetPath must equal canonical
    `--config` path. Reject mismatches/traversal before any mutation.
  - Core candidate validation: load backup bytes as YAML + other current core
    docs + compaction profiles using `validateConfigDocuments` semantics
    (`loadCompactionProfileOptions`); errors fail before write/backup; warnings
    returned. JSON config candidate validation: parse JSON and require a plain
    object.
  - Compute a unified diff for the restore preview (core YAML). For JSON
    configs, DO NOT include file contents/diff in output (may contain secrets);
    use a suppressed/empty preview marker and never print config values.
  - `changed:false` when target bytes already equal backup bytes (no write, no
    backup).
  - `--dry-run` returns preview/hashes/warnings/restoredFrom without writing or
    backing up. Applying creates a backup of the current target first (unless
    `--no-backup`), writes atomically preserving the current target mode (if
    target exists; otherwise use the backup record's mode), and verifies the
    written sha256. Return a `MutationResult`-like JSON including `changed`,
    `file`, `dryRun`, `diff` (or suppressed marker for JSON), `beforeSha256`,
    `afterSha256`, `restoredFrom` (`{id, backupPath, targetPath}`),
    `backupPath?` (new safety backup), `warnings?`.
- Legacy backups already next to files are not migrated; `.gitignore` adds
  `*.bak-pre-alh-*` so old local backup files stay untracked/hidden.

### 3. CLI commands (`src/cli/config.ts`, `src/cli/usage.ts`)

- `alh config backups list [--core <dir>] [--all]`:
  - without `--all`: list records whose `targetPath` is one of the three
    canonical core config paths under `--core` (default core);
  - with `--all`: list every record in the backup root (including installer
    OpenCode config backups);
  - output JSON `{backupRoot, backups: [...]}`; read-only, no writes, exit 0
    even if empty; invalid args exit 1.
- `alh config backups restore <id> [--core <dir> | --config <path>] [--dry-run]
  [--no-backup]`: reject combining `--core` and `--config`; default scope is
  core when neither given; use restore behavior above; JSON output; exit 1 on
  invalid args/target/record/corrupt backup/validation errors. Explicit
  `restore` invocation applies (confirmation), `--dry-run` previews; reports
  the original backup source and new safety backup path.
- Update usage text with `backups list|restore` and their flags. Keep existing
  config commands/flags and output shape unchanged except `backupPath` now
  outside the repo.

### 4. OpenCode installer (`src/config/opencode-install.ts`)

- Read existing config bytes once; parse from those bytes. When backup is
  enabled and config existed, use `createBackup` with original bytes and mode;
  result `backupPath` is the external backup file. `--no-backup` skips.
- Resolve `configPath` symlink to its real target for backup/write (preserve
  the symlink; do not replace it); if target file exists preserve its exact
  numeric mode (e.g., 0600) across writes. Fsync temp file, rename, fsync dir.
  If new config file needs default mode, use normal creation mode.
- Keep idempotent merge/removal/`default_agent` preservation, dry-run no write/
  no backup, and existing API behavior; only backup path and durability/mode/
  symlink handling change.
- No JSONC parser needed in this slice (separate note/slice).

### 5. Tests (test-first; record observed RED)

- Isolate all backup-producing tests from the real user state directory: set
  `XDG_STATE_HOME` to a temp dir (restored after each test) or pass temp
  `backupRoot`; assert no `.bak-pre-alh-*` files are created inside `core/`
  or next to test configs.
- Update `tests/config-cli.test.ts`, `tests/config-tui.test.ts`,
  `tests/config-yaml-edge.test.ts`, `tests/config-validation.test.ts`,
  `tests/opencode-install.test.ts`: backup path outside target dir under
  isolated state root, content equals original bytes, backup mode preserved,
  no repo pollution; TUI status/backup assertions use the returned path or
  backup list.
- Add tests for:
  - `createBackup` collision-safe same-timestamp calls produce distinct files
    and both retain correct bytes/sha/mode; sidecar metadata has no contents.
  - list filters (core default vs `--all` includes installer backup), sorted
    deterministic, missing root empty, read-only; restore ids reject traversal.
  - restore core dry-run (no writes/backups), cancel-like no-op when identical,
    apply restores old content, validates candidate (invalid backup rejected
    before writes), creates safety backup of pre-restore target (outside repo),
    preserves target mode, corrupt/truncated backup rejected; restore config
    JSON validates object and output contains no config content/secrets.
  - management writes preserve mode and fsync path (mode assertions); symlinked
    config target preserved with real file updated (installer at least).
  - installer backup uses original bytes/outside repo/mode preserved; second
    backup collision-safe; `--no-backup`/dry-run no backup; symlink preserved.
- Keep all existing behavior green; update only expectations changed by the
  new backup location/restore contract.

## Scope (allowed paths)

- `src/config/backups.ts` (new)
- optional new `src/config/atomic.ts` / `src/config/restore.ts` helpers
- `src/config/management.ts`
- `src/config/opencode-install.ts`
- `src/cli/config.ts`
- `src/cli/usage.ts`
- `.gitignore`
- `tests/config-cli.test.ts`
- `tests/config-tui.test.ts`
- `tests/config-yaml-edge.test.ts`
- `tests/config-validation.test.ts`
- `tests/opencode-install.test.ts`
- optional new focused test files under `tests/` (e.g.
  `tests/config-backups.test.ts`)

Do NOT edit `src/config/validation.ts` (import existing helpers only),
`src/config/tui/**`, `src/gate/**`, `src/landing/**`, `src/ledger/**`,
`src/cli/landing.ts`, `core/**`, `docs/**`, `benchmark/**`, package files, or
out-of-scope tests. No new dependencies. Do not implement model projection,
permissions hardening, TUI input/signal fixes, evaluator fixes, or docs here.

## Constraints

- Work ONLY in `/tmp/opencode/alh-audit-fixes`; never touch the main worktree
  or its dirty config/backup.
- Test-first: observe and record actual RED failures before implementing.
- No new dependencies, no network, no local model calls, no secrets printed or
  stored in sidecars/output, no commit/stage/push. English artifacts.
- Commands with `export PATH="$HOME/.bun/bin:$PATH"`.

## Acceptance

- A1 Backups go to `$XDG_STATE_HOME/alh/backups` (override for tests),
  collision-safe, preserve original bytes/mode, never inside repo; legacy
  backup pattern ignored.
- A2 `backups list`/`restore` work with validation/diff (secrets-safe for JSON),
  dry-run/apply/no-op/safety-backup/mode/corrupt-record handling; usage updated.
- A3 Management and installer atomic writes fsync, preserve mode/symlinks;
  installer uses original bytes and external backup store.
- A4 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass;
  only allowed files changed; no real user backup state touched by tests.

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
