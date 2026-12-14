# Task 0008 — FSM engine and the Direct happy path (0.4a)

## Goal

Build the typed FSM engine and the first slice of the transition table: the
Direct happy path plus global abort/safety and terminal close. Failure edges
(repair, blocked, escalate, schema/infra, human, pause) are 0.4b.

## Context

- Decision: `docs/driver-design.md` §3 (D-18): TS table `as const`, pure guard
  registry, action descriptors, `step` requires exactly one match.
- Spec: `docs/fsm-spec.md` §3.1-§3.7 (tables) and §2 (events).
- The ledger currently owns `FsmState` in `src/ledger/events.ts`. Move it to
  `src/fsm/types.ts` and re-export from the ledger so existing imports keep
  working; the dependency must go ledger -> FSM, not the reverse.
- The dev runs start at `TRIAGE`; the spec's T-01 starts at `INTAKE`. Add
  `INTAKE` to the state union. Old logs have no `INTAKE` and still replay.

## Scope (allowed paths)

- `src/fsm/types.ts` (new)
- `src/fsm/guards.ts` (new)
- `src/fsm/actions.ts` (new)
- `src/fsm/table.ts` (new)
- `src/fsm/step.ts` (new)
- `src/ledger/events.ts` (move `FsmState`, re-export; no behavior change)
- `tests/fsm.test.ts` (new)

Do not edit anything else.

## Types

```ts
export type FsmState = /* every state in docs/fsm-spec.md §1, including INTAKE */;
export type FsmEvent = /* every event in docs/fsm-spec.md §2 */;
export type GuardId = /* string union of the guards you implement */;
export type ActionId = /* string union of the actions you implement */;

export interface TransitionRow {
  id: string;                       // spec id, e.g. "T-01", "G-01"
  from: readonly FsmState[] | "any";
  event: readonly FsmEvent[];
  guard: GuardId;
  action: ActionId;
  to: FsmState | "origin" | "terminal";
}

export interface TransitionContext {
  counters: {
    repair: number; verify: number; replan: number; schema_repair: number;
    handoff_invalid: number; infra_retry: number; stall: number; transitions: number;
  };
  decision?: { schema_valid: boolean };
  profile?: { matches_task: boolean };
  plan?: { valid: boolean; deps_ok: boolean; all_tasks_done: boolean };
  task?: { ready: boolean; deps_ok: boolean; role_tier_ok: boolean; profile_ok: boolean };
  handoff?: { status: "done" | "blocked" | "failed"; schema_valid: boolean };
  gate?: { result: "pass" | "fail" | "error"; test_integrity: boolean; tree_match: boolean };
  integrate?: { landing_ok: boolean; post_gate_pass: boolean };
}

export interface TransitionResult {
  row: TransitionRow;
  to: FsmState | "origin" | "terminal";
}
```

## Engine

`step(table, state, event, ctx) -> TransitionResult`:

1. Filter rows where `from` is `"any"` or includes `state`, and `event`
   includes `event`.
2. Evaluate guards in table order.
3. Exactly one true → return it. Zero → `NoTransitionError`; more than one →
   `AmbiguousTransitionError`.
4. Unknown guard/action id → throw at validation time, not silently.

`validateTable(table)` checks: unique row ids; every `from`/`to` is a valid
state; every event is a valid `FsmEvent`; every guard/action exists; no two rows
with the same `(from, event, guard)` and different `to`.

`ACTIONS` maps `ActionId` to a descriptor (`{ kind, description }`); the engine
returns the row and the driver executes the action. No I/O in `step`.

## Rows for this slice

Implement exactly these rows, split multi-targets into one target per row and
keep the spec id with a suffix when needed:

- T-01 INTAKE + run_start -> TRIAGE (always)
- T-02 INTAKE + user_abort -> ABORTED (always)
- T-03 TRIAGE + triage_decision -> PROFILE (decision_schema_valid)
- T-05 PROFILE + profile_ok -> PLAN (profile_matches_task); the clarify branch
  is deferred, so a task that needs clarify fails closed at PROFILE.
- P-01 PLAN + plan_ready -> DISPATCH (plan_valid: schema_valid && deps_ok)
- D-01 DISPATCH + task_ready -> BUILD (task_ready: deps_ok && role_tier_ok && profile_ok)
- D-03 DISPATCH + no_task_ready -> INTEGRATE (all_tasks_done)
- D-09 BUILD + worker_handoff -> GATE (handoff_done_valid: status=done && schema_valid)
- G-01 GATE + gate_pass -> INTEGRATE (gate_pass_direct: test_integrity && tree_match; the
  orchestrated VERIFY branch is deferred)
- I-01 INTEGRATE + integrate_ok -> DONE (integrate_ok_direct: landing_ok && post_gate_pass)
- Z-01 any non-terminal + safety_trip -> ABORTED_SAFETY (always)
- Z-02 any non-terminal + user_abort -> ABORTED (always)
- X-15 terminal states + run_finished -> terminal (always)

The failure/exception rows (T-04, T-06..T-09, D-04..D-17, G-02..G-12, I-02..I-05,
X-01..X-16) are 0.4b. Add comments in `table.ts` marking them as pending.

## Guards and actions

- `always`: true.
- `decision_schema_valid`: `ctx.decision?.schema_valid === true`.
- `profile_matches_task`: `ctx.profile?.matches_task === true`.
- `plan_valid`: `ctx.plan?.valid === true && ctx.plan.deps_ok === true`.
- `task_ready`: `ctx.task?.ready === true && deps_ok && role_tier_ok && profile_ok`.
- `all_tasks_done`: `ctx.plan?.all_tasks_done === true`.
- `handoff_done_valid`: `ctx.handoff?.status === "done" && schema_valid`.
- `gate_pass_direct`: `ctx.gate?.result === "pass" && test_integrity && tree_match`.
- `integrate_ok_direct`: `ctx.integrate?.landing_ok === true && post_gate_pass === true`.

Actions can be simple descriptors for now (`start_run`, `triage`, `profile`,
`plan`, `dispatch`, `gate`, `integrate`, `abort`, `abort_safety`, `finish`).

## Acceptance

- A1 `FsmState` includes every state from §1 plus `INTAKE`; `FsmEvent` includes
  the full §2 vocabulary; the ledger re-exports `FsmState` and its tests pass.
- A2 `step` enforces exactly-one; zero → `NoTransitionError`; two →
  `AmbiguousTransitionError` (test with a synthetic table).
- A3 The 13 rows use spec ids and pass `validateTable`.
- A4 Each row is exercised with a context that satisfies its guard.
- A5 Guards are pure and have true/false unit tests.
- A6 Determinism: same `(state, event, ctx)` twice returns the same row.
- A7 `bun test` and `bun run typecheck` pass; no new dependencies.
- A8 Only the allowed files changed.

## Constraints

- Test-first: write `tests/fsm.test.ts` first, capture the observed RED, then
  implement.
- Keep `src/ledger/events.ts` behavior identical; only move/re-export `FsmState`.
- Never commit, stage, or push.
- Bun APIs or `node:` builtins only; no I/O in the FSM.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
bun test
bun run typecheck
```

## Handoff

Same format as task 0001.
