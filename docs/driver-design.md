# Driver design — six decisions

> **Status: superseded (historical).** The driver, FSM, Go Orchestrator,
> adapter, and brief contracts described here were retired in dev-0043
> (`843d707`) by D-30/D-31. Current architecture and handoff:
> `docs/NEXT-SESSION.md` and `docs/OPEN-DECISIONS.md` (D-30, D-31).

Status: decided 2026-12-14 (D-16..D-21). This document is the implementation
contract for the driver; the specs remain authoritative where they disagree.

## 1. Artifact store (D-16)

- Content-addressed: `<git-common-dir>/harness/artifacts/sha256/<first2>/<hex>`
  plus a sidecar `<hex>.json`.
- Sidecar: `{version, sha256, bytes, kind, media_type, created_at, producer,
  run_id?, task_id?}`.
- Ref: `artifact://sha256/<hex>`; `artifact_ref.sha256` is the same value.
- Write: temp file + fsync + rename in the same directory; if the blob exists,
  reuse it (dedupe). Fsync the directory after rename.
- API: `putFile(path, meta)`, `putBytes(bytes, meta)`, `get(ref)`, `stat(ref)`.
- GC is deferred: a future `harness gc` marks from ledger refs and gate refs,
  then prunes unreferenced blobs. Fase 0 never deletes.

## 2. Ledger events (D-17)

- Keep the typed discriminated union. Do not adopt a generic `payload: unknown`.
- Extend `state_entered` with `{ event, guard, actor, task_id? }` so the log
  records *why* the FSM moved. `state` = `state_after`, `from` = `state_before`.
- Add events per slice. The driver slice adds `decision`, `human_requested`,
  `human_resolved`; later states add theirs.
- Large payloads travel by reference: `handoff_ref`, `seal_ref`, `decision_ref`.
  Small fields stay inline.
- Evolution rule: adding a type or an optional field is non-breaking; changing
  or removing a field is breaking and needs `v:2` or a new type. Old logs must
  keep replaying.

## 3. FSM table (D-18)

- `src/fsm/table.ts`: `Row = {id, from, event, guard, action, to}`, typed
  `as const satisfies readonly Row[]`. `id` matches the spec (`G-01`, `D-09`,
  `X-16`).
- `src/fsm/guards.ts`: pure `Record<GuardId, (ctx) => boolean>`.
- `src/fsm/actions.ts`: action descriptors (`seal_gate`, `dispatch`,
  `escalate`, ...); the driver executes them, `step` does no I/O.
- `step(state, event, ctx)`: filter by `from/event`, evaluate guards in table
  order, require exactly one match. Zero → `no_transition`; two →
  `ambiguous_transition`.
- `origin` returns for `PAUSED`; `terminal` targets for DONE/FAILED/ABORTED.
- Tests: enum completeness, `(from,event,guard)` uniqueness, table-driven
  transitions, guard units, determinism, replay.

## 4. Orchestrator conversation (D-19)

- `<run>/conversation.jsonl`, append-only:
  `{seq, role, content, kind: seed|event|decision, ref?, ts}`.
- Seed: pure `buildSeed(ledger, charter, repo)`; canonical JSON (sorted keys, no
  timestamps, no dynamic counters); versioned format. Same inputs → same bytes,
  so the provider prefix cache hits.
- Order: append the user event before the API call; append the assistant
  decision after it validates. A crash between them leaves a pending user
  message; resume retries with the idempotency key.
- The ledger records `decision {kind, decision_ref, conversation_seq}`; the
  decision artifact is the validated JSON.
- Recovery: rebuild the seed from the ledger and re-append stored decisions. If
  a decision artifact is missing, fail closed to `PAUSED`/`ESCALATE`.
- Compaction (milestone 1.5): `compaction_applied {generation, range,
  summary_ref}` tombstone; open `conversation.<gen+1>.jsonl` with the summary +
  tail; never rewrite the old prefix.

