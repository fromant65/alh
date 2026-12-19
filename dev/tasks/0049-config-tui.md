# Task 0049 — Interactive config TUI (`alh config tui`) on the existing config layer

## Goal

Add an interactive terminal UI for the external configuration/management
branch, alongside the existing CLI (`TUI + CLI` product decision): `alh config
tui [--core <dir>]` lets the user inspect roles/models/providers, edit the same
declared fields the CLI can edit (`set-role`, `set-model`,
`set-provider-enabled`), validate, preview the unified diff, and explicitly
confirm apply with the existing backup/atomic behavior. No new dependencies, no
local models, no network/session/run-state access, no product TODO resolution.

The TUI reuses `src/config/management.ts`, `validation.ts`, and `diff.ts` rather
than duplicating mutation/validation logic. Keep all existing `alh config`
CLI commands unchanged (`install-open-code`, `roles`, `models`, `providers`,
`validate`, `set-role`, `set-model`, `set-provider-enabled`).

## Scope (allowed paths)

- new modules under `src/config/tui/**` (state/app, renderer, input parser,
  terminal runner; split sensibly)
- `src/cli/config.ts` (dispatch `config tui`; keep existing behavior identical)
- `src/cli/usage.ts` (add `config tui [--core <dir>]`)
- new `tests/config-tui.test.ts`

Do NOT edit `src/config/management.ts`, `validation.ts`, `diff.ts`, `args.ts`,
`opencode-install.ts` unless an exported helper is strictly needed (prefer
not); do not touch `core/*.yaml`, docs, package files, existing tests, or the
real `~/.config/opencode/opencode.json`. No dependencies; Bun + `node:`
builtins only.

## CLI contract

- `alh config tui [--core <dir>] [--core=<dir>]`
  - default core dir = repo `core` (same resolution as other config commands);
    expand leading `~`/`~/`; reject positional args/unknown options via
    existing `src/config/args.ts`.
  - requires an interactive terminal (`stdin.isTTY && stdout.isTTY`); if not
    TTY, throw a clear error (`config tui requires an interactive terminal
    (TTY)`) → stderr `error: ...`, exit 1, no terminal escape output.
  - usage text lists the command.
- Entry point module also exports a testable async runner with injectable
  streams, e.g. `runConfigTui({ coreDir, input, output })`, where production
  defaults to `process.stdin`/`process.stdout`. Tests can pass fake TTY-like
  streams (PassThrough/EventEmitter with `isTTY`, `columns`, `rows`, optional
  `setRawMode`) to drive key chunks and await exit. In production: enable raw
  mode, enter alternate screen + hide cursor, render on start/resize/key, and
  ALWAYS restore cursor, leave alternate screen, disable raw mode, detach
  listeners in `finally` (including errors and Ctrl-C byte). Never leave the
  terminal broken.

## Input parser

Parse raw stdin chunks (strings/Buffers) into ordered logical keys, handling
multiple keys in one chunk:
- `\x1b[A` → `UP`, `\x1b[B` → `DOWN`; ignore/handle other CSI sequences
  gracefully (no crash, no leaking escape bytes as text); standalone `\x1b`
  (not start of arrow sequence) → `ESCAPE`.
- `\r` and `\n` → `ENTER`; `\x7f` and `\b` → `BACKSPACE`; `\x03` → `CTRL_C`;
  printable ASCII/UTF-8 characters → `char:<char>` (or equivalent single-char
  token). `j`/`k` act as DOWN/UP navigation only outside text-input mode (or
  add them as aliases in navigation contexts as convenient); do not intercept
  typing in text inputs.
- Export the parser for unit tests (arrow keys, enter, backspace, escape,
  Ctrl-C, chunks with several keys, printable text).

## App state / behaviors (testable without real TTY)

Export a factory like `createConfigTui({ coreDir })` exposing
`handleKey(key)` and `render({ columns, rows })` (plus `shouldExit()` or
returned boolean). Logic must be synchronous and testable with temp `--core`
copies; catch errors from loading/preview/apply and display them in the status
line without crashing.

