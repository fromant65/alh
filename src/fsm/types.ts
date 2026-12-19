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
  "ADVISORY",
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
  "brief_invalid",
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
  "transition_limit",
] as const;

export type FsmEvent = (typeof FSM_EVENTS)[number];

/**
 * Guards implemented in this slice: Direct happy path, global abort/safety,
 * terminal close, the 0.4b1 control rows (triage, profile, clarify, plan,
 * design, replan) and the 0.4b2 execution, landing and exception rows.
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
  | "replan_schema_valid"
  // 0.4b2 execution, landing and exception rows
  | "dispatch_blocked"
  | "handoff_blocked"
  | "handoff_failed_repair_ok"
  | "handoff_failed_repair_exhausted"
  | "handoff_invalid_lt_2"
  | "handoff_invalid_gte_2"
  | "infra_retry_ok"
  | "gate_pass_orchestrated"
  | "gate_repair_ok"
  | "gate_repair_exhausted"
  | "verify_pass_ready"
  | "verify_repair_ok"
  | "verify_repair_exhausted"
  | "verify_blocked_environment"
  | "verify_blocked_ambiguity"
  | "constraint_epoch_mismatch"
  | "repair_counter_lt_2"
  | "repair_counter_gte_2"
  | "integrate_repair_ok"
  | "integrate_repair_exhausted"
  | "blocked_ambiguity"
  | "blocked_brief_or_artifact_repairable"
  | "blocked_brief_or_artifact_unrepairable"
  | "blocked_architecture"
  | "blocked_environment_retry_ok"
  | "blocked_environment_retry_exhausted"
  | "blocked_permission"
  | "blocked_dependency_or_scope"
  | "blocked_human_decision"
  | "no_critical_write"
  | "constraint_ambiguous"
  | "constraint_not_ambiguous"
  | "transitions_gte_40"
  // 0.4c reproduce and feature rows
  | "task_bugfix_unreproduced"
  | "all_tasks_done_integration_pending"
  | "all_tasks_done_no_integration_pending"
  | "reproduced_on_base"
  | "reproduce_attempts_lt_2"
  | "reproduce_attempts_gte_2_ambiguous"
  | "reproduce_attempts_gte_2_not_ambiguous"
  | "integrate_ok_tasks_remaining"
  // Advisory path
  | "task_advisory_ready";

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
  | "advisory"
  | "reproduce"
  | "gate"
  | "verify"
  | "integrate"
  | "repair"
  | "schema_repair"
  | "infra_retry"
  | "block"
  | "escalate"
  | "pause"
  | "resume"
  | "abort"
  | "abort_safety"
  | "fail"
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
    integration_pending?: boolean;
    blocker?: "ambiguity" | "other";
  };
  design?: { adr_valid: boolean; blocked_reason?: "ambiguity" | "architecture" };
  replan?: { schema_valid: boolean };
  task?: {
    ready: boolean;
    deps_ok: boolean;
    role_tier_ok: boolean;
    profile_ok: boolean;
    role?: "builder" | "researcher" | "architect" | "verifier";
    class?: "bugfix" | "feature" | "refactor" | "research" | "review";
    reproduced?: boolean;
  };
  reproduce?: {
    reproduced: boolean;
    test_fails_on_base: boolean;
    attempts: number;
    ambiguous?: boolean;
  };
  dispatch?: { blocked: boolean };
  handoff?: {
    status: "done" | "blocked" | "failed";
    schema_valid: boolean;
    repair_ok: boolean;
  };
  gate?: {
    result: "pass" | "fail" | "error";
    test_integrity: boolean;
    tree_match: boolean;
    /** Orchestrated runs pass through VERIFY; Direct lands after the gate. */
    orchestrated?: boolean;
  };
  verify?: {
    no_blocking_findings: boolean;
    criteria_met: boolean;
    repair_ok: boolean;
    blocked_reason?: "environment" | "ambiguity";
  };
  integrate?: {
    landing_ok: boolean;
    post_gate_pass: boolean;
    repair_ok: boolean;
    tasks_remaining?: boolean;
  };
  infra?: { retry_ok: boolean };
  constraint?: { epoch_mismatch: boolean; ambiguous: boolean };
  blocked?: {
    reason:
      | "ambiguity"
      | "brief"
      | "artifact"
      | "architecture"
      | "environment"
      | "permission"
      | "dependency"
      | "scope"
      | "human_decision"
      | "test_integrity"
      | "other";
    repairable: boolean;
  };
  pause?: { no_critical_write: boolean };
}

export interface TransitionResult {
  row: TransitionRow;
  to: FsmState | "origin" | "terminal";
}
