export const LEDGER_VERSION = 2 as const;

export type GateResult = "pass" | "fail" | "invalid";
export type RunOutcome = "done" | "failed" | "aborted";
export type PublishMethod = "update-ref" | "ff-merge" | "merge";

export interface EventEnvelope {
  v: typeof LEDGER_VERSION;
  seq: number;
  ts: string;
  run_id: string;
}

/** Event payloads accepted by RunLog.append. The envelope is added by the writer. */
export type NewEvent =
  | { type: "run_started"; goal: string }
  | {
      type: "gate_sealed";
      task_id?: string;
      command_id: string;
      tree_hash: string;
      result: GateResult;
      seal_ref?: string;
      log_ref?: string;
    }
  | {
      type: "landed";
      task_id: string;
      base_commit: string;
      tree_hash: string;
      landed_commit: string;
      integration_ref: string;
      post_gate_seal_ref?: string;
      post_gate_log_ref?: string;
    }
  | {
      type: "published";
      target_branch: string;
      landed_commit: string;
      published_commit: string;
      method: PublishMethod;
      post_gate_seal_ref?: string;
      post_gate_log_ref?: string;
    }
  | { type: "run_finished"; outcome: RunOutcome };

export type LedgerEvent = EventEnvelope & NewEvent;
export type LedgerEventType = NewEvent["type"];

export const LEDGER_EVENT_TYPES: readonly LedgerEventType[] = [
  "run_started",
  "gate_sealed",
  "landed",
  "published",
  "run_finished",
];
export const GATE_RESULTS: readonly GateResult[] = ["pass", "fail", "invalid"];
export const RUN_OUTCOMES: readonly RunOutcome[] = ["done", "failed", "aborted"];
export const PUBLISH_METHODS: readonly PublishMethod[] = ["update-ref", "ff-merge", "merge"];
