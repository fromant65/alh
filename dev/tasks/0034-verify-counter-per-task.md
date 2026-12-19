# Task 0034 — Verify counter is per task (ceiling 3)

## Goal

Apply the user decision: the `verify` counter ceiling of 3 is **per task**,
not per run. Reset it when each plan task starts and enforce the per-task
ceiling with a fail-closed check before entering `VERIFY`. A multi-task plan
whose tasks collectively verify more than 3 times must work as long as no
single task exceeds 3 verifications.

## Context

- Current driver (`src/driver/feature.ts`, in `runFeatureEngine`):
  - `counters.verify` lives in the run-global `counters` object from
    `initialCounters()` and is never reset between tasks.
  - On gate pass (`gate_pass` transition to `VERIFY`) it increments
    `counters.verify += 1` after the transition, but nothing enforces a
    ceiling (we found this in the assumption review).
  - Repair is still run-global (`counters.repair` max 2 builds), so a task
    can normally reach at most 3 verifications (initial + 2 repairs); the
    per-task reset matters whenever a multi-task plan has more than 3 total
    verifications across tasks.
- User decision: `verify=3` is per task (initial verification + up to 2
  repairs per task scope). Do not change repair, handoff_invalid or other
  counters.
- `docs/fsm-spec.md` §6 says `verify | 3 | Entrar a VERIFY | Nunca`; docs
  will be updated by the orchestrator after integration (not in this scope).

## Scope (allowed paths)

- `src/driver/feature.ts`
- `tests/driver-feature.test.ts`

Do not edit anything else (no FSM, ledger, schemas, docs, other tests). If an
out-of-scope test needs a change, report it instead.

## Implementation

1. Add a small pure helper in `src/driver/feature.ts` (exported for the unit
   test):
   ```ts
   export const MAX_VERIFY_PER_TASK = 3;
   export function incrementVerifyCount(current: number, taskId: string): number;
   ```
   - If `current >= MAX_VERIFY_PER_TASK`, throw `DriverError("verify", ...)`
     naming the task id and the ceiling of 3.
   - Otherwise return `current + 1`.
2. In `runFeatureEngine`, reset `counters.verify = 0` when each task starts
   (per outer-loop task selection, before its builder/advisory flow).
   Read-only advisory tasks do not verify; resetting is harmless.
3. Before the `gate_pass` (orchestrated) transition into `VERIFY`, set
   `counters.verify = incrementVerifyCount(counters.verify, task.id)` instead
   of incrementing after the transition. A ceiling violation throws
   `DriverError` before changing state (state stays `GATE`; no verify
   dispatch/artifact/landing).
4. Keep all other counters run-global and all existing behavior unchanged.

## Tests (test-first; `tests/driver-feature.test.ts`)

Add failing tests first and record the observed RED (helper missing / ceiling
not enforced):

- Unit test for `incrementVerifyCount`:
  - 0 -> 1, 1 -> 2, 2 -> 3 succeed;
  - 3 -> throws `DriverError` whose message mentions the task id and 3
    (per-task ceiling);
  - independent tasks start from 0 again (calling with a fresh 0 works).
- Integration test: two builder tasks where the first task verifies 3 times
  (verifier fail -> repair 1 -> verify fail -> repair 2 -> verify pass, using
  the run-global repair budget of 2) and the second task verifies once
  (total 4 verifications across the run) -> both tasks land, final state
  `DONE`, 4 `verify_verdict` events, 4 `verify_dispatched` events, and no
  error from the per-task ceiling. The fake `decide` must handle kind
  `"repair"` (valid `RepairDecision` with matching `task_id` and strategy).
- Existing 463 tests stay green; no other behavior changes.

## Acceptance

- A1 `incrementVerifyCount` enforces a per-task ceiling of 3 and names the
  task on violation; `MAX_VERIFY_PER_TASK === 3`.
- A2 `counters.verify` resets per task and increments on entering VERIFY via
  the helper; a ceiling violation fails closed before the state transition.
- A3 Multi-task plan with 4 total verifications succeeds; existing tests,
  typecheck and schema validation pass; no new deps.
- A4 Only the allowed files changed.

## Constraints

- Test-first: add the failing tests first and record the observed RED.
- Never commit, stage, or push. Never edit outside Scope. Never print secrets.
- Keep `runDirect` and existing Feature/Bugfix behavior unchanged.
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
