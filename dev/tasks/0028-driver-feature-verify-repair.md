# Task 0028 — Driver 0.8c1a: Feature run with Verifier state and repair R1–R6

## Goal

Add a Feature driver entrypoint (`runFeature`) for the FSM path
`DISPATCH -> BUILD -> GATE -> VERIFY -> INTEGRATE -> DONE`, with:

- a clean-context read-only Verifier role (T2 local) run in the FSM `VERIFY`
  state after a passing gate (G-01a);
- the repair protocol R1–R6: one repair brief per blocker batch, blocker-scoped
  verifier recheck, new findings during recheck recorded as advisory;
- synthetic blocker findings for gate failures (D-22);
- orchestrator `RepairDecision` calls before each repair;
- `SCHEMA_REPAIR` re-dispatch on invalid handoffs (max 2 retries);
- plan/charter contract update: the Orchestrator must not plan `verifier`
  tasks (D-22).

This slice supports a **single builder task** per Feature plan. Multi-task
plans with dependencies land in the next slice (0.8c1b); reject them fail-closed
with `DriverError`. Direct (`runDirect`) and its tests must stay unchanged and
green. Bugfix/REPRODUCE is out of scope (0.8c2).

## Context

Read first:

- `docs/OPEN-DECISIONS.md` D-04, D-05, D-06, D-17, D-20, D-21, D-22.
- `docs/fsm-spec.md` §3.4–§3.6 (rows D-01, D-09, D-13/D-14, G-01a, G-02/G-03,
  G-05/G-06/G-07, G-11/G-12, I-01b), §3.5.1 R1–R6, §6 counters.
- `docs/driver-design.md` (D-16..D-21) and current code:
  `src/driver/run.ts` (`runDirect`, `DecideFn`, `RunRoleFn`, `DirectRunInput`),
  `src/driver/wiring.ts`, `src/fsm/{types,guards,table,step}.ts`,
  `src/ledger/{events,log,replay}.ts`, `src/adapter/{run,handoff,agents,schema}.ts`,
  `src/brief/{render,baseline,spec}.ts`, `src/gate/{run,seal,tree}.ts`,
  `src/artifacts/store.ts`, `src/landing/land.ts`, `core/schemas/*.json`,
  `core/charters/{orchestrator,verifier}.md`, `core/examples/*.json`.

Key facts:

- `runRole` already builds agents by role: `harness-verifier` is read-only
  (`edit: deny`, `write: deny`, `bash: allow`, `task: deny`, 30 steps, charter
  `core/charters/verifier.md`); `wiring.ts` uses the worker model
  (`strata/strata-qwen4-1m`) for every role. No adapter changes are needed.
- `src/fsm/table.ts` already has the Feature rows. `G-01a` (`gate_pass` with
  `gate.orchestrated === true` -> `VERIFY`), `G-05` (`verify_pass`), `G-06`/`G-07`
  (`verify_fail` + `verify.repair_ok`), `G-02`/`G-03` (`gate_fail` +
  `gate_repair_ok`/`gate_repair_exhausted`), `G-11`/`G-12` (`REPAIR`), `D-13`/
  `D-14` (`BUILD` + `handoff_invalid`), `D-09`, `I-01b` (`integrate_ok`,
  `integrate_ok_direct` guard, `tasks_remaining !== true`) exist. Do not modify
  the FSM table, guards or actions.
- `runDirect` uses `mode: "direct"` and `orchestrated: false`; leave its code
  path and ledger output exactly as-is.
- `decide()` and the decisions schema already support kind `"repair"` with
  `repair_decision` (`{task_id, prior_findings[], strategy, scope?, attempt}`),
  but `src/driver/run.ts` currently narrows `DecisionKind` to
  `"triage" | "plan"`. Extend it to include `"repair"`.
- The adapter returns the validated handoff record from `runRole`, and throws
  `HandoffInvalidError` (from `src/adapter/handoff.ts`) when the handoff file is
  missing/invalid. Fake runners in tests may return records that do not satisfy
  the schema; `runFeature` must validate every handoff itself with
  `validateHandoff` (from `src/adapter/handoff.ts`) and check semantic fields
  (`role`, `task_id === mapped brief task id`, `run_id === input.runId`,
  `constraint_epoch === 0`).
