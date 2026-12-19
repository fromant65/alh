import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import * as path from "node:path";
import {
  DECISION_KINDS,
  FSM_STATES,
  GATE_RESULTS,
  HANDOFF_STATUSES,
  LEDGER_VERSION,
  ROLES,
  RUN_MODES,
  RUN_OUTCOMES,
  TRANSITION_ACTORS,
  VERIFY_VERDICTS,
  type FsmState,
  type GateResult,
  type HandoffStatus,
  type LedgerEvent,
  type NewEvent,
  type Role,
  type RunMode,
  type RunOutcome,
  type VerifyVerdict,
} from "./events";
import { FSM_EVENTS } from "../fsm/types";
import { replay } from "./replay";
import { runLogPath } from "../store/paths";

export class LedgerCorruptError extends Error {
  constructor(
    readonly line: number,
    message: string,
  ) {
    super(`ledger line ${line}: ${message}`);
    this.name = "LedgerCorruptError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(lineNo: number, message: string): never {
  throw new LedgerCorruptError(lineNo, message);
}

function fieldString(raw: Record<string, unknown>, key: string, lineNo: number): string {
  const value = raw[key];
  if (typeof value !== "string") fail(lineNo, `'${key}' must be a string`);
  if (value.length === 0) fail(lineNo, `'${key}' must not be empty`);
  return value;
}

function fieldInt(
  raw: Record<string, unknown>,
  key: string,
  lineNo: number,
  min: number,
): number {
  const value = raw[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < min) {
    fail(lineNo, `'${key}' must be an integer >= ${min}`);
  }
  return value;
}

function fieldEnum<T extends string>(
  raw: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  lineNo: number,
): T {
  const value = raw[key];
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    fail(lineNo, `'${key}' must be one of: ${allowed.join(", ")}`);
  }
  return value as T;
}

function fieldNullableEnum<T extends string>(
  raw: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  lineNo: number,
): T | null {
  if (raw[key] === null) return null;
  return fieldEnum(raw, key, allowed, lineNo);
}

/** Validate and decode one JSONL line. Never trusts the file on disk. */
export function parseEventLine(line: string, lineNo: number): LedgerEvent {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    fail(lineNo, "invalid JSON");
  }
  if (!isRecord(raw)) fail(lineNo, "event is not an object");

  if (raw["v"] !== LEDGER_VERSION) fail(lineNo, `'v' must be ${LEDGER_VERSION}`);
  fieldInt(raw, "seq", lineNo, 0);
  fieldString(raw, "ts", lineNo);
  fieldString(raw, "run_id", lineNo);

  const type = fieldString(raw, "type", lineNo);
  switch (type) {
    case "run_started":
      fieldEnum(raw, "mode", RUN_MODES, lineNo);
      fieldString(raw, "goal", lineNo);
      fieldInt(raw, "constraint_epoch", lineNo, 0);
      break;
    case "state_entered":
      fieldEnum(raw, "state", FSM_STATES, lineNo);
      fieldNullableEnum(raw, "from", FSM_STATES, lineNo);
      if (raw["event"] !== undefined) fieldEnum(raw, "event", FSM_EVENTS, lineNo);
      if (raw["guard"] !== undefined) fieldString(raw, "guard", lineNo);
      if (raw["actor"] !== undefined) fieldEnum(raw, "actor", TRANSITION_ACTORS, lineNo);
      if (raw["task_id"] !== undefined) fieldString(raw, "task_id", lineNo);
      break;
    case "task_dispatched":
      fieldString(raw, "task_id", lineNo);
      fieldEnum(raw, "role", ROLES, lineNo);
      fieldInt(raw, "attempt", lineNo, 0);
      break;
    case "reproduce_dispatched":
      fieldString(raw, "task_id", lineNo);
      fieldInt(raw, "attempt", lineNo, 1);
      break;
    case "reproduce_sealed":
      fieldString(raw, "task_id", lineNo);
      fieldInt(raw, "attempt", lineNo, 1);
      fieldString(raw, "command_id", lineNo);
      fieldString(raw, "tree_hash", lineNo);
      fieldEnum(raw, "result", GATE_RESULTS, lineNo);
      break;
    case "verify_dispatched":
      fieldString(raw, "task_id", lineNo);
      fieldInt(raw, "attempt", lineNo, 1);
      break;
    case "verify_verdict":
      fieldString(raw, "task_id", lineNo);
      fieldEnum(raw, "verdict", VERIFY_VERDICTS, lineNo);
      fieldString(raw, "handoff_ref", lineNo);
      break;
    case "handoff_received":
      fieldString(raw, "task_id", lineNo);
      fieldEnum(raw, "status", HANDOFF_STATUSES, lineNo);
      break;
    case "gate_sealed":
      fieldString(raw, "task_id", lineNo);
      fieldString(raw, "command_id", lineNo);
      fieldString(raw, "tree_hash", lineNo);
      fieldEnum(raw, "result", GATE_RESULTS, lineNo);
      break;
    case "run_finished":
      fieldEnum(raw, "outcome", RUN_OUTCOMES, lineNo);
      break;
    case "constraint_epoch_changed":
      fieldInt(raw, "constraint_epoch", lineNo, 0);
      break;
    case "decision":
      fieldEnum(raw, "kind", DECISION_KINDS, lineNo);
      fieldString(raw, "decision_ref", lineNo);
      fieldInt(raw, "conversation_seq", lineNo, 0);
      break;
    default:
      fail(lineNo, `unknown event type: ${type}`);
  }

  return raw as unknown as LedgerEvent;
}

/** Read a JSONL ledger. Missing file is an empty ledger; a bad line is fatal. */
export function readEvents(file: string): LedgerEvent[] {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }

  if (text.length === 0) return [];

  const lines = text.split("\n");
  const events: LedgerEvent[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const lineNo = i + 1;
    if (line.length === 0) {
      if (i === lines.length - 1) continue;
      throw new LedgerCorruptError(lineNo, "blank line");
    }
    events.push(parseEventLine(line, lineNo));
  }
  return events;
}

/**
 * Append-only writer for one run. Validates the candidate log before writing,
 * so an invalid event never reaches disk.
 */
export class RunLog {
  readonly file: string;
  readonly runId: string;
  readonly #events: LedgerEvent[];

  private constructor(file: string, runId: string, events: LedgerEvent[]) {
    this.file = file;
    this.runId = runId;
    this.#events = events;
  }

  static open(root: string, runId: string): RunLog {
    const file = runLogPath(root, runId);
    const events = readEvents(file);
    replay(runId, events);
    return new RunLog(file, runId, events);
  }

  all(): readonly LedgerEvent[] {
    return this.#events;
  }

  get nextSeq(): number {
    return this.#events.length;
  }

  append(input: NewEvent): LedgerEvent {
    const event = {
      v: LEDGER_VERSION,
      seq: this.#events.length,
      ts: new Date().toISOString(),
      run_id: this.runId,
      ...input,
    } as LedgerEvent;

    replay(this.runId, [...this.#events, event]);

    mkdirSync(path.dirname(this.file), { recursive: true });
    const fd = openSync(this.file, "a");
    try {
      writeSync(fd, `${JSON.stringify(event)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    this.#events.push(event);
    return event;
  }
}

export type {
  FsmState,
  GateResult,
  HandoffStatus,
  Role,
  RunMode,
  RunOutcome,
  VerifyVerdict,
};
