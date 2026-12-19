# Task 0033 — Driver: execute researcher/architect plan tasks through ADVISORY

## Goal

Wire the new FSM `ADVISORY` path into `runFeature`/`runBugfix` so plan tasks
with role `researcher` or `architect` run as read-only work units:

- `DISPATCH` picks the ready task; for a read-only task it transitions
  `D-18` (`task_ready`, `task_advisory_ready`) into `ADVISORY`.
- The driver creates a harness-owned **detached** worktree at the current
  integration tip (never the user worktree), renders a schema-valid
  researcher/architect brief, runs the read-only role via `runRole`, validates
  the handoff, stores it as an artifact, and marks the task done.
- A valid done handoff transitions `A-01` (`ADVISORY -> DISPATCH`); no
  baseline gate, no gate, no Verifier, no landing/commit happen for these
  tasks. The loop then dispatches the next ready task, or closes `DONE` via
  `D-03b` (`DISPATCH + no_task_ready`, `all_tasks_done` true,
  `integration_pending` false) when all tasks are done.
- Invalid handoffs use `A-02` (`ADVISORY -> ADVISORY`, `handoff_invalid < 2`,
  schema-correction retry) and `A-03` (`ADVISORY -> ESCALATE`,
  `handoff_invalid >= 2`).
- Handoff artifacts of completed tasks are passed as `artifacts` entries to
  tasks that depend on them (direct deps): read-only handoff artifacts and
  final builder handoff artifacts.
- `FeatureRunResult` gains `advisories: FeatureAdvisoryResult[]` (read-only
  tasks completed in order) while `tasks` stays the landed builder tasks.
  Existing builder/bugfix behavior, Feature tests and Direct stay unchanged.

## Context

Read first:

- `dev/tasks/0032-fsm-advisory-state.md` and the integrated FSM:
  `src/fsm/types.ts` (`ADVISORY` state, `task.role`,
  `task_advisory_ready`), `src/fsm/table.ts` rows `D-18`, `A-01`, `A-02`,
  `A-03`, `src/fsm/guards.ts`, `src/fsm/actions.ts`.
- `src/driver/feature.ts` whole. Current engine (`runFeatureEngine`):
  `parsePlan(decision)` requires every task role to be `builder` and builds
  `PlanTask {id, acceptance, deps, paths?}`; at the top of the
  `while (done.size < tasks.length)` loop it creates a branch worktree
  (`git worktree add -b harness/task/<runId>/<taskId>`), runs `runBaseline`,
  builds `TaskContext`, then runs bugfix REPRODUCE and the builder
  gate/verify/repair/integrate flow. The builder final return happens at
  `integrate_ok` with `tasks_remaining:false`; if the loop exits after a
  read-only last task, the current code throws
  `plan finished without a terminal result` and must instead close via
  `D-03b`.
- `core/schemas/task-brief.v1.1.json`: common required fields
  (`brief_version`, `task_id`, `run_id`, `role`, `phase`, `goal`, `context`,
  `scope`, `non_goals`, `constraints`, `worktree`, `base_commit`,
  `permission_profile`, `model_resolution`, `requires`, `expected_output`);
  researcher/architect phases are `research`/`design`, `expected_output` is
  `research_handoff_v1.1`/`design_handoff_v1.1`, goal maxLength 1000,
  context maxLength 4000. `renderBrief` validates.
- `core/schemas/handoff.v1.1.json` + `core/examples/researcher-handoff.valid.json`
  and `architect-handoff.valid.json`: researcher handoffs require `research`
  (`questions`, `findings` with `claim`/`evidence_ref`, optional `sources`);
  architect handoffs require `design` (`adr_ref`, `options`, `recommendation`).
  Both require the common handoff fields. `validateRoleHandoff` currently
  types expected role as `"builder" | "verifier"`; extend it to
  `"researcher" | "architect"`.