- `runBaseline()` (`src/brief/baseline.ts`) runs/caches the gate command on
  `baseCommit` and returns paths to the baseline log/seal plus `failures[]`.
- `task-brief.v1.1` requires verifier briefs to include: `acceptance_criteria`,
  `commands`, `risk`, `constraint_epoch`, `changed_files`, `diff_ref`,
  `baseline_test_ref`, `builder_assumptions`, `builder_risks`, `gate_ref`,
  `gate_command_id`, `spec_ref`, `known_base_failures`, plus the common fields
  (`brief_version`, `task_id`, `run_id`, `role`, `phase`, `goal`, `context`,
  `scope`, `non_goals`, `constraints`, `worktree`, `base_commit`,
  `permission_profile`, `model_resolution`, `requires`, `expected_output`).
  `prior_findings` is an allowed optional field. Build the draft and validate
  with `renderBrief()`.
- The verifier handoff schema (`handoff.v1.1`, role `verifier`) requires
  `verdict`, `criteria`, `findings`, `gates`, `residual_risk`,
  `recommendation` plus common fields. Use
  `core/examples/verifier-handoff.valid.json` as the shape reference.
- `replay()` currently rejects a second `task_dispatched` for the same
  `task_id`; repair attempts need a legal re-dispatch (see Ledger below).

## Scope (allowed paths)

- `src/driver/feature.ts` (new)
- `src/driver/run.ts` (extend `DecisionKind`; do not change `runDirect` behavior)
- `src/driver/wiring.ts` (only if types require it; no behavior change)
- `src/ledger/events.ts`
- `src/ledger/log.ts`
- `src/ledger/replay.ts`
- `src/cli.ts` (add `--mode <direct|feature>`, default `direct`)
- `core/charters/orchestrator.md`
- `core/schemas/decisions.v1.json` (only `plan_decision.tasks[].role`)
- `tests/driver-feature.test.ts` (new)
- `tests/ledger.test.ts` (additive tests for the new/extended events)
- `tests/wiring.test.ts` (assert the updated plan contract/charter)
- `tests/cli-run.test.ts` (usage/`--mode` checks)

Do not edit anything else. Do not edit `src/fsm/**`, `tests/driver-direct.test.ts`,
`tests/e2e-direct.test.ts`, package files, or docs. If an out-of-scope test
needs a change, report it instead of editing it.

## Non-goals

- Multi-task plans / dependencies (0.8c1b). Reject a plan with more than one
  task with `DriverError`.
- Bugfix / `REPRODUCE` (0.8c2).
- `Clarify` / `ask_user` (deferred by D-22). Ambigüedad -> assumptions or
  `ESCALATE`; no new FSM rows. Verifier `blocked` fails closed (see below).
- `BLOCKED`, `REPLAN`, `DESIGN`, `INFRA_RETRY`, human approval resume.
- Builder handoffs with `status: blocked|failed` (record `handoff_received`
  then throw `DriverError`, same as `runDirect`).
- Real model/network calls in tests.

## Public API

In `src/driver/feature.ts` (re-export from `src/driver/run.ts` if convenient):

```ts
export interface FeatureTaskResult {
  taskId: string;
  landedCommit: string;
  gateTree: string;
}
export interface FeatureRunResult {
  runId: string;
  outcome: "done" | "escalated";
  finalState: FsmState;
  landedCommit?: string;   // last landed commit
  integrationRef?: string; // "refs/heads/harness/integration" once something landed
  gateTree?: string;       // tree of the last gate seal processed
  tasks: FeatureTaskResult[]; // landed tasks in order (empty on escalation before landing)
}
export async function runFeature(input: DirectRunInput): Promise<FeatureRunResult>;
```

`DirectRunInput` is the same shape used by `runDirect` (projectRoot, storeRoot,
worktreeRoot, runId, goal, requestText, constraints, charter, model, risk,
profile, requires, commands, gateCommand, gateCommandId, decide, runRole,
coreDir?, baseCommit?, branch?). `runFeature` initialises the spec artifact,
conversation seed (same `buildSeed` inputs) and ledger, but with
`run_started {mode: "feature", goal, constraint_epoch: 0}`.

