# 0092 — Dead code and redundant export cleanup

## Goal

Remove verified-unused code and redundant exports from audit finding m-15
without changing behavior.

- **`src/cli/ledger.ts`**: remove unused `openActiveRun`.
- **`src/gate/run.ts`**: remove unused exported `isValidEnvName`; keep the
  internal `ENV_NAME_RE` validation behavior.
- **`src/config/model-discovery.ts`**: remove unused
  `DEFAULT_OPENCODE_GO_CATALOG_URL` and unused aliases/re-exports
  `discoverModels`, `runModelDiscovery`, `refreshModelDiscovery`,
  `refreshModelsLock`, `discoverProviderModels`, `createModelDiscovery`,
  `RefreshModelsOptions`, and `ModelDiscoveryProvider`; keep
  `RefreshModelsResult` and all used public types/functions.
- **`src/config/models-lock.ts`**: remove unused
  `MODELS_LOCK_SCHEMA_VERSION`, `DEFAULT_MODELS_LOCK_STALE_AFTER_MS`,
  `readModelsLockState`, `stringifyModelsLock`, and `resolveModels`; keep the
  internal `serializeModelsLock`, `MODELS_LOCK_VERSION`,
  `MODELS_LOCK_STALE_AFTER_MS`, `resolveModelsCatalog`, and other used exports.
- **`src/config/validation.ts`**: remove unused
  `loadSelectableInferenceProfileSet` and the unused `roleModelById` field
  from `ProfilesCrossValidation` along with its population loop and argument
  pass; keep `knownRoleIds` and all validation behavior unchanged.
- **`src/config/management.ts`**: remove unused `backupTimestamp` and the
  unused re-export block of `restoreBackup`/related types from `./restore`
  (callers import from `src/config/restore`).
- **`src/cli/config.ts`**: remove the unused `export { runConfigTui };`
  re-export while keeping the import used by the `tui` command.

## Scope (allowed paths)

- `src/cli/ledger.ts`
- `src/gate/run.ts`
- `src/config/model-discovery.ts`
- `src/config/models-lock.ts`
- `src/config/validation.ts`
- `src/config/management.ts`
- `src/cli/config.ts`
- `dev/tasks/0092-dead-code-cleanup.md`

## Verification

- Confirmed with repository-wide grep across `src`, `tests`, `benchmark`, and
  `scripts` that each removed symbol had no remaining callers or imports.
- `bun test`
- `bun run typecheck`
- `python3 core/schemas/validate.py`

No behavior changes; no network, provider, model, or config writes.