### Load / reload

- Load current documents from `<core>/roles.yaml`, `models.yaml`,
  `providers.yaml` (use existing read/validation helpers) and compute
  `validateCoreDir(coreDir)` summary for home.
- If files cannot be loaded initially, show an error screen/status (do not
  write anything).
- Reload documents after a confirmed apply (and recompute validation summary).

### Screens and navigation

Use a small, clear set of screens with keyboard navigation:
1. **Home** — title identifies `alh config` and shows core dir; validation
   summary (`ok`, findings count; if errors show count); menu items:
   Roles (count), Models (count), Providers (count), Validate. `UP`/`DOWN`
   (also `j`/`k`) move; `ENTER` opens; `q` or `CTRL_C` quits. Selection
   highlighted with ANSI reverse/bold.
2. **Roles list** — all roles with id, tier, active (true/false), model_ref;
   selection marker; `ENTER` opens role edit; `ESCAPE` back to Home; `q`
   quits; `CTRL_C` quits.
3. **Role edit** — edit the selected role with staged changes (not written
   until confirmed):
   - `Model` row: `ENTER` opens a model picker listing all model ids from
     `models.yaml` (current marked; arrow navigation; `ENTER` selects into
     staged changes; `ESCAPE` returns to edit without change).
   - `Tier` row: `ENTER` cycles `lead → review → exec → lead` (existing
     allowed tiers).
   - `Active` row: `ENTER` toggles boolean.
   - `Preview & apply` row: if no staged changes show status `No changes`;
     otherwise call the existing `setRole` with `dryRun: true` (same full
     input candidate incl. unchanged values/only changed fields) to validate
     and obtain diff. On success open **Preview** screen; on error (e.g.
     active-count violation) stay on edit and show error message in status;
     never write.
   - `ESCAPE`/back cancels staged changes and returns to Roles list.
4. **Models list** — all models with id, provider, locality, compaction,
   fallback count/ids; `ENTER` opens model edit; `ESCAPE` back Home; exit keys.
5. **Model edit** — edit selected model with staged changes:
   - `Compaction` row: `ENTER` opens an inline single-line text editor
     initialized with the current value; printable chars append, `BACKSPACE`
     deletes, `ENTER` accepts staged value, `ESCAPE` cancels.
   - `Fallbacks` row: `ENTER` opens a single-line text editor initialized
     with current fallbacks joined by `,` (e.g. `a,b`); on accept parse by
     comma + trim into array; `ENTER` accepts; `ESCAPE` cancels; empty input
     may remain staged and will fail candidate validation at preview.
   - `Preview & apply` row: calls existing `setModel` with `dryRun: true` on
     staged values; errors stay on edit with status; success opens Preview.
   - `ESCAPE`/back cancels staged edits and returns Models list.
6. **Providers list** — all providers with id, enabled (true/false), locality,
   data_class, optional status; `ENTER` opens provider edit; back/exit keys.
7. **Provider edit** — `Enabled` row toggles boolean on `ENTER`;
   `Preview & apply` row (when value changed from current; otherwise
   `No changes`) calls existing `setProviderEnabled` with `dryRun: true`.
   Cloud-provider enable preview/result must surface the warning from the
   management result (e.g. cloud egress warning) visibly on Preview/after
   apply. `ESCAPE`/back cancels, returns Providers list.
8. **Preview screen** (shared) — shows target file name, unified diff text
   (scrolling with `UP`/`DOWN` if it exceeds available rows, visible line
   window; show warnings if any); footer: apply confirm key `y` and cancel
   `n`/`ESCAPE`. `y` calls the same management function with
   `dryRun: false` (default backup enabled) using the previewed inputs; on
   success: reload data and return to the originating list/edit with status
   showing applied result (`Applied <file>` + backup path when created); on
   error stay/show error without crash. `n`/`ESCAPE` returns to edit without
   writing. Do not apply twice on repeated keys after success.
9. **Validate screen** — runs/displays `validateCoreDir` result: `ok`, list
   findings with severity/code/file/message/path; empty state `No findings`;
   `ESCAPE` back Home; exit keys.
