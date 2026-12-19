import { readFileSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";

export interface ClarifyQuestion {
  id: string;
  text: string;
  default: string;
  impact: string;
}

export type ClarifyTarget = "low" | "medium" | "high";

export type ClarifyResponse =
  | { kind: "answered"; answers: Record<string, string> }
  | { kind: "stopped" }
  | { kind: "timeout" };

export interface ClarifyChannel {
  ask(input: {
    target: ClarifyTarget;
    questions: readonly ClarifyQuestion[];
  }): Promise<ClarifyResponse>;
}

export type ScriptedRound =
  | { answers: Record<string, string> }
  | { stop: true }
  | { timeout: true };

export class ClarifyChannelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClarifyChannelError";
  }
}

const ROUND_KEYS = ["answers", "stop", "timeout"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseRound(value: unknown, index: number): ScriptedRound {
  const where = `round[${index}]`;
  if (!isRecord(value)) {
    throw new ClarifyChannelError(
      `invalid scripted rounds: ${where} must be an object`,
    );
  }

  const unknownKeys = Object.keys(value).filter(
    (key) => !(ROUND_KEYS as readonly string[]).includes(key),
  );
  if (unknownKeys.length > 0) {
    throw new ClarifyChannelError(
      `invalid scripted rounds: ${where} has unknown key(s): ${unknownKeys.join(", ")}`,
    );
  }

  const present = ROUND_KEYS.filter((key) => Object.hasOwn(value, key));
  if (present.length !== 1) {
    throw new ClarifyChannelError(
      `invalid scripted rounds: ${where} must contain exactly one of answers, stop, timeout`,
    );
  }

  const key = present[0]!;
  if (key === "answers") {
    const rawAnswers = value["answers"];
    if (!isRecord(rawAnswers)) {
      throw new ClarifyChannelError(
        `invalid scripted rounds: ${where}.answers must be a plain object`,
      );
    }
    const answers: Record<string, string> = {};
    for (const [id, answer] of Object.entries(rawAnswers)) {
      if (typeof answer !== "string") {
        throw new ClarifyChannelError(
          `invalid scripted rounds: ${where}.answers["${id}"] must be a string`,
        );
      }
      answers[id] = answer;
    }
    return { answers };
  }

  if (value[key] !== true) {
    throw new ClarifyChannelError(
      `invalid scripted rounds: ${where}.${key} must be true`,
    );
  }
  return key === "stop" ? { stop: true } : { timeout: true };
}

/** Parse and validate scripted rounds JSON text (strict). */
export function parseScriptedRounds(text: string): ScriptedRound[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new ClarifyChannelError(
      `invalid scripted rounds JSON: ${messageOf(error)}`,
    );
  }
  if (!Array.isArray(parsed)) {
    throw new ClarifyChannelError(
      "invalid scripted rounds: expected a JSON array",
    );
  }
  return parsed.map((value, index) => parseRound(value, index));
}

/** Read a file and parse it; wrap read/parse errors with the path. */
export function loadScriptedRounds(filePath: string): ScriptedRound[] {
  let text: string;
  try {
    text = readFileSync(filePath, "utf8");
  } catch (error) {
    throw new ClarifyChannelError(
      `cannot read scripted rounds file ${filePath}: ${messageOf(error)}`,
    );
  }
  try {
    return parseScriptedRounds(text);
  } catch (error) {
    throw new ClarifyChannelError(`${filePath}: ${messageOf(error)}`);
  }
}

export function createScriptedClarifyChannel(
  rounds: readonly ScriptedRound[],
): ClarifyChannel {
  const scripted = [...rounds];
  let next = 0;

  return {
    async ask(input): Promise<ClarifyResponse> {
      if (next >= scripted.length) {
        throw new ClarifyChannelError(
          `scripted clarify rounds exhausted after ${scripted.length} round(s)`,
        );
      }
      const round = scripted[next]!;
      next += 1;

      if ("stop" in round) return { kind: "stopped" };
      if ("timeout" in round) return { kind: "timeout" };

      const answers = round.answers;
      const questionIds = new Set(input.questions.map((question) => question.id));
      const unknownIds = Object.keys(answers).filter((id) => !questionIds.has(id));
      if (unknownIds.length > 0) {
        throw new ClarifyChannelError(
          `unknown clarify answer id(s): ${unknownIds.join(", ")}`,
        );
      }

      const resolved: Record<string, string> = {};
      for (const question of input.questions) {
        resolved[question.id] = Object.hasOwn(answers, question.id)
          ? answers[question.id]!
          : question.default;
      }
      return { kind: "answered", answers: resolved };
    },
  };
}

