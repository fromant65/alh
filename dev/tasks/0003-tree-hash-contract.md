# Task 0003 — Fix the tree_hash contract (40 or 64 hex)

## Goal

`tree_hash` is a git tree object id. In a SHA-1 repo `git write-tree` returns
40 hex; in a SHA-256 repo it returns 64 hex. The schemas currently require
exactly 64, so a handoff carrying the real gate seal fails validation.

Accept both lengths for every `tree_hash` field, exercise both, and prove a
malformed value still fails.

## Context

- Decision: `docs/OPEN-DECISIONS.md` D-04. D-04 says `tree_hash` is a git tree
  object, not a custom hash (the code in `src/gate/tree.ts` returns
  `git write-tree`).
- Affected schema fields (grep `tree_hash`):
  - `core/schemas/common.v1.json` -> `$defs.test_result.tree_hash`
  - `core/schemas/handoff.v1.1.json` -> `properties.changes.tree_hash` and
    `properties.gates.items.properties.tree_hash`
- `test_files_hash` and `log_sha256` stay 64 hex (we compute them with SHA-256).
- `core/schemas/validate.py` runs a fixed `EXAMPLES` list; add the new fixtures
  there.
- Existing examples are internally consistent (builder and verifier share the
  same tree hash). Do not edit them; add new files instead.

## Scope (allowed paths)

- `core/schemas/common.v1.json`
- `core/schemas/handoff.v1.1.json`
- `src/gate/tree.ts` (comment only; no behavior change)
- `core/examples/builder-handoff.sha1.valid.json` (new)
- `core/examples/invalid/bad-tree-hash.json` (new)
- `core/schemas/validate.py` (add the two fixtures to `EXAMPLES`)
- `core/examples/README.md`

Do not edit anything else. Do not touch the gate logic or tests.

## Required changes

- Every `tree_hash` pattern becomes `^(?:[a-f0-9]{40}|[a-f0-9]{64})$`.
- Add one valid handoff fixture shaped like `builder-handoff.valid.json` but
  with a consistent 40-hex tree hash everywhere it appears (changes and gates).
- Add one invalid handoff fixture (a copy of a valid handoff) whose tree_hash is
  malformed (for example 39 hex); it must fail on `tree_hash`.
- Update the header comment of `gitTreeHash` in `src/gate/tree.ts`: it returns
  the git tree object id (40 hex in SHA-1 repos, 64 in SHA-256 repos); it is
  not a SHA-256 digest of the tree.
- Update `core/examples/README.md` (files table, counts, note about placeholders).

## Acceptance

- A1 `common.v1.json` and both `handoff.v1.1.json` tree_hash fields accept 40
  and 64 lowercase hex and reject other lengths/non-hex.
- A2 The new 40-hex valid fixture passes; the existing 64-hex fixtures still
  pass.
- A3 The malformed fixture fails with `tree_hash` in the failure output.
- A4 `python3 core/schemas/validate.py` exits 0 with 7 valid and 4 invalid.
- A5 `gitTreeHash` still returns 40 hex in this repo and the existing gate and
  ledger tests still pass.
- A6 No other files changed.

## Constraints

- Test-first: add the fixtures and the EXAMPLES entries first, run the
  validator and capture the RED (the 40-hex fixture fails), then fix the
  schemas.
- Never commit, stage, or push. Never edit outside Scope.
- No new dependencies.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
python3 core/schemas/validate.py
bun test
bun run typecheck
```

## Handoff

Same format as task 0001.
