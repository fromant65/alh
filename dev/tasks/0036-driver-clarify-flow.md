# Task 0036 — Driver + CLI: Clarify flow via ClarifyChannel

## Goal

Wire the Clarify FSM path into the driver and CLI using the new
`ClarifyChannel` (`src/driver/clarify.ts`, task 0035):

- Triage `ambiguity_target` is honored: `high` goes `PROFILE -> PLAN`
  (T-05b, unchanged); `low`/`medium` goes `PROFILE -> CLARIFY` (T-05a).
- In `CLARIFY`, the driver asks the Orchestrator for a `ClarifyDecision`
  (kind `"clarify"`), asks the user through the channel when there are
  questions (`C-01 -> AWAIT_USER`), records answers (`C-03 -> CLARIFY`),
  increments `constraint_epoch` on accepted answers, and continues to `PLAN`
  once converged (`C-02`), stopped (`C-06`), timed out per target (`C-04`
  high -> PLAN; `C-05` low -> PAUSED) or no-progress assumptions/escalation
  (`C-07a`/`C-07b`).
- Both Feature/Bugfix (`runFeatureEngine`) and Direct (`runDirect`) support
  the pre-plan Clarify flow; triage's `ambiguity_target` drives T-05a/T-05b
  instead of the hardcoded `"high"`.
- CLI adds `--answers <path>` for scripted rounds (0035 loader) and otherwise
  uses the interactive terminal channel; passes the channel into both drivers.
- `constraint_epoch` increments propagate to the ledger (new additive event),
  briefs and handoff validation for the post-clarify run.

This slice covers the pre-plan Clarify flow (T-05/C-01..C-07). Later triggers
(G-09 verify_blocked ambiguity, D-08a repro ambiguity) stay as-is
(`verify_blocked` still fails closed) until replan integration is decided.

## Context

Read first:

- `src/driver/clarify.ts` (integrated): `ClarifyQuestion`, `ClarifyTarget`,
  `ClarifyResponse` (`answered` with `answers: Record<string,string>`,
  `stopped`, `timeout`), `ClarifyChannel`, `parseScriptedRounds`,
  `loadScriptedRounds`, `createScriptedClarifyChannel`,
  `createTerminalClarifyChannel`, `ClarifyChannelError`.
- `src/fsm/table.ts`/`guards.ts`/`types.ts` rows and guards for CLARIFY/AWAIT_USER:
  T-05a (`profile_matches_and_needs_clarify`), T-05b
  (`profile_matches_and_can_plan`), C-01 (`clarify_needed`,
  `target_not_met`: `clarify.target_met === false`), C-02
  (`clarify_converged`, `all_blocking_minima_met`: `target_met === true &&
  converged === true`), C-03 (`clarify_answer`, `answer_valid`), C-04
  (`clarify_timeout`, `target_high`), C-05 (`clarify_timeout`, `target_low`),
  C-06 (`clarify_user_stop`, `always`), C-07a (`no_progress`,
  `clarify_assume`: `rounds_no_change >= 2 && can_assume === true` -> PLAN),
  C-07b (`no_progress`, `clarify_escalate`: `rounds_no_change >= 2 &&
  can_assume === false` -> ESCALATE). `TransitionContext.clarify` fields:
  `{target: "low"|"high", target_met, converged, answer_valid, changed_scope,
  rounds_no_change, can_assume, new_target}`.
- `core/schemas/decisions.v1.json` `clarify_decision`:
  `{target: low|medium|high, questions: [{id,text,default,impact}],
  assumptions: string[], converged: boolean}` — no extra fields.
  `core/policies/clarify.yaml`: max 3 questions per batch; timeout medium is
  TODO (fail closed for now, see below); minimal defaults.
