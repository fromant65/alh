# Task 0030 — Driver 0.8c2: Bugfix run and REPRODUCE state

## Goal

Add the Bugfix driver path: `runBugfix(input)` (and CLI `--mode bugfix`) runs
the multi-task Feature engine with every plan task treated as `class: "bugfix"`,
and before `BUILD` each task goes through the FSM `REPRODUCE` state:

- `DISPATCH + task_ready` with an unreproduced bugfix task goes to `REPRODUCE`
  (`D-02`, guard `task_bugfix_unreproduced`).
- In `REPRODUCE`, a clean-context Builder writes the reproduction test (no
  production fix). The harness copies the task-worktree changes onto a clean
  base-commit worktree, runs the task gate command there, and seals the run.
  A failing run (`seal.result === "fail"`) is the sealed red log; the task is
  marked reproduced and `D-06` returns `REPRODUCE -> DISPATCH`.
- The next `DISPATCH` dispatch has `reproduced: true` and goes to `BUILD`
  (`D-01`).
- A run that passes on base (or has no reproduction changes) is
  `not_reproduced`: retry once while attempts `< 2` (`D-07`), then `ESCALATE`
  (`D-08b`). Clarify is deferred (D-22), so the driver always passes
  `ambiguous: false` and never enters `CLARIFY`.
- After reproduction, the existing Feature flow (`BUILD -> GATE -> VERIFY ->
  REPAIR? -> INTEGRATE -> DISPATCH/DONE`) runs with the sealed red log as
  `baseline_test_ref` in builder and verifier briefs.

## Context

Read first:

- `docs/fsm-spec.md` §3.4 (D-02, D-06, D-07, D-08a/D-08b), §3.5.1 R4–R6, §7
  template matrix, §14 decision 4.
- `docs/OPEN-DECISIONS.md` D-06 (`baseline_test_ref` = sealed red log on base),
  D-22 (Clarify deferred), D-17 (additive ledger events).
- `core/schemas/task-brief.v1.1.json` (builder briefs; `baseline_test_ref` is
  an allowed property; verifier briefs require it), `core/schemas/handoff.v1.1.json`.
- `src/driver/feature.ts` (read all of it). It already has: `runFeature` with
  multi-task plan graph validation, per-task worktree/base/baseline, per-task
  state reset with run-global counters, builder schema loop, gate/verify/repair
  R1–R6, landing chain (`I-01a`/`I-01b`), result types (`FeatureRunResult`).
- `src/gate/{run,seal,tree}.ts`: `runGate` seals pass/fail/invalid on a
  worktree (dirty or clean) using git tree hashes; `gitTreeHash(worktree)`
  gives the worktree tree; `runBaseline` is in `src/brief/baseline.ts`.
- `src/ledger/{events,log,replay}.ts`: events are strict-parsed and folded by
  replay. `task_dispatched` for an existing task requires a higher attempt.
- `src/cli.ts`: `--mode <direct|feature>` calls `runFeature` for feature.
- `core/charters/builder.md` already states: for bug fixes the reproduction
  test must fail on the base commit; the harness runs it on a clean base
  worktree and seals the red log.
- `core/schemas/task-brief.v1.1.json` has no `reproduce` phase value; do NOT
  change the schema. Use `phase: "implement"` for the repro brief and make the
  `goal`/`context` explicitly say this is the REPRODUCE step.
- TODO-55 (docs/runtime-spec.md) leaves the exact `not_reproduced` criterion
  open (test passes vs compile/setup failure). For this slice define:
  `reproduced = true` iff the sealed gate run on the clean base worktree with
  the reproduction changes applied has `result: "fail"`; any other failure
  cause is out of scope (the builder brief requires a behavioral failing test
  and the Verifier reads the sealed red log). Record this as an assumption in
  the handoff; do not add language-specific parsers.

## Scope (allowed paths)

- `src/driver/feature.ts` (generalize the internal engine; keep `runFeature`
  behavior and all existing Feature tests identical; export `runBugfix`)
- `src/ledger/events.ts`
- `src/ledger/log.ts`
- `src/ledger/replay.ts`
- `src/cli.ts`
- `tests/driver-bugfix.test.ts` (new)
- `tests/ledger.test.ts` (additive tests)
- `tests/cli-run.test.ts` (additive tests only)

Do not edit anything else. Do not edit `tests/driver-feature.test.ts`,
`src/fsm/**`, schemas, charters, docs, package files. If an out-of-scope test
needs a change, report it instead.

## Public API

In `src/driver/feature.ts`:

```ts
export async function runBugfix(input: DirectRunInput): Promise<FeatureRunResult>;
```

