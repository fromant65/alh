# Task 0061 — TUI input robustness, preview CAS, signal restore, small screens and rendering safety

## Goal

Fix audit M-02 and M-05:
- Preview apply uses compare-and-swap via expected original hash (`beforeSha256`):
  if the target file changed after the preview, abort with a clear error and do
  not write/backup.
- TUI restores the terminal on SIGINT/SIGTERM/SIGHUP (not only byte Ctrl-C or
  normal exit) and cleans listeners.
- Input parser buffers incomplete escape sequences across chunks with a short
  ESC timeout (arrow keys split across POSIX/pty chunks must not cancel
  screens) and removes dead `interruptSequence`.
- `compactionOptions` always includes `unprofiled` even if `profiles.yaml` is
  missing and no model uses it.
- Validate-screen ESC returns to the previous screen (e.g. Error → Validate →
  ESC returns to Error; normal Home → Validate → ESC returns Home).
- Home and edit screens scroll/window on tiny terminals so the selected row
  (Validate, Preview & apply, Tier, etc.) is never clipped/unreachable.
- Sanitize control/ESC bytes in rendered text from config values and account
  for wide/combining character widths so rows stay within terminal columns.
- Do not silently coerce an invalid stored role `tier` to `lead` when editing
  other fields; keep the raw damaged value untouched unless the user changes it
  deliberately (candidate validation may still reject saving).

Work ONLY in the linked worktree `/tmp/opencode/alh-audit-fixes`
(branch `fix/audit-20261219`). The main worktree's dirty `core/models.yaml`
is user-owned; never touch it or the main worktree.

## Verified current gaps

- `PendingPreview` stores input/diff but not `beforeSha256`; `applyPendingPreview`
  calls `setRole`/`setModel`/`setProviderEnabled` re-reading disk without
  checking the baseline hash. Management mutation options have no expected-hash
  check.
- `runner.ts` has no process signal handlers for SIGINT/SIGTERM/SIGHUP;
  external signals kill the process before the `finally` terminal restore.
- `parseInputChunk` is stateless: `\x1b` + `[A` split across two chunks yields
  `ESCAPE` + `char:[` + `char:A`; `interruptSequence` in `input.ts` is dead.
- `compactionOptions()` starts from `profileCompactionOptions()` which returns
  `[]` when `policies/profiles.yaml` is missing, so `unprofiled` is omitted if
  no model has it.
- `handleValidateKey` ESC always sets `screen="home"`; coming from the Error
  screen leaves an empty Home `(0 roles/models/providers)`.
- Home/role-edit/model-edit/provider-edit bodies are not windowed; with
  `rows <= 8` the last rows (Validate / Preview & apply) are cut by
  `renderFrame`.
- `renderer.ts` writes text directly with no control-character sanitization;
  widths use `Array.from(text).length`, misaligning wide/combining glyphs.
- `toRoleTier()` maps any invalid tier to `"lead"`; role edit displays/stages
  `lead` for damaged roles (dev-0058 stopped sending unchanged fields, but the
  model still coerces and can misrepresent/rewrite tier when touched).

## Behavior contract

### 1. Preview CAS (`src/config/management.ts`, `src/config/tui/app.ts`)

- Add optional `expectedBeforeSha256?: string` to `MutationOptions` (so
  `setRole`, `setModel`, `setProviderEnabled` accept it). After reading the
  target file and before any write/backup, if provided and
  `sha256(originalBytes) !== expectedBeforeSha256`, throw a clear error
  mentioning that the config changed since preview/stale baseline (include
  expected/actual hashes), with no write and no backup. Matching hash behaves
  normally; dry-run also checks it.
- TUI `PendingPreview` (all variants) stores the preview result's
  `beforeSha256`. `applyPendingPreview()` passes
  `expectedBeforeSha256: pending.beforeSha256` with `dryRun:false`. On mismatch
  show error status, write nothing/create no backup (leaving/pruning preview so
  stale diff cannot apply); file's externally changed content remains intact.
- Tests: management library wrong/exact expected hash; TUI stage preview,
  externally modify target file, press `y` -> error status, external content
  preserved, no backup, no mutation.

### 2. Terminal restore on signals (`src/config/tui/runner.ts`)

- Register process signal listeners for `SIGINT`, `SIGTERM`, `SIGHUP`
  (allow an optional injectable signal source for tests if needed). On signal,
  synchronously restore terminal state (`setRawMode(false)`, pause input,
  reset style + show cursor + leave alternate screen), mark finished and
  settle the run promise; remove signal listeners in `finally` alongside
  data/resize listeners. Restore must be idempotent (safe if finally also
  runs). Do not leave raw mode/alternate screen/cursor hidden on signal.
- Ensure regular byte Ctrl-C (`0x03`), normal quit, exceptions and resize keep
  existing behavior. Tests with fake stream/signal emitter (or spawned PTY if
  already available) verify terminal restore output and listener cleanup on
  SIGTERM/SIGHUP/SIGINT; no real process kill in tests.