- `src/driver/feature.ts` (`runFeatureEngine`) and `src/driver/run.ts`
  (`runDirect`):
  - both call `decide` triage, then hardcode `profile_ok` context with
    `ambiguity_target: "high"` (always T-05b -> PLAN);
  - both call `decide` plan next; `DirectRunInput` has no clarify channel;
    `DecisionKind` in `run.ts` is `"triage" | "plan" | "repair"` (extend to
    include `"clarify"`).
  - Feature engine has `TaskContext`, brief drafts (`constraint_epoch: 0`
    literals), `validateRoleHandoff` (checks `constraint_epoch === 0`); Direct
    draft has `constraint_epoch: 0`. After answers increment the epoch these
    must use the current epoch (stays 0 when no clarify answer happened).
- `src/ledger/{events,log,replay}.ts`: strict parsing + replay. Add a new
  additive event for epoch changes.
- `src/cli.ts`: `--mode <direct|feature|bugfix>`; create channel and pass it
  into `runDirect`/`runFeature`. Existing missing-key CLI test must stay
  green.
- Existing tests all use triage `ambiguity_target: "high"`; their behavior,
  transitions, briefs (epoch 0) and decide call event shapes must stay
  identical.

## Scope (allowed paths)

- `src/driver/clarify-flow.ts` (new)
- `src/driver/clarify.ts` (only if a small shared helper is needed)
- `src/driver/feature.ts`
- `src/driver/run.ts`
- `src/driver/wiring.ts` (only if types require it; no behavior change)
- `src/ledger/events.ts`
- `src/ledger/log.ts`
- `src/ledger/replay.ts`
- `src/cli.ts`
- `tests/driver-clarify.test.ts` (new)
- `tests/ledger.test.ts` (additive tests)
- `tests/cli-run.test.ts` (additive tests)

Do not edit anything else (no FSM, schemas, charters, docs, other tests). If
an out-of-scope test needs a change, report it instead.

## Shared Clarify flow (`src/driver/clarify-flow.ts`)

```ts
import type { ClarifyChannel, ClarifyQuestion, ClarifyTarget } from "./clarify";
import type { FsmEvent, TransitionContext } from "../fsm/types";

export function extractAmbiguityTarget(decision: unknown): ClarifyTarget;
// Reads `ambiguity_target` from the triage decision; must be low|medium|high,
// else throws DriverError("triage", ...) (import DriverError from "./run" is
// fine only if it does not create a cycle — otherwise define/throw in the
// caller; keep the helper pure if simpler).

export interface ClarifyFlowOptions {
  goal: string;
  specRef: string;
  target: ClarifyTarget;          // triage ambiguity target
  constraintEpoch: number;
  channel?: ClarifyChannel;       // absent -> fail closed if questions are needed
  // calls decide(kind:"clarify", event) and returns the validated decision
  // object; the driver logs the conversation + ledger decision event.
  decideClarify: (event: Record<string, unknown>) => Promise<unknown>;
  // applies one FSM transition with the supplied clarify context.
  transition: (
    event: FsmEvent,
    clarify: NonNullable<TransitionContext["clarify"]>,
  ) => void;
  // called after an accepted answer increments the epoch by 1.
  onEpochIncrement: (epoch: number) => void;
}
export type ClarifyFlowOutcome =
  | { kind: "plan"; constraintEpoch: number; assumptions: string[] }
  | { kind: "paused"; constraintEpoch: number }
  | { kind: "escalated"; constraintEpoch: number };
export async function runClarifyFlow(options: ClarifyFlowOptions): Promise<ClarifyFlowOutcome>;
```

Behavior (caller is already in state `CLARIFY` after `profile_ok` -> T-05a):

