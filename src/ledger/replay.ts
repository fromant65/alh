import type {
  DecisionKind,
  FsmState,
  GateResult,
  HandoffStatus,
  LedgerEvent,
  Role,
  RunMode,
  RunOutcome,
} from "./events";

export class LedgerInvariantError extends Error {
  constructor(seq: number, message: string) {
    super(`ledger seq ${seq}: ${message}`);
    this.name = "LedgerInvariantError";
  }
}

export interface GateState {
  command_id: string;
  tree_hash: string;
  result: GateResult;
}

export interface TaskState {
  task_id: string;
  role: Role;
  attempt: number;
  status: "dispatched" | HandoffStatus;
  gate?: GateState;
}

export interface DecisionState {
  kind: DecisionKind;
  ref: string;
  conversation_seq: number;
}

export interface LastTransition {
  from: FsmState | null;
  to: FsmState;
  event?: string;
  guard?: string;
  actor?: string;
  task_id?: string;
}

export interface RunState {
  run_id: string;
  started: boolean;
  mode: RunMode | null;
  goal: string | null;
  constraint_epoch: number;
  state: FsmState | null;
  tasks: Record<string, TaskState>;
  decisions: DecisionState[];
  last_transition: LastTransition | null;
  last_seq: number;
  outcome: RunOutcome | null;
}

export function emptyState(runId: string): RunState {
  return {
    run_id: runId,
    started: false,
    mode: null,
    goal: null,
    constraint_epoch: 0,
    state: null,
    tasks: {},
    decisions: [],
    last_transition: null,
    last_seq: -1,
    outcome: null,
  };
}

/**
 * Fold the event log into run state. Pure and deterministic: no clock, no I/O.
 * Throws LedgerInvariantError when the log violates FSM/ledger rules.
 */
export function replay(runId: string, events: readonly LedgerEvent[]): RunState {
  const state = emptyState(runId);

  for (let i = 0; i < events.length; i++) {
    const event = events[i]!;

    if (event.run_id !== runId) {
      throw new LedgerInvariantError(event.seq, `run_id ${event.run_id} does not match ${runId}`);
    }
    if (event.seq !== i) {
      throw new LedgerInvariantError(event.seq, `expected seq ${i}`);
    }
    if (state.outcome !== null) {
      throw new LedgerInvariantError(event.seq, "event after run_finished");
    }
    if (i === 0 && event.type !== "run_started") {
      throw new LedgerInvariantError(event.seq, "first event must be run_started");
    }
    if (i > 0 && event.type === "run_started") {
      throw new LedgerInvariantError(event.seq, "duplicate run_started");
    }

    switch (event.type) {
      case "run_started":
        state.started = true;
        state.mode = event.mode;
        state.goal = event.goal;
        state.constraint_epoch = event.constraint_epoch;
        break;

      case "state_entered":
        if (event.from !== state.state) {
          throw new LedgerInvariantError(
            event.seq,
            `from ${String(event.from)} does not match current ${String(state.state)}`,
          );
        }
        state.state = event.state;
        {
          const transition: LastTransition = { from: event.from, to: event.state };
          if (event.event !== undefined) transition.event = event.event;
          if (event.guard !== undefined) transition.guard = event.guard;
          if (event.actor !== undefined) transition.actor = event.actor;
          if (event.task_id !== undefined) transition.task_id = event.task_id;
          state.last_transition = transition;
        }
        break;

      case "task_dispatched": {
        const existing = state.tasks[event.task_id];
        if (existing !== undefined) {
          if (event.role !== existing.role) {
            throw new LedgerInvariantError(
              event.seq,
              `task ${event.task_id} role mismatch on re-dispatch: got ${event.role}, expected ${existing.role}`,
            );
          }
          if (event.attempt <= existing.attempt) {
            throw new LedgerInvariantError(
              event.seq,
              `task ${event.task_id} dispatched twice without a higher attempt (got ${event.attempt}, current ${existing.attempt})`,
            );
          }
          existing.attempt = event.attempt;
          existing.status = "dispatched";
          break;
        }
        state.tasks[event.task_id] = {
          task_id: event.task_id,
          role: event.role,
          attempt: event.attempt,
          status: "dispatched",
        };
        break;
      }

      // Reproduction events happen before the task's first task_dispatched:
      // accept them without requiring or mutating TaskState.
      case "reproduce_dispatched":
      case "reproduce_sealed":
        break;

      case "verify_dispatched":
        if (state.tasks[event.task_id] === undefined) {
          throw new LedgerInvariantError(
            event.seq,
            `verify dispatch for unknown task ${event.task_id}`,
          );
        }
        break;

      case "verify_verdict":
        if (state.tasks[event.task_id] === undefined) {
          throw new LedgerInvariantError(
            event.seq,
            `verify verdict for unknown task ${event.task_id}`,
          );
        }
        break;

      case "handoff_received": {
        const task = state.tasks[event.task_id];
        if (task === undefined) {
          throw new LedgerInvariantError(event.seq, `handoff for unknown task ${event.task_id}`);
        }
        task.status = event.status;
        break;
      }

      case "gate_sealed": {
        const task = state.tasks[event.task_id];
        if (task === undefined) {
          throw new LedgerInvariantError(event.seq, `gate for unknown task ${event.task_id}`);
        }
        task.gate = {
          command_id: event.command_id,
          tree_hash: event.tree_hash,
          result: event.result,
        };
        break;
      }

      case "run_finished":
        state.outcome = event.outcome;
        break;

      case "constraint_epoch_changed":
        state.constraint_epoch = event.constraint_epoch;
        break;

      case "decision":
        state.decisions.push({
          kind: event.kind,
          ref: event.decision_ref,
          conversation_seq: event.conversation_seq,
        });
        break;

      default: {
        const unreachable: never = event;
        throw new LedgerInvariantError(0, `unhandled event ${String(unreachable)}`);
      }
    }

    state.last_seq = event.seq;
  }

  return state;
}
