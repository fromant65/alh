# Task 0051 — Docs for config TUI (TUI + CLI) and configured Muse Glimmer model

## Goal

Update docs for the two shipped slices:
- `dev-0049` commit `fbab9aa` `feat(config): add interactive config TUI`
  (`alh config tui [--core <dir>]` added alongside CLI; 24 tests in
  `tests/config-tui.test.ts`);
- `dev-0050` commit `f95da66` `feat(config): add llama muse-glimmer-1.5 model
  registry entry` (provider `llama` + model `llama/muse-glimmer-1.5` in
  `core/providers.yaml`/`core/models.yaml`, tests updated; 222 tests total).

Record the user decision (TUI + CLI coexist) and Muse registration in
`docs/OPEN-DECISIONS.md`, refresh README/NEXT-SESSION/tui-spec/dev README, and
preserve all open TODO/ASSUMPTION markers. Docs-only slice: do NOT modify code,
tests, core YAML, package files, configs, probes, or the real user config.

## Scope (allowed paths)

- `README.md`
- `docs/NEXT-SESSION.md`
- `docs/OPEN-DECISIONS.md`
- `docs/tui-spec.md`
- `dev/README.md` (optional short mention of `alh config tui`)
- `dev/tasks/0051-docs-tui-muse.md` is already the brief (do not edit)

Nothing else.

## Verified current facts

- Repo HEAD before this docs slice: `f95da66`; git clean; tests **222 pass**
  (`bun test`, 11 files, 3077 expect calls), `bun run typecheck` clean,
  `python3 core/schemas/validate.py` passes (builtin-subset fallback; Python
  `jsonschema` module unavailable). Gate run via `alh gate run`, seal tree
  `916996faec78a0a0501b93b18e94502b934b1895`, `alh gate verify` valid true;
  ledger dev-0050 finished `done`; dev-0049 finished `done`.
- **TUI shipped (dev-0049, `fbab9aa`)**: `alh config tui [--core <dir>]`:
  - interactive terminal full-screen UI using raw mode + alternate screen,
    pure ANSI renderer, no new dependencies, no local models/network;
  - requires TTY (`stdin.isTTY && stdout.isTTY`); non-TTY errors `config tui
    requires an interactive terminal (TTY)` exit 1 with no escape output;
  - screens: Home (core dir, validation summary, menu Roles/Models/Providers/
    Validate), Roles list + Role edit (Model picker from existing models, Tier
    cycle lead/review/exec, Active toggle), Models list + Model edit
    (Compaction & Fallbacks inline text editors), Providers list + Provider
    edit (Enabled toggle; cloud egress warning surfaced for cloud enable),
    shared Preview screen (unified diff, scrolling, warnings), Validate screen
    (findings); staged edits only written after explicit Preview + `y`
    confirmation; `n`/Esc cancels; after apply reload + status with
    backup path; `q`/Ctrl-C quit (q text in text editor is character);
    Esc back; resize re-render; terminal state/cursor/raw mode restored in
    `finally` on all paths (including errors/Ctrl-C);
  - reuses `src/config/{management,validation,diff}.ts` (same candidate
    validation, surgical YAML preservation, diff, `.bak-pre-alh-<ts>` backup,
    atomic mode-preserving write); `src/config/tui/{input,renderer,app,runner,
    index}.ts`; `src/cli/config.ts` dispatch + non-TTY check; `src/cli/usage.ts`
    help line; 24 tests in `tests/config-tui.test.ts` (parser, app flows,
    invalid candidate, fake-TTY runner cleanup, non-TTY CLI, help); existing
    config CLI unchanged (`install-open-code`, roles/models/providers,
    validate, set-role/set-model/set-provider-enabled);
  - manual PTY smoke passed: alternate screen enter/leave present, exit 0,
    Home rendered `Roles (10)`, `Models (6)`, `Providers (4)`,
    `Validation: ok (0 findings)`; navigation Home → Roles list → builder →
    Edit builder works (`Edit builder` screen) and model picker includes
    `llama/muse-glimmer-1.5`.
  - user decision: **TUI + CLI coexist** (TUI is `alh config tui`; existing
    config CLI commands stay for scripts/agents). Still NOT implemented/open:
    doctor report/schema, health/preflight probes, models.lock, override
    provenance/dated format, catalog refresh, credentials UX, multi-file
    apply/locks/CAS/crash recovery, active-session coordination, profile/
    compaction policy editing, charters/skills/permissions edit boundaries,
    separate `alh-tui` app — keep all TODO/ASSUMPTION IDs intact.
