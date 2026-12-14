export const LEDGER_VERSION = 1 as const;

export type RunMode = "direct" | "feature" | "bugfix";
export type Role = "builder" | "verifier" | "researcher" | "architect";

export type FsmState =
  | "TRIAGE"
  | "PROFILE"
  | "PROFILE_SWITCH"
  | "CLARIFY"
  | "AWAIT_USER"
  | "PLAN"
  | "DESIGN"
  | "DISPATCH"
  | "REPRODUCE"
  | "BUILD"
  | "GATE"
  | "VERIFY"
  | "REPAIR"
  | "INTEGRATE"
  | "REPLAN"
  | "BLOCKED"
  | "SCHEMA_REPAIR"
  | "INFRA_RETRY"
  | "ESCALATE"
  | "AWAIT_HUMAN"
  | "PAUSED"
  | "DONE"
  | "FAILED"
  | "ABORTED"
  | "ABORTED_SAFETY";

export type HandoffStatus = "done" | "blocked" | "failed";
export type GateResult = "pass" | "fail";
export type RunOutcome = "done" | "failed" | "aborted";

export const RUN_MODES: readonly RunMode[] = ["direct", "feature", "bugfix"];
export const ROLES: readonly Role[] = ["builder", "verifier", "researcher", "architect"];
export const FSM_STATES: readonly FsmState[] = [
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
];
export const HANDOFF_STATUSES: readonly HandoffStatus[] = ["done", "blocked", "failed"];
export const GATE_RESULTS: readonly GateResult[] = ["pass", "fail"];
export const RUN_OUTCOMES: readonly RunOutcome[] = ["done", "failed", "aborted"];

export interface EventEnvelope {
  v: typeof LEDGER_VERSION;
  seq: number;
  ts: string;
  run_id: string;
}

/** Event payloads accepted by RunLog.append. The envelope is added by the writer. */
export type NewEvent =
  | { type: "run_started"; mode: RunMode; goal: string; constraint_epoch: number }
  | { type: "state_entered"; state: FsmState; from: FsmState | null }
  | { type: "task_dispatched"; task_id: string; role: Role; attempt: number }
  | { type: "handoff_received"; task_id: string; status: HandoffStatus }
  | {
      type: "gate_sealed";
      task_id: string;
      command_id: string;
      tree_hash: string;
      result: GateResult;
    }
  | { type: "run_finished"; outcome: RunOutcome };

export type LedgerEvent = EventEnvelope & NewEvent;
export type LedgerEventType = NewEvent["type"];

export const LEDGER_EVENT_TYPES: readonly LedgerEventType[] = [
  "run_started",
  "state_entered",
  "task_dispatched",
  "handoff_received",
  "gate_sealed",
  "run_finished",
];