## Plan and Orchestrator contract (D-22)

- `core/schemas/decisions.v1.json`: `plan_decision.tasks[].role` enum becomes
  `["builder", "researcher", "architect"]` (remove `"verifier"`).
- `core/charters/orchestrator.md`: state that plan tasks are work units only
  (`builder`, `researcher`, `architect`), that the Orchestrator must never plan
  verifier tasks, and that the driver runs the Verifier as the `VERIFY` state
  for every orchestrated task. Keep the prose short; `buildOrchestratorCharter`
  already composes this charter with the decision `$defs`, so no wiring logic
  change is needed for the prompt.
- `plan_decision` is still validated by `decide()` with Ajv. `runFeature` still
  rejects unsupported plan shapes fail-closed with `DriverError`:
  exactly one task for this slice; role `"builder"`; `deps: []`;
  `acceptance` non-empty array of strings; `paths` optional strings;
  `design_required` must not be `true` (plan or task); `id` mapped with
  `briefTaskId()`.

## Behavior details (single Feature task)

Use the existing FSM `step(TABLE, state, event, ctx)` for every transition and
record `state_entered` with `event`, `guard`, `actor: "driver"`, `task_id`
where the FSM has a task. Helpers should be typed; keep the same `DriverError`
wrapping style as `runDirect`. A transition returning `"origin"`/`"terminal"`
is unsupported here (throws). `state_entered` with the same from/to state
(`BUILD -> BUILD` for D-13) is valid and must be recorded from `BUILD` to
`BUILD`.

Initial path (same as Direct until DISPATCH):

1. `INTAKE` (`state_entered from null`), `run_start` -> `TRIAGE`;
   `decide({kind:"triage", event:{goal, spec_ref}})`; record `decision`;
   `triage_decision` (decision schema_valid) -> `PROFILE`; `profile_ok`
   (same profile context as Direct, `ambiguity_target: "high"`) -> `PLAN`.
2. `decide({kind:"plan", event:{goal, spec_ref}})`; record `decision`;
   `plan_ready` with `{valid:true, deps_ok:true, design_required:false,
   all_tasks_done:false}` -> `DISPATCH`. Parse the plan task (reject invalid /
   multi-task / non-builder / non-empty deps) before any dispatch or landing.
3. Task identity is the mapped brief id (`briefTaskId(planTask.id)`).
   Worktree: `<worktreeRoot>/<pid>/tasks/<runId>/<taskId>`, branch
   `harness/task/<runId>/<taskId>`, created from `baseCommit` with
   `git worktree add -b ...` (repo root/projectRoot git commands as in
   `runDirect`). Worktree + temp dirs live outside the user worktree; never
   touch the main worktree.
4. Baseline: run `runBaseline({worktree, baseCommit, command: gateCommand,
   commandId: gateCommandId, storeRoot})` on the freshly created worktree
   (before the builder runs). Upload the baseline log to the artifact store
   (`kind:"log"`, `media_type:"text/plain"`, `producer:"gate"`, `run_id`,
   `task_id`) and use its ref as the verifier brief `baseline_test_ref`.
   `known_base_failures` for both briefs = `baseline.failures`.
5. Task run directory: `<runDir>/tasks/<taskId>/`.
   - Builder attempt n (n starts at 1): `<taskDir>/build-<n>/` with
     `brief.json` and `handoff.json` (`tempDir`, `briefPath`, `handoffPath`).
   - Gate attempt n: `<taskDir>/gate-<n>.log` and
     `<taskDir>/gate-<n>.seal.json` (upload both to the artifact store after
     every gate run: log kind `"log"`/`text/plain`, seal kind `"report"`/
     `application/json`, producer `"gate"`, `run_id`, `task_id`).
   - Verifier attempt m (m starts at 1): `<taskDir>/verify-<m>/` with its own
     `brief.json`/`handoff.json`.
   - `constraint_epoch` is 0.

### Builder dispatch (initial and repair)

