# Task 0039 — Direct repair loop (R1–R6) on gate failure

## Goal

Close the last implementation deviation in `runDirect`: when the gate fails,
Direct currently forces `counters.repair = 2` and escalates immediately. The
FSM already specifies `GATE + gate_fail -> REPAIR` (G-02, guard
`gate_repair_ok`: repair counter < 2), `REPAIR + repair_ready -> BUILD`
(G-11, `repair_counter_lt_2`), and exhaustion `GATE + gate_fail -> ESCALATE`
(G-03, `gate_repair_exhausted`: counter >= 2). Implement the same repair
protocol used by Feature/Bugfix:

- Synthetic blocker batch (D-22): **one** finding
  `{severity:"blocker", issue:"gate failed: " + gateCommand.join(" "),
  evidence_ref: <seal artifact ref>}`.
- Before entering REPAIR, call the Orchestrator with
  `input.decide({kind:"repair", event:{task_id, attempt: counters.repair+1,
  source:"gate", prior_findings: blockers, evidence_refs:[sealRef, logRef]},
  conversation, artifacts, runId})`, record the ledger `decision` event
  (`kind:"repair"`, `decision_ref`, `conversation_seq`), validate the
  decision semantically (`task_id === task.id`, non-empty string `strategy`),
  and use `strategy` in the repair brief context.
- Gate log and seal must be uploaded to the artifact store after every gate
  run (log `kind:"log"`/`text/plain`, seal `kind:"report"`/`application/json`,
  `producer:"gate"`, `run_id`, `task_id`) so the synthetic finding
  `evidence_ref` is a real `artifact://sha256/...` ref and the repair brief
  can include both entries (`artifactEntry` shape).
- Repair brief (validate with `renderBrief()`): builder role, same task id,
  `phase:"repair"`, `attempt: builderAttempt` (2 for first repair, 3 for
  second), same goal/acceptance/constraints/paths/worktree/base_commit,
  `prior_findings` = the blocker batch, `artifacts` = gate seal + gate log
  entries, `context` = repair attempt + source gate + "address only
  prior_findings and direct regressions; do not expand scope. Strategy:
  <strategy>" (slice to max context length 4000), `spec_ref`, `commands`,
  `requires`, `known_base_failures`, `risk`, `profile`, `constraint_epoch`
  (current value; 0 if no clarify answer), builder `model_resolution` and
  `permission_profile` (same fields as the initial Direct draft, with
  `external_dirs:[repairTempDir]`), `expected_output:"builder_handoff_v1.1"`.
- Repair temp dir: `<runDir>/tasks/<taskId>/repair-<n>/` (`n` = 1 then 2)
  with `brief.json` and `handoff.json`; initial Direct attempt keeps the
  existing `<runDir>/tasks/<taskId>/tmp/` path unchanged.
- Transitions/counters (mirror Feature):
  - On gate fail when `counters.repair >= 2`: transition `gate_fail` with
    `gate {result:"fail", test_integrity:true, tree_match:true,
    orchestrated:false}` -> ESCALATE (G-03); return the existing escalated
    result (`outcome:"escalated"`, `finalState:"ESCALATE"`, `gateTree`, no
    `run_finished`, no landing).
  - Else: enter repair via `gate_fail` with the same fail gate context
    (G-02), then `repair_ready` -> BUILD (G-11), increment
    `counters.repair += 1`, increment builder attempt, append
    `task_dispatched {task_id, role:"builder", attempt: builderAttempt}`,
    run the builder with the repair brief, validate handoff status done,
    `worker_handoff` -> GATE (D-09), run the gate again, loop.
  - Two repair builds max; the third gate failure escalates via G-03.
- Handoff handling stays consistent with existing `runDirect`: status must
  be a valid HandoffStatus and `"done"` (otherwise DriverError as today);
  existing fake handoffs include the brief's attempt/constraint_epoch.
- Keep `runDirect` behavior otherwise identical (Direct still has no
  Verifier, no REPRODUCE, clarify flow unchanged, initial dispatch path and
  brief/layout unchanged). Feature/Bugfix untouched.

## Context

- `src/driver/run.ts`: `runDirect` is linear: initial dispatch ->
  `worker_handoff` -> gate -> on fail `counters.repair = 2` +
  `gate_fail` -> ESCALATE (test A2 expects that old behavior; update it as
  superseded). It already has `transition`, `conversation`, `artifacts`,
  `log`, `task`, `build` inputs, and `DirectRunInput.decide` supports kind
  `"repair"` (`DecisionKind` includes repair); `builderBriefDraft` doesn't
  exist there — Direct builds a raw draft object (see current initial brief
  fields) validated with `renderBrief`. `Step`/loop refactor should reuse
  helper functions (e.g., duplicate small `validateRepairDecision` if
  importing from `feature.ts` would create a cycle; `feature.ts` imports
  from `run.ts`).
