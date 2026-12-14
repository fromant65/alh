import type { FsmState, TransitionRow } from "./types";

/**
 * Transition table, slice 0.4a: Direct happy path, global abort/safety and
 * terminal close. Ids match docs/fsm-spec.md §3.
 *
 * Specific rows are evaluated first. Global rows (Z-01/Z-02) are fallbacks:
 * they only run when no specific guard holds, so later specific user_abort rows
 * (D-16, X-14, C-09, ...) win without touching this table.
 *
 * Pending (0.4b, not implemented here — do not invent rows):
 * - §3.1: T-04, T-06..T-10
 * - §3.2: C-01..C-09
 * - §3.3: P-02..P-10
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
  // T-05's clarify branch is deferred; a task that needs clarify fails closed
  // at PROFILE because `profile_matches_task` does not hold.
  {
    id: "T-05",
    tier: "specific",
    from: ["PROFILE"],
    event: ["profile_ok"],
    guard: "profile_matches_task",
    action: "profile",
    to: "PLAN",
  },

  // §3.3 Plan
  {
    id: "P-01",
    tier: "specific",
    from: ["PLAN"],
    event: ["plan_ready"],
    guard: "plan_valid",
    action: "plan",
    to: "DISPATCH",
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
