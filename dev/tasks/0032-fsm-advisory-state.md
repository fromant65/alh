# Task 0032 — FSM: dedicated ADVISORY path for read-only plan tasks

## Goal

Add a dedicated FSM path for read-only plan tasks (`researcher` / `architect`)
so they never go through `BUILD -> GATE -> VERIFY -> INTEGRATE`:

- New state `ADVISORY` (read-only worker execution for `researcher`/`architect`).
- New dispatch row `D-18`: `DISPATCH + task_ready` with
  `task_advisory_ready` -> `ADVISORY` (action `advisory`).
- New rows for `ADVISORY`:
  - `A-01` `worker_handoff` with `handoff_done_valid` -> `DISPATCH`
    (action `advisory`); the outer driver loop then either dispatches the next
    ready task or closes via the existing `D-03b` (`no_task_ready`,
    `all_tasks_done`) -> `DONE`.
  - `A-02` `handoff_invalid` with `handoff_invalid_lt_2` -> `ADVISORY`
    (action `advisory`, schema-retry stays in state).
  - `A-03` `handoff_invalid` with `handoff_invalid_gte_2` -> `ESCALATE`
    (action `escalate`).
- Keep existing builder/bugfix rows and behavior unchanged. This slice is only
  the FSM table/types/guards/actions + `tests/fsm.test.ts`; the driver wiring
  lands in task 0033.

## Context

- `src/fsm/types.ts`: `FSM_STATES`, `FSM_EVENTS`, `GuardId`, `ActionId`,
  `TransitionContext`. Add `ADVISORY` to `FSM_STATES` after `DESIGN` (before
  `DISPATCH`, matching the spec state order).
- Context addition: `task.role?: "builder" | "researcher" | "architect" | "verifier"`.
  Existing contexts omit `role` (treated as builder/non-advisory).
- `src/fsm/guards.ts`: add pure guard `task_advisory_ready`:
  `role` is `researcher` or `architect` AND `ready === true` AND
  `deps_ok === true` AND `role_tier_ok === true` AND `profile_ok === true`
  (missing fields -> false, fail closed).
  - Update the existing `task_ready` guard so it is false for advisory roles
    (`researcher`/`architect`); otherwise D-01 and D-18 would both match.
  - Update `unreproducedBugfix` so an advisory role is never treated as an
    unreproduced bugfix even if `class === "bugfix"` (keeps D-02 exclusive
    from D-18). Builder contexts still behave exactly as today.
- `src/fsm/actions.ts`: add action descriptor `advisory`
  (`kind: "record"`, description: run a read-only researcher/architect task
  and persist its handoff). Do not change existing actions.
- `src/fsm/table.ts`: add `D-18` right after `D-01`; add `A-01`, `A-02`,
  `A-03` after `D-17` (before the §3.5 gate rows). Reuse existing guards
  `handoff_done_valid`, `handoff_invalid_lt_2`, `handoff_invalid_gte_2` for
  the A rows. Table now has 99 rows. Update the header comment.
- `tests/fsm.test.ts`: update `SPEC_STATES` (add `ADVISORY` in order),
  `EXPECTED_ROW_IDS` (99 rows with the ordering above), row-count wording, and
  add table/guard/action tests. Watch any exhaustive state lists in the suite
  (abort/safety/global fallback tests) so `ADVISORY` is covered by the global
  Z-02/Z-01 fallbacks and has no unexpected specific matches.

## Scope (allowed paths)

- `src/fsm/types.ts`
- `src/fsm/guards.ts`
- `src/fsm/actions.ts`
- `src/fsm/table.ts`
- `tests/fsm.test.ts`

Do not edit anything else (no driver, ledger, schemas, docs, other tests). If
an out-of-scope test needs a change, report it instead.

## Non-goals

- No driver/brief/ledger behavior changes (task 0033).
- No new events; reuse `task_ready`, `worker_handoff`, `handoff_invalid`.
- No spec/business decisions beyond the ADVISORY path described above.

## Tests (test-first)

Add failing tests first and report the observed RED:

- `D-18`: advisory task ready (role `researcher`, then `architect`) with all
  ready flags goes `DISPATCH -> ADVISORY` with row id `D-18`.
- Exclusivity: builder feature -> `D-01`; builder bugfix unreproduced ->
  `D-02`; reproduced bugfix builder -> `D-01`; advisory role (even with
  `class: "bugfix"` and `reproduced` absent) -> `D-18`, never D-01/D-02.
- `A-01`: `ADVISORY + worker_handoff` with `status:"done", schema_valid:true`
  -> `DISPATCH` (row A-01); default/empty ctx -> no transition.
- `A-02` retry: `ADVISORY + handoff_invalid` with `handoff_invalid < 2` ->
  `ADVISORY` (row A-02), counter 0 and 1 allowed.
- `A-03` exhaust: `ADVISORY + handoff_invalid` with `handoff_invalid >= 2` ->
  `ESCALATE` (row A-03).
- Guard units for `task_advisory_ready` true/false including missing role,
  verifier/builder roles, and each missing/false ready flag.
- `ACTIONS.advisory` exists; `validateTable` passes; existing tests stay green
  (including all Direct/Feature/Bugfix driver tests).

## Acceptance

- A1 `ADVISORY` state, `D-18`, `A-01`, `A-02`, `A-03` and guard
  `task_advisory_ready` exist; table has 99 rows and `validateTable` passes.
- A2 D-01/D-02/D-18 are mutually exclusive for builder feature, builder
  bugfix, and advisory roles.
- A3 A-01/A-02/A-03 route advisory handoff success, retry and exhaustion.
- A4 Guard/table tests cover the new rows and all existing 439 tests pass.
- A5 Only the allowed files changed; no new dependencies.

## Constraints

- Test-first: failing tests first, capture RED, then implement.
- Pure guards/table only: no I/O, no clock, no mutation.
- Never commit, stage, or push. Never edit outside Scope. Never print secrets.
- Use Bun APIs or `node:` builtins; no new dependencies.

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
