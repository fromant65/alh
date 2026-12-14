# Task 0021 — Driver loop: Direct run with fakes + real gate/landing (0.8a)

## Goal

Wire one Direct run end to end: seed and conversation, triage/plan decisions
(injected), task worktree and brief, a role runner (injected), a real gate, real
integration landing, and a ledger that records every transition with why
(event/guard/actor). Fake decisions and runner in tests; real git, gate and
landing.

## Context

- Decision: `docs/driver-design.md` §4/§6; D-17 (ledger transition metadata),
  D-21 (brief).
- Existing modules: `src/fsm/*`, `src/ledger/*`, `src/artifacts/store.ts`,
  `src/orchestrator/{seed,conversation,decide}.ts`, `src/brief/{render,spec}.ts`,
  `src/gate/run.ts`, `src/landing/land.ts`, `src/store/paths.ts`.
- The real Go client and OpenCode runner are wired in 0.8b; this slice injects
  `decide` and `runRole`.
- First slice path: INTAKE -> TRIAGE -> PROFILE -> PLAN -> DISPATCH -> BUILD ->
  GATE -> INTEGRATE -> DONE. A gate failure goes to ESCALATE (repair is 0.8b),
  using the FSM row G-03 with `repair_ok=false`.

## Scope (allowed paths)

- `src/ledger/events.ts`
- `src/ledger/log.ts`
- `src/ledger/replay.ts`
- `src/store/paths.ts` (add `projectId(cwd)` only)
- `src/driver/run.ts` (new)
- `tests/driver-direct.test.ts` (new)
- `tests/ledger.test.ts` (extend for transition metadata)

Do not edit anything else.

## Ledger transition metadata (D-17)

Extend `state_entered` with optional `event: FsmEvent`, `guard: string`,
`actor: "driver" | "worker" | "verifier" | "orchestrator"`, `task_id?: string`.
Older logs without them still replay.

- `parseEventLine` validates the optional fields against `FSM_EVENTS` and the
  actor enum.
- `RunState` gains
  `last_transition: { from: FsmState | null; to: FsmState; event?: string;
  guard?: string; actor?: string; task_id?: string } | null`.
  Replay sets it on every `state_entered`; old logs produce
  `{from, to}` only.

## Driver API

```ts
// src/driver/run.ts
import type { ConversationLog } from "../orchestrator/conversation";
import type { ArtifactStore } from "../artifacts/store";

export type DecisionKind = "triage" | "plan";

export interface DecideRequest {
  kind: DecisionKind;
  event: unknown;
  conversation: ConversationLog;
  artifacts: ArtifactStore;
  runId: string;
}
export type DecideFn = (input: DecideRequest) => Promise<{
  decision: unknown;
  decisionRef: string;
  conversationSeq: number;
}>;

export interface RoleRunRequest {
  role: "builder" | "verifier" | "researcher" | "architect";
  worktree: string;
  tempDir: string;
  briefPath: string;
  handoffPath: string;
  message: string;
  model: string;
}
export type RunRoleFn = (input: RoleRunRequest) => Promise<{
  handoff: Record<string, unknown>;
}>;

export interface DirectRunInput {
  projectRoot: string;
  storeRoot: string;
  worktreeRoot: string;
  runId: string;
  goal: string;
  requestText: string;          // persisted as spec_ref
  constraints: readonly string[];
  charter: string;              // Orchestrator system prompt
  model: string;                // e.g. strata/strata-qwen4-1m
  risk: "low" | "medium";
  profile: "1m" | "p4-256k" | "current";
  requires: { min_context_tokens: number; slots: number; tool_calling: boolean };
  commands: Array<{ id: string; cmd: string; cwd: string; timeout_s: number }>;
  gateCommand: string[];
  gateCommandId: string;
  decide: DecideFn;
  runRole: RunRoleFn;
  baseCommit?: string;          // default HEAD
  branch?: string;              // default current branch (for the seed)
}
export interface DirectRunResult {
  runId: string;
  outcome: "done" | "escalated";
  finalState: FsmState;
  landedCommit?: string;
  integrationRef?: string;
  gateTree?: string;
}
export async function runDirect(input: DirectRunInput): Promise<DirectRunResult>;
```

## Flow

1. Resolve `projectRoot` absolute; `baseCommit = input.baseCommit ?? git rev-parse
   HEAD`; `branch` similarly. `projectId = projectId(projectRoot)` (add
   `sha256(realpath(git-common-dir))[:16]` to `src/store/paths.ts`).
2. `runDir = <storeRoot>/runs/<runId>`; create it. `ArtifactStore.open(storeRoot)`;
   `persistSpec(store, requestText, {runId})` -> `specRef`.
3. `buildSeed({charter, goal, constraints, repo:{base_commit, branch,
   worktree: worktreeRoot? use projectRoot}, spec_ref, constraint_epoch:0})`;
   `ConversationLog.open(runDir)`; append both seed messages (`kind:"seed"`).
4. `RunLog.open(storeRoot, runId)`; append `run_started {mode:"direct", goal,
   constraint_epoch:0}`; append `state_entered INTAKE from null` (no metadata).
