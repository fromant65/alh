# Task 0029 — Driver 0.8c1b: Feature multi-task plans with dependencies

## Goal

Extend `runFeature` from a single builder task to a Feature plan with multiple
builder tasks and dependencies: validate the full task graph, pick the next
ready task deterministically, run each task through the existing
`DISPATCH -> BUILD -> GATE -> VERIFY -> REPAIR? -> INTEGRATE` flow on its own
worktree based on the current integration tip, land it, and chain
`I-01a` (`INTEGRATE -> DISPATCH` while tasks remain) until `I-01b`
(`INTEGRATE -> DONE`). Single-task behavior and `runDirect` must stay
identical and green.

## Context

- `src/driver/feature.ts` (1405 lines) implements 0.8c1a: one plan task,
  `parsePlanTask()` rejects plans with more than one task, and the main flow
  creates one worktree from `input.baseCommit` and runs the task flow. The
  worktree path is already per task:
  `<worktreeRoot>/<pid>/tasks/<runId>/<taskId>` on branch
  `harness/task/<runId>/<taskId>`; task run dir is
  `<runDir>/tasks/<taskId>/`; gates/diffs/briefs are task-scoped. Learned:
  read `runFeature` from line 628 to the end before changing it.
- The FSM rows are already in `src/fsm/table.ts`:
  - `D-01` DISPATCH + `task_ready` -> BUILD (Guard `task_ready` excludes
    unreproduced bugfix; pass `class: "feature"` as now).
  - `I-01a` INTEGRATE + `integrate_ok` -> DISPATCH
    (guard `integrate_ok_tasks_remaining`: `landing_ok && post_gate_pass &&
    tasks_remaining === true`).
  - `I-01b` INTEGRATE + `integrate_ok` -> DONE
    (guard `integrate_ok_direct`: `landing_ok && post_gate_pass &&
    tasks_remaining !== true`).
  - `G-11` REPAIR + `repair_ready` -> BUILD (`repair_counter_lt_2`),
    `G-02`/`G-03`, `G-06`/`G-07`, `D-13`/`D-14` unchanged.
- Counters are run-global per `docs/fsm-spec.md` §6 (never reset per task):
  `repair` max 2 repair builds across the run, `handoff_invalid` max 2
  retries across the run, `verify` increments on entering VERIFY, `transitions`
  increments on each transition. Do not reset `counters` between tasks.
