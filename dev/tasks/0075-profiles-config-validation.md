# Task 0075 — Profiles config schema, validation, and read-only CLI

## Goal

Add the harness profile source config (`core/profiles.yaml`, 10 roles per profile,
`sequential` active default), cross-validation (role/model refs, derived local
inference profile compatibility, safe orchestrator addendum paths/files), and
read-only `alh config profiles` CLI. No installer/TUI/mutation changes yet.

## Scope (allowed paths)

- `core/profiles.yaml`
- `src/config/profiles.ts`
- `src/config/validation.ts`
- `src/config/management.ts`
- `src/config/restore.ts`
- `src/cli/config.ts`
- `src/cli/usage.ts`
- `tests/**`
- `dev/tasks/0075-profiles-config-validation.md`
