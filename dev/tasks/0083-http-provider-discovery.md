# 0083 — HTTP provider discovery adapters (strata, llama, deepseek)

## Goal

Extend the explicit model discovery framework with safe HTTP adapters for
`strata`, `llama`, and `deepseek`, plus generic provider-method dispatch and
runtime observation support. TUI refresh integration remains out of scope
(slice 0084).

## Scope (allowed paths)

- `src/config/model-discovery.ts`
- `src/config/models-lock.ts`
- `core/providers.yaml` (`strata.discovery.direct_only`)
- `tests/model-discovery-http.test.ts`
- `tests/fixtures/core/providers.yaml` (mirror `direct_only`)
- `dev/tasks/0083-http-provider-discovery.md`

## Behavior

- Explicit refresh only; HTTP discovery issues only GET requests to configured
  `/models` endpoints built from provider config. No POST, inference, `/props`,
  `/metrics`, model start/stop/load/unload, or endpoint scanning.
- Safe URL joining avoids duplicate `/v1` segments (e.g. `.../v1` +
  `/v1/models` -> `.../v1/models`, `https://api.deepseek.com/v1` + `/models` ->
  `https://api.deepseek.com/v1/models`), rejects non-HTTP(S), credentials,
  queries/fragments, and non-`/models` paths.
- Default HTTP timeouts are ~3s for local providers and ~10s for cloud
  providers; tests inject fetch/env/clock/timeouts. Errors are sanitized and
  bounded; headers, API keys, raw bodies, and absolute paths are never written
  to locks, results, or errors.
- `strata`: `discovery.direct_only: true` restricts discovery to `direct_urls`
  only (never `base_url`/`origin`, e.g. no autoload proxy 8090). Direct URL
  list is tried in order until one responds; all failures yield `status: error`
  while preserving prior lock models/fetched_at/observations. `/v1/models` IDs
  are stored as physical engine `observations` (not selectable `models`);
  `strata` lock `models` stays empty and no aliases are synthesized. Runtime
  observations attach only to matching configured model
  `provider_model_id`s.
- `llama`: GET configured `base_url` (or `origin`) + `models_path` with URL
  normalization, works while sleeping. Maps only observed fields: IDs into
  discovered models, `status.value` into lock model `runtime.status` (no
  config `status`), positive `meta.n_ctx` into `limits.context` with
  `source: provider_catalog` only when > 0, and image input modalities into
  `capabilities.vision: true` with `source: provider_catalog`. Tools, JSON,
  reasoning, output limits, and cost remain absent/unknown. Never calls `/props`.
- `deepseek`: disabled providers are `skipped` with no env reads or requests.
  Enabled providers read configured `auth.key_env`; missing/empty values return
  sanitized `auth_missing` with no request. Present keys send
  `Authorization: Bearer <key>` only in in-memory request headers. 401/403 map
  to sanitized `auth_failed`; other failures are sanitized. OpenAI list IDs map
  to discovered `deepseek/<id>` models with unknown facts.
- `opencode-go` CLI/catalog adapter behavior remains unchanged; enabled HTTP
  providers appear in refresh results and lock entries for `ok`, `error`, and
  empty results; cloud failures keep `result.ok: false` with error status and
  errors for TUI surfacing in slice 0084.
- Tests cover safe URL joining, direct-only strata behavior, observation
  storage/no alias synthesis, prior lock preservation, llama observed-field
  mapping, deepseek disabled/missing-auth/header/401/403/network sanitization,
  timeouts, combined refresh counts/statuses, and absence of temp/backup files.