interface LineWaiter {
  resolve: (line: string | null) => void;
  reject: (error: unknown) => void;
}

/**
 * Line-buffered reader over a Node readable stream. Listens only while an ask
 * is active (no idle listeners or flowing stdin) and keeps unread lines across
 * sequential asks.
 */
class TerminalLineReader {
  private readonly input: NodeJS.ReadableStream;
  private readonly decoder = new StringDecoder("utf8");
  private readonly lines: string[] = [];
  private buffer = "";
  private ended = false;
  private failure: { error: unknown } | null = null;
  private attached = false;
  private waiter: LineWaiter | null = null;

  constructor(input: NodeJS.ReadableStream) {
    this.input = input;
  }

  private readonly onData = (chunk: string | Buffer | Uint8Array): void => {
    const text =
      typeof chunk === "string" ? chunk : this.decoder.write(Buffer.from(chunk));
    this.appendText(text);
  };

  private readonly onEnd = (): void => {
    const tail = this.decoder.end();
    if (tail.length > 0) this.appendText(tail);
    this.finish();
  };

  private readonly onClose = (): void => {
    this.finish();
  };

  private readonly onError = (error: unknown): void => {
    this.failure = { error };
    this.finish();
  };

  start(): void {
    if (this.attached) return;
    this.attached = true;
    this.input.on("data", this.onData);
    this.input.on("end", this.onEnd);
    this.input.on("close", this.onClose);
    this.input.on("error", this.onError);
    const state = this.input as NodeJS.ReadableStream & {
      readableEnded?: boolean;
      destroyed?: boolean;
    };
    if (state.readableEnded === true || state.destroyed === true) {
      this.finish();
    } else {
      this.input.resume();
    }
  }

  stop(): void {
    if (!this.attached) return;
    this.attached = false;
    this.input.removeListener("data", this.onData);
    this.input.removeListener("end", this.onEnd);
    this.input.removeListener("close", this.onClose);
    this.input.removeListener("error", this.onError);
    this.input.pause();
  }

  readLine(): Promise<string | null> {
    if (this.lines.length > 0) {
      return Promise.resolve(this.lines.shift()!);
    }
    if (this.failure !== null) {
      return Promise.reject(this.failure.error);
    }
    if (this.ended) return Promise.resolve(null);
    return new Promise((resolve, reject) => {
      this.waiter = { resolve, reject };
    });
  }

  private appendText(text: string): void {
    this.buffer += text;
    let newline = this.buffer.indexOf("\n");
    while (newline !== -1) {
      let line = this.buffer.slice(0, newline);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      this.lines.push(line);
      this.buffer = this.buffer.slice(newline + 1);
      newline = this.buffer.indexOf("\n");
    }
    this.settleWaiter();
  }

  private finish(): void {
    if (this.ended) return;
    if (this.buffer.length > 0) {
      let line = this.buffer;
      if (line.endsWith("\r")) line = line.slice(0, -1);
      this.lines.push(line);
      this.buffer = "";
    }
    this.ended = true;
    this.settleWaiter();
  }

  private settleWaiter(): void {
    const waiter = this.waiter;
    if (waiter === null) return;
    if (this.lines.length > 0) {
      this.waiter = null;
      waiter.resolve(this.lines.shift()!);
      return;
    }
    if (this.failure !== null) {
      this.waiter = null;
      waiter.reject(this.failure.error);
      return;
    }
    if (this.ended) {
      this.waiter = null;
      waiter.resolve(null);
    }
  }
}

function renderQuestion(question: ClarifyQuestion): string {
  return (
    `${question.text}\n` +
    `  recommended default: ${question.default}\n` +
    `  impact: ${question.impact}\n` +
    `> `
  );
}

export function createTerminalClarifyChannel(options?: {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
}): ClarifyChannel {
  const inputStream = options?.input ?? process.stdin;
  const outputStream = options?.output ?? process.stdout;
  const reader = new TerminalLineReader(inputStream);

  return {
    async ask(input): Promise<ClarifyResponse> {
      const answers: Record<string, string> = {};
      reader.start();
      try {
        for (const question of input.questions) {
          outputStream.write(renderQuestion(question));
          const line = await reader.readLine();
          if (line === null) return { kind: "stopped" };
          const trimmed = line.trim();
          answers[question.id] = trimmed.length > 0 ? trimmed : question.default;
        }
        return { kind: "answered", answers };
      } finally {
        reader.stop();
      }
    },
  };
}
