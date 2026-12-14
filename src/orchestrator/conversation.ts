import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import * as path from "node:path";
import type { ChatMessage, ConversationEntry, ConversationKind } from "./types";

const ROLES: readonly ChatMessage["role"][] = ["system", "user", "assistant"];
const KINDS: readonly ConversationKind[] = ["seed", "event", "decision"];

const ROLES_BY_KIND: Record<ConversationKind, readonly ChatMessage["role"][]> = {
  seed: ["system", "user"],
  event: ["user"],
  decision: ["assistant"],
};

export class ConversationCorruptError extends Error {
  constructor(
    readonly line: number,
    message: string,
  ) {
    super(`conversation line ${line}: ${message}`);
    this.name = "ConversationCorruptError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(lineNo: number, message: string): never {
  throw new ConversationCorruptError(lineNo, message);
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

function assertPairing(
  role: ChatMessage["role"],
  kind: ConversationKind,
  lineNo?: number,
): void {
  if (!ROLES_BY_KIND[kind].includes(role)) {
    const message = `role '${role}' is not valid for kind '${kind}'`;
    if (lineNo === undefined) throw new Error(message);
    fail(lineNo, message);
  }
}

/** Validate and decode one JSONL line. Never trusts the file on disk. */
function parseEntryLine(line: string, lineNo: number, expectedSeq: number): ConversationEntry {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    fail(lineNo, "invalid JSON");
  }
  if (!isRecord(raw)) fail(lineNo, "entry is not an object");

  const seq = raw["seq"];
  if (typeof seq !== "number" || !Number.isInteger(seq) || seq < 0) {
    fail(lineNo, "'seq' must be an integer >= 0");
  }
  if (seq !== expectedSeq) fail(lineNo, `expected seq ${expectedSeq}, got ${seq}`);

  const ts = raw["ts"];
  if (typeof ts !== "string" || ts.length === 0) {
    fail(lineNo, "'ts' must be a non-empty string");
  }

  const role = fieldEnum(raw, "role", ROLES, lineNo);
  const kind = fieldEnum(raw, "kind", KINDS, lineNo);
  assertPairing(role, kind, lineNo);

  const content = raw["content"];
  if (typeof content !== "string") fail(lineNo, "'content' must be a string");

  const ref = raw["ref"];
  if (ref !== undefined && typeof ref !== "string") {
    fail(lineNo, "'ref' must be a string");
  }

  const entry: ConversationEntry = { seq, ts, role, kind, content };
  if (ref !== undefined) entry.ref = ref;
  return entry;
}

function readEntries(file: string): ConversationEntry[] {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }

  if (text.length === 0) return [];

  const lines = text.split("\n");
  const entries: ConversationEntry[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const lineNo = i + 1;
    if (line.length === 0) {
      if (i === lines.length - 1) continue;
      fail(lineNo, "blank line");
    }
    entries.push(parseEntryLine(line, lineNo, entries.length));
  }
  return entries;
}

/**
 * Append-only conversation log for one run. The ledger remains the source of
 * truth for state; this file is the model's context.
 */
export class ConversationLog {
  readonly file: string;
  readonly #entries: ConversationEntry[];

  private constructor(file: string, entries: ConversationEntry[]) {
    this.file = file;
    this.#entries = entries;
  }

  static open(runDir: string): ConversationLog {
    const file = path.join(runDir, "conversation.jsonl");
    return new ConversationLog(file, readEntries(file));
  }

  append(input: {
    role: ChatMessage["role"];
    kind: ConversationKind;
    content: string;
    ref?: string;
  }): ConversationEntry {
    if (!ROLES.includes(input.role)) {
      throw new Error(`invalid conversation role: ${String(input.role)}`);
    }
    if (!KINDS.includes(input.kind)) {
      throw new Error(`invalid conversation kind: ${String(input.kind)}`);
    }
    assertPairing(input.role, input.kind);
    if (input.ref !== undefined && typeof input.ref !== "string") {
      throw new Error("'ref' must be a string");
    }

    const base: ConversationEntry = {
      seq: this.#entries.length,
      ts: new Date().toISOString(),
      role: input.role,
      kind: input.kind,
      content: input.content,
    };
    const entry: ConversationEntry = input.ref === undefined ? base : { ...base, ref: input.ref };

    mkdirSync(path.dirname(this.file), { recursive: true });
    const fd = openSync(this.file, "a");
    try {
      writeSync(fd, `${JSON.stringify(entry)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    this.#entries.push(entry);
    return entry;
  }

  all(): readonly ConversationEntry[] {
    return this.#entries;
  }

  messages(): ChatMessage[] {
    return this.#entries.map((entry) => ({ role: entry.role, content: entry.content }));
  }

  hasPendingUser(): boolean {
    const last = this.#entries[this.#entries.length - 1];
    return last !== undefined && last.role === "user";
  }
}

export type { ChatMessage, ConversationEntry, ConversationKind } from "./types";
