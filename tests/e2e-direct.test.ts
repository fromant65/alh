import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { ArtifactStore } from "../src/artifacts/store";
import { step } from "../src/fsm/step";
import { TABLE } from "../src/fsm/table";
import type {
  FsmEvent,
  FsmState,
  TransitionContext,
  TransitionResult,
} from "../src/fsm/types";
import { runGate, type RunGateResult } from "../src/gate/run";
import type { GateSeal } from "../src/gate/seal";
import { gitTreeHash } from "../src/gate/tree";
import type { GateResult } from "../src/ledger/events";
import { RunLog, readEvents } from "../src/ledger/log";
import { replay } from "../src/ledger/replay";
import { storeRoot } from "../src/store/paths";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "harness-e2e-direct-"));
  tempDirs.push(dir);
  return dir;
}

function writeRepoFile(repo: string, rel: string, content: string): void {
  const file = path.join(repo, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function tempRepo(): string {
  const repo = tempDir();
  execFileSync("git", ["init", "-q"], {
    cwd: repo,
    stdio: ["ignore", "pipe", "pipe"],
  });
  writeRepoFile(repo, "src/app.ts", "export const answer = 42;\n");
  writeRepoFile(repo, "tests/app.test.ts", 'import { answer } from "../src/app";\n');
  return repo;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function counters(): TransitionContext["counters"] {
  return {
    repair: 0,
    verify: 0,
    replan: 0,
    schema_repair: 0,
    handoff_invalid: 0,
    infra_retry: 0,
    stall: 0,
    transitions: 0,
  };
}

function context(overrides: Partial<TransitionContext> = {}): TransitionContext {
  return { counters: counters(), ...overrides };
}

function profileBlock(
  overrides: Partial<NonNullable<TransitionContext["profile"]>> = {},
): NonNullable<TransitionContext["profile"]> {
  return {
    matches_task: true,
    no_active_workers: true,
    switch_attempts: 0,
    props_match: true,
    ambiguity_target: "high",
    ...overrides,
  };
}

function planBlock(
  overrides: Partial<NonNullable<TransitionContext["plan"]>> = {},
): NonNullable<TransitionContext["plan"]> {
  return {
    valid: true,
    deps_ok: true,
    design_required: false,
    all_tasks_done: false,
    ...overrides,
  };
}

function handoffBlock(
  overrides: Partial<NonNullable<TransitionContext["handoff"]>> = {},
): NonNullable<TransitionContext["handoff"]> {
  return { status: "done", schema_valid: true, repair_ok: true, ...overrides };
}

function gateBlock(
  overrides: Partial<NonNullable<TransitionContext["gate"]>> = {},
): NonNullable<TransitionContext["gate"]> {
  return { result: "pass", test_integrity: true, tree_match: true, ...overrides };
}

function integrateBlock(
  overrides: Partial<NonNullable<TransitionContext["integrate"]>> = {},
): NonNullable<TransitionContext["integrate"]> {
  return { landing_ok: true, post_gate_pass: true, repair_ok: true, ...overrides };
}

function requireSeal(result: RunGateResult, expected: "pass" | "fail"): GateSeal {
  expect(result.outcome).toBe(expected);
  expect(result.seal).not.toBeNull();
  if (result.seal === null) {
    throw new Error(`expected a gate seal for ${expected}`);
  }
  expect(result.seal.result).toBe(expected);
  return result.seal;
}

function gateResultOf(seal: GateSeal): GateResult {
  if (seal.result === "invalid") {
    throw new Error("gate seal result must be pass or fail");
  }
  return seal.result;
}

function advance(
  state: FsmState,
  event: FsmEvent,
  ctx: TransitionContext,
  expectedRowId: string,
  expectedTarget: TransitionResult["to"],
  log: RunLog,
): FsmState {
  const result = step(TABLE, state, event, ctx);
  expect(result.row.id).toBe(expectedRowId);
  expect(result.to).toBe(expectedTarget);

  if (result.to === "origin" || result.to === "terminal") {
    // Terminal close stays in the terminal state; X-15 closes the ledger with
    // run_finished instead of entering another state.
    return state;
  }

  log.append({ type: "state_entered", state: result.to, from: state });
  return result.to;
}

describe("e2e direct path", () => {
  test("Scenario A — happy path across gate, artifacts, FSM and ledger", () => {
    const repo = tempRepo();
    const root = storeRoot(repo);
    const runId = "e2e-happy";
    const taskId = "task-1";
    const commandId = "test.unit";

    const logPath = path.join(root, "runs", runId, "gate.log");
    const sealPath = path.join(root, "runs", runId, "gate.seal.json");
    const gate = runGate({
      worktree: repo,
      command: ["sh", "-c", "true"],
      commandId,
      logPath,
      sealPath,
    });
    const seal = requireSeal(gate, "pass");
    expect(seal.command_id).toBe(commandId);
    expect(seal.tree_hash).toBe(gitTreeHash(repo));

    const artifacts = ArtifactStore.open(root);
    const logBytes = readFileSync(logPath);
    const sealBytes = readFileSync(sealPath);
    const logArtifact = artifacts.putFile(logPath, {
      kind: "log",
      producer: "gate",
      media_type: "text/plain",
      run_id: runId,
      task_id: taskId,
    });
    const sealArtifact = artifacts.putFile(sealPath, {
      kind: "report",
      producer: "gate",
      media_type: "application/json",
      run_id: runId,
      task_id: taskId,
    });

    expect(artifacts.has(logArtifact.ref)).toBe(true);
    expect(artifacts.has(sealArtifact.ref)).toBe(true);
    expect(Buffer.compare(Buffer.from(artifacts.get(logArtifact.ref)), logBytes)).toBe(0);
    expect(Buffer.compare(Buffer.from(artifacts.get(sealArtifact.ref)), sealBytes)).toBe(0);
    expect(logArtifact.bytes).toBe(logBytes.byteLength);
    expect(sealArtifact.bytes).toBe(sealBytes.byteLength);

    const log = RunLog.open(root, runId);
    log.append({
      type: "run_started",
      mode: "direct",
      goal: "ship the direct path",
      constraint_epoch: 0,
    });
    // Replay starts from null; entering INTAKE anchors the FSM's start state.
    log.append({ type: "state_entered", state: "INTAKE", from: null });
    let state: FsmState = "INTAKE";

    state = advance(state, "run_start", context(), "T-01", "TRIAGE", log);
    state = advance(
      state,
      "triage_decision",
      context({ decision: { schema_valid: true } }),
      "T-03",
      "PROFILE",
      log,
    );
    state = advance(
      state,
      "profile_ok",
      context({ profile: profileBlock({ matches_task: true, ambiguity_target: "high" }) }),
      "T-05b",
      "PLAN",
      log,
    );
    state = advance(
      state,
      "plan_ready",
      context({ plan: planBlock({ valid: true, deps_ok: true, design_required: false }) }),
      "P-01",
      "DISPATCH",
      log,
    );
    state = advance(
      state,
      "task_ready",
      context({
        task: { ready: true, deps_ok: true, role_tier_ok: true, profile_ok: true },
      }),
      "D-01",
      "BUILD",
      log,
    );
    log.append({ type: "task_dispatched", task_id: taskId, role: "builder", attempt: 1 });

    state = advance(
      state,
      "worker_handoff",
      context({ handoff: handoffBlock({ status: "done", schema_valid: true }) }),
      "D-09",
      "GATE",
      log,
    );
    log.append({ type: "handoff_received", task_id: taskId, status: "done" });

    state = advance(
      state,
      "gate_pass",
      context({
        gate: gateBlock({
          result: "pass",
          test_integrity: true,
          tree_match: true,
          orchestrated: false,
        }),
      }),
      "G-01b",
      "INTEGRATE",
      log,
    );
    log.append({
      type: "gate_sealed",
      task_id: taskId,
      command_id: seal.command_id,
      tree_hash: seal.tree_hash,
      result: gateResultOf(seal),
    });

    state = advance(
      state,
      "integrate_ok",
      context({ integrate: integrateBlock({ landing_ok: true, post_gate_pass: true }) }),
      "I-01b",
      "DONE",
      log,
    );
    expect(state).toBe("DONE");

    state = advance(state, "run_finished", context(), "X-15", "terminal", log);
    expect(state).toBe("DONE");
    log.append({ type: "run_finished", outcome: "done" });

    const eventsOnDisk = readEvents(log.file);
    expect(eventsOnDisk).toEqual([...log.all()]);
    const inMemoryReplay = replay(runId, log.all());
    const onDiskReplay = replay(runId, eventsOnDisk);
    expect(onDiskReplay).toEqual(inMemoryReplay);
    expect(onDiskReplay.state).toBe("DONE");
    expect(onDiskReplay.state).toBe(state);
    expect(onDiskReplay.outcome).toBe("done");
    expect(onDiskReplay.mode).toBe("direct");
    expect(onDiskReplay.tasks[taskId]?.status).toBe("done");
    expect(onDiskReplay.tasks[taskId]?.gate).toEqual({
      command_id: commandId,
      tree_hash: seal.tree_hash,
      result: "pass",
    });
    expect(seal.tree_hash).toBe(gitTreeHash(repo));

    const reopened = RunLog.open(root, runId);
    expect(replay(runId, reopened.all())).toEqual(onDiskReplay);
  });

  test("Scenario B — gate fail, repair, exhaustion", () => {
    const repo = tempRepo();
    const root = storeRoot(repo);
    const runId = "e2e-repair";
    const taskId = "task-1";
    const commandId = "test.unit";
    const command = ["sh", "-c", "exit 1"];

    const gateOne = runGate({
      worktree: repo,
      command,
      commandId,
      logPath: path.join(root, "runs", runId, "gate-1.log"),
      sealPath: path.join(root, "runs", runId, "gate-1.seal.json"),
    });
    const sealOne = requireSeal(gateOne, "fail");
    expect(sealOne.command_id).toBe(commandId);
    expect(sealOne.tree_hash).toBe(gitTreeHash(repo));

    const log = RunLog.open(root, runId);
    log.append({
      type: "run_started",
      mode: "direct",
      goal: "repair until escalation",
      constraint_epoch: 0,
    });
    log.append({ type: "state_entered", state: "INTAKE", from: null });
    let state: FsmState = "INTAKE";

    state = advance(state, "run_start", context(), "T-01", "TRIAGE", log);
    state = advance(
      state,
      "triage_decision",
      context({ decision: { schema_valid: true } }),
      "T-03",
      "PROFILE",
      log,
    );
    state = advance(
      state,
      "profile_ok",
      context({ profile: profileBlock() }),
      "T-05b",
      "PLAN",
      log,
    );
    state = advance(
      state,
      "plan_ready",
      context({ plan: planBlock() }),
      "P-01",
      "DISPATCH",
      log,
    );
    state = advance(
      state,
      "task_ready",
      context({
        task: { ready: true, deps_ok: true, role_tier_ok: true, profile_ok: true },
      }),
      "D-01",
      "BUILD",
      log,
    );
    log.append({ type: "task_dispatched", task_id: taskId, role: "builder", attempt: 1 });

    state = advance(
      state,
      "worker_handoff",
      context({ handoff: handoffBlock() }),
      "D-09",
      "GATE",
      log,
    );
    log.append({ type: "handoff_received", task_id: taskId, status: "done" });

    const repairCounters: number[] = [];
    const repairContext = (
      repair: number,
      overrides: Partial<TransitionContext> = {},
    ): TransitionContext => {
      repairCounters.push(repair);
      return context({
        counters: { ...counters(), repair },
        ...overrides,
      });
    };
    const failingGate = gateBlock({
      result: "fail",
      test_integrity: true,
      tree_match: true,
      orchestrated: false,
    });

    state = advance(
      state,
      "gate_fail",
      repairContext(0, { gate: failingGate }),
      "G-02",
      "REPAIR",
      log,
    );
    log.append({
      type: "gate_sealed",
      task_id: taskId,
      command_id: sealOne.command_id,
      tree_hash: sealOne.tree_hash,
      result: gateResultOf(sealOne),
    });

    state = advance(state, "repair_ready", repairContext(0), "G-11", "BUILD", log);
    state = advance(
      state,
      "worker_handoff",
      context({ handoff: handoffBlock() }),
      "D-09",
      "GATE",
      log,
    );
    log.append({ type: "handoff_received", task_id: taskId, status: "done" });

    const gateTwo = runGate({
      worktree: repo,
      command,
      commandId,
      logPath: path.join(root, "runs", runId, "gate-2.log"),
      sealPath: path.join(root, "runs", runId, "gate-2.seal.json"),
    });
    const sealTwo = requireSeal(gateTwo, "fail");
    expect(sealTwo.tree_hash).toBe(gitTreeHash(repo));

    state = advance(
      state,
      "gate_fail",
      repairContext(1, { gate: failingGate }),
      "G-02",
      "REPAIR",
      log,
    );
    log.append({
      type: "gate_sealed",
      task_id: taskId,
      command_id: sealTwo.command_id,
      tree_hash: sealTwo.tree_hash,
      result: gateResultOf(sealTwo),
    });

    state = advance(
      state,
      "repair_exhausted",
      repairContext(2),
      "G-12",
      "ESCALATE",
      log,
    );
    expect(state).toBe("ESCALATE");
    expect(repairCounters).toEqual([0, 0, 1, 2]);
    expect(repairCounters.at(-1)).toBe(2);

    const eventsOnDisk = readEvents(log.file);
    expect(eventsOnDisk).toEqual([...log.all()]);
    const inMemoryReplay = replay(runId, log.all());
    const onDiskReplay = replay(runId, eventsOnDisk);
    expect(onDiskReplay).toEqual(inMemoryReplay);
    expect(onDiskReplay.state).toBe("ESCALATE");
    expect(onDiskReplay.state).toBe(state);
    expect(onDiskReplay.tasks[taskId]?.status).toBe("done");
    expect(onDiskReplay.tasks[taskId]?.gate).toEqual({
      command_id: commandId,
      tree_hash: sealTwo.tree_hash,
      result: "fail",
    });

    const sealedEvents = eventsOnDisk.filter((event) => event.type === "gate_sealed");
    expect(sealedEvents.map((event) => event.result)).toEqual(["fail", "fail"]);
  });
});
