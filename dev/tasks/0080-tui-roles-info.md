# Task 0080 — Read-only roles information in configuration TUI

## Goal

Make the `alh config tui` Roles screen strictly read-only and informative:
show the active harness profile from `core/profiles.yaml` (`active`), list
every catalog role from `core/roles.yaml` with its effective model resolved as
`active profile models[role.id] ?? role.modelRef`, tier/active markers, and
purpose text. Handle missing or invalid active profiles gracefully (show raw
value/unknown without crashing; validation findings remain in Validate).

Remove all TUI role editing: no role edit screen, role model picker, tier
cycle, active toggle, staged role edits, or role previews. Enter and other
keys in Roles must not open an edit screen or modify files. Keep the Profiles
model picker and existing TUI/Profiles/Models/Providers/Validate behavior,
with no free-text inputs and no network or local model access.

## Scope (allowed paths)

- `src/config/tui/**`
- `tests/config-tui.test.ts`
- `tests/tui-robustness.test.ts`
- `dev/tasks/0080-tui-roles-info.md`
