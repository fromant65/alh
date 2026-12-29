# Task 0078 — Profiles screen in configuration TUI

## Goal

Add a selectable `Profiles` screen to `alh config tui`: list sequential/parallel
with active marker and derived local inference profile, edit active selection
and per-role models for all 10 catalog roles via existing model picker
(no free text), show single-file preview/diff, apply through `setProfile` with
CAS/backup/atomic write/reload, surface validation errors and provisioning/
reload guidance, and keep terminal/small-screen behavior safe. TUI never writes
OpenCode config or touches local models.

## Scope (allowed paths)

- `src/config/tui/app.ts` (and TUI files if needed)
- `tests/config-tui.test.ts`
- `tests/tui-robustness.test.ts`
- `dev/tasks/0078-profiles-tui.md`
