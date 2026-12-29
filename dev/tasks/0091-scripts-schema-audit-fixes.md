# 0091 — Scripts and schema audit fixes

## Goal

Fix audit findings M-7, m-13, and n-9 (charters and validator parts).

- **M-7**: write `core/catalog/go.catalog.json` atomically in
  `scripts/refresh-catalog.py` via a UTF-8 temporary file in the target
  directory, flush + `os.fsync`, close, and `os.replace`, cleaning up the
  temporary file on failure and best-effort fsyncing the parent directory.
  Preserve the existing JSON formatting (`indent=1`, `ensure_ascii=False`, and
  trailing newline). Use explicit UTF-8 encoding for reads and writes. In
  `--check`, reject unreadable, corrupt, or non-object snapshots with a concise
  stderr error and exit code 1 instead of a traceback; a missing target still
  reports changed, and normal unchanged/changed output and exit codes remain.
- **m-13**: in the `core/schemas/validate.py` fallback validator, translate
  unescaped `$` anchors outside character classes to `\Z` so patterns match
  ECMA-262 end-of-string semantics and reject trailing newlines, while
  preserving escaped dollars, character classes, and escaped backslashes.
- **n-9 (validator)**: parse all `*.json` schema files in the schema directory
  (including `decisions.v1.json`) before running examples in both validator
  paths, failing clearly with exit code 1 (or a structured `--json` error
  report) if any schema is malformed, without changing the normal example
  counts or summary.
- **n-9 (charters)**: remove copy-pasted editing bullets from the read-only
  `verifier.md` and `researcher.md` turn-economy sections and replace the
  re-read bullet with read-only-appropriate follow-up guidance. Keep the
  builder charter unchanged.

## Scope (allowed paths)

- `scripts/refresh-catalog.py`
- `core/schemas/validate.py`
- `core/charters/verifier.md`
- `core/charters/researcher.md`
- `dev/tasks/0091-scripts-schema-audit-fixes.md`

## Verification

- `bun test`
- `bun run typecheck`
- `python3 core/schemas/validate.py`
- Ad hoc no-network Python checks importing `refresh-catalog.py` and
  `validate.py` with monkeypatched fetch/target paths and temporary schema
  directories: atomic write leaves no temp file and preserves UTF-8, corrupt or
  non-dict `--check` returns 1 without traceback, missing/changed/unchanged
  behavior, trailing-newline pattern rejection, and malformed schema detection
  (including `decisions.v1.json`).

No real network calls, provider/model probes, ledger, or gate commands are
used.