1. Loop (rounds; variable `constraintEpoch`, `rounds: Array<{questions:
   ClarifyQuestion[]; answers: Record<string,string>}>`, `lastAssumptions:
   string[]`, `previousSignature: string | undefined`, `roundsNoChange = 0`):
   - Call `decideClarify` with a deterministic event:
     `{goal, spec_ref, target: <decision.target or initial target? use
     initial/current target>, answers: rounds, assumptions: lastAssumptions,
     constraint_epoch: constraintEpoch}` — use the initial `target` for the
     event's `target` field (the decision carries its own `target`).
   - Validate the returned decision shape strictly (fail closed `DriverError`):
     object; `target` in low|medium|high; `converged` boolean; `assumptions`
     array of strings; `questions` array (length <= 3; each item object with
     non-empty string `id`, `text`, `default`, `impact`, unique ids). Schema
     validation happens in `decide()` in production; the driver still
     validates semantically for fake/injected deciders.
   - Set `lastAssumptions = decision.assumptions`.
   - If `decision.converged === true`: transition `clarify_converged` (C-02)
     with clarify context `{target: decision.target, target_met:true,
     converged:true, answer_valid:false, changed_scope:false,
     rounds_no_change:0, can_assume: assumptions.length>0, new_target:false}`
     -> `PLAN`; return `{kind:"plan", constraintEpoch, assumptions}`.
   - If `decision.questions.length === 0` (and not converged): fail closed
     `DriverError("clarify", ... )` (nothing to ask and not converged).
   - No-progress detection: compute a question signature (stable JSON of
     `{id,text,default,impact}` in order). If `previousSignature` is defined
     and equal to the current signature, increment `roundsNoChange`; else set
     `roundsNoChange = 0`. Update `previousSignature`.
     If `roundsNoChange >= 2`: transition `no_progress` (C-07) with clarify
     context `{target: decision.target, target_met:false, converged:false,
     answer_valid:false, changed_scope:false, rounds_no_change: roundsNoChange,
     can_assume: decision.assumptions.length > 0, new_target:false}`:
       - `can_assume === true` -> C-07a `PLAN`, return
         `{kind:"plan", constraintEpoch, assumptions}`;
       - else -> C-07b `ESCALATE`, return `{kind:"escalated", constraintEpoch}`.
   - If `options.channel === undefined`: throw `DriverError("clarify",
     "clarify channel is not configured ...")` (state remains `CLARIFY`).
   - Transition `clarify_needed` (C-01; `target_not_met`) with clarify context
     `{target: decision.target, target_met:false, converged:false,
     answer_valid:false, changed_scope:false, rounds_no_change: roundsNoChange,
     can_assume: decision.assumptions.length>0, new_target:false}` ->
     `AWAIT_USER`.
   - `const response = await options.channel.ask({target: decision.target,
     questions: decision.questions})`.
      * `answered`: build answers map for all questions in order from
        `response.answers` (missing/empty? response already fills defaults;
        for safety, if key missing or answer is not a string use
        `question.default`); increment `constraintEpoch += 1`; call
        `options.onEpochIncrement(constraintEpoch)`; push
        `{questions: decision.questions, answers}` to `rounds`; transition
        `clarify_answer` (C-03; `answer_valid:true`) with clarify context
        `{target: decision.target, target_met:false, converged:false,
        answer_valid:true, changed_scope:false, rounds_no_change: roundsNoChange,
        can_assume: decision.assumptions.length>0, new_target:false}` ->
        `CLARIFY`; continue loop.
      * `stopped`: transition `clarify_user_stop` (C-06; always) with clarify
        context `{target: decision.target, target_met:false, converged:false,
        answer_valid:false, changed_scope:false, rounds_no_change: roundsNoChange,
        can_assume: decision.assumptions.length>0, new_target:false}` ->
        `PLAN`; return `{kind:"plan", constraintEpoch, assumptions:
        decision.assumptions}`.
      * `timeout`:
        - `decision.target === "high"`: transition `clarify_timeout` (C-04;
          target_high) with clarify context target `"high"` (rest false/false/
          false/false/roundsNoChange/can_assume/new_target false) -> `PLAN`;
          return `{kind:"plan", constraintEpoch, assumptions:
          decision.assumptions}`.
        - `decision.target === "low"`: transition `clarify_timeout` (C-05;
          target_low) with clarify context target `"low"` -> `PAUSED`; return
          `{kind:"paused", constraintEpoch}`.
        - `decision.target === "medium"`: timeout for medium is an open policy
          TODO (`core/policies/clarify.yaml` CL-2); fail closed with
          `DriverError("clarify", "clarify timeout for medium target is not defined")`
          while in `AWAIT_USER`.