- Global keys: `CTRL_C` quits from any screen; `q` quits from Home/lists
  (not while editing text input where `q` is a character); `ESCAPE` goes back
  one level from edit/picker/preview/validate; `q` in edit/list can quit or be
  back—be consistent and document in footer hints. Terminal resize re-renders
  with new size (runner listens `resize` on output if available).
- Renderer: pure ANSI string with clear header/footer hints, selected row
  marked; fit/truncate lines to `columns` and keep within `rows` (no crash on
  small sizes like 40x12; footer/status always visible or clipped safely).
  Export renderer/strip helper if useful for tests. Do not print secrets or
  environment values; no shell-outs.

## Tests (test-first; record observed RED)

Create `tests/config-tui.test.ts`. Never mutate real `core/*.yaml`; copy repo
`core/*.yaml` into temp dirs passed as `coreDir` (and restore/recreate per
test). Use exported `createConfigTui`, input parser, and `runConfigTui`.

Cover:
- Input parser: all special keys, arrows, multiple keys in one chunk,
  printable/UTF-8 text, unknown escape sequences don't crash/leak.
- Home render: title/core dir, menu items/counts, validation ok summary;
  navigation with arrows + j/k changes selection; Enter opens screens; q and
  Ctrl-C request exit.
- Roles flow: select builder → Model picker shows all model ids → choose
  `opencode-go/hy4-flash` → Preview shows `--- a/roles.yaml`,
  `+++ b/roles.yaml`, removed old model_ref and added new; file unchanged and
  no backup before confirm; `y` applies → file updated, backup
  `.bak-pre-alh-<ts>` contains original bytes, other lines/comments
  byte-identical, status shows applied/backup, reloaded list reflects change;
  `n`/Esc cancels without changes.
- Tier cycle and active toggle staging; cancel with Esc discards staged
  changes.
- Invalid candidate handling: custom fixture where deactivating a role would
  violate active count (e.g. 3 active, active_min 3) → Preview stays on edit,
  shows error, no write/backup. Also empty/self fallback edit preview error.
- Models flow: edit compaction via text editor (printable/backspace/accept),
  edit fallbacks comma-separated, preview diff only target lines, apply writes
  and backups; text-editor Esc cancels; `q` is typed as text while editing.
- Providers flow: toggle `deepseek` Enabled false→true → preview diff + cloud
  warning visible; apply updates enabled, backup exists, warning/status shown;
  disable toggle works; cancel no write.
- Validate screen: real fixture ok=true + no findings; invalid temp fixture
  shows error finding lines; Esc returns Home.
- Interactive runner with fake TTY streams: start renders alternate-screen
  codes, raw mode enabled; send a key flow ending with `q` (or Ctrl-C) →
  promise resolves, output includes rendered screens and terminal restore
  codes, raw mode disabled, listeners cleaned; non-TTY CLI spawn
  (`bun src/cli.ts config tui --core tmp` with piped stdio) exits 1 with
  clear TTY error and no writes/escapes.
- Existing `tests/config-cli.test.ts` and all other tests stay green; help
  lists `config tui`.

## Constraints

- Test-first: add tests and capture observed RED before implementing; record
  RED/GREEN in handoff.
- No new dependencies, no local model calls, no real user config/core edits.
- Never commit, stage, push, or print secrets. English artifacts.
- Commands with `export PATH="$HOME/.bun/bin:$PATH"`.

## Acceptance

- A1 `alh config tui` interactive terminal app supports the screens/flows
  above over temp cores, applies via existing management functions with
  preview/confirm/backup/atomic behavior, and restores terminal state reliably.
- A2 Pure app/parser/renderer unit tests + fake-stream runner test + non-TTY
  CLI test cover behavior; existing 198 tests stay green.
- A3 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass;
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
  - RED: <observed failing test>
  - GREEN: <observed pass>
validation:
  - bun test: <result>
  - bun run typecheck: <result>
  - python3 core/schemas/validate.py: <result>
risks:
  - <remaining risk or none>
```
