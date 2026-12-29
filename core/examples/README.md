# Contract examples

Illustrative task briefs and handoffs for the core contract schemas. The task,
paths, commits, artifact refs, and hashes are placeholders: `tree_hash` values
are 40- or 64-character lowercase hexadecimal strings shaped like git tree
object ids (SHA-1 and SHA-256 repositories), and the remaining hashes are
64-character hexadecimal strings shaped like SHA-256 values. They are not
digests of files in this repository. No secrets are included.

## Files

| Example | Schema | Expected |
| --- | --- | --- |
| `builder-brief.valid.json` | `task-brief.v1.1.json` | pass |
| `builder-handoff.valid.json` | `handoff.v1.1.json` | pass |
| `builder-handoff.sha1.valid.json` | `handoff.v1.1.json` | pass |
| `verifier-brief.valid.json` | `task-brief.v1.1.json` | pass |
| `verifier-handoff.valid.json` | `handoff.v1.1.json` | pass |
| `researcher-handoff.valid.json` | `handoff.v1.1.json` | pass |
| `architect-handoff.valid.json` | `handoff.v1.1.json` | pass |
| `invalid/missing-required.json` | `task-brief.v1.1.json` | fail: missing `worktree` |
| `invalid/blocked-without-reason.json` | `handoff.v1.1.json` | fail: blocked without `blocked_reason` |
| `invalid/human-decision-without-interaction.json` | `handoff.v1.1.json` | fail: `human_decision` without `interaction_required` |
| `invalid/stale-epoch.json` | `handoff.v1.1.json` | fail: negative `constraint_epoch` |
| `invalid/bad-tree-hash.json` | `handoff.v1.1.json` | fail: 39-hex `tree_hash` |

The builder brief/handoff and verifier brief/handoff describe the same task
(`T-001`, `run-2026-12-13-7f3a`, `constraint_epoch: 4`). The shared diff and
green-log hashes match across the two handoffs, and the verifier gate
provenance reuses the builder's tree and test-file hashes.
`builder-handoff.sha1.valid.json` mirrors the builder handoff with one
consistent 40-hex git tree id in `changes`, `tests`, and gate provenance, while
the other valid handoffs use 64-hex tree ids.

Both briefs carry a placeholder `spec_ref` for the same verbatim spec document.
Their `known_base_failures` arrays are empty because the base suite passes, and
the builder handoff's `known_failures` is empty for the same reason. The builder
handoff's `review_focus` lists the paths and behaviors the Verifier should
scrutinize.

`invalid/stale-epoch.json` uses `constraint_epoch: -1` as a clearly invalid
epoch. The schemas only constrain the epoch to an integer `>= 0`; a
semantically stale epoch (a handoff whose epoch is lower than the accepted
brief) is a cross-artifact driver check, not something JSON Schema can express.

## Validation

```sh
python3 core/schemas/validate.py
python3 core/schemas/validate.py --json
```

Both validator paths first parse every `*.json` schema file in the schema
directory (including `decisions.v1.json`) and fail clearly if any is malformed.
The validator then loads `task-brief.v1.1.json` and `handoff.v1.1.json`,
resolves relative `$ref` values against `core/schemas`, validates every
example, prints PASS/FAIL, and exits nonzero if an expected pass fails, an
expected failure passes, or a failure does not contain the intended reason.
`--json` emits the same results as a machine-readable object.

### Dependency status

`jsonschema` is not installed in the current environment (Python 3.14.10) and
was not installed for this work. The validator therefore uses its built-in
subset validator, covering the keywords present in these schemas (`type`,
`required`, `properties`, `additionalProperties`, `enum`, `const`, `pattern`,
lengths, `minimum`, `minItems`, `items`, `allOf`, `if`/`then`, and relative
`$ref`). The fallback translates unescaped `$` anchors outside character
classes to `\Z`, matching ECMA-262 end-of-string semantics (so a trailing
newline is rejected), while preserving escaped dollars and character classes.
It does not enforce `format` (matching `jsonschema`'s default annotation
behavior) and is not a general Draft 2020-12 implementation. Full schema
validation requires `jsonschema`; when it is importable, the validator uses it
and a local `referencing` registry instead of the fallback.

Current result (2026-12-29):

```text
Summary: 7 valid, 5 invalid, 0 unexpected, 12 total
```

The five invalid files fail for their intended reasons:

```text
invalid/missing-required.json: $: 'worktree' is a required property
invalid/blocked-without-reason.json: $: 'blocked_reason' is a required property
invalid/human-decision-without-interaction.json: $: 'interaction_required' is a required property
invalid/stale-epoch.json: $.constraint_epoch: -1 is less than the minimum of 0
invalid/bad-tree-hash.json: $.changes.tree_hash: '9c4d3a7e5b1f0c2d8e6a4b3f7c9d1e0a2b5c8d7' does not match '^(?:[a-f0-9]{40}|[a-f0-9]{64})$'
```

## Schema observations

These are observations only; no schema was modified.

- `constraint_epoch` cannot express staleness by itself. The driver must compare
  the handoff epoch with the accepted brief epoch.
- `task-brief.v1.1.json` repeats `goal`, `context`, `scope`, and `constraints`
  in the researcher/architect `then` branches even though the common `required`
  list already covers them. This is redundant, not invalid.
- `handoff.v1.1.json` does not restrict role-specific payloads to the matching
  role and does not require `status` and `verdict` to agree (for example,
  `status: done` with `verdict: blocked` validates). Those are semantic checks.
- `handoff.v1.1.json` conditionally requires `tdd.reason` when `tdd.status` is
  `skipped`, matching the Builder charter's requirement that an exception be
  documented and approved.
- `task-brief.v1.1.json` defines `gate_ref` and `gate_command_id` and requires
  them in the Verifier branch; `verifier-brief.valid.json` includes both.
- `decisions.v1.json` exposes only `$defs` and has no root schema. The validator
  does not exercise decision payloads; none were assigned.
