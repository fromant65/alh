# 0098 — Re-audit fixes: ProjectLock race, validation/symlink hardening, catalog mode

## Goal

Fix the findings from the re-audit on the final deep/batch tree:

- **Blocker:** `ProjectLock` mutual-exclusion race. Missing lock directories
  must never be treated as expired; stale recovery must verify directory
  identity/owner snapshot and only the earliest live queue ticket may
  create/reclaim. Release must not move a successor's lock. Add concurrent
  stale-reclaim coverage.
- **Minor 1:** validation reports a clear `(expected deep, batch)` message for
  invalid legacy active profile values.
- **Minor 2:** `prompt_addenda` paths must resolve inside `coreDir/opencode/`
  after symlink canonicalization in both validation and the installer.
- **Nit:** `scripts/refresh-catalog.py` preserves an existing target file's
  mode (or uses the process umask for a new file) after atomic replace.

No new product decisions or FSM/state machinery.

## Scope (allowed paths)

- `src/store/lock.ts`
- `src/config/profiles.ts`
- `src/config/validation.ts`
- `src/config/opencode-install.ts`
- `scripts/refresh-catalog.py`
- `tests/ledger-concurrency.test.ts`
- `tests/config-validation.test.ts`
- `tests/opencode-install.test.ts`
- `docs/OPEN-DECISIONS.md` (D-39, D-37 note)
- `docs/NEXT-SESSION.md`, `docs/tui-spec.md`, `docs/benchmark-protocol.md`
- `README.md`, `dev/README.md`, `core/README.md` (current counts/state/decision links)
- `dev/tasks/0098-reaudit-fixes.md`

## Non-goals

- No changes to prompts, profiles, models, or unrelated code.
- No real provider/model/network probes, Docker runs, or real
  `alh config install-open-code` against `~/.config/opencode/opencode.json`.
- No ledger/gate/commit operations from the implementation step.

## Verification

- `bun test` (repeat `tests/ledger-concurrency.test.ts` to stress the lock fix)
- `bun run typecheck`
- `python3 core/schemas/validate.py`
- `bun src/cli.ts config validate --core core`
- no-network Python check for `refresh-catalog.py` atomic mode preservation
- `git diff --check`
