import type { DecisionKind } from "../orchestrator/types";
import type { FsmEvent, FsmState } from "../fsm/types";

export const LEDGER_VERSION = 1 as const;

export type RunMode = "direct" | "feature" | "bugfix";
export type Role = "builder" | "verifier" | "researcher" | "architect";

// The FSM owns the state vocabulary; the ledger depends on it, never the reverse.
export { FSM_STATES } from "../fsm/types";
export type { FsmEvent, FsmState };
export type { DecisionKind };

export type HandoffStatus = "done" | "blocked" | "failed";
export type GateResult = "pass" | "fail";
export type VerifyVerdict = "pass" | "fail" | "blocked";
export type RunOutcome = "done" | "failed" | "aborted";
export type TransitionActor = "driver" | "worker" | "verifier" | "orchestrator";

export const RUN_MODES: readonly RunMode[] = ["direct", "feature", "bugfix"];
export const ROLES: readonly Role[] = ["builder", "verifier", "researcher", "architect"];
export const HANDOFF_STATUSES: readonly HandoffStatus[] = ["done", "blocked", "failed"];
export const GATE_RESULTS: readonly GateResult[] = ["pass", "fail"];
export const VERIFY_VERDICTS: readonly VerifyVerdict[] = ["pass", "fail", "blocked"];
export const RUN_OUTCOMES: readonly RunOutcome[] = ["done", "failed", "aborted"];
export const TRANSITION_ACTORS: readonly TransitionActor[] = [
  "driver",
  "worker",
  "verifier",
  "orchestrator",
];
export const DECISION_KINDS: readonly DecisionKind[] = [
  "triage",
  "plan",
  "repair",
  "profile",
  "clarify",
  "integrate",
];

export interface EventEnvelope {
  v: typeof LEDGER_VERSION;
  seq: number;
  ts: string;
  run_id: string;
}

/** Event payloads accepted by RunLog.append. The envelope is added by the writer. */
export type NewEvent =
  | { type: "run_started"; mode: RunMode; goal: string; constraint_epoch: number }
  | { type: "constraint_epoch_changed"; constraint_epoch: number }
  | {
      type: "state_entered";
      state: FsmState;
      from: FsmState | null;
      event?: FsmEvent;
      guard?: string;
      actor?: TransitionActor;
      task_id?: string;
    }
  | { type: "task_dispatched"; task_id: string; role: Role; attempt: number }
  | { type: "reproduce_dispatched"; task_id: string; attempt: number }
  | {
      type: "reproduce_sealed";
      task_id: string;
      attempt: number;
      command_id: string;
      tree_hash: string;
      result: GateResult;
    }
  | { type: "verify_dispatched"; task_id: string; attempt: number }
  | {
      type: "verify_verdict";
      task_id: string;
      verdict: VerifyVerdict;
      handoff_ref: string;
    }
  | { type: "handoff_received"; task_id: string; status: HandoffStatus }
  | {
      type: "gate_sealed";
      task_id: string;
      command_id: string;
      tree_hash: string;
      result: GateResult;
    }
  | { type: "run_finished"; outcome: RunOutcome }
  | {
      type: "decision";
      kind: DecisionKind;
      decision_ref: string;
      conversation_seq: number;
    };

export type LedgerEvent = EventEnvelope & NewEvent;
export type LedgerEventType = NewEvent["type"];

export const LEDGER_EVENT_TYPES: readonly LedgerEventType[] = [
  "run_started",
  "state_entered",
  "task_dispatched",
  "verify_dispatched",
  "verify_verdict",
  "handoff_received",
  "gate_sealed",
  "run_finished",
  "decision",
  "reproduce_dispatched",
  "reproduce_sealed",
  "constraint_epoch_changed",
];
