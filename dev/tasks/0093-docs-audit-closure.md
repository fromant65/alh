# 0093 — Documentation closure for audit remediation

## Goal

Update current-state documentation for the completed audit remediation
(dev-0086..dev-0092, D-37) without changing code, tests, or behavior.

- Record audit hardening and verified counts in `README.md`,
  `docs/NEXT-SESSION.md`, `docs/OPEN-DECISIONS.md`, `docs/tui-spec.md`,
  `dev/README.md`, `core/README.md`, `core/policies/README.md`,
  `core/examples/README.md`, `docs/benchmark-protocol.md`, and
  `benchmark/evaluator/README.md`.
- Remove obsolete pre-remediation claims and correct stale wording about
  Roles, merged model lists, backups/restore, discovery catalog validation,
  refresh-catalog, TUI input handling, and evaluator invariants.
- Preserve existing historical records, open TODO/ASSUMPTION items, and
  acceptance criteria; do not invent decisions.

## Scope (allowed paths)

- `README.md`
- `docs/NEXT-SESSION.md`
- `docs/OPEN-DECISIONS.md`
- `docs/tui-spec.md`
- `dev/README.md`
- `core/README.md`
- `core/policies/README.md`
- `core/examples/README.md`
- `docs/benchmark-protocol.md`
- `benchmark/evaluator/README.md`
- `dev/tasks/0093-docs-audit-closure.md`

## Non-goals

- No code, test, schema, script, or config changes.
- No real Docker evaluator build/run, real provider/model/network probes, or
  real `alh config install-open-code`.
- No `alh ledger`/`alh gate` runs and no commits.

## Verification

- `git diff --check`
- `python3 core/schemas/validate.py`
- `bun test` (expected: 577 pass / 0 fail, 8801 expect calls, 23 files)
- `bun run typecheck`
