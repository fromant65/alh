# Task 0010 — FSM execution rows: dispatch, build, gate, verify, integrate, exceptions (0.4b2)

## Goal

Complete the Direct-path table: dispatch/build failures, gate/verify/repair,
landing conflicts, blocked routing, schema/infra, human decisions, pause and
global pause/override/transition-limit rows. This closes 0.4.

## Context

- Spec: `docs/fsm-spec.md` §3.4 (D rows), §3.5 (G rows), §3.6 (I/X rows),
  §3.7 (Z rows). Copy ids and rows from there.
- Current table has 40 rows; read `src/fsm/{types,guards,actions,table,step}.ts`
  and `tests/fsm.test.ts` before editing.
- Multi-target rows split into one target per row with a distinct guard and a
  suffixed id. One `to` per row. Guards must be mutually exclusive within the
  same `(from, event)`.
- Reproduce is Bugfix-only and stays out (0.4c): do not add D-02 or D-06..D-08.
- The Feature-only branch of I-01 (integrate -> DISPATCH when tasks remain) and
  D-03 -> DONE stay out; I-01 keeps its current Direct -> DONE row. Add a
  comment marking the deferred branch.

## Scope (allowed paths)

- `src/fsm/types.ts`
- `src/fsm/guards.ts`
- `src/fsm/actions.ts`
- `src/fsm/table.ts`
- `tests/fsm.test.ts`

Do not edit `src/fsm/step.ts` unless you find a bug; report it. Do not touch the
ledger, schemas, docs, or other modules.

## Rows to implement

### Dispatch / build

- D-04 DISPATCH + no_task_ready -> BLOCKED (plan.blocked)
- D-05 DISPATCH + brief_invalid -> SCHEMA_REPAIR (schema_repair_ok)
- D-10 BUILD + worker_handoff -> BLOCKED (handoff status=blocked)
- D-11 BUILD + worker_handoff -> REPAIR (status=failed && repair_ok)
- D-12 BUILD + worker_handoff -> ESCALATE (status=failed && !repair_ok)
- D-13 BUILD + handoff_invalid -> BUILD (handoff_invalid counter < 2)
- D-14 BUILD + handoff_invalid -> ESCALATE (counter >= 2)
- D-15 BUILD + worker_timeout | worker_lost -> INFRA_RETRY (infra.retry_ok)
- D-16 BUILD + user_abort -> ABORTED (specific; must beat Z-02)
- D-17 BUILD + safety_trip -> ABORTED_SAFETY (specific; must beat Z-01)

### Gate / verify / repair

- G-01a GATE + gate_pass -> VERIFY (`gate_pass_orchestrated`)
- G-01b keep the existing G-01 -> INTEGRATE (`gate_pass_direct`)
- G-02 GATE + gate_fail -> REPAIR (repair_ok)
- G-03 GATE + gate_fail -> ESCALATE (!repair_ok)
- G-04 GATE + gate_error -> INFRA_RETRY (infra.retry_ok)
- G-05 VERIFY + verify_pass -> INTEGRATE (no_blocking_findings && criteria_met)
- G-06 VERIFY + verify_fail -> REPAIR (repair_ok)
- G-07 VERIFY + verify_fail -> ESCALATE (!repair_ok)
- G-08 VERIFY + verify_blocked -> INFRA_RETRY (reason=environment)
- G-09 VERIFY + verify_blocked -> CLARIFY (reason=ambiguity)
- G-10 VERIFY + stale_work -> REPLAN (constraint epoch mismatch)
- G-11 REPAIR + repair_ready -> BUILD (repair counter < 2)
- G-12 REPAIR + repair_exhausted -> ESCALATE (repair counter >= 2)

### Integrate

- I-02 INTEGRATE + integrate_conflict -> REPAIR (repair_ok)
- I-03 INTEGRATE + integrate_conflict -> ESCALATE (!repair_ok)
- I-04 INTEGRATE + post_gate_fail -> REPAIR (repair_ok)
- I-05 INTEGRATE + post_gate_fail -> ESCALATE (!repair_ok)

### Blocked routes

