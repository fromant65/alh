# Task 0048 — Update docs for the first config CLI slice (roles/models/providers)

## Goal

Document the shipped first external-configuration CLI slice (`dev-0047`,
commit `b40f4b3`) in README, `docs/NEXT-SESSION.md`, `docs/OPEN-DECISIONS.md`,
and `docs/tui-spec.md`, keeping open `TODO`/`ASSUMPTION` registries intact and
not inventing product decisions. Docs-only slice; do not change code, tests,
package files, configs, or real `core/*.yaml`.

## Scope (allowed paths)

- `README.md`
- `docs/NEXT-SESSION.md`
- `docs/OPEN-DECISIONS.md`
- `docs/tui-spec.md`
- `dev/README.md` (optional short note on config CLI if useful)

Nothing else. Do not edit `core/**`, `src/**`, `tests/**`, `benchmark/**`,
`dev/tasks/**`, probes, or the real `~/.config/opencode/opencode.json`.

## Current verified facts for the update

- Commit `b40f4b3` `feat(config): add roles, models, and providers management CLI`
  (dev-0047), repo clean before this docs slice; **198 tests pass**
  (`bun test`, 10 files), `bun run typecheck` clean, `python3
  core/schemas/validate.py` passes (builtin-subset fallback; `jsonschema`
  module not installed). Gate verified via `alh gate run` + `alh gate verify`
  (`valid: true`), tree `68dfd9eb45ef172b3a2d53fbf11bd425a5b922ca`; ledger
  `dev-0047` finished `done`.
- Shipped config CLI commands (all accept `--core <dir>` / `--core=<dir>`,
  default repo `core`, leading `~` expansion):
  - `alh config roles|models|providers [--core <dir>]` → read-only JSON
    `{coreDir, path, document}` with parsed YAML as-is (no normalization).
  - `alh config validate [--core <dir>]` → read-only JSON
    `{ok, coreDir, files:{roles,models,providers}, findings}`; findings
    `{severity:"error"|"warning", code, file, message, path?}`; exit 0 when
    validation completes even if `ok:false`. Checks: file readability/YAML
    parse/mapping root/`version:1`; roles shape, unique id, tier
    `lead|review|exec`, boolean `active`, non-empty `model_ref` existing in
    models, active count within `catalog.active_min..active_max` when numeric;
    models shape, unique id, provider exists in providers, fallbacks array of
    existing non-self unique model ids, non-empty string `compaction`;
    providers map/objects and boolean `enabled`. Does NOT require model
    facts/limits/capabilities/cost (D-07 missing/unknown stays fail-closed at
    runtime), does not check charters/schemas/policies/permissions yet, no
    network probes, no `models.lock`.
  - `alh config set-role <role-id> [--model <model_ref>] [--tier lead|review|exec] [--active true|false] [--dry-run] [--no-backup] [--core <dir>]`
    → updates only declared `model_ref`, `tier`, and/or bool `active`; leaves
    `model_ref_source` and all other fields/comments untouched; requires at
    least one mutation flag and target model must exist (candidate validation).
  - `alh config set-model <model-id> [--compaction <value>] [--fallbacks <id,id,...>] [--dry-run] [--no-backup] [--core <dir>]`
    → updates non-empty string `compaction` and/or replaces ordered `fallbacks`
    (existing ids, no self, no duplicates); leaves model facts/limits/cost/
    override provenance untouched (TODO-15/16 remain open).
  - `alh config set-provider-enabled <provider-id> --enabled true|false [--dry-run] [--no-backup] [--core <dir>]`
    → updates boolean `enabled` only; enabling a provider with
    `locality: cloud` returns a non-blocking `warnings` entry
    (`provider.cloud_egress`: cloud/external data leaves host, policy
    `allowed_with_warning`, no automatic redaction); never stores/prints
    credentials.
  - `alh config install-open-code [--config <path>] [--core <dir>] [--dry-run] [--no-backup]`
    unchanged.
- Shared mutation behavior:
  - dry-run and applied changes return JSON
    `{changed, file, dryRun, diff, beforeSha256, afterSha256, backupPath?, warnings?}`
    where optional fields omitted when absent; unchanged requested values →
    `changed:false`, `diff:""`, identical hashes, no write/backup.
  - Unified line diff (`--- a/<basename>` / `+++ b/<basename>`, 3 context
    lines), deterministic pure-TS LCS.
  - Surgical YAML edit via node ranges preserves all untouched bytes,
    comments, spacing and ordering; candidate re-parsed and cross-validated
    before any write; invalid candidate → stderr error exit 1, no write/backup.
  - Writes are atomic temp+rename preserving original file mode, verified by
    sha256; default backup copies original bytes to
    `<file>.bak-pre-alh-<compact UTC timestamp>` (e.g.
    `20261219T175401Z`), `--no-backup` skips it. Never writes outside `--core`.
  - Config commands do NOT execute sessions or touch execution ledger/gate/
    artifacts/landing state, and editing `core/roles.yaml` does NOT change the
    installed native OpenCode agents' model (native `alh-*` agents omit
    `model`/`steps`/`variant` and inherit the OpenCode session model; model/
    steps projection TODOs remain deferred/open).
