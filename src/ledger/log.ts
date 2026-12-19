import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import * as path from "node:path";
import {
  GATE_RESULTS,
  LEDGER_VERSION,
  PUBLISH_METHODS,
  RUN_OUTCOMES,
  type LedgerEvent,
  type NewEvent,
} from "./events";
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

function optionalFieldString(raw: Record<string, unknown>, key: string, lineNo: number): void {
  if (raw[key] !== undefined) fieldString(raw, key, lineNo);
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
      fieldString(raw, "goal", lineNo);
      break;
    case "gate_sealed":
      optionalFieldString(raw, "task_id", lineNo);
      fieldString(raw, "command_id", lineNo);
      fieldString(raw, "tree_hash", lineNo);
      fieldEnum(raw, "result", GATE_RESULTS, lineNo);
      optionalFieldString(raw, "seal_ref", lineNo);
      optionalFieldString(raw, "log_ref", lineNo);
      break;
    case "landed":
      fieldString(raw, "task_id", lineNo);
      fieldString(raw, "base_commit", lineNo);
      fieldString(raw, "tree_hash", lineNo);
      fieldString(raw, "landed_commit", lineNo);
      fieldString(raw, "integration_ref", lineNo);
      break;
    case "published":
      fieldString(raw, "target_branch", lineNo);
      fieldString(raw, "landed_commit", lineNo);
      fieldString(raw, "published_commit", lineNo);
      fieldEnum(raw, "method", PUBLISH_METHODS, lineNo);
      break;
    case "run_finished":
      fieldEnum(raw, "outcome", RUN_OUTCOMES, lineNo);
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
    const event = parseEventLine(line, lineNo);
    if (event.seq !== events.length) {
      throw new LedgerCorruptError(
        lineNo,
        `expected seq ${events.length}, got ${event.seq}`,
      );
    }
    events.push(event);
  }
  return events;
}

/**
 * Append-only writer for one run. Validates the candidate event before writing,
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
    return new RunLog(file, runId, readEvents(file));
  }

  all(): readonly LedgerEvent[] {
    return this.#events;
  }

  get nextSeq(): number {
    return this.#events.length;
  }

  append(input: NewEvent): LedgerEvent {
    const event = {
      ...input,
      v: LEDGER_VERSION,
      seq: this.#events.length,
      ts: new Date().toISOString(),
      run_id: this.runId,
    } as LedgerEvent;
    const line = JSON.stringify(event);
    const parsed = parseEventLine(line, this.#events.length + 1);

    mkdirSync(path.dirname(this.file), { recursive: true });
    const fd = openSync(this.file, "a");
    try {
      writeSync(fd, `${line}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    this.#events.push(parsed);
    return parsed;
  }
}