- Initial builder brief: same fields as `runDirect` (role `builder`, phase
  `implement`, goal/context = input.goal, acceptance ids `<taskId>-AC<n>` with
  the plan task acceptance texts, constraints, allowed_paths/scope from task
  paths or `["."]`, spec_ref, worktree, base_commit, temp_dir, commands,
  requires, known_base_failures, risk, profile, constraint_epoch 0, attempt,
  builder model_resolution, builder permission_profile with
  `external_dirs:[tempDir]`, expected_output `builder_handoff_v1.1`).
- Builder message: the same sentence pattern as `runDirect` (brief path,
  handoff path, schema/example paths when `coreDir` is set, `Do not commit.`).
- Initial dispatch from `DISPATCH`: transition `task_ready` with
  `task {ready:true, deps_ok:true, role_tier_ok:true, profile_ok:true,
  class:"feature"}` -> `BUILD` (D-01); append
  `task_dispatched {task_id, role:"builder", attempt: 1}`; call `runRole`.
- Validate the returned handoff with `validateHandoff`. Treat as invalid
  (SCHEMA_REPAIR path) when: validation throws `HandoffInvalidError`, the
  runner throws `HandoffInvalidError`, or the record has mismatched
  `role !== "builder"`, `task_id !== task.id`, `run_id !== input.runId`, or
  `constraint_epoch !== 0`. Collect the validation/mismatch messages.
- Invalid builder handoff (D-13/D-14):
  - Do not append `handoff_received`.
  - If `counters.handoff_invalid < 2`: transition `handoff_invalid` from
    `BUILD` to `BUILD` with the current counters (row D-13, guard
    `handoff_invalid_lt_2`); increment `counters.handoff_invalid`; keep the
    invalid file for audit if it exists (move it to `handoff.invalid-<k>.json`
    in the same dir); re-run the builder in the same attempt/tempDir with a
    correction message that includes the validation error text, the brief path,
    the handoff path, and (when `coreDir` is set) the schema/example paths.
    Do not append another `task_dispatched` for this schema retry.
  - If `counters.handoff_invalid >= 2`: transition `handoff_invalid` from
    `BUILD` to `ESCALATE` (row D-14, guard `handoff_invalid_gte_2`) and return
    `{outcome:"escalated", finalState:"ESCALATE", tasks:[], taskId?, gateTree?}`
    without landing and without `run_finished`.
  - This gives at most 2 schema-repair timers (3 invalid handoffs total).
- Valid builder handoff: append `handoff_received {task_id, status}`.
  If `status !== "done"`, throw `DriverError` (blocked/failed routing is out
  of scope; state remains `BUILD`, no gate/landing). If `status === "done"`,
  transition `worker_handoff` with
  `handoff {status:"done", schema_valid:true, repair_ok:false}` -> `GATE`
  (D-09).

### Gate

- Run `runGate` with the task worktree, `gateCommand`, `gateCommandId`, gate
  log/seal paths for attempt n. `outcome === "invalid"`, `seal === null`, or a
  seal result other than `pass`/`fail` -> throw `DriverError` (fail closed).
- Upload log and seal artifacts and append
  `gate_sealed {task_id, command_id, tree_hash, result}`.
- Gate pass: transition `gate_pass` with
  `gate {result:"pass", test_integrity:true, tree_match:true,
  orchestrated:true}` -> `VERIFY` (G-01a).
- Gate fail: the driver creates **one** synthetic blocker batch (R1, D-22):
  `[{severity:"blocker", issue:"gate failed: " + gateCommand.join(" "),
  evidence_ref: <seal artifact ref>}]`.
  - If `counters.repair >= 2`: transition `gate_fail` with
    `gate {result:"fail", test_integrity:true, tree_match:true,
    orchestrated:true}` -> `ESCALATE` (G-03 guard `gate_repair_exhausted`);
    return `{outcome:"escalated", finalState:"ESCALATE", gateTree:
    seal.tree_hash, tasks:[]}`; no `run_finished`.
  - Else run the repair path below with `source: "gate"`, blockers = the
    synthetic batch, evidence refs `[sealRef, logRef]`, then transition
    `gate_fail` with `gate {result:"fail", test_integrity:true,
    tree_match:true, orchestrated:true}` -> `REPAIR` (G-02 guard
    `gate_repair_ok`), followed by `repair_ready` -> `BUILD` (G-11 guard
    `repair_counter_lt_2`).