## 5. Adapter (D-20)

- CLI-first: `opencode run --standalone --format json` behind `runRole(brief)`.
- Handoff at `temp_dir/handoff.json` (`handoff_path` in the brief). The adapter
  reads it, validates the schema, and copies it to the artifact store. A missing
  or invalid handoff is `handoff_invalid` → one `SCHEMA_REPAIR`.
- One generated OpenCode agent per role (`harness-builder`, `harness-verifier`,
  `harness-researcher`, `harness-architect`) with `steps = max_steps`, model,
  variant and permissions. Never `--auto`.
- `--standalone` per role run: the private server starts inside the CLI and
  loads the per-run config fragment via `OPENCODE_CONFIG_CONTENT`. There is no
  shared-service dependency for role execution (the background service ignores
  per-run config).
- Verify the effective model and usage from the OpenCode session DB
  (`session_v2` in `opencode.db`) after parsing the JSONL `sessionID`; fail
  closed if the row is missing/unreadable or the model/agent does not match
  (strip `#variant` for model comparison). The DB is authoritative for usage;
  JSONL has no model field.
- Model ids are the real OpenCode ids: `strata/strata-qwen4-1m` and
  `strata/strata-qwen4-256k-p4`.

## 6. Brief producer (D-21)

- The Orchestrator decides what; the driver renders the brief:
  `renderBrief(plan, policy, artifacts, repo)` is pure and golden-tested.
- `spec_ref`: the driver persists the user request or benchmark manifest as an
  artifact at run start and passes the URI in the seed. The Orchestrator
  references it; it does not invent it.
- `spec_ref` holds the verbatim user request/spec artifact. The Orchestrator
  may paraphrase plan `acceptance_criteria[].text`; the driver does not
  enforce substring matching against the spec (D-28). The `missingVerbatim`
  helper remains available but is not a dispatch gate. Constraints from the
  user input are carried verbatim into the brief.
- Render order: `goal`, `acceptance`, `constraints`, `allowed_paths`, `spec_ref`
  and artifacts, single next action last.
- `known_base_failures`: the harness runs the prescribed commands on the base
  commit once per `(base_commit, command_id, env_hash)` and caches the result.
  If the baseline cannot run, the brief records `unknown` and those failures
  cannot become blockers.

## Module layout

```
src/artifacts/store.ts
src/fsm/{states,events,table,guards,actions,step}.ts
src/orchestrator/{seed,conversation,decide}.ts
src/adapter/opencode.ts
src/brief/{render,verbatim,baseline}.ts
src/driver/{run,dispatch,gate}.ts
```

## First slices

Status (2026-12-19): 0.3, 0.4 (a/b1/b2/c), 0.5a/b/c, 0.6a/b/c, 0.7a/b,
0.8a/b/c1/c2/d and 0.8e/f/g/h (D-23..D-29) are integrated. **Real runs
verified**: Direct with Strata local (`real-e2e-5`/`real-e2e-6`); Feature
(`real-feature-2`), Bugfix (`real-bugfix-1`) and Advisory
(`real-advisory-1`) with the real Go Orchestrator and/or GPU-only worker
`llama/muse-glimmer-1.5` (`dev/probes/0022-driver-e2e.md`,
`dev/probes/0038-real-feature-bugfix-smoke.md`). FSM has 99 rows (Direct,
Feature, Bugfix, ADVISORY); `runDirect` stays Direct-only with gate repair,
`runFeature` covers multi-task Feature plans with deps through VERIFY +
repair, `runBugfix` adds sealed REPRODUCE before BUILD,
`researcher`/`architect` plan tasks run through the read-only `ADVISORY`
path, and the pre-plan Clarify flow uses a pluggable `ClarifyChannel`
(interactive terminal or scripted `--answers`). Adapter config uses OpenCode
V2 agents/permissions and architect writes only its temp_dir. Still open:
TUI spec, OpenCode V2 setup, Docker evaluator, benchmark, later Clarify
triggers requiring replan (`G-09`/`D-08a`).

