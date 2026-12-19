import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { LEDGER_EVENT_TYPES } from "../src/ledger/events";
import { LedgerCorruptError, RunLog, parseEventLine, readEvents } from "../src/ledger/log";
import { LedgerInvariantError, replay } from "../src/ledger/replay";
import { NotAGitRepoError, runLogPath, storeRoot } from "../src/store/paths";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "harness-test-"));
  tempDirs.push(dir);
  return dir;
}

function tempRepo(): string {
  const dir = tempDir();
  execFileSync("git", ["init", "-q"], { cwd: dir });
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function startedLog(repo: string, runId = "run-1"): RunLog {
  const log = RunLog.open(storeRoot(repo), runId);
  log.append({ type: "run_started", mode: "direct", goal: "fix login", constraint_epoch: 0 });
  return log;
}

describe("store paths", () => {
  test("store lives under the git common dir", () => {
    const repo = tempRepo();
    expect(storeRoot(repo)).toBe(path.join(path.resolve(repo, ".git"), "harness"));
  });

  test("rejects a non-git directory", () => {
    expect(() => storeRoot(tempDir())).toThrow(NotAGitRepoError);
  });

  test("rejects path traversal in run ids", () => {
    expect(() => runLogPath("/tmp/harness-root", "../escape")).toThrow(/invalid run_id/);
  });
});

describe("ledger append and replay", () => {
  test("roundtrip: reopen and fold the same state", () => {
    const repo = tempRepo();
    const log = startedLog(repo);
    log.append({ type: "state_entered", state: "TRIAGE", from: null });
    log.append({ type: "task_dispatched", task_id: "T-1", role: "builder", attempt: 1 });
    log.append({ type: "handoff_received", task_id: "T-1", status: "done" });
    log.append({
      type: "gate_sealed",
      task_id: "T-1",
      command_id: "test.unit",
      tree_hash: "abc123",
      result: "pass",
    });
    log.append({ type: "run_finished", outcome: "done" });

    const reopened = RunLog.open(storeRoot(repo), "run-1");
    const state = replay("run-1", reopened.all());

    expect(state.started).toBe(true);
    expect(state.mode).toBe("direct");
    expect(state.goal).toBe("fix login");
    expect(state.state).toBe("TRIAGE");
    expect(state.tasks["T-1"]?.status).toBe("done");
    expect(state.tasks["T-1"]?.gate).toEqual({
      command_id: "test.unit",
      tree_hash: "abc123",
      result: "pass",
    });
    expect(state.outcome).toBe("done");
    expect(state.last_seq).toBe(5);
    expect(reopened.nextSeq).toBe(6);
  });

  test("replay is deterministic", () => {
    const repo = tempRepo();
    const log = startedLog(repo);
    log.append({ type: "state_entered", state: "TRIAGE", from: null });
    log.append({ type: "run_finished", outcome: "done" });

    const file = log.file;
    expect(replay("run-1", readEvents(file))).toEqual(replay("run-1", readEvents(file)));
  });

  test("invalid transition is rejected and not written", () => {
    const repo = tempRepo();
    const log = startedLog(repo);
    const before = log.all().length;

    expect(() => log.append({ type: "state_entered", state: "PLAN", from: "TRIAGE" })).toThrow(
      LedgerInvariantError,
    );
    expect(log.all().length).toBe(before);
  });

  test("events after run_finished are rejected", () => {
    const repo = tempRepo();
    const log = startedLog(repo);
    log.append({ type: "state_entered", state: "TRIAGE", from: null });
    log.append({ type: "run_finished", outcome: "done" });

    expect(() => log.append({ type: "state_entered", state: "PLAN", from: "TRIAGE" })).toThrow(
      /after run_finished/,
    );
  });

  test("handoff for an unknown task is rejected", () => {
    const repo = tempRepo();
    const log = startedLog(repo);
    expect(() => log.append({ type: "handoff_received", task_id: "T-9", status: "done" })).toThrow(
      /unknown task/,
    );
  });
});

describe("ledger corruption", () => {
  test("invalid JSON fails with its line number", () => {
    const repo = tempRepo();
    const log = startedLog(repo);
    appendFileSync(log.file, "{not json}\n");

    expect(() => readEvents(log.file)).toThrow(LedgerCorruptError);
    try {
      readEvents(log.file);
    } catch (error) {
      expect((error as LedgerCorruptError).line).toBe(2);
    }
  });

  test("unknown event type is fatal", () => {
    const repo = tempRepo();
    const log = startedLog(repo);
    const bogus = JSON.stringify({
      v: 1,
      seq: 1,
      ts: "2026-01-01T00:00:00.000Z",
      run_id: "run-1",
      type: "bogus",
    });
    appendFileSync(log.file, `${bogus}\n`);

    expect(() => readEvents(log.file)).toThrow(/unknown event type/);
  });

  test("a seq gap is fatal", () => {
    const repo = tempRepo();
    const file = path.join(storeRoot(repo), "runs", "run-1", "events.jsonl");
    mkdirSync(path.dirname(file), { recursive: true });
    const line = (seq: number, rest: Record<string, unknown>) =>
      JSON.stringify({
        v: 1,
        seq,
        ts: "2026-01-01T00:00:00.000Z",
        run_id: "run-1",
        ...rest,
      });
    writeFileSync(
      file,
      [
        line(0, { type: "run_started", mode: "direct", goal: "g", constraint_epoch: 0 }),
        line(2, { type: "run_finished", outcome: "done" }),
      ].join("\n") + "\n",
    );

    expect(() => replay("run-1", readEvents(file))).toThrow(/expected seq 1/);
  });
});

describe("ledger decision events", () => {
  test("A5: decision events parse and replay into state.decisions in order", () => {
    const repo = tempRepo();
    const log = startedLog(repo);
    log.append({ type: "state_entered", state: "TRIAGE", from: null });
    log.append({
      type: "decision",
      kind: "triage",
      decision_ref: "artifact://sha256/aaa",
      conversation_seq: 2,
    });
    log.append({
      type: "decision",
      kind: "plan",
      decision_ref: "artifact://sha256/bbb",
      conversation_seq: 4,
    });

    const reopened = RunLog.open(storeRoot(repo), "run-1");
    const state = replay("run-1", reopened.all());
    expect(state.decisions).toEqual([
      { kind: "triage", ref: "artifact://sha256/aaa", conversation_seq: 2 },
      { kind: "plan", ref: "artifact://sha256/bbb", conversation_seq: 4 },
    ]);
    expect(state.last_seq).toBe(3);
  });

  test("A5: old logs without decision events replay with an empty decisions list", () => {
    const repo = tempRepo();
    const log = startedLog(repo);
    log.append({ type: "state_entered", state: "TRIAGE", from: null });

    const state = replay("run-1", readEvents(log.file));
    expect(state.decisions).toEqual([]);
  });

  test("A5: parseEventLine validates decision kind, ref, and conversation_seq", () => {
    const base = {
      v: 1,
      seq: 1,
      ts: "2026-01-01T00:00:00.000Z",
      run_id: "run-1",
      type: "decision",
      kind: "triage",
      decision_ref: "artifact://sha256/abc",
      conversation_seq: 2,
    };
    const cases: Array<Record<string, unknown>> = [
      { ...base, kind: "bogus" },
      { ...base, decision_ref: "" },
      { ...base, decision_ref: 42 },
      { ...base, conversation_seq: -1 },
      { ...base, conversation_seq: 1.5 },
      { ...base, conversation_seq: "2" },
    ];
    for (const bad of cases) {
      expect(() => parseEventLine(JSON.stringify(bad), 2)).toThrow(LedgerCorruptError);
    }
    expect(parseEventLine(JSON.stringify(base), 2)).toMatchObject({
      type: "decision",
      kind: "triage",
    });
  });
});

describe("ledger transition metadata (D-17)", () => {
  test("A3: state_entered metadata roundtrips and replay exposes last_transition", () => {
    const repo = tempRepo();
    const log = startedLog(repo);
    log.append({ type: "state_entered", state: "INTAKE", from: null });
    log.append({
      type: "state_entered",
      state: "TRIAGE",
      from: "INTAKE",
      event: "run_start",
      guard: "always",
      actor: "driver",
    });
    log.append({
      type: "state_entered",
      state: "PROFILE",
      from: "TRIAGE",
      event: "triage_decision",
      guard: "decision_schema_valid",
      actor: "driver",
      task_id: "T-1",
    });

    const reopened = RunLog.open(storeRoot(repo), "run-1");
    const events = readEvents(reopened.file);
    expect(events[2]).toMatchObject({
      type: "state_entered",
      state: "TRIAGE",
      from: "INTAKE",
      event: "run_start",
      guard: "always",
      actor: "driver",
    });
    expect(events[3]).toMatchObject({
      type: "state_entered",
      state: "PROFILE",
      from: "TRIAGE",
      event: "triage_decision",
      guard: "decision_schema_valid",
      actor: "driver",
      task_id: "T-1",
    });

    const state = replay("run-1", reopened.all());
    expect(state.state).toBe("PROFILE");
    expect(state.last_transition).toEqual({
      from: "TRIAGE",
      to: "PROFILE",
      event: "triage_decision",
      guard: "decision_schema_valid",
      actor: "driver",
      task_id: "T-1",
    });
    expect(replay("run-1", reopened.all().slice(0, 2)).last_transition).toEqual({
      from: null,
      to: "INTAKE",
    });
    expect(replay("run-1", []).last_transition).toBeNull();
  });

  test("A3: legacy state_entered events without metadata replay as {from,to} only", () => {
    const repo = tempRepo();
    const log = startedLog(repo);
    log.append({ type: "state_entered", state: "INTAKE", from: null });
    log.append({ type: "state_entered", state: "TRIAGE", from: "INTAKE" });

    const state = replay("run-1", readEvents(log.file));
    expect(state.state).toBe("TRIAGE");
    expect(state.last_transition).toEqual({ from: "INTAKE", to: "TRIAGE" });
    expect(Object.keys(state.last_transition ?? {}).sort()).toEqual(["from", "to"]);
  });

  test("A3: parseEventLine validates optional transition metadata", () => {
    const base = {
      v: 1,
      seq: 1,
      ts: "2026-01-01T00:00:00.000Z",
      run_id: "run-1",
      type: "state_entered",
      state: "PROFILE",
      from: "TRIAGE",
      event: "triage_decision",
      guard: "decision_schema_valid",
      actor: "driver",
      task_id: "T-1",
    };

    expect(parseEventLine(JSON.stringify(base), 2)).toMatchObject(base);

    const legacy = {
      v: 1,
      seq: 1,
      ts: "2026-01-01T00:00:00.000Z",
      run_id: "run-1",
      type: "state_entered",
      state: "TRIAGE",
      from: "INTAKE",
    };
    expect(parseEventLine(JSON.stringify(legacy), 2)).toMatchObject(legacy);

    const cases: Array<Record<string, unknown>> = [
      { ...base, event: "not_an_event" },
      { ...base, event: 42 },
      { ...base, event: null },
      { ...base, guard: "" },
      { ...base, guard: 42 },
      { ...base, guard: null },
      { ...base, actor: "human" },
      { ...base, actor: 42 },
      { ...base, actor: null },
      { ...base, task_id: "" },
      { ...base, task_id: 42 },
      { ...base, task_id: null },
    ];
    for (const bad of cases) {
      expect(() => parseEventLine(JSON.stringify(bad), 2)).toThrow(LedgerCorruptError);
    }
  });
});

describe("feature ledger events", () => {
  test("A3: re-dispatch with a higher attempt updates attempt and status; non-higher attempt is rejected", () => {
    const repo = tempRepo();
    const log = startedLog(repo);
    log.append({ type: "task_dispatched", task_id: "T-1", role: "builder", attempt: 1 });
    log.append({ type: "handoff_received", task_id: "T-1", status: "done" });
    log.append({
      type: "gate_sealed",
      task_id: "T-1",
      command_id: "test.unit",
      tree_hash: "abc123",
      result: "fail",
    });
    log.append({ type: "task_dispatched", task_id: "T-1", role: "builder", attempt: 2 });

    const state = replay("run-1", readEvents(log.file));
    expect(state.tasks["T-1"]).toMatchObject({
      task_id: "T-1",
      role: "builder",
      attempt: 2,
      status: "dispatched",
    });

    const before = log.all().length;
    expect(() =>
      log.append({ type: "task_dispatched", task_id: "T-1", role: "builder", attempt: 2 }),
    ).toThrow(LedgerInvariantError);
    expect(() =>
      log.append({ type: "task_dispatched", task_id: "T-1", role: "builder", attempt: 1 }),
    ).toThrow(LedgerInvariantError);
    expect(log.all().length).toBe(before);

    log.append({ type: "task_dispatched", task_id: "T-1", role: "builder", attempt: 3 });
    const updated = replay("run-1", readEvents(log.file));
    expect(updated.tasks["T-1"]).toMatchObject({
      task_id: "T-1",
      role: "builder",
      attempt: 3,
      status: "dispatched",
    });
  });

  test("A2: role-changing re-dispatch is rejected while same-role higher attempt succeeds", () => {
    const repo = tempRepo();
    const log = startedLog(repo);
    log.append({ type: "task_dispatched", task_id: "T-1", role: "builder", attempt: 1 });

    const before = log.all().length;
    let thrown: unknown;
    try {
      log.append({ type: "task_dispatched", task_id: "T-1", role: "verifier", attempt: 2 });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(LedgerInvariantError);
    expect((thrown as Error).message).toMatch(/role/i);
    expect((thrown as Error).message).toContain("builder");
    expect((thrown as Error).message).toContain("verifier");
    expect(log.all().length).toBe(before);
    expect(replay("run-1", readEvents(log.file)).tasks["T-1"]).toMatchObject({
      role: "builder",
      attempt: 1,
      status: "dispatched",
    });

    log.append({ type: "task_dispatched", task_id: "T-1", role: "builder", attempt: 2 });
    const state = replay("run-1", readEvents(log.file));
    expect(state.tasks["T-1"]).toMatchObject({
      task_id: "T-1",
      role: "builder",
      attempt: 2,
      status: "dispatched",
    });
  });

  test("A2: verify_dispatched and verify_verdict parse, replay, and reject unknown tasks", () => {
    const repo = tempRepo();
    const log = startedLog(repo);
    log.append({ type: "task_dispatched", task_id: "T-1", role: "builder", attempt: 1 });
    log.append({ type: "verify_dispatched", task_id: "T-1", attempt: 1 });
    log.append({
      type: "verify_verdict",
      task_id: "T-1",
      verdict: "pass",
      handoff_ref: `artifact://sha256/${"a".repeat(64)}`,
    });

    expect(() => log.append({ type: "verify_dispatched", task_id: "T-9", attempt: 1 })).toThrow(
      LedgerInvariantError,
    );
    expect(() =>
      log.append({
        type: "verify_verdict",
        task_id: "T-9",
        verdict: "fail",
        handoff_ref: `artifact://sha256/${"b".repeat(64)}`,
      }),
    ).toThrow(LedgerInvariantError);

    const reopened = RunLog.open(storeRoot(repo), "run-1");
    const state = replay("run-1", reopened.all());
    expect(state.tasks["T-1"]).toMatchObject({
      task_id: "T-1",
      role: "builder",
      attempt: 1,
      status: "dispatched",
    });
    expect(state.last_seq).toBe(3);
  });

  test("A2: parseEventLine strictly validates verify event fields", () => {
    const baseDispatched = {
      v: 1,
      seq: 1,
      ts: "2026-01-01T00:00:00.000Z",
      run_id: "run-1",
      type: "verify_dispatched",
      task_id: "T-1",
      attempt: 1,
    };
    expect(parseEventLine(JSON.stringify(baseDispatched), 2)).toMatchObject(baseDispatched);
    const badDispatched: Array<Record<string, unknown>> = [
      { ...baseDispatched, task_id: "" },
      { ...baseDispatched, task_id: 42 },
      { ...baseDispatched, task_id: null },
      { ...baseDispatched, attempt: 0 },
      { ...baseDispatched, attempt: -1 },
      { ...baseDispatched, attempt: 1.5 },
      { ...baseDispatched, attempt: "1" },
    ];
    for (const bad of badDispatched) {
      expect(() => parseEventLine(JSON.stringify(bad), 2)).toThrow(LedgerCorruptError);
    }

    const baseVerdict = {
      v: 1,
      seq: 1,
      ts: "2026-01-01T00:00:00.000Z",
      run_id: "run-1",
      type: "verify_verdict",
      task_id: "T-1",
      verdict: "fail",
      handoff_ref: `artifact://sha256/${"c".repeat(64)}`,
    };
    expect(parseEventLine(JSON.stringify(baseVerdict), 2)).toMatchObject(baseVerdict);
    const badVerdict: Array<Record<string, unknown>> = [
      { ...baseVerdict, task_id: "" },
      { ...baseVerdict, task_id: 42 },
      { ...baseVerdict, verdict: "bogus" },
      { ...baseVerdict, verdict: 42 },
      { ...baseVerdict, verdict: null },
      { ...baseVerdict, handoff_ref: "" },
      { ...baseVerdict, handoff_ref: 42 },
      { ...baseVerdict, handoff_ref: null },
    ];
    for (const bad of badVerdict) {
      expect(() => parseEventLine(JSON.stringify(bad), 2)).toThrow(LedgerCorruptError);
    }
  });
});

describe("reproduce ledger events", () => {
  test("A5: reproduce_dispatched and reproduce_sealed roundtrip before task_dispatched without mutating tasks", () => {
    const repo = tempRepo();
    const log = RunLog.open(storeRoot(repo), "run-bugfix");
    log.append({ type: "run_started", mode: "bugfix", goal: "fix bug", constraint_epoch: 0 });
    log.append({ type: "state_entered", state: "DISPATCH", from: null });
    const dispatched = log.append({
      type: "reproduce_dispatched",
      task_id: "T-1",
      attempt: 1,
    });
    const sealed = log.append({
      type: "reproduce_sealed",
      task_id: "T-1",
      attempt: 1,
      command_id: "test.unit",
      tree_hash: "abc123",
      result: "fail",
    });
    expect(dispatched).toMatchObject({
      type: "reproduce_dispatched",
      task_id: "T-1",
      attempt: 1,
    });
    expect(sealed).toMatchObject({
      type: "reproduce_sealed",
      task_id: "T-1",
      attempt: 1,
      command_id: "test.unit",
      tree_hash: "abc123",
      result: "fail",
    });

    const beforeDispatch = readEvents(log.file);
    const preState = replay("run-bugfix", beforeDispatch);
    expect(preState.tasks).toEqual({});
    expect(preState.state).toBe("DISPATCH");
    expect(preState.last_seq).toBe(3);

    log.append({ type: "task_dispatched", task_id: "T-1", role: "builder", attempt: 1 });
    const reopened = RunLog.open(storeRoot(repo), "run-bugfix");
    const events = readEvents(reopened.file);
    expect(events.map((event) => event.type)).toEqual([
      "run_started",
      "state_entered",
      "reproduce_dispatched",
      "reproduce_sealed",
      "task_dispatched",
    ]);
    expect(events[2]).toMatchObject({
      type: "reproduce_dispatched",
      task_id: "T-1",
      attempt: 1,
    });
    expect(events[3]).toMatchObject({
      type: "reproduce_sealed",
      task_id: "T-1",
      attempt: 1,
      command_id: "test.unit",
      tree_hash: "abc123",
      result: "fail",
    });
    const state = replay("run-bugfix", reopened.all());
    expect(state.mode).toBe("bugfix");
    expect(state.tasks["T-1"]).toMatchObject({
      task_id: "T-1",
      role: "builder",
      attempt: 1,
      status: "dispatched",
    });
    expect(state.last_seq).toBe(4);
    expect(LEDGER_EVENT_TYPES).toContain("reproduce_dispatched");
    expect(LEDGER_EVENT_TYPES).toContain("reproduce_sealed");
  });

  test("A3: constraint_epoch_changed parses, replays into state, and is registered", () => {
    expect(LEDGER_EVENT_TYPES).toContain("constraint_epoch_changed");
    const repo = tempRepo();
    const log = startedLog(repo);
    log.append({ type: "state_entered", state: "TRIAGE", from: null });
    const first = log.append({
      type: "constraint_epoch_changed",
      constraint_epoch: 1,
    });
    expect(first).toMatchObject({
      type: "constraint_epoch_changed",
      constraint_epoch: 1,
    });
    log.append({ type: "constraint_epoch_changed", constraint_epoch: 2 });

    const events = readEvents(log.file);
    expect(events.map((event) => event.type)).toEqual([
      "run_started",
      "state_entered",
      "constraint_epoch_changed",
      "constraint_epoch_changed",
    ]);
    expect(events[2]).toMatchObject({
      type: "constraint_epoch_changed",
      constraint_epoch: 1,
    });
    expect(events[3]).toMatchObject({
      type: "constraint_epoch_changed",
      constraint_epoch: 2,
    });
    const state = replay("run-1", events);
    expect(state.constraint_epoch).toBe(2);
    expect(state.last_seq).toBe(3);

    const reopened = RunLog.open(storeRoot(repo), "run-1");
    expect(replay("run-1", reopened.all()).constraint_epoch).toBe(2);
  });

  test("A3: logs without constraint_epoch_changed replay with epoch 0", () => {
    const repo = tempRepo();
    const log = startedLog(repo);
    log.append({ type: "state_entered", state: "TRIAGE", from: null });

    const state = replay("run-1", readEvents(log.file));
    expect(state.constraint_epoch).toBe(0);
  });

  test("A3: parseEventLine strictly validates constraint_epoch_changed", () => {
    const base = {
      v: 1,
      seq: 1,
      ts: "2026-01-01T00:00:00.000Z",
      run_id: "run-1",
      type: "constraint_epoch_changed",
      constraint_epoch: 0,
    };
    expect(parseEventLine(JSON.stringify(base), 2)).toMatchObject(base);
    expect(
      parseEventLine(JSON.stringify({ ...base, constraint_epoch: 3 }), 2),
    ).toMatchObject({ constraint_epoch: 3 });

    const badCases: Array<Record<string, unknown>> = [
      { ...base, constraint_epoch: -1 },
      { ...base, constraint_epoch: 1.5 },
      { ...base, constraint_epoch: "1" },
      { ...base, constraint_epoch: null },
      { v: 1, seq: 1, ts: "2026-01-01T00:00:00.000Z", run_id: "run-1", type: "constraint_epoch_changed" },
    ];
    for (const bad of badCases) {
      expect(() => parseEventLine(JSON.stringify(bad), 2)).toThrow(
        LedgerCorruptError,
      );
    }
  });

  test("A5: parseEventLine strictly validates reproduce event fields", () => {
    const baseDispatched = {
      v: 1,
      seq: 1,
      ts: "2026-01-01T00:00:00.000Z",
      run_id: "run-1",
      type: "reproduce_dispatched",
      task_id: "T-1",
      attempt: 1,
    };
    expect(parseEventLine(JSON.stringify(baseDispatched), 2)).toMatchObject(
      baseDispatched,
    );
    const badDispatched: Array<Record<string, unknown>> = [
      { ...baseDispatched, task_id: "" },
      { ...baseDispatched, task_id: 42 },
      { ...baseDispatched, task_id: null },
      { ...baseDispatched, attempt: 0 },
      { ...baseDispatched, attempt: -1 },
      { ...baseDispatched, attempt: 1.5 },
      { ...baseDispatched, attempt: "1" },
      { ...baseDispatched, attempt: null },
    ];
    for (const bad of badDispatched) {
      expect(() => parseEventLine(JSON.stringify(bad), 2)).toThrow(LedgerCorruptError);
    }

    const baseSealed = {
      v: 1,
      seq: 1,
      ts: "2026-01-01T00:00:00.000Z",
      run_id: "run-1",
      type: "reproduce_sealed",
      task_id: "T-1",
      attempt: 1,
      command_id: "gate.dev",
      tree_hash: "abc123",
      result: "fail",
    };
    expect(parseEventLine(JSON.stringify(baseSealed), 2)).toMatchObject(baseSealed);
    expect(
      parseEventLine(JSON.stringify({ ...baseSealed, result: "pass" }), 2),
    ).toMatchObject({ result: "pass" });
    const badSealed: Array<Record<string, unknown>> = [
      { ...baseSealed, task_id: "" },
      { ...baseSealed, task_id: 42 },
      { ...baseSealed, attempt: 0 },
      { ...baseSealed, attempt: -1 },
      { ...baseSealed, attempt: 1.5 },
      { ...baseSealed, attempt: "1" },
      { ...baseSealed, command_id: "" },
      { ...baseSealed, command_id: 42 },
      { ...baseSealed, command_id: null },
      { ...baseSealed, tree_hash: "" },
      { ...baseSealed, tree_hash: 42 },
      { ...baseSealed, tree_hash: null },
      { ...baseSealed, result: "invalid" },
      { ...baseSealed, result: "bogus" },
      { ...baseSealed, result: 42 },
      { ...baseSealed, result: null },
    ];
    for (const bad of badSealed) {
      expect(() => parseEventLine(JSON.stringify(bad), 2)).toThrow(LedgerCorruptError);
    }
  });
});
