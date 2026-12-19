# Task 0058 — Config fallbacks semantics, cross-validation and changed-field TUI applies

## Goal

Implement the resolved Q2 decision (audit A-01 + M-04):
- `fallbacks: []` is a valid, settable value via CLI/TUI.
- TUI preview sends only fields actually changed (model and role), so changing
  `compaction` on a model with `fallbacks: []` works without adding a fallback.
- Local/internal model with cloud/external fallback is a non-blocking warning
  (`model.cloud_fallback_egress`) in preview and `validate`.
- Complete the missing cross-validation checks (unknown compaction profile,
  unknown `catalog.active_default`, unknown `defaults.tier_provider`, active
  role using disabled provider) and validate no-op mutations instead of
  silently returning success on a broken config.

Work ONLY in the linked worktree `/tmp/opencode/alh-audit-fixes`
(branch `fix/audit-20261219`). The main worktree's dirty `core/models.yaml`
and backup are user-owned; never touch them.

## Current verified gaps

- `setModel` (`src/config/management.ts`) rejects empty `fallbacks` with
  `--fallbacks requires at least one model id`, while `validateModels` accepts
  `fallbacks: []`. `cli/config.ts` cannot express an empty list.
- TUI `beginModelPreview()` always sends `compaction` AND `fallbacks`;
  `beginRolePreview()` always sends `model`, `tier`, `active`. On a model with
  `fallbacks: []`, a compaction-only edit fails validation unless a fallback
  is added; once added, the TUI cannot clear it.
- `validateModels` accepts any non-empty `compaction` string (including
  `inventado` / non-selectable `seq-256k`), never checks cloud fallback egress
  from local/internal models, `validateRoles` never resolves `catalog.active_default`
  or disabled providers, and `validateProviders` ignores
  `defaults.tier_provider` references.
- `finishMutation()` returns `changed:false` before running `validateCandidate`,
  so a no-op mutation on an invalid config reports success.
- `sequenceReplacementEdit` for replacing a block list with zero items must
  write valid YAML representing `[]` (keep comments/following-key indentation
  from dev-0054 behavior intact).

## Behavior contract

### 1. Empty fallbacks and CLI

- `setModel` accepts `fallbacks: []` (empty array). Reject non-array, empty
  item strings, self, unknown/duplicate fallback ids via existing candidate
  validation as before. Writing `[]` must produce valid YAML where the model's
  `fallbacks` parses as an empty array; block lists, inline lists, comments and
  following keys remain valid/preserved as per dev-0054.
- CLI `alh config set-model`:
  - support `--clear-fallbacks` boolean flag (sets `fallbacks: []`), and
  - allow `--fallbacks ""` (empty value) to also mean `[]`;
  - reject passing both `--clear-fallbacks` and `--fallbacks` together;
  - `--fallbacks` still parses comma-separated non-empty ids otherwise.
  - You may add an explicit `allowEmptyValueFlags` option to `parseConfigArgs`
    for `--fallbacks` only; do not loosen other flags.
- TUI checklist empty selection accepted (already staged) now Preview & apply
  must succeed and write `fallbacks: []` (with backup/reload as usual).
- TUI `beginModelPreview()` constructs the `SetModelInput` with only changed
  fields (`compaction` only if changed; `fallbacks` only if different).
  `beginRolePreview()` likewise includes only changed `model`, `tier`,
  `active` fields.
- Model edit must allow compaction-only edit on a model whose current
  `fallbacks` is `[]`: preview diff contains only the compaction hunk and no
  fallback validation error; apply succeeds.

### 2. Cloud fallback warning (`model.cloud_fallback_egress`)

- Resolve model origin from the model's own `locality`/`data_class` fields when
  present, otherwise from its provider entry in `providers.yaml`.
  local/internal + fallback cloud/external -> warning
  code `model.cloud_fallback_egress`, severity `warning`, file `models.yaml`,
  path pointing at the fallback entry; message names the local model and the
  cloud fallback. Message should not fail `ok` (warnings do not make
  `validateCoreDir().ok` false), and must not include secret values.
- `validateCoreDir`/`validateConfigDocuments` and `setModel` preview/apply
  warnings must surface it (preview already merges validation warnings;
  TUI preview displays `WARNING [code]: message`). Cloud→cloud, local→local,
  and unknown-origin combos do not emit this warning.
- TUI preview with the warning still allows `y` apply (warning non-blocking).

### 3. Cross-validation checks (`src/config/validation.ts` + management candidate validation)

- Compaction values: when `<coreDir>/policies/profiles.yaml` exists and parses
  to a mapping with a `profiles` mapping, allowed compaction values are
  `unprofiled` plus selectable profile keys in order (same rules as TUI:
  entry is an object, not `kind: external_manual`, not `selectable: false`;
  current repo yields `unprofiled`, `1m`, `p4-256k`, excludes `seq-256k`).
  Any model `compaction` not in that set is an error (e.g.
  `models.unknown_compaction` or existing `models.invalid_compaction`; tests may
  assert message/code). If `profiles.yaml` is missing or unparseable, skip this
  value check (structural non-empty check still applies). Management candidate
  validation (`validateCandidate`) must apply the same check using `coreDir`.
