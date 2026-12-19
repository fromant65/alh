import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import type { HarnessRole } from "./agents";
import { buildRunCommand } from "./command";
import { readHandoff } from "./handoff";

export interface CommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: string;
  timedOut?: boolean;
}

export interface CommandRunner {
  run(
    command: string[],
    options: {
      cwd: string;
      env: Record<string, string | undefined>;
      timeoutMs?: number;
    },
  ): CommandResult;
}

export interface SessionUsage {
  input: number;
  output: number;
  reasoning: number;
  cache_read: number;
  cache_write: number;
}

export interface SessionRecord {
  agent: string;
  model: string;
  cost: number;
  usage: SessionUsage;
}

export interface RunRoleInput {
  role: HarnessRole;
  worktree: string;
  tempDir: string;
  handoffPath: string;
  message: string;
  agentConfig: Record<string, unknown>;
  requestedModel: string;
  sessionId?: string;
  timeoutMs?: number;
  dbPath?: string;
}

export interface RunRoleResult {
  handoff: Record<string, unknown>;
  sessionId?: string;
  effectiveModel?: string;
  usage: SessionUsage;
  logPath: string;
  outputPath: string;
  durationMs: number;
}

export class AdapterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AdapterError";
  }
}

const CONFIG_MECHANISM = "OPENCODE_CONFIG_CONTENT";
const MAX_BUFFER_BYTES = 32 * 1024 * 1024;
const DEFAULT_OPENCODE_DB_PATH = path.join(
  homedir(),
  ".local",
  "share",
  "opencode",
  "opencode.db",
);

/**
 * Default runner backed by spawnSync. On timeout only the direct child is
 * killed with SIGKILL; descendants it spawned may survive. Callers must not
 * assume the child process tree is clean after a timeout (known limitation).
 */
