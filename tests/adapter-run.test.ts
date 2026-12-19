import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { buildAgent, buildConfigFragment } from "../src/adapter/agents";
import { buildRunCommand } from "../src/adapter/command";
import { HandoffInvalidError } from "../src/adapter/handoff";
import {
  AdapterError,
  lookupSession,
  runRole,
  type CommandResult,
  type CommandRunner,
  type RunRoleInput,
} from "../src/adapter/run";

const root = path.resolve(import.meta.dir, "..");
const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "harness-adapter-run-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

interface RunOptions {
  cwd: string;
  env: Record<string, string | undefined>;
  timeoutMs?: number;
}

interface RecordedCall {
  command: string[];
  options: RunOptions;
  hasTimeoutOption: boolean;
}

class FakeRunner implements CommandRunner {
  readonly calls: RecordedCall[] = [];

  constructor(
    private readonly handler: (command: string[], options: RunOptions) => CommandResult,
  ) {}

  run(command: string[], options: RunOptions): CommandResult {
    const hasTimeoutOption = Object.prototype.hasOwnProperty.call(options, "timeoutMs");
    this.calls.push({
      command: [...command],
      options: {
        cwd: options.cwd,
        env: { ...options.env },
        ...(hasTimeoutOption ? { timeoutMs: options.timeoutMs } : {}),
      },
      hasTimeoutOption,
    });
    return this.handler(command, options);
  }
}

function exampleHandoff(): Record<string, unknown> {
  return JSON.parse(
    readFileSync(path.join(root, "core", "examples", "builder-handoff.valid.json"), "utf8"),
  ) as Record<string, unknown>;
}

const REQUESTED_MODEL = "strata/strata-qwen4-1m";
const MODEL_JSON = JSON.stringify({ id: "strata-qwen4-1m", providerID: "strata" });
const AUDIT_CONFIG = buildConfigFragment({
  "harness-builder": buildAgent("builder", {
    role: "builder",
    charter: "You are the harness builder.",
    model: REQUESTED_MODEL,
    steps: 5,
  }),
});

interface SessionRow {
  id: string;
  agent: string;
  model: string;
  cost: number;
  tokens_input: number;
  tokens_output: number;
  tokens_reasoning: number;
  tokens_cache_read: number;
  tokens_cache_write: number;
}

function sessionRow(overrides: Partial<SessionRow> = {}): SessionRow {
  return {
    id: "ses_default",
    agent: "harness-builder",
    model: MODEL_JSON,
    cost: 0.25,
    tokens_input: 100,
    tokens_output: 20,
    tokens_reasoning: 5,
    tokens_cache_read: 7,
    tokens_cache_write: 3,
    ...overrides,
  };
}

function createSessionDb(rows: SessionRow[]): string {
  const dir = tempDir();
  const dbPath = path.join(dir, "opencode.db");
  const db = new Database(dbPath);
  try {
    db.run(
      "CREATE TABLE session_v2 (id TEXT PRIMARY KEY, agent TEXT, model TEXT, cost REAL, tokens_input INTEGER, tokens_output INTEGER, tokens_reasoning INTEGER, tokens_cache_read INTEGER, tokens_cache_write INTEGER)",
    );
    const insert = db.query(
      "INSERT INTO session_v2 (id, agent, model, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for (const row of rows) {
      insert.run(
        row.id,
        row.agent,
        row.model,
        row.cost,
        row.tokens_input,
        row.tokens_output,
        row.tokens_reasoning,
        row.tokens_cache_read,
        row.tokens_cache_write,
      );
    }
  } finally {
    db.close();
  }
  return dbPath;
}

function jsonlOutput(sessionId: string, extraEvent: Record<string, unknown> = {}): string {
  return [
    JSON.stringify({
      type: "step_start",
      timestamp: 1,
      sessionID: sessionId,
      part: { type: "step-start" },
    }),
    JSON.stringify({
      type: "text",
      timestamp: 2,
      sessionID: sessionId,
      part: { type: "text", text: "ok" },
    }),
    JSON.stringify({
      type: "step_finish",
      timestamp: 3,
      sessionID: sessionId,
      part: { type: "step-finish", tokens: { input: 9999, output: 9999 } },
      ...extraEvent,
    }),
  ].join("\n");
}

