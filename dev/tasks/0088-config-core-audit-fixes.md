# 0088 — Config core/CLI audit remediation

## Goal

Fix audit findings M-3, M-4, m-3, m-4, m-5, m-6, n-5, and n-6 in the config
core and CLI (excluding TUI screen/input fixes, which are handled separately).

- **M-3**: validate `--config` restore candidates with `Bun.JSONC.parse` so
  backups of original JSONC OpenCode configs created by `install-open-code`
  restore successfully. Non-object roots and invalid content are still
  rejected, and restored bytes remain exact.
- **M-4**: validate `discovery.catalog.url` before any fetch (HTTP/HTTPS only,
  no embedded credentials) and validate `discovery.catalog.snapshot` stays
  inside `coreDir` (no absolute paths, NUL, traversal, or symlink escape).
  Invalid configured values are omitted from metadata and produce sanitized
  `liveError`/`snapshotError` messages; snapshot fallback still works.
- **m-3**: open atomic temp files with a restrictive initial mode
  (`mode & 0o600` when a target mode is provided) before the final `fchmodSync`
  restores the exact requested mode.
- **m-4**: `alh config backups` with no subcommand prints usage to stderr and
  exits 2, matching unknown subcommands.
- **m-5**: reject trailing-slash directory paths (for example `opencode/`) in
  `normalizeProfileAddendumPath`.
- **m-6**: return/await the `runConfigTui` promise from `runConfigCommand` so
  awaited callers resolve after the TUI exits and rejections flow through the
  top-level error handler.
- **n-5**: replace the dead `while` loop in `normalizeProviderModelId` with an
  equivalent `if`.
- **n-6**: resolve `models.lock` through `canonicalTargetPath` so refreshing a
  symlinked lock updates the target atomically and preserves the symlink,
  including byte comparison and result path behavior.

## Scope (allowed paths)

- `src/config/restore.ts`
- `src/config/model-discovery.ts`
- `src/config/models-lock.ts`
- `src/config/atomic.ts`
- `src/config/profiles.ts`
- `src/cli/config.ts`
- `tests/config-backups.test.ts`
- `tests/model-discovery.test.ts`
- `tests/config-cli.test.ts`
- `tests/config-validation.test.ts`
- `tests/models-lock.test.ts`
- `dev/tasks/0088-config-core-audit-fixes.md`

## Verification

- `bun test`
- `bun run typecheck`
- `python3 core/schemas/validate.py`

All tests use temporary local directories and injected fake commands/fetches;
no real network calls, provider probes, installs, or config writes outside
temporary directories are used.
