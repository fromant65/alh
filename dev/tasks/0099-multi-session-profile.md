# 0099 — Add `multi-session` harness profile: ID, config, validation, CLI/TUI, installer

## Goal

Add a third fixed harness profile `multi-session` alongside `deep` and
`batch`. It uses the same role→model mapping as `batch` (local workers on
`strata/strata-qwen4-256k-p4`, orchestrator/architect/verifiers structural/
security/plan-review on `opencode-go/deepseek-v4.1-flash`). No prompt addenda
for `multi-session` in this slice (dev-0100 adds the orchestrator addendum).
Tracked default `active` remains `deep`. Legacy IDs `sequential`/`parallel`
stay rejected without aliases.

## Scope (allowed paths)

- `src/config/profiles.ts`
- `src/config/validation.ts`
- `src/config/opencode-install.ts`
- `src/config/management.ts`
- `src/cli/config.ts`
- `src/cli/usage.ts`
- `src/config/tui/app.ts` (only if needed; lists/counts come from `HARNESS_PROFILE_IDS`)
- `core/profiles.yaml`
- `tests/fixtures/core/profiles.yaml`
- `tests/opencode-install.test.ts`
- `tests/config-cli.test.ts`
- `tests/config-validation.test.ts`
- `tests/config-tui.test.ts`
- `tests/config-yaml-edge.test.ts`
- `tests/tui-robustness.test.ts`
- `dev/tasks/0099-multi-session-profile.md`

## Required changes

- `src/config/profiles.ts`: `HARNESS_PROFILE_IDS = ["deep", "batch", "multi-session"] as const`; `isHarnessProfileId` accepts all three.
- Error/usage strings list the three IDs:
  - validation (`profiles.unknown_profile`, `active` errors): `(expected deep, batch, multi-session)`.
  - installer invalid active profile: `expected deep, batch, or multi-session`.
  - management / CLI `set-profile`/`set-profile-model`: `profile id must be deep, batch, or multi-session`.
  - `src/cli/usage.ts`: `config set-profile <deep|batch|multi-session> ...` and `config set-profile-model <deep|batch|multi-session> ...`.
- `core/profiles.yaml`: add `multi-session` profile with the same 9-role model
  mapping as `batch`, without `prompt_addenda`. Keep `active: deep`, keep
  `deep` and `batch` unchanged (do NOT drop `batch.prompt_addenda`).
- `tests/fixtures/core/profiles.yaml`: add `multi-session` with the same 9-role
  model mapping (no `prompt_addenda`). Keep `active: deep`.
- `tests/opencode-install.test.ts`: extend `writeCustomProfiles` helper to
  generate all three profiles (`multiSession` option, promptAddenda key), and
  update projection/model tests so `multi-session` is covered too (projects
  the same 9 models as `batch`; keeps `default_agent`; can be selected via
  `active: multi-session`). Update fixture/error expectations.
- Update all tests that assert two-profile counts/keys/lists/messages
  (`Profiles (2)` → `Profiles (3)`, `expected deep, batch` → three,
  `/deep or batch/` → three, missing-profile rewrites, raw YAML built inline
  with only `deep`/`batch`, etc.). Add cases:
  - `config profiles` lists all three and reports `active: deep`;
  - `set-profile multi-session` and `set-profile-model multi-session ...` work
    in temp core fixtures;
  - unknown/legacy IDs (`fast`, `sequential`, `parallel`) still rejected;
  - validation accepts a core with the three profiles and reports missing
    `multi-session` when absent; unknown profile key rejected;
  - install/projection with `active: multi-session` maps workers to
    `strata/strata-qwen4-256k-p4` and cloud roles to
    `opencode-go/deepseek-v4.1-flash`.
- Search the whole `tests/` tree for any other fixture/helper building
  profiles inline and fix affected expectations so the full suite passes.

## Non-goals

- No `prompt_addenda` entry for `multi-session` and no new prompt file (dev-0100).
- No docs closure / D-40 (`README.md`, `docs/NEXT-SESSION.md`,
  `docs/OPEN-DECISIONS.md`, `docs/tui-spec.md`, etc. stay untouched; the
  uncommitted main-checkout plan file is not part of this worktree).
- Do not touch `core/models.yaml`, `core/roles.yaml`,
  `core/policies/profiles.yaml`, `core/models.lock`, `core/opencode/`, or the
  real `~/.config/opencode` config.
- No real provider/model/network probes, no Docker, no real
  `alh config install-open-code` against `~/.config/opencode`; no commits and
  no `alh gate` runs in this slice.

## Verification

- `bun test` (record pass/fail/expect-call/file counts)
- `bun run typecheck`
- `python3 core/schemas/validate.py`
- `bun run src/cli/index.ts config validate --core core` (or equivalent existing CLI invocation) → ok, 0 findings
- `git diff --check`
- `git status --short` and `git diff --stat`
- Grep audit: no stale `expected deep, batch` / `deep or batch` / `Profiles (2)` / two-profile loops left in `src` or `tests`; `sequential`/`parallel` only remain in legacy rejection tests or unrelated wording.