function baseInput(worktree: string, dir: string, dbPath?: string): RunRoleInput {
  return {
    role: "builder",
    worktree,
    tempDir: dir,
    handoffPath: path.join(dir, "handoff.json"),
    message: "Implement task 0017",
    agentConfig: AUDIT_CONFIG,
    requestedModel: REQUESTED_MODEL,
    ...(dbPath !== undefined ? { dbPath } : {}),
  };
}

function captureError(fn: () => unknown): unknown {
  let thrown: unknown;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  return thrown;
}

describe("lookupSession", () => {
  test("reads agent, parsed provider/model, cost and usage from session_v2", () => {
    const dbPath = createSessionDb([sessionRow({ id: "ses_lookup" })]);

    expect(lookupSession("ses_lookup", dbPath)).toEqual({
      agent: "harness-builder",
      model: REQUESTED_MODEL,
      cost: 0.25,
      usage: {
        input: 100,
        output: 20,
        reasoning: 5,
        cache_read: 7,
        cache_write: 3,
      },
    });
  });

  test("returns null when the session row is missing", () => {
    const dbPath = createSessionDb([]);

    expect(lookupSession("ses_missing", dbPath)).toBeNull();
  });

  test("fails closed with AdapterError on malformed model JSON", () => {
    const dbPath = createSessionDb([sessionRow({ id: "ses_bad", model: "{not-json" })]);

    const thrown = captureError(() => lookupSession("ses_bad", dbPath));

    expect(thrown).toBeInstanceOf(AdapterError);
    expect((thrown as Error).message).toMatch(/model/i);
  });
});

