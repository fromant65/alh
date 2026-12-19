# Task 0050 — Register `llama` provider + `llama/muse-glimmer-1.5` configured model (real facts)

## Goal

Add the local GPU-only Muse Glimmer model as a configured provider/model in
the configuration source files so it appears in `alh config`/TUI and can be
selected for roles: provider `llama` in `core/providers.yaml` and model
`llama/muse-glimmer-1.5` in `core/models.yaml`. Use only observed provider
facts (D-07 no invented defaults); missing facts stay absent/unknown. Update
affected tests/docs assumptions and keep `alh config validate` ok.

Do NOT start/load any model (no qwen4, no llama request that loads the model);
no network changes; no new dependencies. All facts below were observed
2026-12-19 from the local router at `http://127.0.0.1:9930/v1/models` while
`muse-glimmer-1.5` was `sleeping` (already present, not loaded) and from the
existing smoke probe `dev/probes/0046-native-alh-smoke.md`.

## Scope (allowed paths)

- `core/providers.yaml`
- `core/models.yaml`
- `tests/config-cli.test.ts`
- `tests/config-tui.test.ts`

Do NOT touch `core/roles.yaml`, `docs/`, `src/`, other tests, package files, or
real user OpenCode config. No docs updates in this slice (docs slice follows).

## Observed facts (normative for this slice)

- Local provider `llama`: OpenCode global provider entry (`llama.cpp (local)`,
  openai-compatible) with base URL `http://127.0.0.1:9930/v1`; local endpoint,
  no cloud; placeholder local auth (never print/store secrets).
- Router `GET http://127.0.0.1:9930/v1/models` returned for `muse-glimmer-1.5`:
  - `id: muse-glimmer-1.5`, `owned_by: llamacpp`, `source: preset`;
  - `status.value: sleeping` (autoload router; preset args include
    `--n-gpu-layers 999`, `--parallel 1`, `--ctx-size 262144`,
    `--mmproj .../mmproj-Muse-Glimmer-1.5-30B-INT4.gguf`,
    `--cache-type-k q8_0`, `--cache-type-v q8_0`, `--flash-attn on`,
    `--image-max-tokens 4096`);
  - `architecture.input_modalities: ["text","image","video"]`,
    `output_modalities: ["text"]`;
  - `context_length: 1048576` (train), `meta.n_ctx: 262144` (configured
    context), `meta.n_ctx_train: 1048576`, `meta.n_params: 27854794240`,
    `ftype: "Q4_K - Small"`;
  - `/props` at the router returned `role: router`, `n_ctx: 0` while sleeping
    (per-model facts are exposed in `/v1/models` meta/status/architecture).
- Tool use was observed with `llama/muse-glimmer-1.5` in real native smoke
  (`dev/probes/0046-native-alh-smoke.md`): orchestrator/builder used tools.
  `json`/`reasoning` capabilities and `limits.output` were not verified — leave
  them absent/unknown rather than inventing booleans/numbers (D-07).

## Required changes

### `core/providers.yaml`

Append a new provider entry **after `deepseek`** (keep existing order/entries
unchanged; preserving `deepseek` at index 2 avoids shifting existing TUI tests):

```yaml
  llama:
    type: openai_compatible
    enabled: true
    optional: false
    locality: local
    data_class: internal
    base_url: http://127.0.0.1:9930/v1
    auth:
      mode: none
      note: "Endpoint local llama.cpp (GPU-only); OpenCode usa un placeholder local; alh no almacena credenciales."
    discovery:
      method: http
      origin: http://127.0.0.1:9930
      models_path: /v1/models
      exposes:
        - model_id
        - status.value
        - meta.n_ctx
        - architecture.input_modalities
    notes:
      - "Router llama.cpp con autoload; muse-glimmer-1.5 está sleeping hasta que se pide."
      - "GPU-only (--n-gpu-layers 999, --parallel 1); no cargar junto con Strata Qwen4 si la RAM está justa."
```

Keep existing comments/entries bytes unchanged. Do not add health/preflight
invention or secrets. (Optional: add PV-3 assumption documenting health/preflight
TODO and `/props` n_ctx 0 while sleeping; keep it clearly TODO, do not decide.)

### `core/models.yaml`

Append a model entry at the END of `models` (after
`strata/strata-qwen4-256k-p4`; append order keeps the TUI model picker current
indices stable for existing tests):

```yaml
  - id: llama/muse-glimmer-1.5
    provider: llama
    provider_model_id: muse-glimmer-1.5
    display_name: Muse Glimmer 1.5
    tier_hint: exec
    locality: local
    data_class: internal
    capabilities:
      tools: true
      vision: true
      source: override
    limits:
      context: 262144
      source: override
    cost:
      known: true
      currency: USD
      input_per_mtok: 0
      output_per_mtok: 0
      source: local
      note: "Inferencia local GPU-only; no hay precio por token."
    compaction: unprofiled
    fallbacks: []
    status: available
```

Add a brief comment above the entry or an `assumptions` entry `MD-5`
(`status: RESOLVED`) recording the observed facts above, explicitly noting that
`limits.output`, `json`, and `reasoning` remain unknown (D-07). Keep existing
facts_policy/models/assumptions MD-1..MD-4 unchanged.

### Tests (test-first; record observed RED)

Update existing tests (they copy real `core/*.yaml` into temp fixtures; never
point mutations at real core):

- `tests/config-cli.test.ts`:
  - `config models` test expected `document.models.length` now `6`; assert the
    new `llama/muse-glimmer-1.5` entry (provider `llama`, locality `local`,
    data_class `internal`, tier_hint `exec`, context `262144`, tools/vision
    true, compaction `unprofiled`, fallbacks `[]`, status `available`).
  - `config providers` test assert `llama` enabled true, locality local,
    data_class internal, base_url `http://127.0.0.1:9930/v1`, auth no secret
    displayed.
  - `config validate` fixture remains `ok: true` with zero findings.
- `tests/config-tui.test.ts`:
  - update expected home/menu/list counts from `Models (5)` → `Models (6)` and
    `Providers (3)` → `Providers (4)` everywhere relevant;
  - assert Models list/picker includes `llama/muse-glimmer-1.5` (and provider
    `llama` appears in Providers list with enabled=true/locality=local);
  - keep provider navigation selecting `deepseek` working (llama appended after
    deepseek so existing indices unchanged) and keep all existing role/model
    flow assertions green.
- Run tests first (observe RED due to updated expectations), then edit YAML and
  verify GREEN. No test may write real `core/*.yaml`.

## Constraints

- Test-first: update tests first and record observed RED; then edit YAML.
- Preserve exact existing YAML formatting/comments; only append/make allowed
  edits. No invented facts/defaults for unknown fields. No secrets.
- Do not commit/stage/push; no dependencies; no local models.
- Commands with `export PATH="$HOME/.bun/bin:$PATH"`.

## Acceptance

- A1 `llama` provider and `llama/muse-glimmer-1.5` model configured with the
  observed facts above; `alh config validate` reports `ok: true` with zero
  findings; `alh config models`/`providers` show them; TUI lists/picker show
  them.
- A2 Tests updated/added pass and preserve existing behavior; only allowed
  files changed.
- A3 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass.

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
  - RED: <observed failing test>
  - GREEN: <observed pass>
validation:
  - bun test: <result>
  - bun run typecheck: <result>
  - python3 core/schemas/validate.py: <result>
risks:
  - <remaining risk or none>
```