1. ✅ **0.3 Artifact store**: put/get/stat, dedupe, atomic write, sidecar; tests.
2. ✅ **0.4 FSM table**: 95 rows across Direct, Feature and Reproduce/Bugfix;
   guards/actions/step; table tests.
3. ✅ **0.5 Orchestrator**: deterministic seed, conversation log, decide with
   Ajv validation, one repair, decision event; real Go client with bundled
   schemas and usage.
4. ✅ **0.6 Adapter + landing**: per-role agents, `--standalone` run, handoff
   validation, session model/usage verification; project lock, integration
   land, publish.
5. ✅ **0.7 Brief**: spec artifact, verbatim check, ordered renderer with
   validation, cached baseline gate.
6. ✅ **0.8 Driver**: `runDirect`, real wiring, `harness run`; e2e probe DONE
   with local model, real gate and landing. ✅ **0.8c1a**: `runFeature`
   single-task with VERIFY (read-only verifier), repair R1–R6, synthetic gate
   blockers, `SCHEMA_REPAIR`, verification artifacts and verify ledger events;
   plan contract excludes verifier tasks. ✅ **0.8c1b**: multi-task Feature
   plans with deps, deterministic ready order, per-task worktrees/landings
   (`I-01a`/`I-01b`), partial escalation. ✅ **0.8c2**: `runBugfix` /
   `--mode bugfix`, sealed `REPRODUCE` red log on a clean base worktree
   (`D-02`/`D-06`/`D-07`/`D-08b`), `baseline_test_ref` wired into builder and
   verifier briefs, `reproduce_dispatched`/`reproduce_sealed` ledger events.
   Assumption TODO-55: sealed failure on base+repro means reproduced;
   compile/setup failures are not distinguished yet. ✅ **0.8d (D-23)**:
   `researcher`/`architect` plan tasks run through `ADVISORY` in a detached
   harness worktree with a schema-valid read-only brief, no baseline/gate/
   verify/landing; handoffs become artifacts passed to direct dependents'
   `artifacts`; `runFeature`/`runBugfix` results expose `advisories`, and
   all-read-only plans close via `D-03b` -> `DONE`. ✅ **0.8e (D-24/D-25)**:
   per-task verify ceiling (3, reset per task, fail closed); Clarify channel
   (`ClarifyChannel`: terminal + scripted `--answers`) wired to triage
   `ambiguity_target` and `C-01..C-07`, with `constraint_epoch_changed` and
   epoch propagation into briefs/handoffs. Later Clarify triggers that need
   replanning (`G-09` ambiguity, `D-08a`) remain pending. ✅ **0.8f (D-26)**:
   no default role timeout in the adapter (optional `--role-timeout-ms`);
   real Feature/Bugfix smoke passed with Go Orchestrator + GPU-only Muse
   Glimmer. ✅ **0.8g (D-27)**: generated agent config uses OpenCode V2
   `agents`/`system`/ordered `permissions`; architect can edit only its
   `temp_dir` (handoff), shell/subagent still denied; researcher + architect
   real advisory smoke passed. ✅ **0.8h (D-28/D-29)**: D-21 amended (no
   verbatim substring gate on plan acceptance; spec_ref keeps the verbatim
   request); Direct gate failure repair loop R1–R6 (`G-02`/`G-11`/`G-03`,
   synthetic blocker batch, RepairDecision, repair brief with gate
   artifacts, max 2 repair builds).

## Open questions for implementation

- Exact `opencode run --format json` fields (session id, effective model, usage);
  verify in 0.6 and fail closed if absent.
- Agent config generation: global vs project config; how the harness owns it.
- Baseline gate cost and when to reuse a cached baseline across runs.
- Verbatim check normalization: whitespace and line wrapping; substring is the
  baseline, normalization rules must be explicit.
