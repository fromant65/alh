# 0084 — TUI model cache provenance and explicit refresh

## Goal

Integrate merged configured + discovered models from `core/models.lock` into
`alh config tui` with cache-only reads, provenance markers, a read-only
discovered-model detail screen, explicit refresh/check-provider actions, and
cloud-provider failure surfacing. All network/CLI discovery remains opt-in
through an explicit confirmation and is injectable for tests.

## Scope (allowed paths)

- `src/config/tui/**`
- `tests/config-tui.test.ts`
- `tests/tui-robustness.test.ts`
- `dev/tasks/0084-tui-model-cache-provenance.md`

## Behavior

- Open/navigation/render read `models.yaml`, `providers.yaml`, and
  `models.lock` via `readModelsLock`/`resolveModelsCatalog` only. Lock
  missing/stale/corrupt/unreadable states are informational, never an error
  screen or validation finding. Models screen shows a concise
  `models.lock: <status> — <info>` line.
- Models screen merges configured models and discovered-only models from
  enabled providers in a valid lock, with `[override]`, `[discovered]`, and
  `[override+discovered]` markers. Configured models keep Compaction,
  Fallbacks, Preview/CAS/apply editing. Discovered-only models open a read-only
  detail screen (origin, provider, locality/data class, unset
  compaction/fallbacks, facts/provenance/unknown/runtime, refresh hint).
- Fallbacks checklist uses the merged enabled model list (excluding self) and
  marks discovered-only entries. Profiles model picker uses the merged list,
  marks discovered-only entries, and stages/applies them through `setProfile`.
- Models screen has a selectable `Refresh models from providers` action row;
  Providers has `Check providers`. Both open a confirmation explaining that
  enabled providers will be queried and `core/models.lock` updated; `y`
  confirms and `n`/ESC cancels. Refresh defaults to imported `refreshModels`
  with an injectable `CreateConfigTuiOptions.refreshModels` callback. While
  pending, status shows `Refreshing models...` and conflicting keys are
  ignored; completion reloads data and shows a concise status summary;
  rejection/invalid results show an error status. Terminal exit/restore stays
  unaffected, and the runner redraws after async completion.
- Providers screen shows per-provider enabled/config status, discovery status
  (`ok`/`partial`/`error`/`skipped`/`unknown`), source, timestamps, sanitized
  errors, and observations summary. Enabled cloud providers (`opencode-go`,
  `deepseek`) with errors render an error-styled
  `CLOUD PROVIDER ERROR <id>: <error>` notice and are echoed in refresh status;
  disabled/skipped cloud providers show skipped info, and local provider errors
  stay distinct without the cloud label.
- No free-text inputs; no implicit network, provider CLI, or local model
  load/unload on open or navigation. No changes to CLI/validation/discovery
  behavior.

## Verification

- `bun test`
- `bun run typecheck`
- `python3 core/schemas/validate.py`
