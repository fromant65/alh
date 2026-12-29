# 0089 — Configuration TUI audit remediation

## Goal

Fix audit findings M-5, m-7, and m-8 in the configuration TUI.

- **M-5**: abort unterminated OSC input (`\x1b]`, for example Alt+]) on any C0
  control byte other than BEL or ESC without consuming that byte, so Ctrl-C is
  delivered and following keys parse normally. Handle ESC inside OSC as the ST
  terminator (`ESC \`), as incomplete at the end of a chunk, or as an abort
  that leaves the ESC for normal escape-sequence parsing. Report any pending
  incomplete escape sequence (`\x1b`, CSI, SSO, OSC) through
  `hasPendingEscape()` so the runner's 25ms timer flushes it, while preserving
  `flush()` semantics (bare ESC emits `ESCAPE`, other incomplete sequences are
  discarded and cleared). Bound pending escape sequences so unterminated input
  cannot accumulate unbounded state; oversized incomplete sequences are
  discarded and input remains usable.
- **m-7**: cap the wrapped `Active profile` info lines in the Roles screen so
  that, when at least two body rows are available, at least one row remains for
  the role list and the selected role stays visible. Keep no-role and
  zero/one-row behavior safe.
- **m-8**: stop defaulting a missing or null role `tier` to `lead`. Render an
  explicit `(none)` marker when the stored tier is absent or empty, while
  continuing to show invalid stored tiers raw and never rewriting the file.

## Scope (allowed paths)

- `src/config/tui/input.ts`
- `src/config/tui/app.ts`
- `tests/config-tui.test.ts`
- `tests/tui-robustness.test.ts`
- `dev/tasks/0089-tui-audit-fixes.md`

## Verification

- `bun test`
- `bun run typecheck`
- `python3 core/schemas/validate.py`

All tests use temporary local fixtures and fake TTY streams; no real TTY,
network, model probes, ledger, or gate commands are run.
