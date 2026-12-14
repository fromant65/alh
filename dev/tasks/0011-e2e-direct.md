# Task 0011 — Light e2e: Direct path across FSM, ledger, gate and artifacts

## Goal

One end-to-end test that exercises the vertical slice without the adapter:
drive the FSM table through a full Direct path, record the same events in the
ledger, run a real gate in a temp git repo, store the gate log/seal as
artifacts, and assert that the FSM result and the replayed ledger agree.

## Context

- Modules: `src/fsm/{step,table,types}.ts`, `src/ledger/{log,replay,events}.ts`,
  `src/gate/run.ts`, `src/artifacts/store.ts`, `src/store/paths.ts`.
- The test file is test-only; do not change production code.
- Use `mkdtempSync` + `git init` for a temp repo; clean it up.
- The ledger `state_entered` records `from`/`state`; the FSM `step` is called
  separately and must return the expected row id for each transition.

## Scope (allowed paths)

- `tests/e2e-direct.test.ts` (new)

Do not edit anything else.

## Scenario A — happy path

1. Temp git repo with `src/app.ts` and a test file; `git init`.
2. `runGate` with `["sh", "-c", "true"]`, command id `test.unit`; assert `pass`.
3. Store the gate log and seal files with `ArtifactStore.putFile`; assert the
   refs resolve with `get` and the bytes match.
4. Start ledger run `e2e-happy`; append `run_started`, then drive the FSM:
   - INTAKE + run_start -> TRIAGE (T-01)
   - TRIAGE + triage_decision -> PROFILE (T-03, decision.schema_valid)
   - PROFILE + profile_ok -> PLAN (T-05b, matches_task, ambiguity_target=high)
   - PLAN + plan_ready -> DISPATCH (P-01, valid + deps_ok, no design)
   - DISPATCH + task_ready -> BUILD (D-01, ready/deps/role/profile)
   - BUILD + worker_handoff -> GATE (D-09, done + schema_valid)
   - GATE + gate_pass -> INTEGRATE (G-01b, test_integrity + tree_match,
     orchestrated=false)
   - INTEGRATE + integrate_ok -> DONE (I-01, landing_ok + post_gate_pass)
   - DONE + run_finished -> terminal (X-15)
5. Append the matching ledger events: `state_entered` for each transition,
   `task_dispatched`, `handoff_received`, `gate_sealed` using the real seal
   values, and `run_finished`.
6. Assert: every `step` returned the expected row id; `replay` yields the same
   final state (`DONE`, outcome done, task gate result pass); the seal
   `tree_hash` equals a fresh `gitTreeHash` of the repo.

## Scenario B — gate fail, repair, exhaustion

1. Second run `e2e-repair`; same repo (or a fresh one) with a failing gate:
   `["sh", "-c", "exit 1"]` -> `fail`.
2. Drive: INTAKE..GATE as above, then:
   - GATE + gate_fail -> REPAIR (G-02, repair_ok)
   - REPAIR + repair_ready -> BUILD (G-11, counter.repair=0)
   - BUILD + worker_handoff -> GATE (D-09)
   - GATE + gate_fail -> REPAIR (G-02, counter.repair=1)
   - REPAIR + repair_exhausted -> ESCALATE (G-12, counter.repair=2)
3. Append the ledger events and assert the final state is `ESCALATE` in both the
   FSM result and the replay; the sealed gate result is `fail`.

## Acceptance

- A1 Scenario A drives all nine transitions, each with its expected row id, and
  ends at `DONE`; the ledger replay ends at `DONE` with outcome `done`.
- A2 The happy-path gate seal `tree_hash` equals a fresh `gitTreeHash`; the
  stored log/seal artifacts resolve and their bytes match the files.
- A3 Scenario B ends at `ESCALATE` in both FSM and replay; the sealed result is
  `fail`; the repair counter reaches 2.
- A4 The test is deterministic: no wall-clock assertions, no ordering by map
  iteration, temp dirs removed.
- A5 `bun test` and `bun run typecheck` pass; no new dependencies.
- A6 Only `tests/e2e-direct.test.ts` is added.

## Constraints

- Test-first does not apply (this is the test), but the test must fail if a row
  id, the final state, or the tree hash is wrong; do not assert only that calls
  did not throw.
- Never commit, stage, or push.
- Bun APIs or `node:` builtins only.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
bun test
bun run typecheck
```

## Handoff

Same format as task 0001.