- Implement via an internal engine parameterized by
  `mode: "feature" | "bugfix"` (e.g. `runFeature(input)` calls the engine with
  `"feature"`, `runBugfix(input)` with `"bugfix"`). Keep the exported
  `runFeature` signature and behavior unchanged (all 424 existing tests must
  stay green).
- `runBugfix` sets `run_started.mode = "bugfix"` and treats every plan task as
  task class `"bugfix"`. Triage/plan parsing, multi-task graph validation,
  ready order, per-task worktrees/base, landing chain, counters and result
  shape are the same as Feature.
- CLI `--mode <direct|feature|bugfix>`: `bugfix` calls `runBugfix`; update the
  usage text.

## REPRODUCE behavior (per task, before BUILD)

The task worktree and baseline gate are prepared once when the task is
selected (as now). Then, in `bugfix` mode only:

1. Transition `DISPATCH -> REPRODUCE`:
   - Emit `task_ready` from `DISPATCH` with task context
     `{ready:true, deps_ok:true, role_tier_ok:true, profile_ok:true,
     class:"bugfix", reproduced:false}`. Row `D-02` (guard
     `task_bugfix_unreproduced`) is the only match.
   - `reproAttempt` starts at 0 for each task.
2. Repro loop:
   - Increment `reproAttempt` (1, then 2).
   - Repro temp dir: `<taskDir>/repro-<attempt>/` with `brief.json` and
     `handoff.json`; the builder runs with `role: "builder"`,
     `tempDir: <taskDir>/repro-<attempt>`, `worktree` = the task worktree,
     `model: input.model`.
   - Reproduction brief (validate with `renderBrief()`): standard builder brief
     fields, `phase: "implement"`, `attempt: reproAttempt`,
     `acceptance_criteria` same ids/texts as the task, `constraints`,
     `allowed_paths`/`scope`, `spec_ref`, `worktree`, `base_commit` = task
     base commit, `temp_dir` = repro dir, `commands`, `requires`,
     `known_base_failures` from the task baseline, `risk`, `profile`,
     `constraint_epoch: 0`, builder `model_resolution` and
     `permission_profile` with `external_dirs: [reproDir]`,
     `expected_output: "builder_handoff_v1.1"`.
     - `goal`: `Write a failing reproduction test for: <input.goal>` (bounded
       to the brief's maxLength; truncate only if over 1000 chars).
     - `context`: clearly state REPRODUCE: write/update ONLY the reproduction
       test so it fails on the unmodified base commit; do not implement the
       fix; the harness copies the worktree changes to a clean base-commit
       worktree and runs the task commands there. On attempt 2, say the
       previous reproduction did not fail on base and include the previous
       reproduction log artifact in `artifacts` with a description.
     - Builder message: same standard builder message pattern as existing
       builder calls (brief path, handoff path, schema/example when `coreDir`
       is set, `Do not commit.`).
   - Append `reproduce_dispatched {task_id, attempt: reproAttempt}` before
     calling `runRole`.
   - Validate the returned handoff with `validateHandoff` + semantic fields
     (`role === "builder"`, `task_id === task.id`, `run_id === input.runId`,
     `constraint_epoch === 0`) and handle `HandoffInvalidError` from the
     runner. Invalid repro handoff: do not transition an FSM row (the table
     has none in `REPRODUCE`); retry the repro builder with a correction
     message (same tempDir/brief/handoff) while `counters.handoff_invalid < 2`
     (increment the counter per retry); when exhausted throw `DriverError`
     leaving the run in `REPRODUCE` with no landing. A schema-valid handoff
     with `status !== "done"` throws `DriverError` leaving state `REPRODUCE`.
   - Clean base worktree: create a fresh detached worktree for this attempt at
     `<worktreeRoot>/<pid>/repro/<runId>/<taskId>-attempt-<reproAttempt>`
     (`git worktree add --detach <path> <taskBaseCommit>`; create parent
     dirs). Get the task worktree tree with `gitTreeHash(worktree)` and the
     patch with `git diff <taskBaseCommit> <taskTree>` (raw UTF-8; same helper
     style as the diff artifact). Write the patch under the repro temp dir.
     - Empty patch (no changes): treat as `not_reproduced` without running the
       gate (no seal/log artifacts for that attempt).
     - Non-empty patch: apply it in the clean worktree with
       `git apply --whitespace=nowarn <patchFile>`. Apply failure -> throw
       `DriverError` (fail closed).
   - Run the harness gate on the clean repro worktree:
     `runGate({worktree: reproWt, command: input.gateCommand, commandId:
     input.gateCommandId, logPath: <taskDir>/repro-<attempt>.log,
     sealPath: <taskDir>/repro-<attempt>.seal.json})`.
     - `outcome === "invalid"`, `seal === null`, or non pass/fail result ->
       throw `DriverError` (fail closed).
     - Upload the log (`kind:"log"`, `media_type:"text/plain"`,
       `producer:"gate"`, `run_id`, `task_id`) and seal
       (`kind:"report"`, `media_type:"application/json"`, `producer:"gate"`,
       `run_id`, `task_id`) to the artifact store for both results.
     - Append `reproduce_sealed {task_id, attempt, command_id:
       seal.command_id, tree_hash: seal.tree_hash, result: seal.result}`.
   - If `seal.result === "fail"` (red):
     - Save the red log artifact ref, red seal artifact ref and
       `seal.tree_hash` for this task (`baseline_test_ref` = **red log
       artifact ref**; include the red seal artifact alongside it).
     - Transition `reproduced` from `REPRODUCE` with `reproduce
       {reproduced:true, test_fails_on_base:true, attempts: reproAttempt,
       ambiguous:false}` -> row `D-06` -> `DISPATCH` (guard
       `reproduced_on_base`).
     - Break the repro loop and implement the normal `DISPATCH -> BUILD`
       dispatch for the same task: transition `task_ready` from `DISPATCH`
       with task context `{ready:true, deps_ok:true, role_tier_ok:true,
       profile_ok:true, class:"bugfix", reproduced:true}` -> row `D-01`
       (guard `task_ready`) -> `BUILD`; append `task_dispatched {task_id,
       role:"builder", attempt:1}`; then run the existing build/gate/verify/
       integrate flow. Do not recreate the worktree or rerun baseline.
   - If `seal.result === "pass"` (or empty patch): not reproduced.
     - If `reproAttempt < 2`: transition `not_reproduced` from `REPRODUCE`
       with `reproduce {reproduced:false, test_fails_on_base:false, attempts:
       reproAttempt, ambiguous:false}` -> row `D-07` (guard
       `reproduce_attempts_lt_2`) -> `REPRODUCE`; continue the loop for the
       next attempt (do not return to `DISPATCH`).
     - If `reproAttempt >= 2`: transition `not_reproduced` from `REPRODUCE`
       with the same context (attempts = 2, ambiguous:false) -> row `D-08b`
       (guard `reproduce_attempts_gte_2_not_ambiguous`) -> `ESCALATE`; return
       the escalated result (`outcome:"escalated"`, `finalState:"ESCALATE"`,
       `taskId`, `tasks` = tasks landed so far, no `run_finished`, no
       landing of this task). Never enter `CLARIFY` (Clarify deferred, D-22).
3. Counters stay run-global; reproduction attempts are local per task
   (`reproAttempt` resets to 0 for the next task).

## Bugfix briefs after reproduction

For the rest of the task flow (BUILD, REPAIR, VERIFY and rechecks), the task's
reproduction evidence must travel in the briefs:

- Builder briefs (initial and repair) for a bugfix task:
  - include `baseline_test_ref: <red log artifact ref>`;
  - include the red log and red seal artifacts as `artifacts` entries
    (`{path, sha256, kind, description}`; repair briefs keep both their
    existing evidence artifacts and these);
  - initial builder `context` notes that the reproduction test is already in
    the worktree and failed in the sealed base run, so implement the fix and
    keep the reproduction test (bounded to the brief maxLength; keep context
    concise).
- Verifier briefs (initial and rechecks) for a bugfix task:
  - `baseline_test_ref` = red log artifact ref (NOT the baseline gate log);
  - include the red log and red seal artifacts in `artifacts` alongside the
    usual gate log/seal and diff entries;
  - `known_base_failures` still comes from the task baseline gate.
- Feature mode (no bugfix): briefs, behavior and tests remain byte-identical
  to today (the existing Feature tests assert this).

## Ledger additions (additive only, D-17)

- `events.ts`:
  - `{ type: "reproduce_dispatched"; task_id: string; attempt: number }`
  - `{ type: "reproduce_sealed"; task_id: string; attempt: number;
    command_id: string; tree_hash: string; result: GateResult }`
  - Add both to `LEDGER_EVENT_TYPES`.
- `log.ts`: strict parsing (non-empty strings, integer attempt >= 1, result
  in `GATE_RESULTS`); existing parsing unchanged.
- `replay.ts`: handle both events. Reproduction events happen before the
  task's first `task_dispatched`, so they do not require `state.tasks` to
  contain the task and do not mutate `TaskState`; just accept them (no
  invariant error). Existing logs replay identically.
- Driver appends `reproduce_dispatched` before each repro `runRole` call and
  `reproduce_sealed` after each sealed repro gate run.

## Tests (test-first; new tests/driver-bugfix.test.ts)

Use fake `decide`/`runRole` and temp git repos like `tests/driver-feature.test.ts`
(no real model/network calls). The fake repro builder writes a test file in the
task worktree and returns a valid builder handoff; the fake build builder
writes the fix and a valid handoff; the fake verifier returns a valid verifier
handoff. A practical fixture: base repo has `src/bug.txt` containing `broken\n`;
repro test `tests/repro.sh` is `grep -qx fixed src/bug.txt` (exits 1 on base,
passes after the fix); gate command `["sh","-c","sh tests/repro.sh"]`.
Cover at least:

1. Happy path: triage/plan one builder task -> DISPATCH -> REPRODUCE (D-02,
   guard `task_bugfix_unreproduced`) -> harness red seal on clean base
   worktree (`reproduce_sealed` result fail, log/seal artifacts exist and match
   files, `baseline_test_ref` points to the red log artifact) -> D-06
   `reproduced` -> DISPATCH -> D-01 `task_ready` (reproduced true) -> BUILD ->
   GATE -> VERIFY -> INTEGRATE -> DONE. Assert exact state/guard sequence,
   role call order (repro builder, build builder, verifier), messages/briefs,
   red log/seal artifacts, builder and verifier briefs carry `baseline_test_ref`
   (red log) and red artifacts, verifier brief `baseline_test_ref` is the red
   log ref, gate/verify evidence, landing commit/tree contains fix + repro
   test, main worktree untouched, `run_finished done`, `run_started.mode` is
   `"bugfix"`.
2. Not reproduced on attempt 1, red on attempt 2: attempt 1 repro test passes
   on base (`exit 0`) -> `reproduce_sealed` pass -> D-07 `not_reproduced`
   (`REPRODUCE -> REPRODUCE`, guard `reproduce_attempts_lt_2`) -> attempt 2
   red -> D-06 -> BUILD -> ... -> DONE. Assert two `reproduce_dispatched`
   attempts 1 and 2, two `reproduce_sealed` results `["pass","fail"]`, task
   worktree changes from attempt 2 applied to the fresh clean base worktree,
   no `task_dispatched` before reproduction succeeds.
3. Not reproduced twice -> D-08b ESCALATE: both attempts pass on base -> D-07
   then D-08b (`reproduce_attempts_gte_2_not_ambiguous`) -> `ESCALATE`;
   `outcome:"escalated"`, `finalState:"ESCALATE"`, `tasks: []`, no verifier
   call, no landing, no `run_finished`; `ambiguous` never true / no `CLARIFY`.
4. Bugfix repair keeps red evidence: build gate fails once -> repair brief
   still has `baseline_test_ref` = red log ref and red artifacts; repair
   builds fix; gate passes; verifier pass -> DONE.
5. Multi-task bugfix (two independent bugfix tasks, optionally second dep on
   first): each task reproduces before its own BUILD with its own red log/seal
   artifacts; second task base includes first landed change; both land; state
   path includes REPRODUCE before BUILD per task; per-task repro attempts
   reset.
6. Invalid repro handoff is retried with the schema correction message while
   `handoff_invalid < 2`, then a valid handoff proceeds; exhausted retries
   throw `DriverError` in `REPRODUCE`.
7. Ledger: `reproduce_dispatched`/`reproduce_sealed` parse/roundtrip/malformed
   cases and replay no-op with events before `task_dispatched`.
8. CLI: `--mode bugfix` with missing `OPENCODE_API_KEY` fails closed with the
   key name and exit 1; `--help`/usage mentions the three modes.
9. All existing 424 tests stay green (especially Feature and Direct).

## Acceptance

- A1 `runBugfix` + CLI `--mode bugfix`: multi-task plan engine with every task
  class `bugfix`; `runFeature` behavior unchanged.
- A2 `REPRODUCE` runs before `BUILD` per unreproduced task: D-02 -> builder
  repro brief -> harness gate on clean base worktree with repro changes ->
  sealed red/green log + artifacts -> D-06 or D-07/D-08b.
- A3 Reproduced requires a sealed `fail` on base; `not_reproduced` retries
  once then escalates via D-08b (`ambiguous:false`, no CLARIFY).
- A4 `baseline_test_ref` in bugfix builder/verifier briefs is the sealed red
  log artifact ref; red log/seal artifacts travel in briefs; repair preserves
  them.
- A5 Ledger has `reproduce_dispatched`/`reproduce_sealed` strict parsing and
  replay support; existing logs replay unchanged.
- A6 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass;
  no new deps.
- A7 Only the allowed files changed.

## Constraints

- Test-first: add failing tests first and record the observed RED.
- Never commit, stage, or push. Never edit outside Scope. Never print secrets.
- Do not change FSM table/guards/actions, schemas, charters or docs.
- Keep `runFeature` behavior identical (all existing tests green unchanged).
- Use Bun APIs or `node:` builtins; no new dependencies.
- Include the TODO-55 assumption in the handoff risks/summary.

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
