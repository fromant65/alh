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
  plan: { kind: "record", description: "Persist the task graph and compute the ready set." },
  dispatch: { kind: "record", description: "Select the next ready task and lease a worker." },
  gate: { kind: "record", description: "Seal the deterministic gate and record evidence." },
  integrate: { kind: "record", description: "Land the verified tree and record the commit." },
  abort: { kind: "control", description: "Cancel workers and close the run as aborted." },
  abort_safety: { kind: "control", description: "Snapshot, cancel workers and trip the safety stop." },
  finish: { kind: "terminal", description: "Close the ledger with the terminal outcome." },
};
