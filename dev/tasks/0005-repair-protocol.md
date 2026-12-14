# Task 0005 — Repair/verify protocol and human decisions

## Goal

Implement the report's P-06 (repair/verify protocol), the P-09 routing half
(human decisions), and P-04's render order, in the FSM spec and the charters.

## Context

- Report: `docs/research/harness-comparison.md` P-06, P-09, P-04 and the Q4/Q8/S1
  findings.
- Evidence: Gentle-Pi 4.8.0 `assets/orchestrator-verification.md` (one correction
  batch, blocker-only recheck), `docs/delegated-verification.md` (baseline
  reproduction), AgentCoder (independent test design), Lost in the Middle (render
  order). Vendor numbers are n=1; we adopt the mechanisms.
- Current spec: `docs/fsm-spec.md` §3.4/§3.5 (build/gate/verify/repair), §6
  (counters), §10 (escalation); charters in `core/charters/`.
- Contract fields already exist: `known_base_failures`, `known_failures`,
  `review_focus`, `interaction_required`, `blocked_reason=human_decision`
  (`core/schemas/*` after task 0004).

## Scope (allowed paths)

- `docs/fsm-spec.md`
- `docs/runtime-spec.md`
- `core/charters/verifier.md`
- `core/charters/builder.md`
- `core/charters/orchestrator.md`

Do not edit schemas, code, examples, or policies.

## Required changes

### 1. FSM: repair/verify protocol

Add a short subsection (after the gate/verify/repair transition table) that
defines, in the spec's own voice:

- **R1 — One blocker batch.** On `gate_fail`/`verify_fail`, the driver assembles
  one repair brief containing every blocker and its evidence; never one repair
  per finding.
- **R2 — Batch repair.** `REPAIR` fixes the whole batch. No scope expansion.
- **R3 — Blocker-scoped recheck.** The recheck (gate or verify) covers only the
  reported blockers and their direct regressions. A new finding during the
  recheck is recorded as an advisory or a new task; it does not extend the same
  repair cycle.
- **R4 — Baseline reproduction.** A finding is a blocker only if it reproduces
  at the base commit or is a new regression. Pre-existing failures are
  advisories unless the task explicitly changes them.
- **R5 — Known base failures.** `known_base_failures` travels in the brief and
  the Verifier must not report those as blockers.
- **R6 — Independent probes.** For bugfix and high-risk tasks, the Verifier
  derives probes from the acceptance criteria and runs the user's exact failing
  command when the brief provides it.
- Clarify under §6 that `repair`/`verify` maxima are ceilings; a cycle is a
  batch, and the recheck is blocker-scoped. Do not change the numeric maxima.

### 2. FSM: human decisions

- `blocked` with `blocked_reason=human_decision` routes to `ESCALATE` /
  `AWAIT_HUMAN` with the closed options from `interaction_required`, not to
  `CLARIFY`.
- A worker or Verifier must use `human_decision` only for a choice the harness
  cannot make from the spec; technical blockers keep their existing reasons.

### 3. Verifier charter

- Inputs: `review_focus`, `known_failures`, `known_base_failures`.
- Process: reproduce a finding at the base commit before calling it a blocker;
  status `pass` requires no `critical`/`blocker` finding (`major`, `minor`, `nit`
  are advisory); for bugfix/high-risk derive independent probes per criterion and
  run the user's exact failing command when provided.
- New section "Repair recheck": verify only the reported blockers and their
  direct regressions; new findings are advisories, not new blockers in the same
  cycle.
- Keep the read-only and false-pass rules.

### 4. Builder charter

- Repair mode: fix **every** provided blocker in one batch; do not re-implement
  the task, do not expand scope, and do not silently fix new findings.
- `known_failures`: report failures observed but not caused by the change.
- Human decision: return `status=blocked` with
  `blocked_reason=human_decision` and `interaction_required` with closed
  options; never use `other` for a human choice.
- `summary` rule becomes **≤2000 characters** (align with the contract and
  `core/README.md`).

### 5. Orchestrator charter

- `RepairDecision` carries all blockers in one batch.
- A new finding does not extend the repair loop; route it to advisory or
  replan.
- `human_decision` → `ESCALATE` with the worker's closed options; do not
  re-ask via `CLARIFY`.

### 6. Runtime spec

- Define the brief render order: `goal` → `acceptance` → `constraints` →
  `allowed paths` → `spec_ref`/artifacts → single next action last. Critical
  details must not sit in the middle.
- `spec_ref` is passed by reference and is the verbatim source; `context` is a
  bounded summary. The adapter must not paraphrase acceptance or constraints.
- Route `human_decision` to the escalation payload with `interaction_required`.

## Acceptance

- A1 `docs/fsm-spec.md` contains R1-R6, the human-decision routing, and the
  counter clarification.
- A2 `verifier.md` requires baseline reproduction, blocker-scoped recheck,
  independent probes for bugfix/high-risk, and pass without `critical`/`blocker`.
- A3 `builder.md` repair mode is one batch, defines `known_failures` and the
  human-decision handoff, and uses the 2000-character summary rule.
- A4 `orchestrator.md` batches blockers, does not extend on new findings, and
  routes `human_decision` to escalation.
- A5 `runtime-spec.md` defines the render order and `spec_ref` semantics.
- A6 No schema, code, example, or policy file changed.
- A7 `python3 core/schemas/validate.py` stays 7 valid / 5 invalid; `bun test`
  and `bun run typecheck` pass.

## Constraints

- This is a prose/contract change: test-first does not apply. Verify by reading
  the diff against A1-A5 and cite the changed sections in the handoff.
- Keep the spec's existing voice and table style; do not restructure unrelated
  sections.
- Never commit, stage, or push. Never edit outside Scope.
- No new dependencies.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
python3 core/schemas/validate.py
bun test
bun run typecheck
```

## Handoff

Same format as task 0001.
