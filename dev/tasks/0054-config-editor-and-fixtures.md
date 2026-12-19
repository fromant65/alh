# Task 0054 — Fix YAML surgical editor edge cases and decouple config tests from live core

## Goal

Fix the surgical YAML editor bugs in `src/config/management.ts` found by the
audit (finding C-03), and stop config CLI/TUI tests from depending on the
mutable `core/*.yaml` files (finding A-02). Behavior tests must use
self-contained fixtures; only structural/parse checks may touch the real
`core/`.

Work ONLY in the linked worktree `/tmp/opencode/alh-audit-fixes`
(branch `fix/audit-20261219`). The main worktree has user-owned uncommitted
`core/models.yaml` changes and a backup; never touch them.

## Verified current bugs (audit C-03)

In `src/config/management.ts`:

1. `mappingIndent()` derives indentation from the bytes before the mapping
   node's start. For a mapping that is an item of a block sequence
   (`  - id: m1\n    provider: p1`), `range[0]` starts at `id` and the prefix
   is `"  - "`. Inserting a missing field via `fieldInsertionEdit()` or
   `sequenceInsertionEdit()` emits `  - compaction: ...` or `  - fallbacks:`,
   which creates a new sequence element instead of a sibling key in the same
   mapping. The new key must be indented at the mapping's key column
   (`"    "` in that example), keeping the mapping structure valid.
2. `sequenceReplacementEdit()` uses the node's full end (`range[2]`). With a
   block sequence followed by comments and another key, e.g.:

   ```yaml
     - id: m2
       fallbacks:
         - a # keep
         # another
       status: available
   ```

   the YAML library range includes `      # another\n    ` (comments and the
   next key's leading indent). Replacing `[range[0], range[2]]` deletes those
   comments and leaves `status: available` at column 0, corrupting the YAML
   structure. The edit must replace only the sequence's own value range and
   leave the comment lines and following key indentation intact. (The comment
   attached to a replaced item may go away with that item; comments outside
   the replaced sequence values must survive.)
3. `scalarReplacementEdit()` on a null/empty scalar (`compaction:` with no
   value) produces `compaction:1m` because the node range is zero-length
   directly after `:`; the replacement must include a separating space when
   needed (`compaction: 1m`) so the candidate parses as valid YAML.
4. CRLF line endings: the insertion/replacement helpers,
   `ensureSingleTrailingNewline()`, and `src/config/diff.ts` assume `\n`.
   On a CRLF file, edits inject lone LF lines and the diff prints raw `\r`.
   Detect the original file's newline style (CRLF when present) and use it for
   inserted/replaced lines and the trailing newline; the resulting file must
   preserve CRLF with no mixed lone `\n`. `unifiedDiff()` must not emit raw
   `\r` in the rendered diff (normalize lines for display with `\n`).

`finishMutation()` re-parses and validates candidates, so invalid output is
caught before writing, but valid documents with missing optional fields,
block-list comments, null scalars, or CRLF currently fail to edit or lose
structure/comments.

## Verified test coupling (audit A-02)

Current `bun test` fails in the main worktree (227 pass / 2 fail):
`tests/config-cli.test.ts:135` and `tests/config-tui.test.ts:243` assert exact
values from the live `core/models.yaml` (which the user edited via the TUI:
Muse Glimmer has `compaction: p4-256k`, 2 cloud fallbacks). Tests copy the
live `core/*.yaml` via helpers such as `makeCoreFixture()` and assert fixed
values/counts.

Required fix:
- Add a self-contained fixture snapshot under `tests/fixtures/core/` copied
  from the committed HEAD versions of `core/roles.yaml`, `core/models.yaml`,
  `core/providers.yaml`, and `core/policies/profiles.yaml` (the clean worktree
  versions; not the user's dirty main-tree models file). Copy it to temp
  directories in tests instead of reading the live `core/` files.
- Behavior/value assertions (model counts, compaction values, fallback lists,
  Home counts, TUI picker options, etc.) must use the fixture, never live
  `core/`.
- Any test that still references the real `core/` may only check structural
  facts such as parseability/`validateCoreDir(realCore).ok === true` and must
  not assert exact model/role values or counts.
- Keep all existing behavior coverage; do not weaken tests.

## Scope (allowed paths)

- `src/config/management.ts`
- `src/config/diff.ts`
- `tests/config-cli.test.ts`
- `tests/config-tui.test.ts`
- `tests/fixtures/**` (new fixture files)
- optional new `tests/config-yaml-edge.test.ts` for regression tests

Do NOT edit `core/**`, `docs/**`, `package.json`, `src/config/validation.ts`,
`src/config/tui/**`, other `src/**`, or existing tests outside the allowed
paths.

## Required tests (test-first; record observed RED)

Add regression coverage (in the allowed test files) for:
- Missing scalar field (`compaction`) and missing sequence field
  (`fallbacks`) inserted into a mapping inside a block sequence: result parses,
  new fields are sibling keys in the same mapping (no new list element), and
  unrelated fields/comments stay intact.
- Replacing a block `fallbacks` sequence followed by a comment and a following
  key (`status: available`) preserves the comment line and the following
  key's indentation, parses successfully, and updates only the fallbacks.
- Replacing a null scalar (`compaction:` with no value) yields valid YAML
  (`compaction: 1m` or quoted equivalent) and parses.
- CRLF temp core files: `setModel` / surgical edits preserve CRLF throughout
  the written bytes (no lone `\n`), parse correctly, and `unifiedDiff` output
  contains no `\r`; pure LF files keep LF.
- TUI/CLI tests use `tests/fixtures/core/` temp copies, no live `core/`
  values; changing the fixture is the only way test expectations change.

Observe and record the actual RED failures against the unmodified code before
implementing.

## Constraints

- Work only in `/tmp/opencode/alh-audit-fixes`; never modify or clean the main
  worktree or its dirty `core/models.yaml` / backup.
- No new dependencies, no network, no local model calls, no secrets, no
  commit/stage/push.
- English artifacts; commands with `export PATH="$HOME/.bun/bin:$PATH"`.

## Acceptance

- A1 Missing-field insertion inside sequence mappings produces valid sibling
  keys; null scalar spacing fixed; block sequence replacement preserves
  comments and following-key indentation; CRLF files stay CRLF and diffs are
  clean.
- A2 Config CLI/TUI tests rely on committed fixtures and pass regardless of
  live `core/models.yaml` edits; structural real-core check remains only if
  value-agnostic.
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
  - RED: <observed failing tests/evidence before implementation>
  - GREEN: <observed passing tests/evidence>
validation:
  - bun test: <result>
  - bun run typecheck: <result>
  - python3 core/schemas/validate.py: <result>
risks:
  - <remaining risk or none>
```