## Driver integration

- `DirectRunInput` (in `src/driver/run.ts`): add optional
  `clarify?: ClarifyChannel` (type import from `./clarify`). Extend
  `DecisionKind` with `"clarify"`. Both `DirectRunResult` and
  `FeatureRunResult` outcome unions become `"done" | "escalated" | "paused"`.
  Existing return paths unchanged.
- Parse triage decision's `ambiguity_target` (use `extractAmbiguityTarget`)
  in both `runDirect` and `runFeatureEngine`. Pass it as
  `profile.ambiguity_target` in the `profile_ok` transition context (instead
  of hardcoded `"high"`). Existing triage decisions with `"high"` produce the
  same T-05b -> PLAN path as before.
- After the `profile_ok` transition, if the FSM state is `CLARIFY`, run
  `runClarifyFlow` with a `decideClarify` wrapper that calls
  `input.decide({kind:"clarify", event, conversation, artifacts, runId})`,
  records the ledger `decision {kind:"clarify", decision_ref,
  conversation_seq}`, and returns `result.decision`; `transition: (event,
  clarify) => transition(event, { clarify })`; `onEpochIncrement: (epoch) =>
  { constraintEpoch = epoch; log.append({type:"constraint_epoch_changed",
  constraint_epoch: epoch}); }`.
  - `kind === "escalated"`: return an escalated result (`runId`,
    `outcome:"escalated"`, `finalState:"ESCALATE"`, no `run_finished`; for
    Feature include `tasks: []`, `advisories: []`; no `taskId`).
  - `kind === "paused"`: return `{runId, outcome:"paused",
    finalState:"PAUSED", ...}` (Feature: `tasks: []`, `advisories: []`), no
    `run_finished`; Direct/Feature result top-level fields optional.
  - `kind === "plan"`: state is `PLAN`; continue the existing plan decision
    flow unchanged.
- Thread `constraintEpoch` (0 unless a clarify answer was accepted) into every
  brief draft (`constraint_epoch`) and every handoff semantic check in
  `feature.ts` (`TaskContext.constraintEpoch`, `validateRoleHandoff` expected
  epoch) and the Direct brief draft. Existing tests (no clarify) keep epoch 0
  and identical briefs/handoffs.
- Decide call event shapes for triage/plan/repair stay unchanged (existing
  tests assert them). Clarify decide events use the payload from
  `runClarifyFlow`.

## Ledger event

- `events.ts`: add `{ type: "constraint_epoch_changed"; constraint_epoch:
  number }` and register in `LEDGER_EVENT_TYPES`.
- `log.ts`: strict parse: integer `constraint_epoch >= 0`.
- `replay.ts`: set `state.constraint_epoch = event.constraint_epoch`
  (RunState already has `constraint_epoch`; initial 0 from run_started or
  emptyState). Existing logs replay identically.
- Driver appends the event when `onEpochIncrement` fires.

## CLI

- Add `--answers <path>` flag (scripted clarify rounds JSON via
  `loadScriptedRounds`; load/validate early so bad path/JSON exits 1 with a
  clear error before wiring). Without `--answers`, use
  `createTerminalClarifyChannel()` (interactive terminal; no I/O until a
  question is actually asked).
- Pass `clarify: channel` to `runDirect` and `runFeature`. `--mode bugfix`
  uses `runBugfix` with the same input; update usage text to document
  `--answers <path>`.
- Existing missing-`OPENCODE_API_KEY` test stays green (no answers flag ->
  key error before any prompt).

## Tests (test-first; new `tests/driver-clarify.test.ts` + additive ledger/CLI)

Use fake decide/runRole and fake ClarifyChannel (no real network/stdin).
Cover at least:

