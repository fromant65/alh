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
import { ProjectLock } from "../store/lock";
import { runLockPath, runLogPath } from "../store/paths";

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
  const ts = fieldString(raw, "ts", lineNo);
  if (!Number.isFinite(Date.parse(ts))) {
    fail(lineNo, "'ts' must be a valid timestamp");
  }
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
      optionalFieldString(raw, "post_gate_seal_ref", lineNo);
      optionalFieldString(raw, "post_gate_log_ref", lineNo);
      break;
    case "published":
      fieldString(raw, "target_branch", lineNo);
      fieldString(raw, "landed_commit", lineNo);
      fieldString(raw, "published_commit", lineNo);
      fieldEnum(raw, "method", PUBLISH_METHODS, lineNo);
      optionalFieldString(raw, "post_gate_seal_ref", lineNo);
      optionalFieldString(raw, "post_gate_log_ref", lineNo);
      break;
    case "run_finished":
      fieldEnum(raw, "outcome", RUN_OUTCOMES, lineNo);
      break;
    default:
      fail(lineNo, `unknown event type: ${type}`);
  }

  return raw as unknown as LedgerEvent;
}

/** Validate and decode JSONL ledger text that was already read. */
export function parseEventsText(text: string, expectedRunId?: string): LedgerEvent[] {
  if (text.length === 0) return [];

  const lines = text.split("\n");
  const events: LedgerEvent[] = [];
  let baselineRunId: string | undefined = expectedRunId;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const lineNo = i + 1;
    if (line.length === 0) {
      if (i === lines.length - 1) continue;
      throw new LedgerCorruptError(lineNo, "blank line");
    }
    const event = parseEventLine(line, lineNo);
    if (baselineRunId === undefined) {
      baselineRunId = event.run_id;
    } else if (event.run_id !== baselineRunId) {
      if (expectedRunId !== undefined) {
        throw new LedgerCorruptError(
          lineNo,
          `run_id ${JSON.stringify(event.run_id)} does not match expected ${JSON.stringify(expectedRunId)}`,
        );
      }
      throw new LedgerCorruptError(
        lineNo,
        `run_id ${JSON.stringify(event.run_id)} differs from ${JSON.stringify(baselineRunId)}`,
      );
    }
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

/** Read a JSONL ledger. Missing file is an empty ledger; a bad line is fatal. */
export function readEvents(file: string, expectedRunId?: string): LedgerEvent[] {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return parseEventsText(text, expectedRunId);
}

function assertAppendable(
  runId: string,
  events: readonly LedgerEvent[],
  nextType: NewEvent["type"],
): void {
  if (events.length === 0) {
    if (nextType !== "run_started") {
      throw new Error(`run ${runId} has not been started: first event must be run_started`);
    }
    return;
  }
  if (events[0]?.type !== "run_started") {
    throw new Error(`run ${runId} is not active: first event is not run_started`);
  }
  if (events.some((event) => event.type === "run_finished")) {
    throw new Error(`run ${runId} is already finished`);
  }
  if (nextType === "run_started") {
    throw new Error(`run ${runId} has already started`);
  }
}

interface HeldRunLock {
  readonly lock: ProjectLock;
  readonly view: RunLog;
  active: boolean;
}

/**
 * Append-only writer for one run. Validates the candidate event before writing,
 * so an invalid event never reaches disk. Each append takes the per-run lock,
 * re-reads the ledger, enforces lifecycle ordering, and writes with O_APPEND +
 * fsync so stale/concurrent writers cannot duplicate seqs.
 */
export class RunLog {
  readonly file: string;
  readonly runId: string;
  readonly root: string;
  #events: LedgerEvent[];
  #held: HeldRunLock | null = null;

  private constructor(
    root: string,
    file: string,
    runId: string,
    events: LedgerEvent[],
  ) {
    this.root = root;
    this.file = file;
    this.runId = runId;
    this.#events = events;
  }

  static open(root: string, runId: string): RunLog {
    const file = runLogPath(root, runId);
    return new RunLog(root, file, runId, readEvents(file, runId));
  }

  static #openLocked(root: string, runId: string): RunLog {
    const file = runLogPath(root, runId);
    return new RunLog(root, file, runId, readEvents(file, runId));
  }

  all(): readonly LedgerEvent[] {
    return this.#events;
  }

  get nextSeq(): number {
    return this.#events.length;
  }

  append(input: NewEvent): LedgerEvent {
    if (this.#held !== null && this.#held.active) {
      return this.#appendUnderLock(input);
    }
    const lock = ProjectLock.acquire({ lockDir: runLockPath(this.root, this.runId) });
    try {
      return this.#appendUnderLock(input);
    } finally {
      lock.release();
    }
  }

  #appendUnderLock(input: NewEvent): LedgerEvent {
    const events = readEvents(this.file, this.runId);
    const event = {
      ...input,
      v: LEDGER_VERSION,
      seq: events.length,
      ts: new Date().toISOString(),
      run_id: this.runId,
    } as LedgerEvent;
    const line = JSON.stringify(event);
    const parsed = parseEventLine(line, events.length + 1);
    assertAppendable(this.runId, events, input.type);

    mkdirSync(path.dirname(this.file), { recursive: true });
    const fd = openSync(this.file, "a");
    try {
      writeSync(fd, `${line}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    events.push(parsed);
    this.#events = events;
    return parsed;
  }

  /**
   * Run `fn` while holding the per-run lock and pass it a fresh locked RunLog.
   * Calls to `locked.append(...)` reuse the held lock without reacquiring.
   * Nested calls on a log that already holds the lock are reentrant and reuse
   * the same fresh view. The lock is released in `finally`, even on throw.
   */
  withExclusive<T>(fn: (locked: RunLog) => T): T {
    if (this.#held !== null && this.#held.active) {
      return fn(this.#held.view);
    }
    const lock = ProjectLock.acquire({ lockDir: runLockPath(this.root, this.runId) });
    let locked: RunLog;
    try {
      locked = RunLog.#openLocked(this.root, this.runId);
      const held: HeldRunLock = {
        lock,
        view: locked,
        active: true,
      };
      // The freshly opened view and this instance share the held-lock record.
      locked.#held = held;
      this.#held = held;
    } catch (error) {
      lock.release();
      throw error;
    }
    const held = this.#held!;
    try {
      return fn(locked);
    } finally {
      try {
        const finalEvents = readEvents(this.file, this.runId);
        this.#events = finalEvents;
        locked.#events = [...finalEvents];
      } finally {
        held.active = false;
        this.#held = null;
        locked.#held = null;
        lock.release();
      }
    }
  }
}