export const defaultCommandRunner: CommandRunner = {
  run(command, options): CommandResult {
    const [file, ...args] = command;
    if (file === undefined) {
      return { status: null, stdout: "", stderr: "", error: "empty command" };
    }
    const result = spawnSync(file, args, {
      cwd: options.cwd,
      env: { ...options.env },
      encoding: "utf8",
      maxBuffer: MAX_BUFFER_BYTES,
      ...(options.timeoutMs !== undefined ? { timeout: options.timeoutMs } : {}),
      killSignal: "SIGKILL",
    });
    const commandResult: CommandResult = {
      status: result.status,
      stdout: typeof result.stdout === "string" ? result.stdout : "",
      stderr: typeof result.stderr === "string" ? result.stderr : "",
    };
    if (result.error !== undefined) {
      commandResult.error = result.error.message;
      const code = (result.error as NodeJS.ErrnoException).code;
      if (code === "ETIMEDOUT") commandResult.timedOut = true;
    }
    return commandResult;
  },
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function numericValue(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function lookupSession(
  sessionId: string,
  dbPath: string = DEFAULT_OPENCODE_DB_PATH,
): SessionRecord | null {
  let db: Database;
  try {
    db = new Database(dbPath, { readonly: true });
  } catch (error) {
    throw new AdapterError(
      `cannot open opencode session DB ${dbPath}: ${errorMessage(error)}`,
    );
  }
  try {
    let row: unknown;
    try {
      row = db
        .query(
          "SELECT agent, model, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write FROM session_v2 WHERE id = ?",
        )
        .get(sessionId);
    } catch (error) {
      throw new AdapterError(
        `cannot read session_v2 from ${dbPath}: ${errorMessage(error)}`,
      );
    }
    if (row === null || row === undefined) return null;
    if (!isRecord(row)) {
      throw new AdapterError(`unexpected session_v2 row for ${sessionId}`);
    }

    const agent = row["agent"];
    if (typeof agent !== "string" || agent.length === 0) {
      throw new AdapterError(`session ${sessionId} has no agent`);
    }

    const rawModel = row["model"];
    if (typeof rawModel !== "string" || rawModel.length === 0) {
      throw new AdapterError(`session ${sessionId} has no model JSON`);
    }
    let modelValue: unknown;
    try {
      modelValue = JSON.parse(rawModel);
    } catch (error) {
      throw new AdapterError(
        `session ${sessionId} has malformed model JSON: ${errorMessage(error)}`,
      );
    }
    if (!isRecord(modelValue)) {
      throw new AdapterError(`session ${sessionId} model JSON is not an object`);
    }
    const providerID = modelValue["providerID"];
    const modelID = modelValue["id"];
    if (
      typeof providerID !== "string" ||
      providerID.length === 0 ||
      typeof modelID !== "string" ||
      modelID.length === 0
    ) {
      throw new AdapterError(
        `session ${sessionId} model JSON must include providerID and id`,
      );
    }

    return {
      agent,
      model: `${providerID}/${modelID}`,
      cost: numericValue(row["cost"]),
      usage: {
        input: numericValue(row["tokens_input"]),
        output: numericValue(row["tokens_output"]),
        reasoning: numericValue(row["tokens_reasoning"]),
        cache_read: numericValue(row["tokens_cache_read"]),
        cache_write: numericValue(row["tokens_cache_write"]),
      },
    };
  } finally {
    db.close();
  }
}

function firstString(
  record: Record<string, unknown>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}

function readSessionId(
  record: Record<string, unknown>,
  depth: number = 0,
): string | undefined {
  const direct = firstString(record, ["sessionID", "sessionId", "session_id"]);
  if (direct !== undefined) return direct;

  const session = record["session"];
  if (typeof session === "string" && session.length > 0) return session;
  if (isRecord(session)) {
    const nested = firstString(session, ["id", "sessionID", "sessionId", "session_id"]);
    if (nested !== undefined) return nested;
  }

  if (depth >= 2) return undefined;
  for (const key of ["part", "data", "message", "result"]) {
    const child = record[key];
    if (isRecord(child)) {
      const nested = readSessionId(child, depth + 1);
      if (nested !== undefined) return nested;
    }
  }
  return undefined;
}

function readErrorMessage(record: Record<string, unknown>): string | undefined {
  if (record["type"] !== "error") return undefined;
  const error = record["error"];
  if (isRecord(error)) {
    const message = firstString(error, ["message", "type"]);
    if (message !== undefined) return message;
  } else if (typeof error === "string" && error.length > 0) {
    return error;
  }
  return firstString(record, ["message"]) ?? "unknown error";
}

function parseOutputEvents(text: string, outputPath: string): Record<string, unknown>[] {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    throw new AdapterError(`opencode run produced no JSON output (${outputPath})`);
  }

  let wholeParsed = false;
  try {
    const whole: unknown = JSON.parse(trimmed);
    wholeParsed = true;
    if (isRecord(whole)) return [whole];
    if (Array.isArray(whole) && whole.length > 0 && whole.every(isRecord)) {
      return whole;
    }
    throw new AdapterError(
      `opencode run output is not a JSON object or event array (${outputPath})`,
    );
  } catch (error) {
    if (error instanceof AdapterError) throw error;
    if (wholeParsed) throw error;
  }

  const events: Record<string, unknown>[] = [];
  const lines = trimmed.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!.trim();
    if (line.length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      throw new AdapterError(
        `cannot parse opencode run output as JSON or JSONL line ${index + 1}: ${errorMessage(error)} (${outputPath})`,
      );
    }
    if (!isRecord(parsed)) {
      throw new AdapterError(
        `opencode run JSONL line ${index + 1} is not an object (${outputPath})`,
      );
    }
    events.push(parsed);
  }
  if (events.length === 0) {
    throw new AdapterError(`opencode run produced no JSON events (${outputPath})`);
  }
  return events;
}

interface ParsedRunOutput {
  sessionId: string | undefined;
  errorMessage: string | undefined;
}

