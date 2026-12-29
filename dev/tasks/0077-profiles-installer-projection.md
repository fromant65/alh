# Task 0077 — Profile projection in OpenCode installer and parallel addendum

## Goal

Project the active harness profile from `core/profiles.yaml` in
`alh config install-open-code`: resolve per-role model refs with role fallback
(fail-closed on invalid/missing profiles or addendum), append the parallel
orchestrator prompt addendum from `core/opencode/profiles/parallel-orchestrator.md`
only when configured, and keep default sequential output identical to the
existing installed agents. No TUI changes yet.

## Scope (allowed paths)

- `core/profiles.yaml`
- `core/opencode/profiles/parallel-orchestrator.md`
- `src/config/opencode-install.ts`
- `tests/**`
- `dev/tasks/0077-profiles-installer-projection.md`