- `src/driver/feature.ts` has the Feature repair implementation (R1–R6,
  `prepareAndEnterRepair`/`continueRepairWithBuilder`) and artifact helpers
  for gate log/seal (`artifactEntry`). Use it as the reference, but do not
  import feature into run.ts (circular).
- `src/artifacts/store.ts`: `ArtifactStore.putFile`, `ArtifactStat.ref`,
  `sha256`, `kind`, etc. `task-brief.v1.1` `artifact_ref` entries are
  `{path: ref, sha256, kind, description}`; `prior_findings` items follow
  `common.v1.json#/$defs/finding` (`{severity, issue, evidence_ref?}`).
- Existing tests: `tests/driver-direct.test.ts`:
  - `fakeDecide` currently treats any non-triage kind as the plan; update it
    to return a valid `RepairDecision` (`{task_id: request.event.task_id,
    prior_findings: request.event.prior_findings, strategy:"targeted
    repair", attempt: request.event.attempt}`) for kind `"repair"`.
  - Test A2 ("gate failure escalates with evidence and does not land") is
    superseded: with repair implemented, an always-failing gate runs two
    repair builds and escalates on the third failure. Update it to assert
    the repair path/exhaustion (or keep a gate-fail escalation scenario) and
    preserve the evidence/no-landing/main-clean assertions.
  - The existing A1 happy path, task id mapping test, blocked handoff test,
    bad plan test must stay green (gate pass path unchanged; initial brief
    unchanged).
- `runClarifyFlow` tests in `tests/driver-clarify.test.ts` pass gate true;
  no changes expected there. If an out-of-scope test fails, report it instead
  of editing it.

## Scope (allowed paths)

- `src/driver/run.ts`
- `tests/driver-direct.test.ts`

Do not edit anything else (no feature.ts, ledger, docs, other tests). If an
out-of-scope test needs a change, report it instead.

## Tests (test-first; `tests/driver-direct.test.ts`)

Add failing tests first and record the observed RED:

1. Gate fail -> repair -> pass -> DONE (happy repair):
   - fake runRole first writes a file that fails the gate (or gate inspects a
     marker) and returns a valid builder handoff with `attempt: 1`; second
     call writes the fixed marker and returns handoff with `attempt: 2`.
   - Assert: `decide` called with kind `"repair"` and event
     `{task_id:"T-1", attempt:1, source:"gate",
     prior_findings:[{severity:"blocker", issue:"gate failed: sh -c ...",
     evidence_ref:<seal artifact ref>}], evidence_refs:[<sealRef>, <logRef>]}`;
     decision ledger event kind repair; transitions include
     `GATE -> REPAIR` (G-02, guard `gate_repair_ok`) and
     `REPAIR -> BUILD` (G-11, `repair_counter_lt_2`), then
     `BUILD -> GATE` -> `GATE -> INTEGRATE` (G-01b) -> `DONE` (I-01b);
     repair brief validates via the schema and has `phase:"repair"`,
     `attempt:2`, `prior_findings` = blocker batch, artifacts entries for
     the gate seal + log (`path` ref, matching `sha256`, kinds report/log),
     strategy in context, `constraint_epoch` current, repair temp dir path;
     `task_dispatched` attempts 1 and 2; gate artifacts from both gates are
     in the artifact store; landing happens on pass; main worktree untouched;
     `run_finished done`.
2. Direct repair exhaustion: gate always fails; a healthy builder runs
   initially + 2 repair builds (decide repair called twice); third gate fail
   transitions `GATE -> ESCALATE` (G-03, `gate_repair_exhausted`); outcome
   escalated, finalState ESCALATE, no landing, no `run_finished`, three
   `gate_sealed` fail events, repair counter reached 2 (observed via two
   repairs / the transition guard); synthetic blockers each batch; no
   duplicate/ambiguous cycles.
3. Repair decision validation: fake decide returns a repair decision with a
   wrong `task_id` or empty `strategy` -> `DriverError`, no second builder
   dispatch/landing, state remains REPAIR (or whatever state before semantic
   failure; assert no false success and clear error).
4. Existing Direct tests updated only where the old escalation shortcut was
   asserted; Feature/Bugfix/Direct clarify tests remain green.

## Acceptance

- A1 Direct gate fail builds one synthetic blocker batch (D-22), requests
  and validates a RepairDecision, enters REPAIR/BUILD with a schema-valid
  repair brief (prior_findings + gate artifacts), and passes after repair
  lands.
- A2 Repair is capped at 2 builds; third failure escalates via G-03 with no
  landing/run_finished; gate log/seal artifacts uploaded for every gate run.
- A3 Initial Direct behavior/brief/layout unchanged; Feature/Bugfix/Clarify
  untouched.
- A4 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass;
  no new dependencies; only the allowed files changed.

## Constraints

- Test-first: add failing tests first and record the observed RED.
- Never commit, stage, or push. Never edit outside Scope. Never print secrets.
- Keep `DriverError` wrapping and existing style; no new dependencies.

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