- `src/driver/wiring.ts`/`src/adapter/agents.ts` already support
  `harness-researcher` (read-only, bash allow, 25 steps) and
  `harness-architect` (read-only, bash deny, 25 steps) and charter files;
  `runRole` accepts roles `researcher`/`architect`. No wiring/agent changes
  are needed for this slice: all roles use `input.model` like verifier today.
- `src/ledger/{events,log,replay}.ts`: `ROLES` already includes
  `researcher`/`architect`, so `task_dispatched` + `handoff_received` work.
  No ledger changes are needed. `state_entered` `task_id` can carry the task.
- Existing driver tests: `tests/driver-feature.test.ts` line ~2271 has an
  invalid-plan table case named `"researcher-role"` expecting a `DriverError`
  for `role:"researcher"`. That expectation is superseded: researcher is now
  a valid plan role. Update only that case (use `role:"verifier"` as the
  rejected role, or remove the duplicate case; verifier rejection is also
  covered in A5). Do not change other assertions in that file.

## Scope (allowed paths)

- `src/driver/feature.ts`
- `tests/driver-advisory.test.ts` (new)
- `tests/driver-feature.test.ts` (only the superseded `"researcher-role"`
  invalid-plan case)

Do not edit anything else (no FSM, ledger, schemas, charters, docs, other
tests). If an out-of-scope test needs a change, report it instead.

## Non-goals

- No new FSM rows/guards/actions (task 0032 landed them).
- No changes to Direct (`runDirect`) or existing builder/bugfix behavior.
- No read-only task verification/gate/landing; no model-per-role resolution
  changes in wiring.
- No changes to repair/verify/schema-repair semantics for builder tasks.

## Driver behavior details

### Plan parsing

- Extend `PlanTask` with `role: "builder" | "researcher" | "architect"` and
  optional `title?: string`.
- `parsePlan` accepts roles `builder`, `researcher`, `architect`; rejects
  `verifier`/other roles with `DriverError` (existing A5 tests still pass).
  Parse `title` when it is a non-empty string; accept missing/empty title for
  builder tasks; for read-only briefs fall back to `input.goal`.
- Keep existing id mapping, deps validation, duplicate mapped id rejection,
  cycle detection, acceptance/paths/design_required validation.

### Per-task flow (inside the while loop)

1. Select the first ready task in plan order (deps all in `done`).
2. Create the harness worktree at
   `<worktreeRoot>/<pid>/tasks/<runId>/<taskId>` from `baseCommit =
   currentBaseCommit`:
   - builder: existing `git worktree add -b harness/task/<runId>/<taskId> ...`;
   - researcher/architect: `git worktree add --detach <worktree> <baseCommit>`
     (no task branch; parent dirs created).
   Create `<runDir>/tasks/<taskId>`.
3. If `task.role !== "builder"`: run the **advisory flow** below and do NOT
   run baseline, REPRODUCE, gate, verify, repair or landing. Do not change
   `currentBaseCommit`.
4. If `task.role === "builder"`: run the existing baseline + bugfix
   REPRODUCE (bugfix mode only) + BUILD/GATE/VERIFY/REPAIR/INTEGRATE flow
   unchanged, using its branch worktree.

### Advisory flow (researcher / architect)

Temp dir: `<taskDir>/advisory-1/` with `brief.json` and `handoff.json`
(mkdir recursive).

Brief draft (render via `renderBrief`/`renderDraft`, validate with schema):
- `brief_version:"1.1"`, `task_id`, `run_id`, `role` (task role),
  `phase: role === "researcher" ? "research" : "design"`,
  `goal`: task title if non-empty else `input.goal`, sliced to max 1000;
- `context` (max 4000): deterministic read-only instructions, e.g. state that
  this is read-only task `<id>`, follow the role charter, inspect the
  repository at `base_commit`, do not modify files, and use dependency
  artifacts if provided;
- `scope`: allowed paths (task paths or `["."]`), `non_goals`: at least
  "Modify repository files, tests, or artifacts." and
  "Commit or push changes." (keep each item a string);