describe("runRole", () => {
  test("happy path: passes standalone config, verifies session_v2 and reads valid handoff", () => {
    const worktree = tempDir();
    const dir = tempDir();
    const dbPath = createSessionDb([
      sessionRow({
        id: "ses_json_1",
        cost: 0.42,
        tokens_input: 120,
        tokens_output: 30,
        tokens_reasoning: 7,
        tokens_cache_read: 11,
        tokens_cache_write: 3,
      }),
    ]);
    const input = baseInput(worktree, dir, dbPath);
    const handoff = exampleHandoff();
    const stdout = jsonlOutput("ses_json_1");
    const runner = new FakeRunner(() => {
      writeFileSync(input.handoffPath, JSON.stringify(handoff, null, 2));
      return { status: 0, stdout, stderr: "stderr-line" };
    });

    const result = runRole(input, runner);

    expect(result.handoff).toEqual(handoff);
    expect(result.sessionId).toBe("ses_json_1");
    expect(result.effectiveModel).toBe(REQUESTED_MODEL);
    expect(result.usage).toEqual({
      input: 120,
      output: 30,
      reasoning: 7,
      cache_read: 11,
      cache_write: 3,
    });
    expect(result.logPath).toBe(path.join(dir, "opencode.log"));
    expect(result.outputPath).toBe(path.join(dir, "opencode.out.json"));
    expect(result.durationMs).toBeGreaterThanOrEqual(0);

    expect(existsSync(result.logPath)).toBe(true);
    expect(existsSync(result.outputPath)).toBe(true);
    expect(readFileSync(result.outputPath, "utf8")).toBe(stdout);
    const log = readFileSync(result.logPath, "utf8");
    expect(log).toContain("OPENCODE_CONFIG_CONTENT");
    expect(log).toContain(stdout);
    expect(log).toContain("stderr-line");

    const auditPath = path.join(dir, "opencode.config.json");
    expect(existsSync(auditPath)).toBe(true);
    expect(JSON.parse(readFileSync(auditPath, "utf8"))).toEqual(AUDIT_CONFIG);

    expect(runner.calls).toHaveLength(1);
    const call = runner.calls[0]!;
    expect(call.command).toContain("--standalone");
    expect(call.command).toContain("harness-builder");
    expect(call.command).toContain("--archived");
    expect(call.command).toContain("--model");
    expect(call.command[call.command.indexOf("--model") + 1]).toBe(REQUESTED_MODEL);
    expect(call.command[call.command.length - 1]).toBe(input.message);
    expect(call.command).not.toContain("--auto");
    expect(call.options.cwd).toBe(worktree);
    expect(call.options.timeoutMs).toBeUndefined();
    expect(call.hasTimeoutOption).toBe(false);
    expect(call.options.env.OPENCODE_CONFIG_CONTENT).toBe(JSON.stringify(AUDIT_CONFIG));
    expect(call.options.env.OPENCODE_DISABLE_PROJECT_CONFIG).toBe("1");
  });

  test("forwards an explicit timeoutMs to the runner", () => {
    const worktree = tempDir();
    const dir = tempDir();
    const dbPath = createSessionDb([sessionRow({ id: "ses_explicit_timeout" })]);
    const input: RunRoleInput = {
      ...baseInput(worktree, dir, dbPath),
      timeoutMs: 1234,
    };
    const handoff = exampleHandoff();
    const runner = new FakeRunner(() => {
      writeFileSync(input.handoffPath, JSON.stringify(handoff));
      return { status: 0, stdout: jsonlOutput("ses_explicit_timeout"), stderr: "" };
    });

    const result = runRole(input, runner);

    expect(result.sessionId).toBe("ses_explicit_timeout");
    expect(runner.calls).toHaveLength(1);
    const call = runner.calls[0]!;
    expect(call.options.timeoutMs).toBe(1234);
    expect(call.hasTimeoutOption).toBe(true);
  });

  test("A3: parses JSONL and uses the last event carrying sessionID", () => {
    const worktree = tempDir();
    const dir = tempDir();
    const dbPath = createSessionDb([sessionRow({ id: "ses_new" })]);
    const input = baseInput(worktree, dir, dbPath);
    const handoff = exampleHandoff();
    const stdout = [
      JSON.stringify({
        type: "step_start",
        timestamp: 1,
        sessionID: "ses_old",
        part: { type: "step-start" },
      }),
      JSON.stringify({
        type: "text",
        timestamp: 2,
        sessionID: "ses_old",
        part: { type: "text", text: "working" },
      }),
      JSON.stringify({
        type: "step_finish",
        timestamp: 3,
        sessionID: "ses_new",
        part: { type: "step-finish" },
      }),
    ].join("\n");
    const runner = new FakeRunner(() => {
      writeFileSync(input.handoffPath, JSON.stringify(handoff));
      return { status: 0, stdout, stderr: "" };
    });

    const result = runRole(input, runner);

    expect(result.sessionId).toBe("ses_new");
    expect(result.effectiveModel).toBe(REQUESTED_MODEL);
    expect(result.handoff).toEqual(handoff);
  });

  test("uses session_v2 model and usage even when JSONL carries different values", () => {
    const worktree = tempDir();
    const dir = tempDir();
    const dbPath = createSessionDb([sessionRow({ id: "ses_db_authority" })]);
    const input = baseInput(worktree, dir, dbPath);
    const handoff = exampleHandoff();
    const stdout = jsonlOutput("ses_db_authority", {
      model: "strata/ignored-from-jsonl",
      tokens: { input: 9999, output: 9999 },
    });
    const runner = new FakeRunner(() => {
      writeFileSync(input.handoffPath, JSON.stringify(handoff));
      return { status: 0, stdout, stderr: "" };
    });

    const result = runRole(input, runner);

    expect(result.effectiveModel).toBe(REQUESTED_MODEL);
    expect(result.usage.input).toBe(100);
    expect(result.usage.output).toBe(20);
  });

  test("A4: missing handoff propagates HandoffInvalidError", () => {
    const worktree = tempDir();
    const dir = tempDir();
    const dbPath = createSessionDb([sessionRow({ id: "ses_missing_handoff" })]);
    const input = baseInput(worktree, dir, dbPath);
    const runner = new FakeRunner(() => ({
      status: 0,
      stdout: jsonlOutput("ses_missing_handoff"),
      stderr: "",
    }));

    const thrown = captureError(() => runRole(input, runner));

    expect(thrown).toBeInstanceOf(HandoffInvalidError);
    expect((thrown as Error).message).toContain("handoff");
  });

  test("A3: model mismatch from session_v2 fails closed even if JSONL names the requested model", () => {
    const worktree = tempDir();
    const dir = tempDir();
    const dbPath = createSessionDb([
      sessionRow({
        id: "ses_wrong_model",
        model: JSON.stringify({ id: "other-model", providerID: "strata" }),
      }),
    ]);
    const input = baseInput(worktree, dir, dbPath);
    const runner = new FakeRunner(() => ({
      status: 0,
      stdout: jsonlOutput("ses_wrong_model", { model: REQUESTED_MODEL }),
      stderr: "",
    }));

    const thrown = captureError(() => runRole(input, runner));

    expect(thrown).toBeInstanceOf(AdapterError);
    expect((thrown as Error).message).toContain("strata/other-model");
    expect((thrown as Error).message).toContain(REQUESTED_MODEL);
  });

  test("A3: agent mismatch fails closed with AdapterError", () => {
    const worktree = tempDir();
    const dir = tempDir();
    const dbPath = createSessionDb([
      sessionRow({ id: "ses_wrong_agent", agent: "harness-verifier" }),
    ]);
    const input = baseInput(worktree, dir, dbPath);
    const runner = new FakeRunner(() => ({
      status: 0,
      stdout: jsonlOutput("ses_wrong_agent"),
      stderr: "",
    }));

    const thrown = captureError(() => runRole(input, runner));

    expect(thrown).toBeInstanceOf(AdapterError);
    expect((thrown as Error).message).toContain("harness-verifier");
    expect((thrown as Error).message).toContain("harness-builder");
  });

  test("A3: missing session row fails closed with AdapterError", () => {
    const worktree = tempDir();
    const dir = tempDir();
    const dbPath = createSessionDb([]);
    const input = baseInput(worktree, dir, dbPath);
    const runner = new FakeRunner(() => ({
      status: 0,
      stdout: jsonlOutput("ses_missing_row"),
      stderr: "",
    }));

    const thrown = captureError(() => runRole(input, runner));

    expect(thrown).toBeInstanceOf(AdapterError);
    expect((thrown as Error).message).toContain("ses_missing_row");
  });

  test("A3: malformed model JSON in session_v2 fails closed with AdapterError", () => {
    const worktree = tempDir();
    const dir = tempDir();
    const dbPath = createSessionDb([
      sessionRow({ id: "ses_malformed_model", model: "{not-json" }),
    ]);
    const input = baseInput(worktree, dir, dbPath);
    const runner = new FakeRunner(() => ({
      status: 0,
      stdout: jsonlOutput("ses_malformed_model"),
      stderr: "",
    }));

    const thrown = captureError(() => runRole(input, runner));

    expect(thrown).toBeInstanceOf(AdapterError);
    expect((thrown as Error).message).toMatch(/model/i);
  });

  test("A3: unreadable session DB fails closed with AdapterError", () => {
    const worktree = tempDir();
    const dir = tempDir();
    const dbPath = path.join(tempDir(), "not-a-database.db");
    writeFileSync(dbPath, "not a sqlite database");
    const input = baseInput(worktree, dir, dbPath);
    const runner = new FakeRunner(() => ({
      status: 0,
      stdout: jsonlOutput("ses_any"),
      stderr: "",
    }));

    const thrown = captureError(() => runRole(input, runner));

    expect(thrown).toBeInstanceOf(AdapterError);
    expect((thrown as Error).message).toContain("ses_any");
  });

  test("A3: missing JSONL sessionID fails closed with AdapterError", () => {
    const worktree = tempDir();
    const dir = tempDir();
    const dbPath = createSessionDb([sessionRow({ id: "ses_unused" })]);
    const input = baseInput(worktree, dir, dbPath);
    const runner = new FakeRunner(() => ({
      status: 0,
      stdout: JSON.stringify({
        type: "text",
        timestamp: 1,
        part: { type: "text", text: "no session" },
      }),
      stderr: "",
    }));

    const thrown = captureError(() => runRole(input, runner));

    expect(thrown).toBeInstanceOf(AdapterError);
    expect((thrown as Error).message).toMatch(/sessionID/i);
  });

  test("A3: normalizes a variant suffix when comparing the DB model", () => {
    const worktree = tempDir();
    const dir = tempDir();
    const dbPath = createSessionDb([sessionRow({ id: "ses_variant" })]);
    const handoff = exampleHandoff();
    const requestedModel = `${REQUESTED_MODEL}#high`;
    const input: RunRoleInput = {
      ...baseInput(worktree, dir, dbPath),
      requestedModel,
    };
    const runner = new FakeRunner(() => {
      writeFileSync(input.handoffPath, JSON.stringify(handoff));
      return { status: 0, stdout: jsonlOutput("ses_variant"), stderr: "" };
    });

    const result = runRole(input, runner);

    expect(result.effectiveModel).toBe(REQUESTED_MODEL);
    expect(result.handoff).toEqual(handoff);
  });

  test("A5: timeout fails with AdapterError naming the log and preserves partial output", () => {
    const worktree = tempDir();
    const dir = tempDir();
    const input: RunRoleInput = { ...baseInput(worktree, dir), timeoutMs: 1000 };
    const runner = new FakeRunner(() => ({
      status: null,
      stdout: "partial stdout",
      stderr: "partial stderr",
      timedOut: true,
    }));

    const thrown = captureError(() => runRole(input, runner));
    expect(runner.calls[0]!.options.timeoutMs).toBe(1000);

    const logPath = path.join(dir, "opencode.log");
    const outputPath = path.join(dir, "opencode.out.json");
    expect(thrown).toBeInstanceOf(AdapterError);
    expect((thrown as Error).message).toContain(logPath);
    expect(existsSync(logPath)).toBe(true);
    expect(readFileSync(logPath, "utf8")).toContain("partial stdout");
    expect(readFileSync(logPath, "utf8")).toContain("partial stderr");
    expect(readFileSync(outputPath, "utf8")).toBe("partial stdout");
  });

  test("A5: null status without timedOut also fails with AdapterError naming the log", () => {
    const worktree = tempDir();
    const dir = tempDir();
    const input = baseInput(worktree, dir);
    const runner = new FakeRunner(() => ({ status: null, stdout: "", stderr: "" }));

    const thrown = captureError(() => runRole(input, runner));

    expect(thrown).toBeInstanceOf(AdapterError);
    expect((thrown as Error).message).toContain(path.join(dir, "opencode.log"));
  });

  test("command includes standalone, role agent, session and message, and never --auto", () => {
    const worktree = tempDir();
    const dir = tempDir();
    const dbPath = createSessionDb([
      sessionRow({ id: "ses_existing", agent: "harness-verifier" }),
    ]);
    const handoff = exampleHandoff();
    const message = "Verify the diff";
    const input: RunRoleInput = {
      ...baseInput(worktree, dir, dbPath),
      role: "verifier",
      message,
      sessionId: "ses_existing",
    };
    const runner = new FakeRunner(() => {
      writeFileSync(input.handoffPath, JSON.stringify(handoff));
      return {
        status: 0,
        stdout: jsonlOutput("ses_existing"),
        stderr: "",
      };
    });

    runRole(input, runner);

    const command = runner.calls[0]!.command;
    expect(command).toEqual(
      buildRunCommand({
        role: "verifier",
        message,
        sessionId: "ses_existing",
        model: REQUESTED_MODEL,
      }),
    );
    expect(command).toContain("--standalone");
    expect(command).toContain("harness-verifier");
    expect(command).toContain("--session");
    expect(command[command.indexOf("--session") + 1]).toBe("ses_existing");
    expect(command[command.length - 1]).toBe(message);
    expect(command).not.toContain("--auto");
    expect(command).not.toContain("--worktree");
    expect(command).not.toContain("-w");
    expect(command).not.toContain("--continue");
  });
});