### Repair path (R1–R6)

- Repair counter semantics in the driver: `counters.repair` counts repair
  builds actually started, max 2. On a failure, the driver checks
  `counters.repair < 2` (matching the `repair_ok` guards) before entering
  `REPAIR`; after `REPAIR -> BUILD` (G-11) it increments `counters.repair` by
  1 before dispatching the repair builder. Therefore: 2 repair builds max;
  a third failure goes straight to G-03/G-07 `ESCALATE`. The guards in
  `guards.ts` stay unchanged.
- Before entering `REPAIR`, call
  `input.decide({kind:"repair", event: {task_id: task.id, attempt:
  counters.repair + 1, source: "gate" | "verify", prior_findings: blockers,
  evidence_refs: [...]}, conversation, artifacts, runId})`.
  Log the `decision` ledger event (`kind:"repair"`, `decision_ref`,
  `conversation_seq`). Validate semantically: the decision must be an object
  with `task_id === task.id` and a non-empty string `strategy`; otherwise
  throw `DriverError` (the schema itself is validated by `decide()` in
  production). Use `strategy` in the repair brief `context`.
- R1: one repair brief per batch with **all** blockers in `prior_findings`
  (canonical driver blockers and evidence refs, not rewritten by the model).
- R2: repair brief = builder role, `phase: "repair"`, same task id, same
  acceptance texts/ids, same constraints/paths, same worktree and
  `base_commit`, new tempDir `build-<builderAttempt>`, `attempt:
  builderAttempt` (2 for first repair, 3 for second), `prior_findings` =
  blocker batch, `artifacts` = the evidence artifacts (`{path: ref, sha256,
  kind, description}` entries for gate log/seal or verifier handoff), context
  mentioning repair attempt, strategy and "address only prior_findings and
  direct regressions; do not expand scope". Validate with `renderBrief()`.
  Transition `REPAIR -> BUILD` (G-11), increment `counters.repair`, increment
  builder attempt, append `task_dispatched {task_id, role:"builder",
  attempt: builderAttempt}`, run builder, validate handoff as above, then
  gate again (gate attempt number increments). Repair builder handoffs can
  also enter the SCHEMA_REPAIR path.
- R3/R6 verifier recheck: after a repair build passes the gate, `VERIFY` runs
  the verifier again with the repair batch in the brief's `prior_findings`
  (the verifier charter already defines the blocker-scoped recheck). On this
  recheck the driver computes the normalized verdict:
  - `raw_blockers` = findings with severity `blocker` or `critical`.
  - On a recheck (a prior repair batch exists), only `raw_blockers` whose
    trimmed `issue` equals the trimmed `issue` of a prior blocker remain
    blocking; every other `raw_blockers` finding is advisory (demoted) and
    must not fail the task or extend the repair loop. On the first
    verification (no prior batch), all `raw_blockers` block.
  - `criteria_met`: every acceptance criterion id from the task brief has an
    entry in handoff `criteria` with `status === "pass"`. For each missing or
    non-pass criterion add a synthetic blocker
    `{severity:"blocker", issue:"acceptance criterion <id> not met",
    evidence_ref: <verifier handoff artifact ref>}`; these always block.
  - If `handoff.verdict === "fail"` and after filtering there are no blocking
    findings and every criterion passed, add one synthetic blocker
    `{severity:"blocker", issue:"verifier returned fail without blocking
    findings", evidence_ref: <handoff artifact ref>}` (a binding fail is not
    silently converted to pass).
  - Verdict `pass` is emitted only when `status === "done"`, `verdict ===
    "pass"`, normalized blockers are empty, and `criteria_met` is true.