- `constraints`: copies of `input.constraints`; `spec_ref`;
  `worktree`; `base_commit`; `temp_dir` = advisory temp dir;
  `requires`: `input.requires`; `risk`: `input.risk`;
  `profile`: `input.profile`; `constraint_epoch: 0`; `attempt: 1`;
- `model_resolution`: `{role, tier: role === "researcher" ? "review" : "lead",
  provider, model}` resolved from `input.model` as for other roles;
- `permission_profile`: `{read:"repo", write:"temp_dir",
  shell: role === "researcher" ? "allowlist" : "none", network:"none",
  secrets:"deny", external_dirs:[advisoryDir]}`;
- `expected_output`: `research_handoff_v1.1` / `design_handoff_v1.1`;
- `artifacts`: dependency handoff artifacts for direct deps (see below) —
  include the key only when there is at least one entry (same convention as
  other briefs; existing tests assert absence when no artifacts).
- Do not include `baseline_test_ref`, `gate_ref`, `prior_findings` or
  builder-only criteria for read-only briefs.

Messages:
- Initial: `Read the task brief at <briefPath> and follow it. Write your
  Researcher handoff JSON to <handoffPath>.` (or `Architect`) + when
  `coreDir` is set: ` It must validate against
  <coreDir>/schemas/handoff.v1.1.json (with
  <coreDir>/schemas/common.v1.json); an example is at
  <coreDir>/examples/researcher-handoff.valid.json.` (or
  `architect-handoff.valid.json`) + ` Do not modify files and do not
  commit.`
- Correction (schema retry): include the brief path, handoff path, previous
  handoff invalid + validation error text, the same schema/example paths
  when `coreDir` is set, and `Do not modify files and do not commit.`

Dispatch and validation loop:
- Transition `DISPATCH -> ADVISORY` with event `task_ready` and task context
  `{ready:true, deps_ok:true, role_tier_ok:true, profile_ok:true, role:
  task.role}` (row `D-18`, guard `task_advisory_ready`).
- Append `task_dispatched {task_id, role: task.role, attempt: 1}`.
- Call `input.runRole({role: task.role, worktree, tempDir: advisoryDir,
  briefPath, handoffPath, message, model: input.model})`. Catch
  `HandoffInvalidError` from the runner as validation errors.
- Validate with `validateRoleHandoff` (schema + `role === task.role`,
  `task_id === task.id`, `run_id === input.runId`, `constraint_epoch === 0`).
- Invalid handoff: mirror the builder schema loop:
  - if `counters.handoff_invalid < 2`: transition `handoff_invalid` from
    `ADVISORY` to `ADVISORY` (row `A-02`, guard `handoff_invalid_lt_2`),
    increment `counters.handoff_invalid`, move an existing invalid handoff
    file to `handoff.invalid-<k>.json` in the advisory dir, set correction
    message and retry in the same tempDir/brief;
  - else: transition `handoff_invalid` from `ADVISORY` to `ESCALATE` (row
    `A-03`, guard `handoff_invalid_gte_2`) and return the escalated result
    (`outcome:"escalated"`, `finalState:"ESCALATE"`, `taskId`, `tasks` =
    landed builders so far, `advisories` = completed read-only tasks,
    landed/gate top-level fields of last landed builder if any, no
    `run_finished`).
- Valid handoff: append `handoff_received {task_id, status}`. If status is
  not `"done"` throw `DriverError` (state stays `ADVISORY`, no transition;
  same fail-closed behavior as builder blocked/failed).
- Valid done handoff:
  1. Persist canonical JSON (`JSON.stringify(handoff)`) to the artifact store
     (`kind:"report"`, `media_type:"application/json"`,
     `producer: task.role`, `run_id`, `task_id`) -> `handoffRef`.
  2. Register this task's dependency artifact entry (use `artifactEntry`) in
     the completed-artifacts map keyed by `task.id`.
  3. Push `{taskId: task.id, role: task.role, handoffRef}` to `advisories`.
  4. Transition `worker_handoff` from `ADVISORY` with
     `handoff {status:"done", schema_valid:true, repair_ok:false}` -> row
     `A-01` (guard `handoff_done_valid`) -> `DISPATCH`.
  5. `done.add(task.id)`; do not land, do not create the integration branch,
     do not run baseline/gate/verify. Continue the outer loop.

