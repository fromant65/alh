# Task 0053 — Docs for TUI selector controls (no free-text inputs)

## Goal

Update docs for dev-0052 (`ba93d2d` `feat(config): replace TUI model text
inputs with selectors`): the config TUI Models edit now uses selectable
controls only — Compaction single-choice picker and Fallbacks ordered
multi-select checklist — with no free-text input fields. Docs-only slice; do
not modify code/tests/core/package/configs.

## Scope (allowed paths)

- `README.md`
- `docs/NEXT-SESSION.md`
- `docs/tui-spec.md`
- `docs/OPEN-DECISIONS.md`

Nothing else. Preserve all TODO/ASSUMPTION IDs and existing decisions/history;
no new product decisions; no invented facts.

## Verified current facts

- HEAD before docs: `ba93d2d`; git clean; **229 tests pass** (`bun test`, 11
  files, 3186 expect calls), `bun run typecheck` clean, `python3
  core/schemas/validate.py` passes (builtin-subset fallback; jsonschema module
  unavailable). Gate dev-0052 tree
  `ccd2e9ab58237f11d7177d1127c4191908ba310a`, `alh gate verify` valid true,
  ledger dev-0052 finished `done`; commit `ba93d2d`.
- TUI selector behavior shipped (`src/config/tui/app.ts`,
  `tests/config-tui.test.ts`):
  - **No free-text editor anywhere** in config TUI (`TextEditorState` removed;
    no `Type text`/`BACKSPACE` typing flow). Role Model picker, Tier cycle
    (lead/review/exec), Active toggle, Provider Enabled toggle remain.
  - **Compaction** row opens a single-choice picker screen (`alh config >
    Models > Edit <model-id> > Compaction`). Options derived from config data:
    if `<coreDir>/policies/profiles.yaml` exists/parses, `unprofiled` first,
    then selectable profile keys in file order (entries that are objects, not
    `kind: external_manual`, not `selectable: false`; current repo yields
    `unprofiled`, `1m`, `p4-256k`, excludes `seq-256k`); also merges distinct
    non-empty `compaction` values from loaded models and current staged value
    if absent; deduplicated order; current value marked `(current)`. Keys:
    UP/DOWN or j/k move, Enter selects into staged value, Esc cancels without
    changing, q quits, Ctrl-C quits; no typing. If policies/profiles.yaml is
    missing, falls back to model compaction values + `unprofiled`
    (`unprofiled`, `1m`, `p4-256k` from current core).
  - **Fallbacks** row opens ordered multi-select checklist (`alh config >
    Models > Edit <model-id> > Fallbacks`): all models in configured order
    except the current model itself; markers `[ ] <id>` unselected and
    `[<n>] <id>` selected with 1-based position in staged order; initial
    checked list is current staged fallbacks order. Keys: UP/DOWN or j/k move,
    Space (`char: ` / `SPACE`) toggles (remove when selected and renumber
    preserving order; append to end when unselected), Enter accepts staged
    list, Esc discards checklist toggles and returns unchanged, q/Ctrl-C quit.
    Empty selection can be accepted in staged state but Preview & apply then
    surfaces existing `setModel` validation error (`--fallbacks requires at
    least one model id`) on edit with no write/backup. Self never appears.
  - Model edit footer `UP/DOWN move  ENTER choose/apply  ESC cancel  q quit
    Ctrl-C exit`; model row values: `Compaction: <value>`, `Fallbacks:
    <joined or (none)>`, `Preview & apply`. Staged edits still require explicit
    Preview + `y`; n/Esc cancels; apply uses same management layer with
    surgical YAML preservation/diff/backup/atomic write/reload.
  - Manual PTY smoke after dev-0052: exit 0, alternate screen enter/leave,
    Compaction picker showed `unprofiled (current)`, `1m`, `p4-256k` and not
    `seq-256k`; Fallbacks checklist showed `[1]`/`[2]` order markers, all
    non-self models including `llama/muse-glimmer-1.5`, self absent from list;
    Home showed Roles (10), Models (6), Providers (4), Validation ok.
  - Still open/unchanged: doctor, models.lock/override provenance, catalog
    refresh, credentials, multi-file locks/CAS, active-session coordination,
    profile/compaction policy editing, charters/skills/permissions boundaries,
    separate `alh-tui` app, CLI config commands unchanged.
- Existing docs from dev-0047/0049/0050/0051 (config CLI, TUI, Muse) are
  otherwise accurate.

## Required edits

- `README.md`: update TUI Models edit description from inline text editors to
  Compaction single-choice picker (options derived from profiles.yaml/models/
  current, e.g. unprofiled/1m/p4-256k; seq-256k excluded) and Fallbacks ordered
  checklist ([n]/[ ] markers, Space toggle, Enter accept, Esc cancel, self
  excluded, empty rejected at preview), mention no free-text inputs; update
  test count to 229/11 files if mentioned.
- `docs/NEXT-SESSION.md`: update TUI section/screen summary and risks; add
  dev-0052 (`ba93d2d`) to completed status with 229 tests, gate tree
  `ccd2e9ab58237f11d7177d1127c4191908ba310a` verified, PTY smoke facts; update
  files/tests count; keep pending list accurate (selector controls shipped;
  rest open).
- `docs/tui-spec.md`: header/shipped subset/§2.1/§3.4/§5.2/§6.2 current TUI
  behavior: replace "inline editors" with Compaction picker + ordered
  Fallbacks checklist/no free-text editors; describe options source/markers/
  keys/empty-preview error/self exclusion; preserve all TODO/ASSUMPTION IDs
  and open TODOs; note dev-0052 `ba93d2d` in shipped status.
- `docs/OPEN-DECISIONS.md`: append concise update to D-32 implementation status
  recording dev-0052 (`ba93d2d`): selector controls replace free-text editors,
  behavior summary, 229 tests, PTY smoke, no decision reopened. Do not rewrite
  prior history.

## Constraints

- Docs-only; no code/tests/core/package/config changes; no secrets; no local
  models. Preserve languages/styles and TODO/ASSUMPTION IDs.
- Commands with `export PATH="$HOME/.bun/bin:$PATH"`.

## Acceptance

- A1 Docs state no free-text inputs in TUI, accurate picker/checklist behavior/
  limits, and dev-0052 status/229 tests.
- A2 Only allowed docs changed; TODO/ASSUMPTION registries intact.
- A3 `python3 core/schemas/validate.py`, `bun test` (229), `bun run typecheck`
  pass.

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
  - docs-only: not applicable
validation:
  - bun test: <result>
  - bun run typecheck: <result>
  - python3 core/schemas/validate.py: <result>
risks:
  - <remaining risk or none>
```