- Verifier handoff handling:
  - Validate with `validateHandoff` + semantic fields (`role === "verifier"`,
    `task_id`, `run_id`, `constraint_epoch === 0`). Own temp dir per verifier
    attempt `verify-<m>`.
  - Invalid verifier handoff: re-run the verifier with a correction message
    (same temp dir; include validation errors and schema/example paths) using
    the same `handoff_invalid` counter: allow retry while
    `counters.handoff_invalid < 2` (increment after each retry); otherwise
    throw `DriverError` (state stays `VERIFY`, no landing, no new FSM row).
  - Valid verifier handoff: persist canonical JSON (`JSON.stringify(handoff)`)
    as an artifact (`kind:"report"`, `media_type:"application/json"`,
    `producer:"verifier"`, `run_id`, `task_id`) -> `handoffRef`. Append
    `verify_verdict {task_id, verdict: normalized "pass"|"fail"|"blocked",
    handoff_ref: handoffRef}` (normalized verdict as computed above). If
    `handoff.verdict === "blocked"` (or `status === "blocked"`): fail closed
    with `DriverError` containing the blocked reason; no transition (Clarify
    deferred, no `ask_user`; the known limitation is recorded in the handoff).
  - Pass: transition `verify_pass` with `verify {no_blocking_findings:true,
    criteria_met:true, repair_ok:true}` -> `INTEGRATE` (G-05 guard
    `verify_pass_ready`).
  - Fail: if `counters.repair >= 2`, transition `verify_fail` with
    `verify {no_blocking_findings:false, criteria_met, repair_ok:false}` ->
    `ESCALATE` (G-07), return escalated result, no landing, no `run_finished`.
    Otherwise run the repair path with `source: "verify"`, prior_findings =
    the normalized blocking batch (all at once), evidence refs
    `[handoffRef]`; set the pending `lastRepairBatch` for the next verifier
    recheck; transition `verify_fail` with `verify
    {no_blocking_findings:false, criteria_met, repair_ok:true}` -> `REPAIR`
    (G-06), then `repair_ready` -> `BUILD` (G-11), increment repair counter,
    dispatch repair builder as above.

### Verifier brief

- role `verifier`, phase `verify`, same `task_id`, `run_id`, `acceptance_criteria`
  ids/texts/method as the builder brief, constraints, `scope` = allowed paths
  (or `["."]`), `non_goals: []`, `spec_ref`, `worktree`, `base_commit`,
  `temp_dir: <verifyDir>`, `commands`, `requires`, `known_base_failures`,
  `risk`, `profile`, `constraint_epoch: 0`, `attempt: m` (verifier dispatch
  number), `model_resolution {role:"verifier", tier:"review", provider,
  model}` (resolved from input.model like the builder), `permission_profile
  {read:"repo", write:"temp_dir", shell:"allowlist", network:"none",
  secrets:"deny", external_dirs:[verifyDir]}`, `expected_output:
  "verifier_handoff_v1.1"`.
- `gate_ref` = artifact ref of the sealed gate JSON; `gate_command_id` =
  `seal.command_id`. Include the gate log and gate seal artifacts plus the
  baseline log and diff artifact in `artifacts` (artifact_ref entries).
- `diff_ref` = artifact of `git diff <base_commit> <seal.tree_hash>` (UTF-8
  text, `kind:"diff"`, `media_type:"text/x-diff"`, `producer:"driver"`),
  generated from git (not from the builder handoff). `changed_files` =
  `git diff --name-only <base_commit> <seal.tree_hash>` non-empty lines.
- `baseline_test_ref` = artifact ref of the baseline gate log (sealed baseline
  evidence on the task's base commit; in 0.8c2 this becomes the bugfix red
  log).
- `builder_assumptions` / `builder_risks` = builder handoff `assumptions` /
  `risks` arrays.
- Only on a recheck: include `prior_findings` = the repair batch.
- `goal` deterministic, e.g. `Independently verify task <id> against its
  acceptance criteria and sealed gate evidence.`; `context` bounded (task,
  builder status, gate command/result/tree, do not rely on the builder
  summary).
- Verifier message: `Read the verification brief at <briefPath> and follow
  it. Write your Verifier handoff JSON to <handoffPath>.` + when `coreDir`:
  ` It must validate against <coreDir>/schemas/handoff.v1.1.json (with
  <coreDir>/schemas/common.v1.json); an example is at
  <coreDir>/examples/verifier-handoff.valid.json.` + ` Do not modify files
  and do not commit.` (Schema-repair messages include the validation errors
  and same paths.)
- `runRole` request: `{role:"verifier", worktree, tempDir: verifyDir,
  briefPath, handoffPath, message, model: input.model}`.

### Integrate and finish