### Dependency artifacts

- Maintain a map `completedArtifacts: Map<taskId, BriefArtifactEntry[]>`.
- Read-only task: the entry for its stored handoff artifact, description like
  `Handoff from <taskId> (<role>)` (or similar deterministic text).
- Builder task: when it is verified and about to land (in `verify_pass`
  handling, before/around `landTask`), persist the final `builderHandoff`
  JSON (`JSON.stringify(builderHandoff)`) as a report artifact
  (`kind:"report"`, `media_type:"application/json"`, `producer:"builder"`,
  `run_id`, `task_id`) and register its entry in the map.
- When rendering a brief for a task, add entries for its **direct deps**
  (`task.deps`) that have completed artifacts:
  - read-only briefs: `artifacts` includes them (only key when non-empty);
  - builder initial brief: combine dependency artifacts with any existing
    bugfix repro artifacts; include `artifacts` only when non-empty;
  - builder repair brief: combine dependency artifacts with the repair
    evidence entries and repro artifacts
    (existing tests for repairs with no deps must stay green; no duplicates).
  Do not add dependency artifacts to verifier briefs or change how gate/diff
  artifacts are built.

### Completion and results

- Add to `FeatureRunResult`:
  ```ts
  export interface FeatureAdvisoryResult {
    taskId: string;
    role: "researcher" | "architect";
    handoffRef: string;
  }
  // FeatureRunResult gains: advisories: FeatureAdvisoryResult[];
  ```
  Include `advisories` in every return path (builder final DONE, post-loop
  DONE, and escalated results); existing tests do not compare whole result
  objects, so adding the field must not break them.
- When the outer while loop exits because all tasks are done (last task was
  read-only, or plan is all read-only), the state is `DISPATCH`: transition
  `no_task_ready` with plan context
  `{valid:true, deps_ok:true, design_required:false, all_tasks_done:true,
  integration_pending:false}` -> row `D-03b` (`all_tasks_done_no_integration_pending`)
  -> `DONE`; append `run_finished {outcome:"done"}`; return
  `{outcome:"done", finalState:"DONE", tasks: landedTasks,
  advisories, landedCommit?/integrationRef?/gateTree? from last landed
  builder if any}`. If there are no builder tasks, omit
  landedCommit/integrationRef/gateTree (undefined) and `tasks` is `[]`.
- Builder last-task path stays unchanged (returns DONE via `I-01b`).
- Bugfix mode: read-only tasks still take the advisory path (no REPRODUCE);
  builder tasks still run REPRODUCE/BUILD/etc. at the current base commit.

## Tests (test-first; new `tests/driver-advisory.test.ts`)

Use fake `decide`/`runRole` and temp git repos like `tests/driver-feature.test.ts`
(no real network/model calls). Copy/build valid researcher and architect
handoffs; fake read-only runners write the handoff file and return the record.
Cover at least:

1. Researcher task -> dependent builder task (plan order can list the builder
   first with dep on the researcher): researcher runs first via
   `DISPATCH -> ADVISORY` (row D-18, guard `task_advisory_ready`) -> handoff ->
   `A-01` (`ADVISORY -> DISPATCH`, guard `handoff_done_valid`) -> builder runs
   `DISPATCH -> BUILD -> GATE -> VERIFY -> INTEGRATE -> DONE`. Assert:
   read-only brief validates and has role `researcher`, phase `research`,
   expected_output `research_handoff_v1.1`, goal from task title,
   base_commit, read-only permission_profile (`write:"temp_dir"`,
   `shell:"allowlist"`), model_resolution tier `review`; no
   baseline/gate/verify events for the researcher; worktree is detached and
   no task branch was created for it; handoff artifact stored with producer
   `researcher` and bytes equal to the handoff JSON; builder brief
   `artifacts` contains the researcher handoff entry (`path` = ref,
   matching `sha256`, kind `report`); builder base_commit is the original
   base; result `tasks` has the builder, `advisories` has the researcher,
   outcome done, DONE; main worktree untouched.
