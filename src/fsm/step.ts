import { ACTIONS } from "./actions";
import { GUARDS } from "./guards";
import {
  FSM_EVENTS,
  FSM_STATES,
  isTerminalState,
  type FsmEvent,
  type FsmState,
  type TransitionContext,
  type TransitionResult,
  type TransitionRow,
} from "./types";

export class TableValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TableValidationError";
  }
}

export class NoTransitionError extends Error {
  constructor(
    readonly state: FsmState,
    readonly event: FsmEvent,
  ) {
    super(`no transition from ${state} on ${event}`);
    this.name = "NoTransitionError";
  }
}

export class AmbiguousTransitionError extends Error {
  constructor(
    readonly state: FsmState,
    readonly event: FsmEvent,
    readonly rowIds: readonly string[],
  ) {
    super(`ambiguous transition from ${state} on ${event}: ${rowIds.join(", ")}`);
    this.name = "AmbiguousTransitionError";
  }
}

const STATE_SET: ReadonlySet<string> = new Set(FSM_STATES);
const EVENT_SET: ReadonlySet<string> = new Set(FSM_EVENTS);

function fromKey(from: readonly FsmState[] | "any"): string {
  return from === "any" ? "any" : [...from].sort().join(",");
}

/**
 * Structural validation. Unknown ids are a programming error, not a runtime
 * event: they throw here so a broken table can never silently skip a transition.
 */
export function validateTable(table: readonly TransitionRow[]): void {
  const ids = new Set<string>();
  const triples = new Map<string, TransitionRow>();

  for (const row of table) {
    if (row.id.length === 0) {
      throw new TableValidationError("row id must not be empty");
    }
    if (ids.has(row.id)) {
      throw new TableValidationError(`duplicate row id: ${row.id}`);
    }
    ids.add(row.id);

    if (row.tier !== "specific" && row.tier !== "global") {
      throw new TableValidationError(`row ${row.id}: unknown tier '${String(row.tier)}'`);
    }

    if (row.from !== "any") {
      if (row.from.length === 0) {
        throw new TableValidationError(`row ${row.id}: 'from' must not be empty`);
      }
      for (const state of row.from) {
        if (!STATE_SET.has(state)) {
          throw new TableValidationError(`row ${row.id}: unknown state '${state}' in 'from'`);
        }
      }
    }

    if (row.event.length === 0) {
      throw new TableValidationError(`row ${row.id}: 'event' must not be empty`);
    }
    for (const event of row.event) {
      if (!EVENT_SET.has(event)) {
        throw new TableValidationError(`row ${row.id}: unknown event '${event}'`);
      }
    }

    if (!Object.hasOwn(GUARDS, row.guard)) {
      throw new TableValidationError(`row ${row.id}: unknown guard '${row.guard}'`);
    }
    if (!Object.hasOwn(ACTIONS, row.action)) {
      throw new TableValidationError(`row ${row.id}: unknown action '${row.action}'`);
    }

    if (row.to !== "origin" && row.to !== "terminal" && !STATE_SET.has(row.to)) {
      throw new TableValidationError(`row ${row.id}: unknown target '${row.to}'`);
    }

    const triple = `${row.tier}|${fromKey(row.from)}|${[...row.event].sort().join(",")}|${row.guard}`;
    const previous = triples.get(triple);
    if (previous !== undefined && previous.to !== row.to) {
      throw new TableValidationError(
        `row ${row.id}: conflicting target '${row.to}' for (from, event, guard) of row ${previous.id}`,
      );
    }
    triples.set(triple, row);
  }
}

/**
 * Pure transition function. No I/O, no mutation, no clock.
 *
 * Precedence is explicit: specific rows are evaluated first. If exactly one
 * specific guard holds it wins; otherwise global rows are the fallback. Each
 * evaluated tier must produce exactly one match.
 */
export function step(
  table: readonly TransitionRow[],
  state: FsmState,
  event: FsmEvent,
  ctx: TransitionContext,
): TransitionResult {
  const specific = evaluateTier(table, "specific", state, event, ctx);
  if (specific.length > 1) {
    throw new AmbiguousTransitionError(
      state,
      event,
      specific.map((row) => row.id),
    );
  }
  if (specific.length === 1) {
    const row = specific[0]!;
    return { row, to: row.to };
  }

  const global = evaluateTier(table, "global", state, event, ctx);
  if (global.length > 1) {
    throw new AmbiguousTransitionError(
      state,
      event,
      global.map((row) => row.id),
    );
  }
  if (global.length === 1) {
    const row = global[0]!;
    return { row, to: row.to };
  }

  throw new NoTransitionError(state, event);
}

/** True guards in one tier whose (from, event) matches the input. */
function evaluateTier(
  table: readonly TransitionRow[],
  tier: TransitionRow["tier"],
  state: FsmState,
  event: FsmEvent,
  ctx: TransitionContext,
): TransitionRow[] {
  const matches: TransitionRow[] = [];

  for (const row of table) {
    if (row.tier !== tier) continue;
    if (!row.event.includes(event)) continue;
    if (row.from === "any") {
      // Z-01/Z-02 are "any non-terminal"; terminals close only via X-15.
      if (isTerminalState(state)) continue;
    } else if (!row.from.includes(state)) {
      continue;
    }

    const guard = GUARDS[row.guard];
    if (guard === undefined) {
      throw new TableValidationError(`row ${row.id}: unknown guard '${row.guard}'`);
    }
    if (guard(ctx)) matches.push(row);
  }

  return matches;
}