- **Muse Glimmer configured (dev-0050, `f95da66`)**:
  - `core/providers.yaml`: appended `llama` after `deepseek` (order
    opencode-go, strata, deepseek, llama): `type: openai_compatible`,
    `enabled: true`, `optional: false`, `locality: local`,
    `data_class: internal`, `base_url: http://127.0.0.1:9930/v1`,
    `auth.mode: none` with note placeholder local/alh stores no credentials,
    discovery HTTP origin `http://127.0.0.1:9930`, `models_path: /v1/models`,
    exposes model_id/status.value/meta.n_ctx/architecture.input_modalities,
    notes autoload router sleeping until requested + GPU-only (`--n-gpu-layers
    999`, `--parallel 1`, avoid loading alongside Strata Qwen4 under tight RAM);
    assumptions `PV-3` health/preflight TODO (router `/props` returned
    `n_ctx: 0` while sleeping; per-model facts come from `/v1/models`).
  - `core/models.yaml`: appended model at end: id `llama/muse-glimmer-1.5`,
    provider `llama`, provider_model_id `muse-glimmer-1.5`, display_name
    `Muse Glimmer 1.5`, tier_hint `exec`, locality `local`, data_class
    `internal`, capabilities `{tools: true, vision: true, source: override}`,
    limits `{context: 262144, source: override}`, cost local USD 0 input/output
    source local, compaction `unprofiled`, fallbacks `[]`, status `available`;
    comment + assumption `MD-5` RESOLVED with observed facts from
    `GET http://127.0.0.1:9930/v1/models` (sleeping): owned_by llamacpp,
    source preset, input modalities text/image/video, output text,
    context_length 1048576 (train), meta.n_ctx 262144 (configured), n_ctx_train
    1048576, n_params 27854794240, ftype Q4_K - Small, mmproj present; tool
    use observed in probe 0046. `limits.output`, `json`, `reasoning` remain
    unknown/absent (D-07), not invented. MD-1..MD-4 unchanged.
  - `alh config validate` on real core: `ok: true`, findings `[]`;
    `alh config models` has 6 models, `providers` has 4 providers;
    `set-role builder --model llama/muse-glimmer-1.5 --dry-run` produces clean
    one-line diff; role defaults were NOT changed. No model was loaded/called;
    qwen4 untouched.
- Existing state unchanged: global OpenCode config has 5 `alh-*` agents,
  `default_agent: gentle-orchestrator`, backup
  `opencode.json.bak-pre-alh-20261219T175401Z`; execution CLI/ledger unchanged;
  previous config CLI docs (dev-0047/0048) in place.

## Required edits

### `docs/OPEN-DECISIONS.md`
Add **D-32 — TUI de configuración + CLI y registro de Muse Glimmer — ✅
RESUELTO** (Spanish, concise) recording:
- User decision: TUI interactiva convive con la CLI de configuración (no la
  reemplaza); implemented `alh config tui` (dev-0049, `fbab9aa`, 222 tests at
  that point) over the same management/validation/diff layer; reuses TUI spec
  boundary D-11/D-31; no new dependencies; screen/flow scope + PTY smoke;
  doctor/models.lock/overrides/refresh/multi-file transaction/TUI separate app
  remain open TODOs.
- User request: register Muse Glimmer as configured model (dev-0050, `f95da66`):
  provider `llama` + model `llama/muse-glimmer-1.5` with observed facts;
  unknown `limits.output/json/reasoning` left absent per D-07; `PV-3` health
  TODO; `MD-5`; no role default changed; no model loaded; validate ok; 222
  tests.
- Update top validity note maybe D-01..D-32 (keep D-30/D-31 text).
- Do not rewrite history or reopen closed decisions.

### `README.md`
Update overview/quick commands:
- configuration branch now has both CLI and interactive TUI:
  `alh config tui [--core <dir>]` (TTY; keys ↑/↓ or j/k, Enter, Esc, y/n
  confirm, q/Ctrl-C; preview diff + confirm + backup; terminal restored),
  alongside existing `alh config roles|models|providers|validate|set-role|
  set-model|set-provider-enabled`; CLI remains for scripts/agents.
- mention `llama/muse-glimmer-1.5` configured as local GPU-only exec model
  (facts observed; unknown facts absent; provider llama; health/preflight TODO).