2. Architect-only plan: transitions
   `INTAKE,TRIAGE,PROFILE,PLAN,DISPATCH,ADVISORY,DISPATCH,DONE` with final
   `DISPATCH -> DONE` event `no_task_ready`, guard
   `all_tasks_done_no_integration_pending`, row `D-03b`; architect brief has
   phase `design`, expected_output `design_handoff_v1.1`, tier `lead`,
   permission_profile `shell:"none"`; no integration branch/worktree is
   created; result `tasks: []`, `advisories` length 1, outcome done;
   `run_finished done`.
3. Chained read-only deps: researcher A -> architect B (dep A); B's brief
   `artifacts` contains A's handoff artifact entry; both complete, result
   advisories order `[A, B]`, no landing.
4. Builder -> researcher dependency: builder T-code lands first; researcher
   T-review depends on it: T-review brief base_commit equals T-code's landed
   commit, T-review worktree sits at that commit, and its brief `artifacts`
   contains T-code's persisted builder handoff artifact entry; result has
   tasks `[T-code]` and advisories `[T-review]`, DONE.
5. Bugfix mixed plan: researcher dep before a builder bugfix task; researcher
   goes through ADVISORY (no `reproduce_dispatched`/reproduce for it), then
   builder task reproduces and builds normally at the unchanged base;
   read-only handoff artifact is passed to the bugfix builder brief as an
   artifact alongside its repro evidence; final task/advisories results
   correct.
6. Invalid read-only handoff retry: first call returns schema-invalid
   handoff; driver transitions `ADVISORY -> ADVISORY` (row A-02,
   `handoff_invalid_lt_2`), correction message includes the validation error
   and schema/example paths, second valid handoff succeeds. Exhaustion:
   three invalid handoffs -> row `A-03` (`handoff_invalid_gte_2`) ->
   `ESCALATE`, outcome escalated, no `run_finished`, no landing, advisories
   reflect completed tasks.
7. Valid read-only handoff with `status:"blocked"` throws `DriverError`
   leaving state `ADVISORY` with `handoff_received` blocked recorded and no
   transition/landing.
8. Update `tests/driver-feature.test.ts` only for the superseded
   `"researcher-role"` invalid-plan case (replace with `role:"verifier"` or
   remove); do not weaken verifier rejection. All existing 455 tests stay
   green.

## Acceptance

- A1 `parsePlan` accepts builder/researcher/architect, rejects verifier;
  read-only tasks run via `D-18`/`ADVISORY`/`A-01`/`A-02`/`A-03` without
  baseline, REPRODUCE, gate, Verifier or landing, and never touch the user
  worktree.
- A2 Briefs validate against `task-brief.v1.1` with the right role/phase/
  expected_output/model tier/permission profile; handoffs validate and are
  stored as report artifacts; invalid handoffs retry twice then escalate.
- A3 Dependency handoff artifacts (read-only and builder) flow into direct
  dependents' artifacts for read-only/builder initial/repair briefs.
- A4 Results include `advisories`; all-read-only and mixed plans close via
  `D-03b` or `I-01b` correctly; bugfix mixed plans work; existing 455 tests
  and Direct stay green.
- A5 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass;
  no new deps.
- A6 Only the allowed files changed.

## Constraints

- Test-first: add failing tests first and record the observed RED.
- Never commit, stage, or push. Never edit outside Scope. Never print secrets.
- Keep `runDirect` and existing builder/bugfix behavior identical.
- Use Bun APIs or `node:` builtins; no new dependencies.
- Keep error wrapping (`DriverError`) and existing style.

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
