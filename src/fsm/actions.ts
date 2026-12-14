import type { ActionId } from "./types";

/**
 * Action descriptors consumed by the driver. `step` never executes them and
 * performs no I/O; it only returns the row whose action must run.
 */
export interface ActionDescriptor {
  /** Coarse category used by the driver to pick an executor. */
  kind: "record" | "control" | "terminal";
  description: string;
}

export const ACTIONS: Record<ActionId, ActionDescriptor> = {
  start_run: { kind: "record", description: "Create the run and task IDs and capture constraints." },
  triage: { kind: "record", description: "Record mode, task class, risk, roles and profile." },
  profile: { kind: "record", description: "Record the effective inference profile." },
  profile_switch: { kind: "control", description: "Ask the scheduler to switch the inference profile." },
  clarify: { kind: "record", description: "Record the ambiguity vector, target and assumptions." },
  plan: { kind: "record", description: "Persist the task graph and compute the ready set." },
  design: { kind: "record", description: "Create the design task and record the ADR." },
  replan: { kind: "record", description: "Build the plan delta and replace the task graph." },
  dispatch: { kind: "record", description: "Select the next ready task and lease a worker." },
  gate: { kind: "record", description: "Seal the deterministic gate and record evidence." },
  integrate: { kind: "record", description: "Land the verified tree and record the commit." },
  schema_repair: { kind: "control", description: "Re-dispatch the decision with a schema exemplar." },
  escalate: { kind: "control", description: "Escalate the run to a human with evidence." },
  pause: { kind: "control", description: "Checkpoint and pause the run." },
  abort: { kind: "control", description: "Cancel workers and close the run as aborted." },
  abort_safety: { kind: "control", description: "Snapshot, cancel workers and trip the safety stop." },
  finish: { kind: "terminal", description: "Close the ledger with the terminal outcome." },
};
