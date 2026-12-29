# 0082 — Explicit model discovery and `models.lock` refresh

## Goal

Add an explicit model discovery framework and `alh config refresh-models`
command that discovers provider models and atomically persists the generated
`<coreDir>/models.lock` cache. Implement the `opencode-go` adapter using its
configured CLI and public catalog, with pinned snapshot fallback. HTTP provider
adapters (strata/llama/deepseek) and TUI refresh integration remain out of
scope for later slices.

## Scope (allowed paths)

- `src/config/model-discovery.ts` (new)
- `src/config/models-lock.ts` (minimal provider metadata types/parser)
- `src/cli/config.ts`, `src/cli.ts`, `src/cli/usage.ts`
- `core/providers.yaml` (`opencode-go.discovery.catalog` config only)
- `tests/model-discovery.test.ts` (new)
- `tests/config-refresh-models.test.ts` (new)
- `tests/fixtures/core/providers.yaml` (test fixture catalog config)
- `dev/tasks/0082-refresh-models-opencode-go.md`

## Behavior

- Explicit refresh only; validation, `resolved-models`, and TUI open remain
  read-only with no network or model access. Refresh only performs discovery
  reads: configured CLI argv (no shell) and public catalog GET (no auth
  headers). No model start/stop/load/unload, POST, or inference.
- `opencode-go` CLI discovery reads `providers.yaml` `discovery.command`,
  runs argv with a ~10s timeout (kills timed-out children), filters stdout by
  `filter_prefix` (`opencode-go/`), strips the prefix once, dedupes, and sorts
  canonical `opencode-go/<provider_model_id>` models.
- Catalog discovery reads `discovery.catalog.url` with GET and ~10s timeout;
  maps only observed fields (`name` -> `display_name`, capabilities
  tools/vision/reasoning/json, limits context/output, cost known/rates, status)
  with fact-group `source: provider_catalog`. On fetch/parse failure it falls
  back to `<core>/<discovery.catalog.snapshot>` (pinned
  `catalog/go.catalog.json`) with `source: snapshot`. Models absent from the
  catalog remain listed with absent/unknown facts.
- Disabled providers get `status: skipped` without CLI/network calls. CLI
  failure/missing binary/timeout yields provider `status: error` with bounded
  sanitized errors; catalog live failure yields fallback snapshot facts (and
  catalog info), or `partial` plus unavailable catalog info if the snapshot
  also fails. On provider error, prior valid lock `models` and `fetched_at`
  are preserved and attempt metadata (`last_attempt_at`, errors) is updated;
  with no prior lock, models are empty. No secrets, raw bodies, or absolute
  paths are written to errors/locks/output.
- Lock writes use the existing atomic helper with no backup, compare serialized
  bytes for `changed`, create parents only when needed, and write nothing on
  `--dry-run`. `generatedAt` comes from the injectable clock as UTC ISO.
- `alh config refresh-models [--core <dir>] [--dry-run]` prints the structured
  result JSON (`ok`, `lockPath`, `changed`, `dryRun`, `generatedAt`, provider
  statuses/errors/counts). It exits 0 even when providers report errors
  (`ok: false`); usage/IO/parse failures exit 1.
