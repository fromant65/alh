# Task 0009 — FSM control rows: triage, profile, clarify, plan, design, replan (0.4b1)

## Goal

Complete the FSM table for the control half of the Direct path: triage repair,
profile switch, clarify, plan, design and replan. Execution/landing exception
rows (D/G/I/X/Z) are 0.4b2.

## Context

- Spec: `docs/fsm-spec.md` §3.1 (T rows), §3.2 (C rows), §3.3 (P rows). Copy the
  rows and ids from there.
- Engine and 13-row table exist in `src/fsm/` after task 0008. Read
  `src/fsm/types.ts`, `src/fsm/step.ts`, `src/fsm/table.ts`,
  `src/fsm/guards.ts`, `src/fsm/actions.ts`, and `tests/fsm.test.ts`.
- The table uses `tier: "specific" | "global"`; these rows are all specific.
- Multi-target spec rows must be split into one target per row with a distinct
  guard and a suffixed id (`T-05a`, `P-04a`, ...). One `to` per row.

## Scope (allowed paths)

- `src/fsm/types.ts`
- `src/fsm/guards.ts`
- `src/fsm/actions.ts`
- `src/fsm/table.ts`
- `tests/fsm.test.ts`

Do not edit `src/fsm/step.ts` unless a bug is found; report it if so. Do not
touch the ledger, schemas, or other modules.

## Rows to implement

### Triage, profile

- T-04 TRIAGE + triage_invalid -> SCHEMA_REPAIR (schema_repair_ok)
- **T-05 split**: PROFILE + profile_ok -> CLARIFY when the ambiguity target is
  above its floor; -> PLAN otherwise. Replace the current T-05 with `T-05a`
  (clarify) and `T-05b` (plan); both require `profile_matches_task`.
- T-06 PROFILE + profile_mismatch -> PROFILE_SWITCH (no_active_workers)
- T-07 PROFILE_SWITCH + profile_ready -> PLAN (props_match)
- T-08 PROFILE_SWITCH + profile_failed -> PROFILE (switch_attempts < 2)
- T-09 PROFILE_SWITCH + profile_failed -> ESCALATE (switch_attempts >= 2)
- T-10 PROFILE + triage_revise -> TRIAGE (clarify_changed_scope)

### Clarify

- C-01 CLARIFY + clarify_needed -> AWAIT_USER (target_not_met)
- C-02 CLARIFY + clarify_converged -> PLAN (all_blocking_minima_met)
- C-03 AWAIT_USER + clarify_answer -> CLARIFY (answer_valid)
- C-04 AWAIT_USER + clarify_timeout -> PLAN (target_high)
- C-05 AWAIT_USER + clarify_timeout -> PAUSED (target_low)
- C-06 AWAIT_USER + clarify_user_stop -> PLAN (always)
- **C-07 split**: CLARIFY + no_progress with 2 rounds without vector change ->
  PLAN when assumptions are acceptable, ESCALATE otherwise.
- C-08 CLARIFY + user_override -> CLARIFY (new_target)
- C-09 AWAIT_USER + user_abort -> ABORTED (always)

### Plan, design, replan

- **P-02**: PLAN + plan_ready -> DESIGN (design_required). This row must be
  evaluated before P-01; put it first in the table so a design-required plan
  does not go straight to DISPATCH. P-01's guard must exclude
  `design_required` if needed.
- P-01 PLAN + plan_ready -> DISPATCH (plan_valid && !design_required)
- P-03 PLAN + plan_invalid -> SCHEMA_REPAIR (schema_repair_ok)
- **P-04 split**: PLAN + unresolved_blocker -> CLARIFY when the blocker is
  ambiguity; ESCALATE otherwise.
- P-05 DESIGN + design_ready -> PLAN (adr_valid)
- P-06 DESIGN + design_blocked -> CLARIFY (reason=ambiguity)
- P-07 DESIGN + design_blocked -> ESCALATE (reason=architecture)
- P-08 PLAN + replan_requested -> REPLAN (replan_counter < 2)
- P-09 REPLAN + replan_ready -> PLAN (schema_valid)
- P-10 REPLAN + replan_exhausted -> ESCALATE (replan_counter >= 2)

## Context additions

Extend `TransitionContext` with the fields the new guards need; keep it plain
data:

```ts
profile?: {
  matches_task: boolean;
  no_active_workers: boolean;
  switch_attempts: number;
  props_match: boolean;
  ambiguity_target: "low" | "medium" | "high" | "critical";
};
clarify?: {
  target: "low" | "high";
  target_met: boolean;
  converged: boolean;
  answer_valid: boolean;
  changed_scope: boolean;
  rounds_no_change: number;
  can_assume: boolean;
  new_target: boolean;
};
plan?: {
  valid: boolean;
  deps_ok: boolean;
  design_required: boolean;
  all_tasks_done: boolean;
  blocker?: "ambiguity" | "other";
};
design?: { adr_valid: boolean; blocked_reason?: "ambiguity" | "architecture" };
replan?: { schema_valid: boolean };
```

Do not break the existing fields used by the 0.4a rows.

## Guards

Add the pure guards these rows need (names are suggestions; keep them small and
total):

- `schema_repair_ok` (counter < 2), `no_active_workers`, `props_match`
- `switch_attempts_lt_2`, `switch_attempts_gte_2`
- `clarify_changed_scope`, `target_not_met`, `all_blocking_minima_met`,
  `answer_valid`, `target_high`, `target_low`, `clarify_assume`,
  `clarify_escalate`, `new_target`
- `profile_matches_and_ambiguous`, `profile_matches_and_not_ambiguous`
- `design_required`, `adr_valid`, `design_blocked_ambiguity`,
  `design_blocked_architecture`
- `plan_blocker_ambiguity`, `plan_blocker_other`
- `replan_counter_lt_2`, `replan_counter_gte_2`, `replan_schema_valid`

A missing field must make the guard false, never throw.

## Acceptance

- A1 The T/C/P rows above exist with spec ids (suffixed where split).
- A2 `validateTable` still passes; no duplicate `(tier, from, event, guard)` with
  different targets.
- A3 Each new row is exercised with a context that satisfies its guard.
- A4 The split rows are mutually exclusive: T-05a/T-05b, C-07, P-04.
- A5 P-02 is ordered before P-01 and a design-required plan goes to DESIGN.
- A6 New guards have true/false unit tests; missing fields are false.
- A7 The 0.4a rows and their tests still pass.
- A8 `bun test` and `bun run typecheck` pass; no new dependencies.
- A9 Only the allowed files changed.

## Constraints

- Test-first: add the failing row tests first, capture the RED, then implement.
- Keep the table's style and pending-row comments; move the implemented ids out
  of the pending list.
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
