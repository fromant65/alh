# Task 0052 — Replace TUI free-text model inputs with selectable choices

## Goal

User feedback: the config TUI is not useful if editable places require typing
free text instead of choosing options. Replace the `Models` edit free-text
editors (`Compaction` and `Fallbacks`) with selectable controls:

- `Compaction` → single-choice picker of available compaction values.
- `Fallbacks` → multi-select checklist of available models (excluding the
  model itself), preserving selection order; toggle with Space, accept with
  Enter, cancel with Esc.

Remove the free-text editor state entirely. Model edit must contain only
selectable/choice interactions (role model picker, tier cycle, active toggle,
model compaction picker, model fallbacks checklist, provider enabled toggle;
all changes still staged → Preview & apply → y confirm → backup/atomic).
Keep CLI config commands (`set-model` etc.) unchanged. No new dependencies, no
local models/network.

## Scope (allowed paths)

- `src/config/tui/**` (app/state/render/helpers; `input.ts`/`runner.ts` only if
  a small key alias/export is needed, preserve existing behavior)
- `tests/config-tui.test.ts`

Do NOT edit `src/config/management.ts`, `validation.ts`, `diff.ts`,
`src/cli/**`, `core/**`, docs, package files, or existing config-cli tests.
No new dependencies; Bun/`node:`/existing `yaml` only.

## Behavior contract

### Compaction picker (single choice)

- Model edit row `Compaction`: `ENTER` opens a picker screen (e.g. header
  `alh config > Models > Edit <model-id> > Compaction`) instead of a text
  field. No typing.
- Available options are derived from configuration data, not hardcoded user
  decisions:
  1. Always start with `unprofiled` if not already included? Preferred
     deterministic option order:
     - If `<coreDir>/policies/profiles.yaml` exists and parses to a mapping
       with a `profiles` mapping, include `"unprofiled"` first, then profile
       keys in file order for entries that are objects and are not
       `kind: external_manual` and not `selectable: false` (current repo
       profiles yield `1m`, `p4-256k`; excludes `seq-256k`).
     - Also include any distinct non-empty `compaction` string currently found
       across loaded models (in model order) and the model's current staged
       value if not yet present; without profiles file this still yields
       `unprofiled`, `1m`, `p4-256k` from current models. Deduplicate preserving
       first occurrence. Never invent profile names.
  2. The current staged value is marked `(current)` in the picker list (same
     pattern as role model picker).
- Keys: `UP`/`DOWN` and `j`/`k` move selection; `ENTER` sets
  `modelStaged.compaction` and returns to model edit; `ESCAPE` returns to model
  edit without changing staged value; `char:q` quits (consistent with other
  pickers); `CTRL_C` quits globally. Footer shows navigation/select/cancel
  hints. Picker windowed/scrolled for small terminals like existing lists.

### Fallbacks checklist (multi-select, ordered)

- Model edit row `Fallbacks` displays current staged list (`a,b` or
  `(none)` when empty). `ENTER` opens a checklist screen (e.g. header
  `alh config > Models > Edit <model-id> > Fallbacks`) instead of a text field.
- List entries: all loaded models in configured order EXCEPT the current model
  itself (self can never be selected). Each row shows checkbox/order marker:
  - unselected: `[ ] <model-id>`
  - selected: `[<n>] <model-id>` where `n` is 1-based position in the current
    staged fallback order.
  Initial checked selection = current `modelStaged.fallbacks` order (filtered
  to known non-self models; preserve existing order).
- Keys: `UP`/`DOWN` and `j`/`k` move; Space (`char: `, also accept `"SPACE"` if
  easy) toggles current model: if selected remove it (renumber remaining,
  preserve order); if unselected append to end. `ENTER` accepts:
  `modelStaged.fallbacks = [...selected]`, returns to model edit. `ESCAPE`
  cancels and discards checklist toggles, returning to model edit unchanged.
  `char:q` quits; `CTRL_C` quits globally. Empty selection is allowed to be
  staged/accepted, but Preview & apply then uses existing `setModel` validation
  (which rejects empty fallbacks) and shows the error on edit without writing/
  backup. Footer/hint includes `SPACE toggle`, `ENTER accept`, `ESC cancel`,
  `q quit`.