5. Drive the FSM with `step(TABLE, state, event, ctx)` and append each
   transition with `{event, guard: row.guard, actor:"driver", task_id?}`:
   - INTAKE + run_start -> TRIAGE (T-01; context empty)
   - TRIAGE + triage_decision -> PROFILE (T-03; call `decide(kind:"triage",
     event:{goal, spec_ref})`, append a `decision` ledger event
     `{kind:"triage", decision_ref, conversation_seq}`, ctx decision.schema_valid=true)
   - PROFILE + profile_ok -> PLAN (T-05b; ctx.profile.matches_task=true,
     ambiguity_target="high")
   - PLAN + plan_ready -> DISPATCH (P-01; call `decide(kind:"plan",
     event:{goal, spec_ref})`, append the decision event, ctx.plan valid/deps_ok,
     design_required=false)
6. Take the first plan task (must be role `builder`, no deps; otherwise
   `DriverError`). Create the task worktree:
   `git worktree add -b harness/task/<runId> <worktreeRoot>/<projectId>/tasks/<runId>
   <baseCommit>`. `tempDir = <runDir>/tasks/<taskId>/tmp`; make it.
7. Build the brief draft: acceptance from the plan task's strings
   (`{id: "<taskId>-AC<n>", text, verification_method:"test"}`), allowed paths
   from `task.paths` or `["."]`, commands, `requires`, `risk`, `profile`,
   `constraint_epoch:0`, `attempt:1`, `spec_ref`, `known_base_failures: []`,
   `worktree`, `base_commit`, `temp_dir`, `model_resolution:{role:"builder",
   tier:"exec", provider, model}`, `permission_profile` (read repo, write
   worktree, shell allowlist, network none, secrets deny, external_dirs
   [tempDir]), `expected_output:"builder_handoff_v1.1"`, `context: goal`,
   `scope`, `non_goals: []`. `renderBrief(draft, schemaDir?)`; if invalid throw
   `DriverError`.
   Write the brief JSON to `<tempDir>/brief.json` and the handoff path
   `<tempDir>/handoff.json`. The message:
   `Read the task brief at <briefPath> and follow it. Write your Builder handoff
   JSON to <handoffPath>. Do not commit.`
8. DISPATCH + task_ready -> BUILD (D-01; ctx.task ready/deps/role/profile true);
   append `task_dispatched`. Call `runRole` with role builder, worktree, tempDir,
   briefPath, handoffPath, message, model. Append `handoff_received` with the
   handoff `status` (must be one of the enum; else `DriverError`).
9. BUILD + worker_handoff -> GATE (D-09; ctx.handoff status=done/schema_valid
   true). If the handoff status is blocked/failed, use the FSM rows D-10/D-11/
   D-12; this slice only supports `done` and throws `DriverError` otherwise.
10. GATE: run `runGate` on the task worktree with `gateCommand`/`gateCommandId`,
    log/seal under `<runDir>/gate/`. Append `gate_sealed` with the seal values.
    - pass: GATE + gate_pass -> INTEGRATE (G-01b; ctx.gate result pass,
      test_integrity/tree_match true, orchestrated=false).
    - fail: GATE + gate_fail -> ESCALATE (G-03; `repair_ok=false`),
      `run_finished` is NOT appended; return `{outcome:"escalated"}`.
11. INTEGRATE: `landTask({projectRoot, storeRoot, worktreeRoot, projectId,
    baseCommit, verifiedTree: seal.tree_hash, taskId, message: "land <runId>
    <taskId>", postGate:{command: gateCommand, commandId: gateCommandId}})`;
    INTEGRATE + integrate_ok -> DONE (I-01; landing_ok/post_gate_pass true).
    Append `run_finished {outcome:"done"}`; return the landed commit/ref.
12. Errors are `DriverError` with the failing step; the ledger keeps whatever
    was written; do not append false success events.

## Tests (fakes, real git/gate/landing)

- Temp repo with an initial commit; `runDirect` with a fake `decide` returning
  a valid triage decision and a one-task plan, and a fake `runRole` that writes
  a minimal valid builder handoff to `handoffPath` and returns it.
- Happy path: final `DONE`, `run_finished done`, landed commit exists on
  `harness/integration`, the integration tree equals the seal `tree_hash`, two
  `decision` events, the brief file exists with `spec_ref` and acceptance.
- The main worktree HEAD/status unchanged.
- Gate fail (`sh -c "exit 1"`): final `ESCALATE`, no `run_finished`, no
  integration branch, seal result `fail`, replay state `ESCALATE`.
- Ledger transition metadata: `state_entered` events carry event/guard/actor;
  replay exposes `last_transition`; a legacy log without metadata replays.
- `projectId` is stable and 16 hex.
- Temp worktrees/dirs cleaned; local git identity set.

## Acceptance

- A1 `runDirect` drives the Direct happy path to DONE with real gate/landing.
- A2 Gate failure stops at ESCALATE with evidence and no landing.
- A3 Every transition records event/guard/actor; replay exposes the last
  transition; old logs still replay.
- A4 The brief is rendered/validated and the spec artifact stored.
- A5 The main worktree is untouched; the integration tree matches the seal.
- A6 `bun test` and `bun run typecheck` pass; no new dependencies.
- A7 Only the allowed files changed.

## Constraints

- Test-first: write the driver and ledger tests first, capture the observed RED.
- Fakes only for decide/runRole; real git, gate and landing in tests.
- Never reset or merge in the main worktree.
- Never commit, stage, or push the dev repo.
- Bun APIs or `node:` builtins.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
bun test
bun run typecheck
```

## Handoff

Same format as task 0001.