- Verified real-core dry-runs (no writes/backups): provider enable preview shows
  only enabled hunk; compaction preview shows only compaction hunk; fallbacks
  preview shows only fallback line addition; `config validate` on real core is
  `ok:true` findings `[]`. Real `core/*.yaml` still untouched.
- Still open / not implemented (preserve TODO/ASSUMPTION IDs): full config
  schemas/validator (`TODO-15`), `models.lock` format/provenance (`TODO-16`),
  model override dated/recorded format, doctor report/schema and provider
  health/preflight (`TODO-TUI-02`/`TODO-TUI-07`, PV-1), catalog refresh,
  multi-file diff/apply + transactions/locks/CAS/crash recovery
  (`TODO-TUI-04`), active-session coordination (`TODO-TUI-05`), credential UX
  (`TODO-TUI-08`), edit boundaries for charters/skills/permissions
  (`TODO-TUI-09`), profile/compaction policy editing, TUI application itself,
  evaluator Docker/pilot decisions.
- Existing decisions/state unchanged: agents `alh-*` in global OpenCode config
  with `default_agent: gentle-orchestrator`; backup
  `opencode.json.bak-pre-alh-20261219T175401Z`; execution CLI and ledger v2
  unchanged.

## Required edits

- `README.md`: update the configuration/management branch section and quick
  commands to show the new inspect/validate/edit commands (including
  `--dry-run`), backup/diff/atomic behavior, that mutations edit only declared
  fields in `core/{roles,models,providers}.yaml`, and that doctor/models.lock/
  override provenance/TUI remain pending. Keep concise English overview;
  update test count to 198 where mentioned.
- `docs/NEXT-SESSION.md`: update §1.2 configuration branch, add commands to
  §2.1/§2.2, update completed status through dev-0047 (`b40f4b3`, 198 tests,
  gate/verify evidence), files list (`src/config/{management,validation,diff,args}.ts`,
  `tests/config-cli.test.ts`), pending work list (config CLI first slice
  shipped; still pending models.lock/doctor/diff-apply/TUI/overrides/health/
  credentials/etc.), keep smoke gaps/risks and Spanish style. Don't claim
  roles.yaml affects native agent model.
- `docs/OPEN-DECISIONS.md`: append concise implementation status under D-31
  (or D-30/D-31 status line) recording dev-0047 (`b40f4b3`) as first external
  config CLI slice and listing scope/limits; do not reopen or change decisions.
- `docs/tui-spec.md`: targeted updates, preserve every TODO/ASSUMPTION ID:
  - note current shipped CLI subset in header/§2.1/§5.2/§6.2/§6.3 (§2.1's
    "starts from install-open-code / broader CLI draft" should say the CLI now
    ships the roles/models/providers inspect+validate+limited edit commands,
    while transport/API/schema/doctor/TUI remain open).
  - §3.4 roles/models/providers editing notes: what current commands may edit
    (declared `model_ref`/`tier`/`active`; `compaction`/`fallbacks`;
    `enabled`), `model_ref_source`/facts/override provenance not edited, no
    native agent model projection; preserve TODO-17/19/23/28/TUI-09.
  - §4.1 layers 1/3: current `alh config validate` subset above; full schema
    validation/cross-ref charters/schemas/policies/doctor still open
    (`TODO-15`, `TODO-TUI-02`); catalog refresh/health TODO remain.
  - §5.2 shipped apply baseline: add surgical YAML edit/candidate validation/
    diff/hashes/backup/atomic preserve-mode behavior and `;` secrets non-issue;
    TUI-wide mechanics still open (`TODO-TUI-04`).
  - §6.2/§6.3 flows: update steps to show current CLI commands (`roles`,
    `models`, `providers`, `validate`, `set-role --dry-run` then apply,
    `set-model`, `set-provider-enabled` + cloud warning) while keeping open
    TODOs for unlocked parts (catalog refresh, overrides, TUI target).
- `dev/README.md` optional: mention `alh config` slice exists and is covered by
  `tests/config-cli.test.ts`; keep dogfooding workflow accurate.

## Constraints

- Docs-only; no code/test/config/package changes; do not modify real core
  YAML or user OpenCode config.
- Keep existing languages/styles; English README/tui-spec/dev README/Spanish
  NEXT-SESSION/OPEN-DECISIONS. No secrets/keys; no AI attribution.
- Preserve TODO/ASSUMPTION markers and IDs in `docs/tui-spec.md` and
  `docs/OPEN-DECISIONS.md` history.

## Acceptance

- A1 README/NEXT-SESSION/OPEN-DECISIONS/tui-spec accurately describe shipped
  config CLI commands, output/behavior, diff/backup/atomic preservation,
  limits, and remaining TODO/open work; no claim that roles.yaml affects
  installed native agent models.
- A2 Only allowed doc files changed; real core/config untouched.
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
  - docs-only: not applicable
validation:
  - bun test: <result>
  - bun run typecheck: <result>
  - python3 core/schemas/validate.py: <result>
risks:
  - <remaining risk or none>
```
