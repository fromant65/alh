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
  advisory: {
    kind: "record",
    description: "Run a read-only researcher/architect task and persist its handoff.",
  },
  reproduce: {
    kind: "record",
    description: "Create the reproduction task and record its base-commit test evidence.",
  },
  gate: { kind: "record", description: "Seal the deterministic gate and record evidence." },
  verify: { kind: "record", description: "Record the verifier verdict and its evidence." },
  integrate: { kind: "record", description: "Land the verified tree and record the commit." },
  repair: { kind: "record", description: "Build a repair brief from the blocker batch and return to BUILD." },
  schema_repair: { kind: "control", description: "Re-dispatch the decision with a schema exemplar." },
  infra_retry: { kind: "control", description: "Back off, record the infra retry and resume the origin step." },
  block: { kind: "record", description: "Record the structured blocked reason and route it." },
  escalate: { kind: "control", description: "Escalate the run to a human with evidence." },
  pause: { kind: "control", description: "Checkpoint and pause the run." },
  resume: { kind: "control", description: "Resume the run at the state recorded before the pause." },
  abort: { kind: "control", description: "Cancel workers and close the run as aborted." },
  abort_safety: { kind: "control", description: "Snapshot, cancel workers and trip the safety stop." },
  fail: { kind: "control", description: "Close the run as failed with the recorded reason." },
  finish: { kind: "terminal", description: "Close the ledger with the terminal outcome." },
};
