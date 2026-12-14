import type { FsmState, TransitionRow } from "./types";

/**
 * Transition table, slice 0.4b1: Direct happy path, global abort/safety,
 * terminal close and the control rows (triage repair, profile switch, clarify,
 * plan, design, replan). Ids match docs/fsm-spec.md §3.
 *
 * Multi-target spec rows are split into one target per row with a distinct
 * guard and a suffixed id (T-05a/T-05b, C-07a/C-07b, P-04a/P-04b). P-02 is
 * ordered before P-01: `plan_dispatch_ready` excludes design-required plans,
 * so a design-required plan goes to DESIGN and never straight to DISPATCH.
 *
 * Specific rows are evaluated first. Global rows (Z-01/Z-02) are fallbacks:
 * they only run when no specific guard holds, so specific user_abort rows
 * (T-02, C-09, ...) win without touching this table.
 *
 * Pending (0.4b2, not implemented here — do not invent rows):
 * - §3.4: D-02, D-04..D-17
 * - §3.5: G-02..G-12
 * - §3.6: I-02..I-05, X-01..X-16
 * - §3.7: Z-03..Z-05
 */

const TERMINAL: readonly FsmState[] = ["DONE", "FAILED", "ABORTED", "ABORTED_SAFETY"];

export const TABLE = [
  // §3.1 Intake, triage, profile
  {
    id: "T-01",
    tier: "specific",
    from: ["INTAKE"],
    event: ["run_start"],
    guard: "always",
    action: "start_run",
    to: "TRIAGE",
  },
  {
    id: "T-02",
    tier: "specific",
    from: ["INTAKE"],
    event: ["user_abort"],
    guard: "always",
    action: "abort",
    to: "ABORTED",
  },
  {
    id: "T-03",
    tier: "specific",
    from: ["TRIAGE"],
    event: ["triage_decision"],
    guard: "decision_schema_valid",
    action: "triage",
    to: "PROFILE",
  },
  {
    id: "T-04",
    tier: "specific",
    from: ["TRIAGE"],
    event: ["triage_invalid"],
    guard: "schema_repair_ok",
    action: "schema_repair",
    to: "SCHEMA_REPAIR",
  },
  // T-05 is split per §11: a `high` ambiguity target is the loosest and can
  // plan with assumptions; `medium` and `low` need the clarify pass.
  {
    id: "T-05a",
    tier: "specific",
    from: ["PROFILE"],
    event: ["profile_ok"],
    guard: "profile_matches_and_needs_clarify",
    action: "profile",
    to: "CLARIFY",
  },
  {
    id: "T-05b",
    tier: "specific",
    from: ["PROFILE"],
    event: ["profile_ok"],
    guard: "profile_matches_and_can_plan",
    action: "profile",
    to: "PLAN",
  },
  {
    id: "T-06",
    tier: "specific",
    from: ["PROFILE"],
    event: ["profile_mismatch"],
    guard: "no_active_workers",
    action: "profile_switch",
    to: "PROFILE_SWITCH",
  },
  {
    id: "T-07",
    tier: "specific",
    from: ["PROFILE_SWITCH"],
    event: ["profile_ready"],
    guard: "props_match",
    action: "profile",
    to: "PLAN",
  },
  {
    id: "T-08",
    tier: "specific",
    from: ["PROFILE_SWITCH"],
    event: ["profile_failed"],
    guard: "switch_attempts_lt_2",
    action: "profile_switch",
    to: "PROFILE",
  },
  {
    id: "T-09",
    tier: "specific",
    from: ["PROFILE_SWITCH"],
    event: ["profile_failed"],
    guard: "switch_attempts_gte_2",
    action: "escalate",
    to: "ESCALATE",
  },
  {
    id: "T-10",
    tier: "specific",
    from: ["PROFILE"],
    event: ["triage_revise"],
    guard: "clarify_changed_scope",
    action: "triage",
    to: "TRIAGE",
  },

  // §3.2 Clarify
  {
    id: "C-01",
    tier: "specific",
    from: ["CLARIFY"],
    event: ["clarify_needed"],
    guard: "target_not_met",
    action: "clarify",
    to: "AWAIT_USER",
  },
  {
    id: "C-02",
    tier: "specific",
    from: ["CLARIFY"],
    event: ["clarify_converged"],
    guard: "all_blocking_minima_met",
    action: "clarify",
    to: "PLAN",
  },
  {
    id: "C-03",
    tier: "specific",
    from: ["AWAIT_USER"],
    event: ["clarify_answer"],
    guard: "answer_valid",
    action: "clarify",
    to: "CLARIFY",
  },
  {
    id: "C-04",
    tier: "specific",
    from: ["AWAIT_USER"],
    event: ["clarify_timeout"],
    guard: "target_high",
    action: "clarify",
    to: "PLAN",
  },
  {
    id: "C-05",
    tier: "specific",
    from: ["AWAIT_USER"],
    event: ["clarify_timeout"],
    guard: "target_low",
    action: "pause",
    to: "PAUSED",
  },
  {
    id: "C-06",
    tier: "specific",
    from: ["AWAIT_USER"],
    event: ["clarify_user_stop"],
    guard: "always",
    action: "clarify",
    to: "PLAN",
  },
  // C-07 is split: after two rounds without a vector change, acceptable
  // assumptions close the loop in PLAN; otherwise the driver escalates.
  {
    id: "C-07a",
    tier: "specific",
    from: ["CLARIFY"],
    event: ["no_progress"],
    guard: "clarify_assume",
    action: "clarify",
    to: "PLAN",
  },
  {
    id: "C-07b",
    tier: "specific",
    from: ["CLARIFY"],
    event: ["no_progress"],
    guard: "clarify_escalate",
    action: "escalate",
    to: "ESCALATE",
  },
  {
    id: "C-08",
    tier: "specific",
    from: ["CLARIFY"],
    event: ["user_override"],
    guard: "new_target",
    action: "clarify",
    to: "CLARIFY",
  },
  {
    id: "C-09",
    tier: "specific",
    from: ["AWAIT_USER"],
    event: ["user_abort"],
    guard: "always",
    action: "abort",
    to: "ABORTED",
  },

  // §3.3 Plan, design, replan. P-02 is ordered before P-01 on purpose.
  {
    id: "P-02",
    tier: "specific",
    from: ["PLAN"],
    event: ["plan_ready"],
    guard: "design_required",
    action: "design",
    to: "DESIGN",
  },
  {
    id: "P-01",
    tier: "specific",
    from: ["PLAN"],
    event: ["plan_ready"],
    guard: "plan_dispatch_ready",
    action: "plan",
    to: "DISPATCH",
  },
  {
    id: "P-03",
    tier: "specific",
    from: ["PLAN"],
    event: ["plan_invalid"],
    guard: "schema_repair_ok",
    action: "schema_repair",
    to: "SCHEMA_REPAIR",
  },
  // P-04 is split: an ambiguity blocker clarifies; any other blocker escalates.
  {
    id: "P-04a",
    tier: "specific",
    from: ["PLAN"],
    event: ["unresolved_blocker"],
    guard: "plan_blocker_ambiguity",
    action: "clarify",
    to: "CLARIFY",
  },
  {
    id: "P-04b",
    tier: "specific",
    from: ["PLAN"],
    event: ["unresolved_blocker"],
    guard: "plan_blocker_other",
    action: "escalate",
    to: "ESCALATE",
  },
  {
    id: "P-05",
    tier: "specific",
    from: ["DESIGN"],
    event: ["design_ready"],
    guard: "adr_valid",
    action: "plan",
    to: "PLAN",
  },
  {
    id: "P-06",
    tier: "specific",
    from: ["DESIGN"],
    event: ["design_blocked"],
    guard: "design_blocked_ambiguity",
    action: "clarify",
    to: "CLARIFY",
  },
  {
    id: "P-07",
    tier: "specific",
    from: ["DESIGN"],
    event: ["design_blocked"],
    guard: "design_blocked_architecture",
    action: "escalate",
    to: "ESCALATE",
  },
  {
    id: "P-08",
    tier: "specific",
    from: ["PLAN"],
    event: ["replan_requested"],
    guard: "replan_counter_lt_2",
    action: "replan",
    to: "REPLAN",
  },
  {
    id: "P-09",
    tier: "specific",
    from: ["REPLAN"],
    event: ["replan_ready"],
    guard: "replan_schema_valid",
    action: "replan",
    to: "PLAN",
  },
  {
    id: "P-10",
    tier: "specific",
    from: ["REPLAN"],
    event: ["replan_exhausted"],
    guard: "replan_counter_gte_2",
    action: "escalate",
    to: "ESCALATE",
  },

  // §3.4 Dispatch, build
  {
    id: "D-01",
    tier: "specific",
    from: ["DISPATCH"],
    event: ["task_ready"],
    guard: "task_ready",
    action: "dispatch",
    to: "BUILD",
  },
  {
    id: "D-03",
    tier: "specific",
    from: ["DISPATCH"],
    event: ["no_task_ready"],
    guard: "all_tasks_done",
    action: "integrate",
    to: "INTEGRATE",
  },
  {
    id: "D-09",
    tier: "specific",
    from: ["BUILD"],
    event: ["worker_handoff"],
    guard: "handoff_done_valid",
    action: "gate",
    to: "GATE",
  },

  // §3.5 Gate. The orchestrated VERIFY branch is deferred; Direct lands the
  // verified tree directly.
  {
    id: "G-01",
    tier: "specific",
    from: ["GATE"],
    event: ["gate_pass"],
    guard: "gate_pass_direct",
    action: "gate",
    to: "INTEGRATE",
  },

  // §3.6 Integrate. I-01 also has a DISPATCH target when tasks remain; this
  // slice implements the Direct single-task branch.
  {
    id: "I-01",
    tier: "specific",
    from: ["INTEGRATE"],
    event: ["integrate_ok"],
    guard: "integrate_ok_direct",
    action: "integrate",
    to: "DONE",
  },

  // §3.7 Global transitions. These are fallbacks over any non-terminal state.
  {
    id: "Z-01",
    tier: "global",
    from: "any",
    event: ["safety_trip"],
    guard: "always",
    action: "abort_safety",
    to: "ABORTED_SAFETY",
  },
  {
    id: "Z-02",
    tier: "global",
    from: "any",
    event: ["user_abort"],
    guard: "always",
    action: "abort",
    to: "ABORTED",
  },

  // §3.6 Terminal close
  {
    id: "X-15",
    tier: "specific",
    from: TERMINAL,
    event: ["run_finished"],
    guard: "always",
    action: "finish",
    to: "terminal",
  },
] as const satisfies readonly TransitionRow[];