### 3. Input parser buffering (`src/config/tui/input.ts`, `runner.ts`)

- Remove dead `interruptSequence`.
- Add a stateful parser (e.g. `createInputParser()`/`InputParser` with
  `feed(chunk): Key[]` and `flush(): Key[]`) used by `runner.ts`, while keeping
  `parseInputChunk` behavior for complete chunks/tests.
  - Buffer incomplete CSI/SSO/OSC sequences and a trailing bare ESC across
    chunks: feeding `\x1b` then `[A` yields `UP` (not `ESCAPE`/chars); same
    for `O`/`B`, split CSI params, etc.
  - A lone ESC key must still emit `ESCAPE` after a short timeout (~25ms) in
    the runner; clear timers on subsequent data/exit. `flush()` emits pending
    ESC/remaining keys deterministically for tests.
  - Do not break `CTRL_C`, `ENTER`, printable chars, existing parse tests.
- Tests for split escape sequences, lone ESC timeout/flush, cleanup, runner
  wiring (arrow split cancels nothing; app navigates correctly).

### 4. Navigation/screens/edits

- Track `validateReturnScreen` (normally `"home"`; if opened from `"error"`,
  return to `"error"` on ESC). Cancel/ESC clears validate result as before.
- Window Home body so the selected menu row remains visible within available
  body rows (e.g. selected row index = 3 + homeIndex among body lines). Window
  role-edit/model-edit/provider-edit bodies so the selected row remains visible
  when rows are small. Never render more lines than available; preserve
  selection styling; keep existing normal-size rendering.
- `compactionOptions()` always adds `"unprofiled"` first (or at least includes
  it) regardless of profiles.yaml/models/current; dedupe preserving order.
- Invalid tier handling: display/stage the raw tier without coercing; cycling
  only when user explicitly changes tier produces a valid tier. Editing
  `active`/model on a role with invalid tier must not emit `tier: lead`; the
  raw damaged tier remains in the file (candidate validation may surface an
  error instead of writing).
- Tests: Error→Validate→ESC returns Error; Home→Validate→ESC returns Home;
  small rows (e.g. 6/8) render Validate/Preview & apply selected rows visible
  and within <= rows/columns; compactionOptions missing profiles still returns
  `unprofiled`; invalid role tier toggle active does not rewrite tier to lead.

### 5. Renderer sanitization and cell width (`src/config/tui/renderer.ts`, optional helper)

- Sanitize control characters (C0 except handled newlines, ESC `\x1b`, DEL
  `\x7f`; safe handling of C1 is fine) in all rendered header/body/status/
  footer text before styling, so YAML values containing terminal escapes
  cannot inject ANSI/control sequences. Renderer's own styling escapes remain.
- Measure cell width for wrapping/truncation accounting for wide CJK/emoji
  chars (width 2) and zero-width combining marks (width 0), keeping every
  rendered line within `columns` cells; do not split surrogate pairs; preserve
  existing ASCII behavior. Export/use a width helper for tests.
- Tests: control/ESC in text is stripped/replaced (no raw injected ESC);
  wide/combining strings wrap/truncate within columns; existing TUI render
  tests keep passing (adjust only if they assert old behavior).

## Scope (allowed paths)

- `src/config/management.ts` (only `expectedBeforeSha256` support)
- `src/config/tui/app.ts`
- `src/config/tui/input.ts`
- `src/config/tui/renderer.ts`
- `src/config/tui/runner.ts`
- `src/config/tui/index.ts` (only if new exports needed)
- `tests/config-tui.test.ts`
- optional new focused test file(s) under `tests/` (e.g.
  `tests/tui-robustness.test.ts`)

Do NOT edit `src/config/validation.ts`, `src/config/opencode-install.ts`,
`src/config/backups.ts`, `src/gate/**`, `src/landing/**`, `src/ledger/**`,
`src/cli/**`, `core/**`, `docs/**`, `benchmark/**`, package files, or
out-of-scope tests. No new dependencies. Do not implement CLI argparse fixes,
evaluator fixes, or docs here.

## Constraints

- Work ONLY in `/tmp/opencode/alh-audit-fixes`; never touch the main worktree or
  its dirty config.
- Test-first: observe and record actual RED failures before implementing.
- No new dependencies, no network, no local model calls, no secrets printed,
  no commit/stage/push. English artifacts.
- Commands with `export PATH="$HOME/.bun/bin:$PATH"`.

## Acceptance

- A1 Preview apply CAS rejects stale files without write/backup; matching hash
  works.
- A2 TUI restores terminal on signals and cleans listeners/timers.
- A3 Split escape sequences parse correctly; lone ESC times out; dead helper
  removed.
- A4 Error→Validate→ESC returns Error; tiny terminals keep selected Home/Edit
  rows visible; compactionOptions always includes `unprofiled`; invalid tier is
  not silently rewritten.
- A5 Rendered text sanitizes control/ESC sequences and handles wide/combining
  cell widths within columns.
- A6 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass;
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