- For small terminals use existing `visibleListLines`/scroll helpers; show all
  models when space allows (current fixture 5 non-self entries for a model).

### Model edit and state cleanup

- Remove `TextEditorState`/`textEditor` free-text input code and `BACKSPACE`/
  char-append handling. `renderModelEdit` shows:
  - `Compaction: <value>` (Enter opens picker)
  - `Fallbacks: <joined>` (empty shown as `(none)`) (Enter opens checklist)
  - `Preview & apply`
  Footer: `UP/DOWN move  ENTER choose/apply  ESC cancel  q quit  Ctrl-C exit`
  (no “Type text” hints).
- On opening model edit reset picker state; staged changes still only written
  via Preview + `y` confirmation using existing `setModel` with
  `compaction`/`fallbacks` staged values; `n`/Esc cancel preview; reload after
  apply. All existing roles/providers/validate flows remain unchanged.
- Keep `q` on pickers/checklists as quit (not text); `j`/`k` nav aliases in
  pickers/checklists.
- Optionally add a `compactionOptions` helper exported/testable if helpful.

## Tests (test-first; record observed RED)

Update `tests/config-tui.test.ts` (do not weaken coverage; replace text-editor
tests with choice-selector coverage):

- Update fixture helper to also copy `core/policies/profiles.yaml` into
  `<tempCore>/policies/profiles.yaml` if useful to exercise profile-derived
  options (or add a dedicated test fixture).
- Compaction picker:
  - opening `Compaction` row shows picker options `unprofiled (current)`, `1m`,
    `p4-256k`; excludes `seq-256k`; no free-text typing screen;
  - selecting `p4-256k` with arrows/j/k + Enter updates staged value on edit
    (`Compaction: p4-256k`); Esc cancels without changing staged;
  - a current value not present in profiles/model defaults is still included
    as an option (mark current);
  - `char:q` in picker quits.
- Fallbacks checklist:
  - opening `Fallbacks` row lists all models except the current model (self
    absent, `llama/muse-glimmer-1.5` present); currently selected fallbacks
    show `[1]`/`[2]` markers in order and others `[ ]`;
  - Space toggles: deselect removes/renumbers; select appends to end; Esc
    discards toggles and returns to edit unchanged; Enter accepts staged list
    shown on edit (`Fallbacks: ...`);
  - selecting `llama/muse-glimmer-1.5` (and reordering by toggling) updates
    staged list; Preview & apply shows diff, `y` writes with backup and reload;
    unchanged/no-change still reports `No changes`;
  - deselecting all and accepting then Preview & apply shows the management
    validation error (`fallback`/`empty`) and writes nothing/no backup; self
    cannot be selected because absent from checklist;
  - `char:q`/`CTRL_C` in checklist quits; small terminal rendering safe.
- Ensure tests assert the old free-text flow/tests are removed/replaced (no
  `Type text`, no BACKSPACE text editing tests) and all previous role/provider/
  validate/navigation/runner/non-TTY/help tests stay green.
- Existing `tests/config-cli.test.ts` and all other tests unchanged/green.

## Constraints

- Test-first: update tests and capture observed RED before implementing;
  record RED/GREEN in handoff.
- No real `core/*.yaml` edits in tests; temp core dirs only. No secrets, no
  local model calls/network, no commits/stage/push, no dependencies.
- English artifacts; commands with `export PATH="$HOME/.bun/bin:$PATH"`.

## Acceptance

- A1 TUI Models edit has no free-text inputs: Compaction uses single-choice
  picker derived from config/profile options; Fallbacks uses ordered
  multi-select checklist excluding self; all flows preview/validate/confirm/
  backup/reload as before.
- A2 Updated TUI tests cover selectors/cancel/order/empty/error/quit and all
  existing tests pass.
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