1. Feature triage with `ambiguity_target: "low"`:
   `PROFILE -> CLARIFY` (T-05a) -> clarify decide #1 not converged with one
   question -> `C-01` `CLARIFY -> AWAIT_USER` -> fake channel answered ->
   `constraint_epoch_changed` event (`constraint_epoch: 1`), `C-03`
   `AWAIT_USER -> CLARIFY` (answer_valid) -> clarify decide #2 converged with
   assumption -> `C-02` `CLARIFY -> PLAN` -> existing plan/task flow -> DONE.
   Assert state/guard/event sequence, decision kinds `["triage","clarify",
   "clarify","plan"]`, decisions ledger events with refs, clarify event
   payloads contain goal/spec_ref/target/answers/assumptions/constraint_epoch,
   plan/task briefs and verifier handoff validation use `constraint_epoch: 1`
   (fake handoffs echo brief), replay `state.constraint_epoch === 1`, result
   done, landing as usual.
2. Triage `ambiguity_target: "medium"` triggers T-05a as well; converged
   clarify decision on first call goes `CLARIFY -> PLAN` without channel ask
   (no question), epoch stays 0.
3. Timeout high: channel returns `timeout`, decision target high not
   converged -> `C-04` `AWAIT_USER -> PLAN` (row C-04), continues to DONE,
   epoch stays 0 (no accepted answers).
4. Timeout low: channel returns `timeout`, decision target low -> `C-05`
   `AWAIT_USER -> PAUSED`; result `outcome:"paused"`, `finalState:"PAUSED"`,
   no plan decision, no `run_finished`, no landing.
5. User stop: channel returns `stopped` -> `C-06` `AWAIT_USER -> PLAN` with
   assumptions, proceeds to DONE.
6. No-progress: clarify decisions keep returning the same non-converged
   question batch (3 times). After the repeated rounds, `no_progress` fires:
   - with assumptions present -> `C-07a` -> PLAN -> DONE;
   - without assumptions -> `C-07b` -> ESCALATE, outcome escalated, no
     `run_finished`/landing.
7. Fail closed: missing channel when questions are needed -> `DriverError`
   in `CLARIFY` (no C-01 transition? per helper: channel checked before C-01);
   malformed clarify decision / >3 questions / non-converged with zero
   questions / medium timeout -> `DriverError`; no false landing.
8. Direct driver: triage `ambiguity_target: "medium"` goes
   `CLARIFY -> AWAIT_USER -> CLARIFY -> PLAN -> ... -> DONE` with epoch 1 in
   the Direct brief; timeout low yields `outcome:"paused"`, `finalState:"PAUSED"`.
9. Existing Feature/Bugfix/Direct tests stay green with triage high (T-05b)
   and no behavior change.
10. Ledger tests: `constraint_epoch_changed` parse/replay/malformed; existing
    logs without it replay with epoch 0.
11. CLI tests: `--help` mentions `--answers`; `--answers /nonexistent` exits 1
    with the path in stderr; existing missing-key test green.

## Acceptance

- A1 Triage `ambiguity_target` drives T-05a/T-05b in Feature/Bugfix and
  Direct; high is unchanged.
- A2 `runClarifyFlow` runs CLARIFY/AWAIT_USER using `ClarifyChannel`, records
  clarify decisions, handles answered/stopped/timeout/no-progress, increments
  epoch per accepted answer round, and fails closed on invalid cases/medium
  timeout.
- A3 `constraint_epoch` propagates to ledger (`constraint_epoch_changed`),
  briefs and handoff validation; existing tests keep epoch 0.
- A4 CLI `--answers` + terminal default + channel passed to drivers; results
  support `outcome:"paused"`.
- A5 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass;
  no new dependencies; only allowed files changed.

## Constraints

- Test-first: add failing tests first and record the observed RED.
- Never commit, stage, or push. Never edit outside Scope. Never print secrets.
- Keep existing triage-high behavior and decide event shapes identical.
- Use Bun APIs or `node:` builtins; no new dependencies.
- Keep errors wrapped in `DriverError` and code style consistent.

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
