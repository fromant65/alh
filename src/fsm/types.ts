/**
 * State and event vocabulary for the harness FSM.
 *
 * Source: docs/fsm-spec.md §1 (states) and §2 (events). Phase 2 states and
 * events are intentionally excluded: they are not part of the first slice.
 * The ledger depends on this module; this module never imports the ledger.
 */

/** docs/fsm-spec.md §1, table order. INTAKE is the dev-run start state. */
export const FSM_STATES = [
  "INTAKE",
  "TRIAGE",
  "PROFILE",
  "PROFILE_SWITCH",
  "CLARIFY",
  "AWAIT_USER",
  "PLAN",
  "DESIGN",
  "DISPATCH",
  "REPRODUCE",
  "BUILD",
  "GATE",
  "VERIFY",
  "REPAIR",
  "INTEGRATE",
  "REPLAN",
  "BLOCKED",
  "SCHEMA_REPAIR",
  "INFRA_RETRY",
  "ESCALATE",
  "AWAIT_HUMAN",
  "PAUSED",
  "DONE",
  "FAILED",
  "ABORTED",
  "ABORTED_SAFETY",
] as const;

export type FsmState = (typeof FSM_STATES)[number];

/** Terminal states: they only accept `run_finished` (X-15). */
export const TERMINAL_STATES: readonly FsmState[] = [
  "DONE",
  "FAILED",
  "ABORTED",
  "ABORTED_SAFETY",
];

export function isTerminalState(state: FsmState): boolean {
  return TERMINAL_STATES.includes(state);
}

/**
 * docs/fsm-spec.md §2, phase 1. `no_task_ready` (D-03), `triage_revise`
 * (T-10), `no_progress` (C-07) and `unresolved_blocker` (P-04) are used by
 * §3 rows but missing from the §2 list; they are added here because the rows
 * cannot exist without them.
 */
export const FSM_EVENTS = [
  // Entry / control
  "run_start",
  "user_message",
  "user_abort",
  "user_pause",
  "user_resume",
  "user_override",
  "constraint_override",
  "safety_trip",
  "run_finished",
  // Triage / profile
  "triage_decision",
  "triage_invalid",
  "triage_revise",
  "profile_ok",
  "profile_mismatch",
  "profile_ready",
  "profile_failed",
  // Clarify
  "clarify_needed",
  "clarify_question",
  "clarify_answer",
  "clarify_timeout",
  "clarify_converged",
  "clarify_user_stop",
  "no_progress",
  // Plan / design
  "unresolved_blocker",
  "plan_ready",
  "plan_invalid",
  "design_required",
  "design_ready",
  "design_blocked",
  "replan_requested",
  "replan_ready",
  "replan_exhausted",
  // Execution
  "task_ready",
  "dispatch",
  "reproduced",
  "not_reproduced",
  "worker_handoff",
  "handoff_invalid",
  "worker_timeout",
  "worker_lost",
  "no_task_ready",
  // Gate / verify
  "gate_pass",
  "gate_fail",
  "gate_error",
  "verify_pass",
  "verify_fail",
  "verify_blocked",
  "stale_work",
  // Repair / integrate
  "repair_ready",
  "repair_exhausted",
  "integrate_ok",
  "integrate_conflict",
  "post_gate_fail",
  // Exception / human
  "blocked",
  "schema_fixed",
  "schema_exhausted",
  "infra_ready",
  "infra_exhausted",
  "human_approved",
  "human_rejected",
  "human_timeout",
] as const;

export type FsmEvent = (typeof FSM_EVENTS)[number];

/**
 * Guards implemented in this slice: Direct happy path, global abort/safety,
 * terminal close and the 0.4b1 control rows (triage, profile, clarify, plan,
 * design, replan). Execution/landing exception guards are 0.4b2.
 */
export type GuardId =
  | "always"
  | "decision_schema_valid"
  | "profile_matches_task"
  | "plan_valid"
  | "task_ready"
  | "all_tasks_done"
  | "handoff_done_valid"
  | "gate_pass_direct"
  | "integrate_ok_direct"
  | "schema_repair_ok"
  | "no_active_workers"
  | "props_match"
  | "switch_attempts_lt_2"
  | "switch_attempts_gte_2"
  | "clarify_changed_scope"
  | "target_not_met"
  | "all_blocking_minima_met"
  | "answer_valid"
  | "target_high"
  | "target_low"
  | "clarify_assume"
  | "clarify_escalate"
  | "new_target"
  | "profile_matches_and_needs_clarify"
  | "profile_matches_and_can_plan"
  | "design_required"
  | "plan_dispatch_ready"
  | "adr_valid"
  | "design_blocked_ambiguity"
  | "design_blocked_architecture"
  | "plan_blocker_ambiguity"
  | "plan_blocker_other"
  | "replan_counter_lt_2"
  | "replan_counter_gte_2"
  | "replan_schema_valid";

/** Actions implemented in this slice. Descriptors live in actions.ts. */
export type ActionId =
  | "start_run"
  | "triage"
  | "profile"
  | "profile_switch"
  | "clarify"
  | "plan"
  | "design"
  | "replan"
  | "dispatch"
  | "gate"
  | "integrate"
  | "schema_repair"
  | "escalate"
  | "pause"
  | "abort"
  | "abort_safety"
  | "finish";

export interface TransitionRow {
  /** Spec id, e.g. "T-01", "G-01". */
  id: string;
  /**
   * "specific" rows own explicit (from, event) pairs; "global" rows are
   * fallbacks (Z-01/Z-02) and only run when no specific guard applies.
   */
  tier: "specific" | "global";
  /**
   * "any" means any non-terminal state. Terminal states close only through an
   * explicit terminal row (X-15).
   */
  from: readonly FsmState[] | "any";
  event: readonly FsmEvent[];
  guard: GuardId;
  action: ActionId;
  to: FsmState | "origin" | "terminal";
}

export interface TransitionContext {
  counters: {
    repair: number;
    verify: number;
    replan: number;
    schema_repair: number;
    handoff_invalid: number;
    infra_retry: number;
    stall: number;
    transitions: number;
  };
  decision?: { schema_valid: boolean };
  profile?: {
    matches_task: boolean;
    no_active_workers: boolean;
    switch_attempts: number;
    props_match: boolean;
    ambiguity_target: "low" | "medium" | "high";
  };
  clarify?: {
    target: "low" | "high";
    target_met: boolean;
    converged: boolean;
    answer_valid: boolean;
    changed_scope: boolean;
    rounds_no_change: number;
    can_assume: boolean;
    new_target: boolean;
  };
  plan?: {
    valid: boolean;
    deps_ok: boolean;
    design_required: boolean;
    all_tasks_done: boolean;
    blocker?: "ambiguity" | "other";
  };
  design?: { adr_valid: boolean; blocked_reason?: "ambiguity" | "architecture" };
  replan?: { schema_valid: boolean };
  task?: { ready: boolean; deps_ok: boolean; role_tier_ok: boolean; profile_ok: boolean };
  handoff?: { status: "done" | "blocked" | "failed"; schema_valid: boolean };
  gate?: { result: "pass" | "fail" | "error"; test_integrity: boolean; tree_match: boolean };
  integrate?: { landing_ok: boolean; post_gate_pass: boolean };
}

export interface TransitionResult {
  row: TransitionRow;
  to: FsmState | "origin" | "terminal";
}
