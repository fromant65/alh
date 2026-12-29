# Task 0076 — Profiles management mutations and CLI parity

## Goal

Add surgical single-file profile mutations (`setProfile`: active profile and
per-role model refs for any of the 10 catalog roles) with candidate validation,
CAS, external backup, atomic write, dry-run/no-op behavior, plus CLI commands
`alh config set-profile` and `alh config set-profile-model`.

## Scope (allowed paths)

- `src/config/management.ts`
- `src/cli/config.ts`
- `src/cli/usage.ts`
- `tests/**`
- `dev/tasks/0076-profiles-management-cli.md`
