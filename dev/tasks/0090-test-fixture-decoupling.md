# 0090 — Test fixture decoupling

## Goal

Fix audit finding **M-6**: decouple installer tests from the mutable repository
`core/` directory.

- `tests/opencode-install.test.ts`: refresh the module-level `coreDir` per test
  in `beforeEach` from an isolated temporary core built from the fixture config
  files (`tests/fixtures/core/{roles,models,providers,profiles}.yaml`) plus a
  recursive copy of `core/opencode/`. The temp directory is registered in
  `tempDirs` and removed in `afterEach`. Prompt-content tests still exercise the
  real `core/opencode` prompts through the copied files; custom-core tests keep
  writing their own prompts.
- `tests/config-backups.test.ts`: `makeCoreFixture()` also copies
  `core/opencode/` recursively, and both installer calls (backups list and JSONC
  restore) use a temporary fixture core instead of `path.join(root, "core")`.
- No test expectations, assertions, production source, or `core/profiles.yaml`
  are changed.

## Scope (allowed paths)

- `tests/opencode-install.test.ts`
- `tests/config-backups.test.ts`
- `dev/tasks/0090-test-fixture-decoupling.md`

## Verification

- `bun test`
- `bun run typecheck`
- `python3 core/schemas/validate.py`

All tests read fixture configs and a copied prompt tree from temporary
directories. Tests should pass both with the committed sequential
`core/profiles.yaml` and with a user-local parallel profile because no test
reads mutable repo config anymore.