function parseRunOutput(text: string, outputPath: string): ParsedRunOutput {
  const events = parseOutputEvents(text, outputPath);
  let sessionId: string | undefined;
  let lastError: string | undefined;

  for (const event of events) {
    const error = readErrorMessage(event);
    if (error !== undefined) lastError = error;
    const session = readSessionId(event);
    if (session !== undefined) sessionId = session;
  }

  return { sessionId, errorMessage: lastError };
}

/** Compare models ignoring a trailing `#variant` suffix on either side. */
function baseModel(model: string): string {
  const index = model.indexOf("#");
  return index === -1 ? model : model.slice(0, index);
}

export function runRole(
  input: RunRoleInput,
  runner: CommandRunner = defaultCommandRunner,
): RunRoleResult {
  const timeoutMs = input.timeoutMs;
  const logPath = path.join(input.tempDir, "opencode.log");
  const outputPath = path.join(input.tempDir, "opencode.out.json");
  const auditConfigPath = path.join(input.tempDir, "opencode.config.json");

  mkdirSync(input.tempDir, { recursive: true });
  writeFileSync(
    auditConfigPath,
    `${JSON.stringify(input.agentConfig, null, 2)}\n`,
    "utf8",
  );

  const command = buildRunCommand({
    role: input.role,
    message: input.message,
    model: input.requestedModel,
    ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
  });
  const env: Record<string, string | undefined> = {
    ...process.env,
    [CONFIG_MECHANISM]: JSON.stringify(input.agentConfig),
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
  };

  const startedAt = performance.now();
  const result = runner.run(command, {
    cwd: input.worktree,
    env,
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  });
  const durationMs = Math.max(0, Math.round(performance.now() - startedAt));

  writeFileSync(outputPath, result.stdout, "utf8");
  const log = [
    `config_mechanism=${CONFIG_MECHANISM}`,
    `config_file=${auditConfigPath}`,
    "--- stdout ---",
    result.stdout,
    "--- stderr ---",
    result.stderr,
  ].join("\n");
  writeFileSync(logPath, log, "utf8");

  if (result.timedOut === true || result.status === null) {
    const detail = result.error !== undefined ? ` (${result.error})` : "";
    throw new AdapterError(
      `opencode run timed out or terminated abnormally${detail}; log: ${logPath}; only the direct child was killed, descendants may remain`,
    );
  }
  if (result.error !== undefined) {
    throw new AdapterError(`opencode run failed: ${result.error}; log: ${logPath}`);
  }
  if (result.status !== 0) {
    throw new AdapterError(
      `opencode run exited with status ${result.status}; log: ${logPath}`,
    );
  }

  const parsed = parseRunOutput(result.stdout, outputPath);
  if (parsed.errorMessage !== undefined) {
    throw new AdapterError(
      `opencode run reported an error: ${parsed.errorMessage}; log: ${logPath}`,
    );
  }
  if (parsed.sessionId === undefined) {
    throw new AdapterError(
      `opencode run output did not include a sessionID; log: ${logPath}`,
    );
  }
  const sessionId = parsed.sessionId;

  let session: SessionRecord | null;
  try {
    session = lookupSession(sessionId, input.dbPath);
  } catch (error) {
    throw new AdapterError(
      `cannot verify opencode session ${sessionId}: ${errorMessage(error)}; log: ${logPath}`,
    );
  }
  if (session === null) {
    throw new AdapterError(
      `opencode session ${sessionId} was not found in session_v2; log: ${logPath}`,
    );
  }
  if (baseModel(session.model) !== baseModel(input.requestedModel)) {
    throw new AdapterError(
      `effective model ${session.model} does not match requested model ${input.requestedModel}; log: ${logPath}`,
    );
  }
  const expectedAgent = `harness-${input.role}`;
  if (session.agent !== expectedAgent) {
    throw new AdapterError(
      `session agent ${session.agent} does not match expected ${expectedAgent}; log: ${logPath}`,
    );
  }

  const handoff = readHandoff(input.handoffPath);
  return {
    handoff,
    sessionId,
    effectiveModel: session.model,
    usage: session.usage,
    logPath,
    outputPath,
    durationMs,
  };
}