- Per-task state must reset for each new task: builder attempt starts at 1
  (`build-1`), gate attempt starts at 0 (`gate-1`), verifier attempt starts at
  0 (`verify-1`), `lastRepairBatch` is undefined (so task 2's first verifier
  brief never carries task 1's `prior_findings`), builder handoff/current gate
  start empty.
- Dependencies are written in plan ids (the raw Orchestrator ids, e.g. `t1`).
  The driver maps every plan id to the brief-safe namespace with
  `briefTaskId()` (e.g. `t1` -> `T-t1`) and must translate deps to the mapped
  ids internally. The plan artifact in the conversation keeps raw ids.
- `landTask` (`src/landing/land.ts`) handles a chain: with
  `baseCommit = current integration tip` and `verifiedTree = seal.tree_hash`,
  the task becomes a fast-forward commit whose parent is that base. The
  integration tree then contains all prior tasks' changes. The next task's
  base commit is the previous `landedCommit`.
- `runDirect` stays untouched. FSM table/guards/actions stay untouched.

## Scope (allowed paths)

- `src/driver/feature.ts`
- `tests/driver-feature.test.ts`

Do not edit anything else. If an out-of-scope file/test needs a change, report
it instead.

## Non-goals

- Non-builder tasks in a plan (`researcher`, `architect`, `verifier`): fail
  closed with `DriverError` (only builder dispatch is implemented in this
  slice; the plan schema already excludes `verifier`).
- `DESIGN` / `REPLAN` / `CLARIFY` / `BLOCKED` / `INFRA_RETRY` / Bugfix
  `REPRODUCE` (0.8c2).
- Parallel task execution (single active task at a time).
- Changing repair/verify/schema-repair semantics or ledger event shapes.
- CLI changes (`--mode feature` already calls `runFeature`).

## Plan graph parsing and validation

Replace `parsePlanTask` with a full-plan parser used after the plan decision
is recorded and `plan_ready` transitions to `DISPATCH` (same state on error as
today). Validate everything **before** creating any worktree or dispatching
any role; any failure throws `DriverError` with no `task_dispatched`, no role
call and no landing:

- Plan decision is an object; `design_required !== true`; `tasks` is a
  non-empty array.
- Each task is an object with:
  - `id`: non-empty string; mapped with `briefTaskId()`; mapped ids must be
    unique (reject collisions such as raw `t1` and `T-t1`).
  - `role`: must be `"builder"` (reject anything else, including `verifier`,
    `researcher`, `architect`).
  - `deps`: array of strings; empty allowed. After mapping all plan ids,
    every dep must name a task in this plan; self-dependency is rejected;
    the graph must be acyclic (detect cycles deterministically).
  - `acceptance`: non-empty array of strings.
  - `paths`: optional array of strings; empty or absent means `["."]`.
  - `design_required !== true`.
- Keep task order as given in the plan for tie-breaking. Internal task shape:
  mapped `id`, `acceptance`, optional `paths`, `deps: mappedId[]`.

## Execution loop

1. After `plan_ready` -> `DISPATCH`, parse/validate the full graph.
2. Track `done: Set<mappedId>`, `landedTasks: FeatureTaskResult[]`, and
   `currentBaseCommit = input.baseCommit` (the integration tip).
3. While `done.size < tasks.length`:
   - We are in `DISPATCH`. Pick the first task in plan order whose deps are all
     in `done` (deterministic; validate that one exists — cycles were already
     rejected).
   - Create the task worktree from `currentBaseCommit` on branch
     `harness/task/<runId>/<taskId>`, at
     `<worktreeRoot>/<pid>/tasks/<runId>/<taskId>`. Task run dir
     `<runDir>/tasks/<taskId>`.
   - Transition `task_ready` with task context
     `{ready:true, deps_ok:true, role_tier_ok:true, profile_ok:true,
     class:"feature"}` (D-01) -> `BUILD`; append
     `task_dispatched {task_id, role:"builder", attempt:1}`.
   - Run the existing per-task flow for this task, parameterized by the task
     and its `baseCommit = currentBaseCommit`:
     - baseline gate on that base commit (includes prior landed tasks),
     - builder briefs/repairs with `base_commit = currentBaseCommit` and
       `temp_dir` under this task's run dir,
     - gate attempts `gate-<n>` under this task dir,
     - verifier briefs with `base_commit = currentBaseCommit`, diff
       `git diff <task base> <seal.tree_hash>`, changed files from that diff,
       `prior_findings` only for this task's own repair rechecks,
     - SCHEMA_REPAIR / repair / verify / escalation semantics unchanged.
   - On verification pass: transition `verify_pass` -> `INTEGRATE`, then
     `landTask` with `baseCommit = currentBaseCommit`, `verifiedTree =
     seal.tree_hash`, `taskId`, message `land <runId> <taskId>`, same
     `postGate`. Push `{taskId, landedCommit, gateTree}` to `landedTasks`.
     Set `currentBaseCommit = landed.landedCommit`.
   - Add the landed task to `done`, then let
     `tasksRemaining = done.size < tasks.length`. Transition `integrate_ok` with
     `integrate {landing_ok:true, post_gate_pass:true, repair_ok:false,
     tasks_remaining: tasksRemaining}`:
       - `true` -> row `I-01a` -> `DISPATCH`; continue the loop.
       - `false` -> row `I-01b` -> `DONE`; append
         `run_finished {outcome:"done"}` and return the done result.
   - On escalation inside a task (gate/verify repair exhausted or builder
     handoff SCHEMA_REPAIR exhausted): stop the run immediately; do not
     process remaining tasks; return escalated. Existing behavior inside the
     task (no `run_finished`, no landing of the failed task) stays.
4. Result shape (`FeatureRunResult`) stays the same:
   - done: `tasks` = all landed tasks in order; `landedCommit` = last task's
     landed commit; `gateTree` = last task's gate tree; `integrationRef` set;
     `outcome:"done"`, `finalState:"DONE"`.
   - escalated: `tasks` = tasks landed before the failure (may be `[]` or
     partial); `landedCommit`/`integrationRef` = last landed task if any;
     `gateTree` = last gate tree processed; `taskId` = task being processed;
     `outcome:"escalated"`, `finalState:"ESCALATE"`.

## Tests (test-first; extend tests/driver-feature.test.ts)

Keep every existing test green unchanged. Add at least:

1. Two independent builder tasks (deps `[]`): both run in plan order with
   separate worktrees; task 2's brief `base_commit` equals task 1's landed
   commit; task 2's worktree/tree contains task 1's file; transitions include
   `INTEGRATE -> DISPATCH` (`integrate_ok`, guard
   `integrate_ok_tasks_remaining`, row `I-01a`) and the final
   `INTEGRATE -> DONE` (guard `integrate_ok_direct`, row `I-01b`); ledger has
   two `task_dispatched`/`handoff_received`/`gate_sealed`/`verify_verdict`
   sets; `harness/integration` is a 2-commit chain (commit2 parent commit1,
   parent base); final result `tasks` length 2 with correct commit/tree and
   top-level fields; `run_finished {outcome:"done"}` once; main worktree
   untouched.
2. Dependency order: plan lists `[T-b (deps [T-a]), T-a (deps [])]`; `T-a`
   must run first and `T-b` second; assert role call order, transitions, and
   commit chain. Add a 3-task diamond/chain if useful (e.g. A; B dep A; C dep
   A,B -> A,B,C).
3. Raw plan ids with multi-task: ids `t1`, `t2` with deps `["t1"]` map to
   `T-t1`, `T-t2`; deps resolve; worktree/temp dirs, ledger task ids, landing
   messages/refs use mapped ids; plan artifact keeps raw ids.
4. Invalid graphs fail closed with `DriverError` before any role call,
   `task_dispatched`, worktree, or landing: unknown dep, self-dep, cycle,
   duplicate mapped id, non-builder role (e.g. `researcher` or `verifier`),
   `design_required: true`, empty acceptance.
5. Per-task reset: task 1 repairs via verifier (blocker A) then passes; task
   2's first verifier brief has no `prior_findings` and verifier attempt is 1
   (state in task 2 resets, counters stay run-global).
6. Mid-plan escalation: 2 tasks; task 1 lands; task 2 fails gate repeatedly
   until repair budget escalates (`outcome:"escalated"`, `finalState:"ESCALATE"`,
   `tasks` contains only task 1, top-level `landedCommit`/`integrationRef`
   point at task 1's landing, no `run_finished`, integration branch has only
   task 1's changes). Use no repairs in task 1 so the global repair budget is
   available for task 2.
7. Existing single-task tests and Direct tests still pass.

## Acceptance

- A1 Full plan graph is validated (builder-only, deps exist, no cycles, unique
  mapped ids) and invalid plans fail closed before dispatch/landing.
- A2 Ready tasks are selected deterministically (plan order among tasks whose
  deps are done); each task runs the existing Feature flow in its own
  worktree based on the current integration tip.
- A3 Landing chains per task on `harness/integration`; `I-01a` loops to
  `DISPATCH`, `I-01b` closes `DONE`; final result carries all landed tasks.
- A4 Per-task state resets while counters stay run-global; mid-plan escalation
  reports the already-landed tasks and does not run later tasks.
- A5 Existing tests, typecheck and schema validation pass; no new deps.
- A6 Only `src/driver/feature.ts` and `tests/driver-feature.test.ts` changed.

## Constraints

- Test-first: add failing tests first and record the observed RED.
- Never commit, stage, or push. Never edit outside Scope. Never print secrets.
- Do not modify `runDirect`, FSM files, ledger files, schemas or docs.
- Use Bun APIs or `node:` builtins; no new dependencies.
- Keep the existing style and error wrapping (`DriverError`).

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