- X-01 BLOCKED + blocked -> CLARIFY (reason=ambiguity)
- X-02a BLOCKED + blocked -> DISPATCH (reason=brief|artifact && repairable)
- X-02b BLOCKED + blocked -> REPLAN (reason=brief|artifact && !repairable)
- X-03 BLOCKED + blocked -> DESIGN (reason=architecture)
- X-04a BLOCKED + blocked -> INFRA_RETRY (reason=environment && infra.retry_ok)
- X-04b BLOCKED + blocked -> ESCALATE (reason=environment && !infra.retry_ok)
- X-04c BLOCKED + blocked -> ESCALATE (reason=permission)
- X-05 BLOCKED + blocked -> REPLAN (reason=dependency|scope)
- X-16 BLOCKED + blocked -> ESCALATE (reason=human_decision)

Leave `test_integrity` and `other` unrouted: they fail closed at `BLOCKED` and
are a driver escalation, not a table invention.

### Schema / infra / human / pause

- X-06 SCHEMA_REPAIR + schema_fixed -> origin (always)
- X-07 SCHEMA_REPAIR + schema_exhausted -> ESCALATE (always)
- X-08 INFRA_RETRY + infra_ready -> origin (always)
- X-09 INFRA_RETRY + infra_exhausted -> PAUSED (always; resumable is safer than
  FAILED for this slice; note the spec allows PAUSED/FAILED)
- X-10 ESCALATE|AWAIT_HUMAN + human_approved -> INTEGRATE (always; Direct
  approval re-validates and lands; the spec allows INTEGRATE/DONE/REPLAN)
- X-11 ESCALATE|AWAIT_HUMAN + human_rejected -> FAILED (always; spec allows
  REPLAN/FAILED/ABORTED)
- X-12 ESCALATE|AWAIT_HUMAN + human_timeout -> PAUSED (always)
- X-13 PAUSED + user_resume -> origin (always)
- X-14 PAUSED + user_abort -> ABORTED (always)
- X-15 keep the existing terminal + run_finished -> terminal row.

### Global

- Z-01/Z-02 keep the existing global rows.
- Z-03 global + user_pause -> PAUSED (guard: `no_critical_write`)
- Z-04a global + constraint_override -> CLARIFY (guard: `constraint_ambiguous`)
- Z-04b global + constraint_override -> REPLAN (guard: `constraint_not_ambiguous`)
- Z-05 global + transition_limit -> ABORTED_SAFETY (guard: transitions >= 40)

## Context additions

Extend `TransitionContext` keeping the current fields:

```ts
dispatch?: { blocked: boolean };
handoff?: { status; schema_valid: boolean; repair_ok: boolean };
infra?: { retry_ok: boolean };
verify?: {
  no_blocking_findings: boolean;
  criteria_met: boolean;
  repair_ok: boolean;
  blocked_reason?: "environment" | "ambiguity";
};
integrate?: { landing_ok: boolean; post_gate_pass: boolean; repair_ok: boolean };
constraint?: { epoch_mismatch: boolean; ambiguous: boolean };
blocked?: {
  reason: "ambiguity" | "brief" | "artifact" | "architecture" | "environment"
        | "permission" | "dependency" | "scope" | "human_decision" | "test_integrity" | "other";
  repairable: boolean;
};
pause?: { no_critical_write: boolean };
```

Reuse `counters.handoff_invalid`, `counters.repair`, `counters.infra_retry`,
`counters.transitions`. A missing field makes the guard false; never throw.

## Guards

Add pure guards for every row. The names are yours; keep them total and small.
Do not reuse one guard for two different row semantics when it would make the
split ambiguous.

## Acceptance

- A1 All rows above exist with spec ids (split ids suffixed) and the current
  rows are unchanged.
- A2 `validateTable` passes; for every `(from, event)` the guards are mutually
  exclusive.
- A3 Every new row is exercised with a context that satisfies its guard.
- A4 G-01a/G-01b split orchestrated vs direct; D-16/D-17 beat Z-02/Z-01.
- A5 Z-03/Z-04/Z-05 are global rows and do not fire on terminal states.
- A6 X-09 -> PAUSED, X-10 -> INTEGRATE, X-11 -> FAILED, X-12 -> PAUSED.
- A7 New guards have true/false unit tests; missing fields are false.
- A8 The 40 existing rows and all their tests still pass.
- A9 `bun test` and `bun run typecheck` pass; no new dependencies.
- A10 Only the allowed files changed.

## Constraints

- Test-first: add the failing row tests first, capture the RED, then implement.
- Keep the table's style and pending comments; after this slice the Direct path
  has no pending rows (Reproduce/Feature remain 0.4c).
- Never commit, stage, or push.
- No I/O in guards or the table.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
bun test
bun run typecheck
```

## Handoff

Same format as task 0001.
