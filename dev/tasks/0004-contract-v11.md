# Task 0004 — Contract v1.1: spec by reference, known failures, human decisions

## Goal

Close the contract gaps found by the harness-comparison report, without a version
bump (nothing consumes the schemas yet; this is still pre-release). Add:

- `spec_ref` and `known_base_failures` to the task brief, so the Builder works
  from the verbatim spec instead of a paraphrase.
- `review_focus`, `known_failures`, `interaction_required` and
  `blocked_reason=human_decision` to the handoff.
- Severity `critical` and explicit acceptance-status mapping.

## Context

- Report: `docs/research/harness-comparison.md` P-04, P-06, P-09 and the contract
  cleanups (P-11 section).
- Decisions: `docs/OPEN-DECISIONS.md` D-06 (brief fields), D-12 (orchestrator
  context), `core/README.md` (contract rules).
- Evidence for spec-by-reference: Gentle-Pi 4.8.0 README, vendor-run n=1. We
  adopt the mechanism, not the effect size.
- Existing schemas: `core/schemas/task-brief.v1.1.json`,
  `core/schemas/handoff.v1.1.json`, `core/schemas/common.v1.json`.
- `core/schemas/validate.py` has a fixed `EXAMPLES` list and a builtin subset
  validator that supports `if/then`, `required`, `pattern` and `enum`.

## Scope (allowed paths)

- `core/schemas/task-brief.v1.1.json`
- `core/schemas/handoff.v1.1.json`
- `core/schemas/common.v1.json`
- `core/schemas/validate.py`
- `core/examples/builder-brief.valid.json`
- `core/examples/verifier-brief.valid.json`
- `core/examples/builder-handoff.valid.json`
- `core/examples/invalid/human-decision-without-interaction.json` (new)
- `core/examples/README.md`
- `core/README.md`
- `docs/runtime-spec.md` (only the task-brief/handoff field list line)

Do not edit anything else. Do not rename the schema files or change
`brief_version` / `handoff_version`.

## Required changes

### Task brief

- Add `spec_ref`: string, artifact URI of the verbatim spec or request document.
  Required in the `builder` and `verifier` branches; optional elsewhere.
- Add `known_base_failures`: array of objects
  `{ command: string, note?: string }`, exact commands/tests already failing on
  the base commit. Required in the `builder` and `verifier` branches (empty
  array allowed).
- Add a `description` to `acceptance_criteria[].text` and `constraints[]`:
  verbatim from the spec/user request, never paraphrased.
- `context` stays a bounded summary; the full spec lives in `spec_ref`.

### Handoff

- `blocked_reason`: add `human_decision`.
- Add `review_focus`: array of strings (paths/behaviors the Verifier should
  scrutinize).
- Add `known_failures`: array of
  `{ command: string, reason: string, evidence_ref?: string }` for failures
  observed but not caused by the change.
- Add `interaction_required`:
  `{ question: string, options: [{ id: string, label: string }], recommended_id?: string }`
  with at least one option. Required when `blocked_reason=human_decision`;
  when present, `status` must be `blocked` and `blocked_reason` must be
  `human_decision`. Use `allOf/if/then`.

### Common

- `finding.severity`: add `critical` (enum `critical|blocker|major|minor|nit`)
  and document that `critical` and `blocker` block integration.
- Add descriptions mapping builder `acceptance.status` (`met`/`not_met`) to
  verifier `criteria.status` (`pass`/`fail`); do not change the enums.

### Examples and docs

- Add `spec_ref` and `known_base_failures: []` to the builder and verifier
  briefs.
- Add `review_focus` and `known_failures` to the builder handoff.
- Add `invalid/human-decision-without-interaction.json`: a blocked handoff with
  `blocked_reason=human_decision` and no `interaction_required`; it must fail
  with `interaction_required` in the message. Add it to `EXAMPLES`.
- Update `core/examples/README.md` (files table, counts, placeholders).
- Update `core/README.md`: the new fields, verbatim rule, blocked/ human-decision
  rule, severity rule, and the summary rule (**≤2000 characters**, replacing
  "200 words").
- Update the single field-list line in `docs/runtime-spec.md` that enumerates
  brief/handoff fields.

## Acceptance

- A1 A brief missing `spec_ref` or `known_base_failures` in the builder/verifier
  branches fails validation.
- A2 A handoff with `blocked_reason=human_decision` and no
  `interaction_required` fails with `interaction_required`.
- A3 A handoff with `interaction_required` but `status=done` fails.
- A4 `finding.severity=critical` validates.
- A5 `python3 core/schemas/validate.py` exits 0 with **7 valid, 5 invalid**.
- A6 `bun test` and `bun run typecheck` still pass.
- A7 No schema filename or version constant changed.

## Constraints

- Test-first: add the new invalid fixture + EXAMPLES entry first, run the
  validator, capture the RED, then change the schemas.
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