- `catalog.active_default` (roles.yaml): every listed id must exist in `roles`
  (role/mode entry ids); otherwise error `roles.unknown_active_default` at
  `catalog.active_default[i]`.
- `defaults.tier_provider` (providers.yaml): every referenced provider key must
  exist under `providers`; otherwise error (e.g.
  `providers.unknown_tier_provider`) at `defaults.tier_provider.<tier>`.
- Active role using a model whose provider is `enabled: false`: emit warning
  `roles.disabled_provider` (non-blocking; warnings keep `ok: true`). Do not
  turn it into an error (single-file disable would otherwise be blocked).
- `finishMutation` with `changed:false` must still validate the current
  document set (candidate = current parsed doc) and throw on validation
  errors; include validation warnings on the returned no-op result if any.
  Existing no-op success behavior on valid configs stays (`changed:false`,
  empty diff, hashes equal, no backup/write).

### 4. Tests/fixtures

- Update `tests/config-cli.test.ts` fixture helper to copy
  `tests/fixtures/core/policies/profiles.yaml` into the temp fixture core (so
  compaction profiles are exercised) and update any exact-finding assertions
  affected by new warnings/errors.
- Update `tests/config-tui.test.ts`:
  - existing test `empty fallbacks fail preview validation...` becomes the new
    success behavior: deselect all, preview shows removal, `y` applies
    `fallbacks: []`, backup/reload, `config validate` / reloaded data shows
    empty;
  - add compaction-only edit on a fixture model with `fallbacks: []` (temp
    rewrite fixture YAML) succeeding without changing fallbacks;
  - add preview warning for local model with cloud fallback and successful
    apply; check warning code/text in preview/status/validation screen.
- Add CLI/library tests for:
  - `set-model --clear-fallbacks` and `--fallbacks ""` write `[]` valid YAML;
    both together error; block/inline lists valid; comments preserved.
  - local->cloud fallback warning in `config validate` (ok true, warning code)
    and in `set-model` preview warnings; no warning for local->local/cloud->cloud.
  - unknown compaction profile rejected when profiles exist; allowed values
    accepted; missing profiles file skips value check; `seq-256k` rejected.
  - unknown `catalog.active_default` and `defaults.tier_provider` errors.
  - active role with disabled provider warning (ok true).
  - no-op mutation on invalid config now throws validation error (no write).
- Keep all existing config/TUI/CLI behavior green (update tests only where old
  expectation was the bug being fixed).

## Scope (allowed paths)

- `src/config/management.ts`
- `src/config/validation.ts`
- `src/config/tui/app.ts`
- `src/config/args.ts`
- `src/cli/config.ts`
- `src/cli/usage.ts` (only if config usage text needs updating)
- `tests/config-cli.test.ts`
- `tests/config-tui.test.ts`
- `tests/config-yaml-edge.test.ts`
- optional new focused test file(s) under `tests/` (e.g.
  `tests/config-validation.test.ts`)

Do NOT edit `src/config/opencode-install.ts`, `src/config/tui/{input,renderer,runner}.ts`,
`src/config/diff.ts`, `src/gate/**`, `src/landing/**`, `src/ledger/**`,
`core/**`, `docs/**`, `benchmark/**`, package files, or out-of-scope tests. No
new dependencies. Do not implement TUI ESC buffering/signals/CAS/ANSI
hardening, backups relocation, installer model projection or docs here.

## Constraints

- Work ONLY in `/tmp/opencode/alh-audit-fixes`; never touch the main worktree or
  its dirty config/backup.
- Test-first: observe and record actual RED failures before implementing.
- No new dependencies, no network, no local model calls, no secrets printed,
  no commit/stage/push. English artifacts.
- Commands with `export PATH="$HOME/.bun/bin:$PATH"`.

## Acceptance

- A1 `fallbacks: []` settable via TUI/CLI (`--clear-fallbacks`, `--fallbacks ""`)
  and valid in previews; compaction-only edit on empty fallbacks works.
- A2 local/internal + cloud fallback emits non-blocking
  `model.cloud_fallback_egress` warning in validate and preview.
- A3 missing cross-checks added (compaction profiles, active_default,
  tier_provider, disabled provider warning) and no-op mutation validates.
- A4 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass;
  only allowed files changed.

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
  - RED: <observed failing tests/evidence before implementation>
  - GREEN: <observed passing tests/evidence>
validation:
  - bun test: <result>
  - bun run typecheck: <result>
  - python3 core/schemas/validate.py: <result>
risks:
  - <remaining risk or none>
```