- `landTask` with `baseCommit`, `verifiedTree: seal.tree_hash`, `taskId:
  task.id`, message `land ${runId} ${task.id}`, `postGate` `{command:
  gateCommand, commandId: gateCommandId}` (same as Direct).
- Transition `integrate_ok` with `integrate {landing_ok:true,
  post_gate_pass:true, repair_ok:false, tasks_remaining:false}` -> `DONE`
  (row I-01b, guard `integrate_ok_direct`). Append
  `run_finished {outcome:"done"}`. Return the result with
  `landedCommit`, `integrationRef`, `gateTree`, and one `tasks` entry.

## Ledger additions (additive only, D-17)

- `events.ts`:
  - `task_dispatched` stays the same shape; replay now permits a re-dispatch
    for an existing task when `attempt` is greater than the stored attempt
    (updates `attempt`, `status: "dispatched"`; keeps `role` builder). Same or
    lower attempt for an existing task remains a `LedgerInvariantError`.
  - Add
    `{ type: "verify_dispatched"; task_id: string; attempt: number }` and
    `{ type: "verify_verdict"; task_id: string; verdict: "pass"|"fail"|"blocked";
    handoff_ref: string }`.
  - Add them to `LEDGER_EVENT_TYPES`; export a verdict list if useful.
- `log.ts`: strict parsing for the new event types (string ids, positive/
  integer attempt, verdict enum, non-empty handoff_ref) and keep all existing
  parsing intact.
- `replay.ts`: handle the new events (both require the task to exist; do not
  alter `TaskState` required fields). Existing logs must replay identically.
- Driver appends `verify_dispatched` before each verifier `runRole` call and
  `verify_verdict` after a valid verifier handoff is persisted. Builder
  re-dispatch on repair appends `task_dispatched` with the new attempt.

## CLI

- `harness run` gains `--mode <direct|feature>` (default `direct`). Validate
  with `choice`; other values error. `feature` calls `runFeature` with the
  same wiring/charter/inputs; print the result JSON and exit 0 on `done`, 1 on
  `escalated` (same as Direct). Update the usage text. Missing
  `OPENCODE_API_KEY` still fails before the run with the key name in stderr.

## Tests (test-first; put the Feature suite in tests/driver-feature.test.ts)

Use fake `decide`/`runRole` and temp git repos like `tests/driver-direct.test.ts`;
no real network/model calls. Build valid builder and verifier handoffs (the
driver validates them). Cover at least:

1. Happy path: triage -> plan (one builder task) -> DISPATCH -> BUILD -> GATE
   (`gate_pass_orchestrated`, G-01a) -> VERIFY (verifier clean-context call,
   read-only role) -> INTEGRATE -> DONE. Assert: `run_started.mode` is
   `"feature"`; exact state sequence/guards; builder then verifier role calls;
   verifier brief validates and contains `gate_ref` (artifact ref of the seal,
   artifact exists and matches the seal), `gate_command_id`, `baseline_test_ref`
   (baseline log artifact exists), `diff_ref`, `changed_files`, acceptance ids,
   builder assumptions/risks, `prior_findings` absent, permission profile,
   `phase: "verify"`, `expected_output`; verifier handoff artifact and
   `verify_verdict` event; gate log/seal/baseline/diff artifacts in the store;
   landing commit/tree on `harness/integration`; main worktree untouched;
   `run_finished {outcome:"done"}`; repair counter untouched.
2. Gate fail -> repair -> gate pass -> verifier pass -> DONE. Assert: decide
   called with kind `"repair"` and the D-22 synthetic blocker
   `{severity:"blocker", issue:"gate failed: <command>", evidence_ref:<seal
   artifact ref>}` (all blockers in one batch); decision event kind repair;
   transitions `GATE -> REPAIR` (G-02) and `REPAIR -> BUILD` (G-11); repair
   brief `phase:"repair"`, `attempt:2`, `prior_findings` = batch, strategy in
   context, artifacts included; `task_dispatched` attempts 1 and 2; landing.
3. Repair exhaustion on gate: gate always fails; two repair builds happen
   (decide repair called twice); third failure goes `GATE -> ESCALATE` (G-03,
   `gate_repair_exhausted`), `outcome:"escalated"`, no landing, no
   `run_finished`, gate attempts 3, repair counter 2.
