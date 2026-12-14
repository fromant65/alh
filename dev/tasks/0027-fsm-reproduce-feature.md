# Task 0027 — FSM 0.4c: Reproduce and Feature branches

## Goal

Complete the remaining Direct-adjacent FSM rows: Bugfix reproduction (D-02,
D-06..D-08) and the Feature branches of dispatch/integrate (D-03 split,
I-01 split, D-01 exclusion). The driver remains Direct; this is the table.

## Context

- Spec: `docs/fsm-spec.md` §3.4 (D rows) and §3.6 (I rows). Current table has 88
  rows and is Direct-complete.
- Bugfix: `DISPATCH + task_ready` for an unreproduced bugfix task goes to
  `REPRODUCE` (D-02), not `BUILD`. After `reproduced` on base (D-06) it returns
  to `DISPATCH`; the next dispatch has `reproduced=true` and D-01 builds.
- `not_reproduced`: retry while attempts < 2 (D-07); at >= 2, ambiguity goes to
  `CLARIFY`, otherwise `ESCALATE` (D-08 split).
- Feature: `I-01` returns to `DISPATCH` when tasks remain, `DONE` when none.
  `D-03` (`all_tasks_done`) goes to `INTEGRATE` when integration is pending and
  `DONE` when everything is already integrated.
- Backward compatibility: the Direct driver/e2e contexts omit
  `integrate.tasks_remaining`; treat `undefined` as "no tasks remaining" so
  I-01 goes to DONE as before.

## Scope (allowed paths)

- `src/fsm/types.ts`
- `src/fsm/guards.ts`
- `src/fsm/actions.ts`
- `src/fsm/table.ts`
- `tests/fsm.test.ts`

Do not edit the driver or other tests; if an existing test outside this list
needs a change, report it instead.

## Rows

- D-02 DISPATCH + task_ready -> REPRODUCE
  (`task.class === "bugfix" && task.reproduced !== true`)
- Modify D-01 DISPATCH + task_ready -> BUILD so it excludes the same case (the
  two guards must be mutually exclusive; order D-02 before D-01).
- **D-03 split** (DISPATCH + no_task_ready):
  - D-03a -> INTEGRATE when `plan.all_tasks_done === true && plan.integration_pending === true`
  - D-03b -> DONE when `plan.all_tasks_done === true && plan.integration_pending !== true`
- D-06 REPRODUCE + reproduced -> DISPATCH
  (`reproduce.reproduced === true && reproduce.test_fails_on_base === true`)
- D-07 REPRODUCE + not_reproduced -> REPRODUCE (`reproduce.attempts < 2`)
- **D-08 split** (REPRODUCE + not_reproduced):
  - D-08a -> CLARIFY when `attempts >= 2 && reproduce.ambiguous === true`
  - D-08b -> ESCALATE when `attempts >= 2 && reproduce.ambiguous !== true`
- **I-01 split** (INTEGRATE + integrate_ok, both require `landing_ok && post_gate_pass`):
  - I-01a -> DISPATCH when `integrate.tasks_remaining === true`
  - I-01b -> DONE when `integrate.tasks_remaining !== true`

## Context additions

```ts
task?: {
  // existing fields
  class?: "bugfix" | "feature" | "refactor" | "research" | "review";
  reproduced?: boolean;
};
plan?: {
  // existing fields
  integration_pending?: boolean;
};
reproduce?: {
  reproduced: boolean;
  test_fails_on_base: boolean;
  attempts: number;
  ambiguous?: boolean;
};
integrate?: {
  landing_ok: boolean;
  post_gate_pass: boolean;
  repair_ok: boolean;
  tasks_remaining?: boolean;
};
```

A missing field makes the guard false (except the explicit `!== true` cases
above, which treat `undefined` as false). Add a `reproduce` action descriptor if
missing; reuse `clarify`, `escalate`, `dispatch`, `finish`, `integrate`.

## Tests

- Row cases for D-02, D-03a/b, D-06, D-07, D-08a/b, I-01a/b.
- D-02 vs D-01 exclusivity: unreproduced bugfix -> D-02; reproduced bugfix ->
  D-01; feature -> D-01.
- D-03a vs D-03b; D-08a vs D-08b; I-01a vs I-01b.
- Guard true/false units, including missing fields.
- The existing 88 rows and the Direct driver/e2e tests still pass (I-01 with
  no `tasks_remaining` goes to DONE).
- `validateTable` passes.

## Acceptance

- A1 All rows above exist with the spec ids (suffixed where split); D-01
  excludes unreproduced bugfix; I-01 is split.
- A2 Guards are mutually exclusive per `(from, event)`; `validateTable` passes.
- A3 Each new row is exercised; the Direct driver/e2e tests still pass.
- A4 `bun test` and `bun run typecheck` pass; no new dependencies.
- A5 Only the allowed files changed.

## Constraints

- Test-first: add the failing row tests first, capture the observed RED.
- No I/O in guards or the table.
- Never commit, stage, or push the dev repo.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
bun test
bun run typecheck
```

## Handoff

Same format as task 0001.
