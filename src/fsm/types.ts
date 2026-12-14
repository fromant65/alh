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
 * docs/fsm-spec.md §2, phase 1. `no_task_ready` is used by D-03 but missing
 * from the §2 list; it is added here because the row cannot exist without it.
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
  // Plan / design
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
 * Guards implemented in this slice (Direct happy path + global abort/safety).
 * Failure-edge guards are 0.4b.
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
  | "integrate_ok_direct";

/** Actions implemented in this slice. Descriptors live in actions.ts. */
export type ActionId =
  | "start_run"
  | "triage"
  | "profile"
  | "plan"
  | "dispatch"
  | "gate"
  | "integrate"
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
  profile?: { matches_task: boolean };
  plan?: { valid: boolean; deps_ok: boolean; all_tasks_done: boolean };
  task?: { ready: boolean; deps_ok: boolean; role_tier_ok: boolean; profile_ok: boolean };
  handoff?: { status: "done" | "blocked" | "failed"; schema_valid: boolean };
  gate?: { result: "pass" | "fail" | "error"; test_integrity: boolean; tree_match: boolean };
  integrate?: { landing_ok: boolean; post_gate_pass: boolean };
}

export interface TransitionResult {
  row: TransitionRow;
  to: FsmState | "origin" | "terminal";
}