- keep English, concise; update test count 222; pending list still lists
  doctor/models.lock/override provenance/catalog refresh/credentials etc.

### `docs/NEXT-SESSION.md`
Update authoritative Spanish handoff:
- configuration branch §1/§2: add `alh config tui` command, screens/staged
  edit/preview/confirm/backup/terminal restore/TTY requirement + tests +
  PTY smoke; CLI commands remain.
- add Muse provider/model to current model registry summary (observed facts /
  unknown fields / PV-3/MD-5 / not loaded / role defaults unchanged /
  selectable via CLI/TUI picker).
- completed status: add dev-0049 (`fbab9aa`) and dev-0050 (`f95da66`), tests
  222, gate tree `916996faec78a0a0501b93b18e94502b934b1895` verified; files
  list include `src/config/tui/**`, `tests/config-tui.test.ts`, core providers/
  models notes.
- pending config/TUI list: TUI MVP shipped; still open doctor/health/preflight,
  models.lock, override provenance, catalog refresh, multi-file apply/locks/
  CAS, active-session coordination, credentials, profile/compaction policy
  editing, charters/skills/permissions boundaries, separate app, plus existing
  evaluator Docker/pilot/auto-compact/smoke follow-ups.
- risks/environment: TUI requires TTY; manual PTY smoke covered navigation but
  broader interactive flows covered by fake-stream/app tests; Muse provider
  health/preflight TODO; unknown fields fail closed; no local model loaded.

### `docs/tui-spec.md`
Targeted updates (preserve all TODO/ASSUMPTION IDs, English):
- header/status: decisions D-01..D-32; shipped config TUI MVP `alh config tui`
  (working name `alh-tui` still not decided as separate app) coexists with CLI;
  note observed Muse provider/model as current config entries.
- §1.2/§2.1/§2.3: management CLI + interactive TUI subset now exists:
  `alh config tui [--core]` with Home/Roles/Models/Providers/Validate, staged
  edits, preview/confirm, backup/atomic via same layer; CLI commands remain;
  transport/API/doctor/schema/models.lock/multi-file mechanics/TUI polish remain
  open TODOs.
- §3.2 providers: add `llama` to "Current entries" (local/internal, base URL
  9930/v1, auth local placeholder/no stored secret, discovery `/v1/models`,
  autoload sleeping, GPU-only; health/preflight TODO PV-3; `/props` n_ctx 0
  while sleeping).
- §3.3 models: add `llama/muse-glimmer-1.5` to documented entries with observed
  facts (context 262144 configured / 1048576 train, vision/tools true source
  override, cost local 0, compaction unprofiled, fallbacks [], status
  available; `output/json/reasoning` unknown/absent per D-07; MD-5).
- §3.4/§5.2/§6.1-§6.3: note shipped TUI+CLI edits allowed (same declared fields:
  role model/tier/active, model compaction/fallbacks, provider enabled;
  `model_ref_source`/facts/provenance not edited; no native agent model
  projection), preview/confirm/backup behavior and terminal restore; keep open
  TODOs for locks/CAS/doctor/models.lock/override provenance/catalog refresh/
  credentials/profiles/compaction policy/charters-skills-permissions.
- §7 registries: preserve IDs; only adjust references to shipped subset where
  factual (do not resolve open TODOs).

### `dev/README.md`
Optional concise mention that config management has `alh config tui` + CLI
(`tests/config-tui.test.ts`, `tests/config-cli.test.ts`) and config edits use
diff preview/confirm/backup; keep dogfooding workflow accurate.

## Constraints

- Docs-only; no code/tests/core/package/config edits; no secrets/keys; no AI
  attribution. Preserve languages/styles and TODO/ASSUMPTION markers.
- Do not run/load local models or touch real user config.
- Commands with `export PATH="$HOME/.bun/bin:$PATH"`.

## Acceptance

- A1 Docs accurately document TUI + CLI coexistence, `alh config tui` behaviors/
  limits, D-32, and Muse provider/model facts/unknowns without inventing data.
- A2 All TODO/ASSUMPTION IDs remain in tui-spec; only allowed docs changed.
- A3 `python3 core/schemas/validate.py`, `bun test` (222), `bun run typecheck`
  pass.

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
  - docs-only: not applicable
validation:
  - bun test: <result>
  - bun run typecheck: <result>
  - python3 core/schemas/validate.py: <result>
risks:
  - <remaining risk or none>
```