4. Verifier fail -> repair -> recheck pass. Verifier #1 returns `fail` with a
   blocker finding; assert repair decision event includes that finding and
   evidence ref; verifier #2 brief contains `prior_findings` equal to the
   blocker batch and attempt 2; then `VERIFY -> INTEGRATE`; DONE.
5. R3 new finding on recheck is advisory: verifier #1 fails with blocker A;
   after repair, verifier #2 returns `verdict:"fail"` with a *new* blocker B
   (issue not in prior_findings) and all criteria pass. Assert: task passes,
   lands, DONE, no second repair decision; `verify_verdict` normalized verdict
   `"pass"`; verifier handoff artifact still contains the raw finding.
6. Verify exhaustion: verifier keeps failing with the same blocker; two
   repair builds happen; next failure goes `VERIFY -> ESCALATE` (G-07,
   `verify_repair_exhausted`), no landing, no `run_finished`.
7. Builder handoff SCHEMA_REPAIR: first builder call returns invalid handoff
   (and/or throws `HandoffInvalidError`); driver emits D-13 `BUILD -> BUILD`
   (`handoff_invalid`, `handoff_invalid_lt_2`), re-dispatches builder with a
   correction message carrying the errors and schema/example paths; second
   handoff valid -> continues to DONE. Three invalid handoffs exhaust after 2
   retries: D-14 `BUILD -> ESCALATE` (`handoff_invalid_gte_2`), escalated
   outcome, no verifier call, no landing.
8. Verifier handoff invalid: retry with correction message; valid retry
   proceeds; still invalid after 2 retries throws `DriverError` in state
   `VERIFY` with no landing.
9. Plan contract: `runFeature` rejects a plan task with role `"verifier"` and a
   plan with 2 tasks with `DriverError` before any role call/landing; the
   compiled `plan_decision` schema rejects a task with role `"verifier"`;
   `buildOrchestratorCharter(coreDir)` (charter + schema) tells the
   Orchestrator not to plan verifier tasks and its plan schema excludes
   `"verifier"`.
10. Ledger: re-dispatch with a higher attempt replays and updates attempt/status;
    a duplicate/same attempt for an existing task is still rejected;
    `verify_dispatched`/`verify_verdict` parse and replay (unknown task
    rejected, malformed fields corrupt).
11. CLI: `--help` mentions `--mode`; `--mode feature` with missing
    `OPENCODE_API_KEY` still fails closed with the key name and exit 1;
    invalid mode exits 1 with an error.
12. Existing 399 tests stay green (especially Direct tests and fsm tests).

## Acceptance

- A1 `runFeature` implements the single-task Feature path with G-01a VERIFY,
  G-05/G-06/G-07, G-02/G-03, G-11/G-12 guards, D-13/D-14 and I-01b, using
  the existing table/guards unchanged.
- A2 Verifier runs as role `verifier` with a schema-valid verifier brief and
  read-only permission profile; its handoff is validated, stored as an
  artifact, and recorded via `verify_verdict`.
- A3 Repair R1–R6: one synthetic batch for gate fail (D-22 shape), one repair
  brief with all blockers, RepairDecision before REPAIR, blocker-scoped
  recheck via `prior_findings`, new blockers on recheck demoted to advisory,
  max 2 repair builds then escalate.
- A4 SCHEMA_REPAIR retries invalid handoffs up to 2 times, then escalates
  (builder) or fails closed (verifier); no false success events.
- A5 Plan/charter contract updated (no verifier plan tasks); multi-task and
  non-builder plans rejected fail-closed.
- A6 CLI `--mode` and all tests/typecheck/schema validator pass; no new
  dependencies.
- A7 Only the allowed files changed.

## Constraints

- Test-first: add the failing tests first and report the observed RED before
  implementing.
- Never commit, stage, or push. Never edit outside Scope. Never print secrets.
- Do not change FSM table/guards/actions or `runDirect` behavior.
- Use Bun APIs or `node:` builtins; no new dependencies.
- Keep code consistent with the existing style (strict TS, small helpers,
  fail-closed validation).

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
