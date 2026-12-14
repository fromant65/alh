import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { validateHandoff } from "../src/adapter/handoff";
import { ArtifactStore } from "../src/artifacts/store";
import {
  briefTaskId,
  DriverError,
  runDirect,
  type DecideFn,
  type DecideRequest,
  type DirectRunInput,
  type RoleRunRequest,
  type RunRoleFn,
} from "../src/driver/run";
import type { LedgerEvent } from "../src/ledger/events";
import { RunLog, readEvents } from "../src/ledger/log";
import { replay } from "../src/ledger/replay";
import { ConversationLog } from "../src/orchestrator/conversation";
import { gitCommonDir, projectId, storeRoot } from "../src/store/paths";

const tempRoots: string[] = [];

function tempRoot(prefix = "harness-driver-direct-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function gitStatus(dir: string, ...args: string[]): number | null {
  const result = spawnSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  return result.status;
}

function writeFile(dir: string, rel: string, content: string): void {
  const file = path.join(dir, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function initRepo(root: string): { repo: string; base: string } {
  const repo = path.join(root, "repo");
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "driver-test");
  git(repo, "config", "user.email", "driver@test.invalid");
  git(repo, "config", "commit.gpgsign", "false");
  writeFile(repo, "src/app.ts", "export const answer = 42;\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "initial");
  return { repo, base: git(repo, "rev-parse", "HEAD") };
}

function mainState(repo: string): { head: string; branch: string; status: string } {
  return {
    head: git(repo, "rev-parse", "HEAD"),
    branch: git(repo, "symbolic-ref", "--short", "HEAD"),
    status: git(repo, "status", "--porcelain"),
  };
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    const repo = path.join(root, "repo");
    if (existsSync(path.join(repo, ".git"))) {
      const listed = spawnSync("git", ["worktree", "list", "--porcelain"], {
        cwd: repo,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      if (listed.status === 0) {
        for (const line of listed.stdout.split("\n")) {
          if (!line.startsWith("worktree ")) continue;
          const worktree = line.slice("worktree ".length).trim();
          if (path.resolve(worktree) === path.resolve(repo)) continue;
          spawnSync("git", ["worktree", "remove", "--force", worktree], {
            cwd: repo,
            encoding: "utf8",
            stdio: ["ignore", "ignore", "ignore"],
          });
        }
        spawnSync("git", ["worktree", "prune"], {
          cwd: repo,
          encoding: "utf8",
          stdio: ["ignore", "ignore", "ignore"],
        });
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});

const TRIAGE_DECISION = {
  mode: "solo",
  task_class: "feature",
  risk: "low",
  required_roles: ["builder"],
  profile: "1m",
  ambiguity_target: "high",
  constraint_epoch: 0,
};

const PLAN_TASK = {
  id: "T-1",
  title: "Create the built marker file",
  role: "builder",
  deps: [],
  acceptance: ["built.txt exists with built content", "the gate passes"],
  paths: ["built.txt"],
};

function fakeDecide(planTasks: unknown[] = [PLAN_TASK]): {
  decide: DecideFn;
  calls: DecideRequest[];
} {
  const calls: DecideRequest[] = [];
  const decide: DecideFn = async (request) => {
    calls.push(request);
    const decision =
      request.kind === "triage"
        ? TRIAGE_DECISION
        : { tasks: planTasks, profile: "1m", constraint_epoch: 0 };

    request.conversation.append({
      role: "user",
      kind: "event",
      content: JSON.stringify({ event_kind: request.kind, payload: request.event }),
    });
    const stat = request.artifacts.putBytes(
      new TextEncoder().encode(JSON.stringify(decision)),
      {
        kind: "report",
        producer: "orchestrator",
        run_id: request.runId,
      },
    );
    const entry = request.conversation.append({
      role: "assistant",
      kind: "decision",
      content: JSON.stringify(decision),
      ref: stat.ref,
    });
    return { decision, decisionRef: stat.ref, conversationSeq: entry.seq };
  };
  return { decide, calls };
}

function builderHandoff(request: RoleRunRequest): Record<string, unknown> {
  const brief = JSON.parse(readFileSync(request.briefPath, "utf8")) as Record<string, unknown>;
  const acceptance = brief["acceptance_criteria"] as Array<{ id: string }>;
  return {
    handoff_version: "1.1",
    task_id: brief["task_id"],
    run_id: brief["run_id"],
    role: "builder",
    status: "done",
    summary: "Fake builder implemented built.txt.",
    artifacts: [],
    changes: {
      files: ["built.txt"],
      diff_ref: "diff://fake-builder",
      tree_hash: "0".repeat(40),
      diff_sha256: "0".repeat(64),
    },
    tests: [],
    acceptance: acceptance.map((criterion) => ({
      criterion_id: criterion.id,
      status: "met",
    })),
    assumptions: [],
    open_questions: [],
    risks: [],
    next: "verify",
    constraint_epoch: brief["constraint_epoch"],
    model_resolution: brief["model_resolution"],
    permission_profile: brief["permission_profile"],
    attempt: brief["attempt"],
    tdd: { status: "followed" },
  };
}

function fakeRunRole(options: { markFile?: string } = {}): {
  runRole: RunRoleFn;
  calls: RoleRunRequest[];
} {
  const calls: RoleRunRequest[] = [];
  const runRole: RunRoleFn = async (request) => {
    calls.push(request);
    if (options.markFile !== undefined) {
      writeFileSync(path.join(request.worktree, options.markFile), "built by fake\n");
    }
    const handoff = builderHandoff(request);
    writeFileSync(request.handoffPath, JSON.stringify(handoff, null, 2));
    return { handoff };
  };
  return { runRole, calls };
}

function directInput(
  root: string,
  repo: string,
  decide: DecideFn,
  runRole: RunRoleFn,
  overrides: Partial<DirectRunInput> = {},
): DirectRunInput {
  const base: DirectRunInput = {
    projectRoot: repo,
    storeRoot: storeRoot(repo),
    worktreeRoot: path.join(root, "worktrees"),
    runId: "run-direct-happy",
    goal: "Create the built marker file",
    requestText: "Create built.txt. It must contain built content and the gate must pass.\n",
    constraints: ["Do not modify the main worktree."],
    charter: "You are the Orchestrator. Decide next steps.",
    model: "strata/strata-qwen4-1m",
    risk: "low",
    profile: "1m",
    requires: { min_context_tokens: 4096, slots: 1, tool_calling: true },
    commands: [
      {
        id: "test.unit",
        cmd: "sh -c true",
        cwd: ".",
        timeout_s: 60,
      },
    ],
    gateCommand: ["sh", "-c", "true"],
    gateCommandId: "test.unit",
    decide,
    runRole,
    ...overrides,
  };
  return base;
}

function stateEnteredEvents(events: readonly LedgerEvent[]) {
  return events.filter(
    (event): event is Extract<LedgerEvent, { type: "state_entered" }> =>
      event.type === "state_entered",
  );
}

describe("projectId", () => {
  test("is stable, 16 hex, and shared across worktrees of the same repo", () => {
    const root = tempRoot();
    const { repo, base } = initRepo(root);
    const expected = createHash("sha256")
      .update(realpathSync(gitCommonDir(repo)))
      .digest("hex")
      .slice(0, 16);

    const id = projectId(repo);
    expect(id).toMatch(/^[a-f0-9]{16}$/);
    expect(id).toBe(expected);
    expect(projectId(repo)).toBe(id);

    const linked = path.join(root, "linked");
    git(repo, "worktree", "add", "-q", "-b", "linked-branch", linked, base);
    expect(projectId(linked)).toBe(id);
  });
});

describe("runDirect", () => {
  test("A1/A3/A4/A5: happy path lands the verified tree and records every transition", async () => {
    const root = tempRoot();
    const { repo, base } = initRepo(root);
    const decideFake = fakeDecide();
    const roleFake = fakeRunRole({ markFile: "built.txt" });
    const runInput = directInput(root, repo, decideFake.decide, roleFake.runRole);
    const before = mainState(repo);

    const result = await runDirect(runInput);
    const gateTree = result.gateTree;
    const landedCommit = result.landedCommit;
    if (gateTree === undefined || landedCommit === undefined) {
      throw new Error("expected a landed commit and a gate tree");
    }

    expect(result.runId).toBe(runInput.runId);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(result.integrationRef).toBe("refs/heads/harness/integration");
    expect(landedCommit).toMatch(/^[a-f0-9]{40}$/);
    expect(gateTree).toMatch(/^[a-f0-9]{40}$/);

    const pid = projectId(repo);
    const runDirPath = path.join(storeRoot(repo), "runs", runInput.runId);
    const expectedWorktree = path.join(
      runInput.worktreeRoot,
      pid,
      "tasks",
      runInput.runId,
    );
    const tempDir = path.join(runDirPath, "tasks", "T-1", "tmp");
    const briefPath = path.join(tempDir, "brief.json");
    const handoffPath = path.join(tempDir, "handoff.json");

    // Ledger and replay.
    const log = RunLog.open(storeRoot(repo), runInput.runId);
    const events = readEvents(log.file);
    const state = replay(runInput.runId, events);
    expect(state.state).toBe("DONE");
    expect(state.outcome).toBe("done");
    expect(state.mode).toBe("direct");
    expect(state.goal).toBe(runInput.goal);
    expect(state.decisions).toHaveLength(2);
    expect(state.decisions.map((decision) => decision.kind)).toEqual(["triage", "plan"]);
    expect(state.tasks["T-1"]).toMatchObject({
      task_id: "T-1",
      role: "builder",
      attempt: 1,
      status: "done",
      gate: {
        command_id: runInput.gateCommandId,
        tree_hash: gateTree,
        result: "pass",
      },
    });
    expect(events.at(-1)).toMatchObject({ type: "run_finished", outcome: "done" });

    const entered = stateEnteredEvents(events);
    expect(entered.map((event) => event.state)).toEqual([
      "INTAKE",
      "TRIAGE",
      "PROFILE",
      "PLAN",
      "DISPATCH",
      "BUILD",
      "GATE",
      "INTEGRATE",
      "DONE",
    ]);
    expect(entered[0]?.event).toBeUndefined();
    expect(entered[0]?.guard).toBeUndefined();
    expect(entered[0]?.actor).toBeUndefined();
    const transitions = entered.slice(1).map((event) => ({
      from: event.from,
      to: event.state,
      event: event.event,
      guard: event.guard,
      actor: event.actor,
      task_id: event.task_id,
    }));
    expect(transitions).toEqual([
      {
        from: "INTAKE",
        to: "TRIAGE",
        event: "run_start",
        guard: "always",
        actor: "driver",
        task_id: undefined,
      },
      {
        from: "TRIAGE",
        to: "PROFILE",
        event: "triage_decision",
        guard: "decision_schema_valid",
        actor: "driver",
        task_id: undefined,
      },
      {
        from: "PROFILE",
        to: "PLAN",
        event: "profile_ok",
        guard: "profile_matches_and_can_plan",
        actor: "driver",
        task_id: undefined,
      },
      {
        from: "PLAN",
        to: "DISPATCH",
        event: "plan_ready",
        guard: "plan_dispatch_ready",
        actor: "driver",
        task_id: undefined,
      },
      {
        from: "DISPATCH",
        to: "BUILD",
        event: "task_ready",
        guard: "task_ready",
        actor: "driver",
        task_id: "T-1",
      },
      {
        from: "BUILD",
        to: "GATE",
        event: "worker_handoff",
        guard: "handoff_done_valid",
        actor: "driver",
        task_id: "T-1",
      },
      {
        from: "GATE",
        to: "INTEGRATE",
        event: "gate_pass",
        guard: "gate_pass_direct",
        actor: "driver",
        task_id: "T-1",
      },
      {
        from: "INTEGRATE",
        to: "DONE",
        event: "integrate_ok",
        guard: "integrate_ok_direct",
        actor: "driver",
        task_id: "T-1",
      },
    ]);
    expect(state.last_transition).toEqual({
      from: "INTEGRATE",
      to: "DONE",
      event: "integrate_ok",
      guard: "integrate_ok_direct",
      actor: "driver",
      task_id: "T-1",
    });

    const decisionEvents = events.filter(
      (event): event is Extract<LedgerEvent, { type: "decision" }> => event.type === "decision",
    );
    expect(decisionEvents.map((event) => event.kind)).toEqual(["triage", "plan"]);
    expect(decisionEvents.every((event) => event.decision_ref.startsWith("artifact://sha256/"))).toBe(
      true,
    );

    // Spec artifact, seed and decide calls.
    const expectedSpecRef = `artifact://sha256/${sha256Hex(runInput.requestText)}`;
    expect(decideFake.calls.map((call) => call.kind)).toEqual(["triage", "plan"]);
    for (const call of decideFake.calls) {
      expect(call.event).toEqual({ goal: runInput.goal, spec_ref: expectedSpecRef });
      expect(call.runId).toBe(runInput.runId);
    }
    const artifacts = ArtifactStore.open(storeRoot(repo));
    expect(new TextDecoder().decode(artifacts.get(expectedSpecRef))).toBe(runInput.requestText);
    expect(artifacts.stat(expectedSpecRef)).toMatchObject({
      kind: "report",
      producer: "driver",
      run_id: runInput.runId,
    });

    const conversation = ConversationLog.open(runDirPath);
    const seedEntries = conversation.all().slice(0, 2);
    expect(seedEntries.map((entry) => ({ role: entry.role, kind: entry.kind }))).toEqual([
      { role: "system", kind: "seed" },
      { role: "user", kind: "seed" },
    ]);
    expect(seedEntries[0]?.content.startsWith("harness/orchestrator-seed/v1\n")).toBe(true);
    const seedPayload = JSON.parse(seedEntries[1]!.content) as Record<string, unknown>;
    expect(seedPayload["goal"]).toBe(runInput.goal);
    expect(seedPayload["constraints"]).toEqual([...runInput.constraints]);
    expect(seedPayload["spec_ref"]).toBe(expectedSpecRef);
    expect(seedPayload["constraint_epoch"]).toBe(0);
    expect(seedPayload["repo"]).toEqual({
      base_commit: base,
      branch: "main",
      worktree: path.resolve(repo),
    });

    // Role runner, brief rendering and handoff.
    expect(roleFake.calls).toHaveLength(1);
    const roleCall = roleFake.calls[0]!;
    expect(roleCall).toEqual({
      role: "builder",
      worktree: expectedWorktree,
      tempDir,
      briefPath,
      handoffPath,
      message:
        `Read the task brief at ${briefPath} and follow it. ` +
        `Write your Builder handoff JSON to ${handoffPath}. Do not commit.`,
      model: runInput.model,
    });
    expect(existsSync(briefPath)).toBe(true);
    expect(existsSync(handoffPath)).toBe(true);
    const brief = JSON.parse(readFileSync(briefPath, "utf8")) as Record<string, unknown>;
    expect(brief).toMatchObject({
      brief_version: "1.1",
      task_id: "T-1",
      run_id: runInput.runId,
      role: "builder",
      phase: "implement",
      goal: runInput.goal,
      context: runInput.goal,
      spec_ref: expectedSpecRef,
      allowed_paths: ["built.txt"],
      scope: ["built.txt"],
      constraints: [...runInput.constraints],
      non_goals: [],
      worktree: expectedWorktree,
      base_commit: base,
      temp_dir: tempDir,
      commands: [...runInput.commands],
      requires: runInput.requires,
      known_base_failures: [],
      risk: "low",
      profile: "1m",
      constraint_epoch: 0,
      attempt: 1,
      model_resolution: {
        role: "builder",
        tier: "exec",
        provider: "strata",
        model: "strata/strata-qwen4-1m",
      },
      permission_profile: {
        read: "repo",
        write: "worktree",
        shell: "allowlist",
        network: "none",
        secrets: "deny",
        external_dirs: [tempDir],
      },
      expected_output: "builder_handoff_v1.1",
    });
    expect(brief["acceptance_criteria"]).toEqual([
      {
        id: "T-1-AC1",
        text: "built.txt exists with built content",
        verification_method: "test",
      },
      { id: "T-1-AC2", text: "the gate passes", verification_method: "test" },
    ]);
    const handoffOnDisk = JSON.parse(readFileSync(handoffPath, "utf8")) as Record<
      string,
      unknown
    >;
    expect(() => validateHandoff(handoffOnDisk)).not.toThrow();
    expect(handoffOnDisk["status"]).toBe("done");

    // Gate seal and integration landing.
    const sealPath = path.join(runDirPath, "gate", "gate.seal.json");
    const gateLogPath = path.join(runDirPath, "gate", "gate.log");
    expect(existsSync(gateLogPath)).toBe(true);
    expect(existsSync(sealPath)).toBe(true);
    const seal = JSON.parse(readFileSync(sealPath, "utf8")) as {
      result: string;
      tree_hash: string;
      command_id: string;
    };
    expect(seal.result).toBe("pass");
    expect(seal.command_id).toBe(runInput.gateCommandId);
    expect(seal.tree_hash).toBe(gateTree);
    expect(git(repo, "rev-parse", "refs/heads/harness/integration")).toBe(landedCommit);
    expect(git(repo, "rev-parse", "refs/heads/harness/integration^{tree}")).toBe(seal.tree_hash);
    const integration = path.join(runInput.worktreeRoot, pid, "integration");
    expect(git(integration, "rev-parse", "HEAD")).toBe(landedCommit);
    expect(git(integration, "rev-parse", "HEAD^{tree}")).toBe(seal.tree_hash);
    expect(readFileSync(path.join(integration, "built.txt"), "utf8")).toBe("built by fake\n");

    expect(mainState(repo)).toEqual(before);
  });

  test("A2: gate failure escalates with evidence and does not land", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const decideFake = fakeDecide();
    const roleFake = fakeRunRole({ markFile: "built.txt" });
    const input = directInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-direct-fail",
      gateCommand: ["sh", "-c", "exit 1"],
    });
    const before = mainState(repo);

    const result = await runDirect(input);

    expect(result.runId).toBe(input.runId);
    expect(result.outcome).toBe("escalated");
    expect(result.finalState).toBe("ESCALATE");
    expect(result.landedCommit).toBeUndefined();
    expect(result.integrationRef).toBeUndefined();
    const gateTree = result.gateTree;
    if (gateTree === undefined) throw new Error("expected the failed gate tree");

    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    expect(events.some((event) => event.type === "run_finished")).toBe(false);
    const sealed = events.filter(
      (event): event is Extract<LedgerEvent, { type: "gate_sealed" }> =>
        event.type === "gate_sealed",
    );
    expect(sealed).toHaveLength(1);
    expect(sealed[0]).toMatchObject({
      task_id: "T-1",
      command_id: input.gateCommandId,
      result: "fail",
    });
    const entered = stateEnteredEvents(events);
    expect(entered.at(-1)).toMatchObject({
      type: "state_entered",
      state: "ESCALATE",
      from: "GATE",
      event: "gate_fail",
      guard: "gate_repair_exhausted",
      actor: "driver",
      task_id: "T-1",
    });

    const state = replay(input.runId, events);
    expect(state.state).toBe("ESCALATE");
    expect(state.outcome).toBeNull();
    expect(state.last_transition).toEqual({
      from: "GATE",
      to: "ESCALATE",
      event: "gate_fail",
      guard: "gate_repair_exhausted",
      actor: "driver",
      task_id: "T-1",
    });
    expect(state.tasks["T-1"]?.gate).toEqual({
      command_id: input.gateCommandId,
      tree_hash: gateTree,
      result: "fail",
    });

    const sealPath = path.join(runDirPath, "gate", "gate.seal.json");
    expect(existsSync(sealPath)).toBe(true);
    const seal = JSON.parse(readFileSync(sealPath, "utf8")) as {
      result: string;
      tree_hash: string;
    };
    expect(seal.result).toBe("fail");
    expect(seal.tree_hash).toBe(sealed[0]!.tree_hash);
    expect(gateTree).toBe(seal.tree_hash);

    expect(gitStatus(repo, "rev-parse", "--verify", "--quiet", "refs/heads/harness/integration")).not.toBe(
      0,
    );
    expect(existsSync(path.join(input.worktreeRoot, projectId(repo), "integration"))).toBe(false);
    expect(mainState(repo)).toEqual(before);
  });

  test("rejects a plan whose first task is not a dependency-free builder with DriverError", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const decideFake = fakeDecide([
      { ...PLAN_TASK, role: "verifier" },
    ]);
    const roleFake = fakeRunRole();
    const input = directInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-direct-bad-plan",
    });

    await expect(runDirect(input)).rejects.toBeInstanceOf(DriverError);
    expect(roleFake.calls).toHaveLength(0);
    const events = readEvents(
      path.join(storeRoot(repo), "runs", input.runId, "events.jsonl"),
    );
    expect(events.some((event) => event.type === "task_dispatched")).toBe(false);
    expect(events.some((event) => event.type === "run_finished")).toBe(false);
    const state = replay(input.runId, events);
    expect(state.state).toBe("DISPATCH");
  });

  test("throws DriverError for handoff statuses other than done without false success events", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const decideFake = fakeDecide();
    const runRole: RunRoleFn = async (request) => {
      const handoff = { ...builderHandoff(request), status: "blocked" };
      writeFileSync(request.handoffPath, JSON.stringify(handoff, null, 2));
      return { handoff };
    };
    const input = directInput(root, repo, decideFake.decide, runRole, {
      runId: "run-direct-blocked",
    });

    await expect(runDirect(input)).rejects.toBeInstanceOf(DriverError);
    const events = readEvents(
      path.join(storeRoot(repo), "runs", input.runId, "events.jsonl"),
    );
    const state = replay(input.runId, events);
    expect(state.state).toBe("BUILD");
    expect(state.tasks["T-1"]?.status).toBe("blocked");
    expect(events.some((event) => event.type === "gate_sealed")).toBe(false);
    expect(events.some((event) => event.type === "run_finished")).toBe(false);
  });

  test("maps plan task ids to brief-safe ids at dispatch", async () => {
    const cases = [
      { planId: "t1", expected: "T-t1" },
      { planId: "T-2", expected: "T-2" },
    ];
    for (const { planId, expected } of cases) {
      const root = tempRoot();
      const { repo } = initRepo(root);
      const decideFake = fakeDecide([{ ...PLAN_TASK, id: planId }]);
      const roleFake = fakeRunRole({ markFile: "built.txt" });
      const input = directInput(root, repo, decideFake.decide, roleFake.runRole, {
        runId: `run-direct-id-${expected}`,
      });

      const result = await runDirect(input);

      expect(result.outcome).toBe("done");
      expect(result.finalState).toBe("DONE");
      const landedCommit = result.landedCommit;
      if (landedCommit === undefined) throw new Error("expected a landed commit");

      const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
      const tempDir = path.join(runDirPath, "tasks", expected, "tmp");
      const brief = JSON.parse(
        readFileSync(path.join(tempDir, "brief.json"), "utf8"),
      ) as { task_id: string; acceptance_criteria: Array<{ id: string }> };
      expect(brief.task_id).toBe(expected);
      expect(brief.acceptance_criteria[0]?.id).toBe(`${expected}-AC1`);
      expect(roleFake.calls[0]?.tempDir).toBe(tempDir);

      const events = readEvents(path.join(runDirPath, "events.jsonl"));
      const state = replay(input.runId, events);
      expect(state.state).toBe("DONE");
      expect(state.tasks[expected]).toMatchObject({
        task_id: expected,
        status: "done",
      });
      expect(Object.keys(state.tasks)).toEqual([expected]);
      const dispatched = events.filter(
        (event): event is Extract<LedgerEvent, { type: "task_dispatched" }> =>
          event.type === "task_dispatched",
      );
      expect(dispatched).toHaveLength(1);
      expect(dispatched[0]?.task_id).toBe(expected);

      // The validated plan artifact keeps the raw Orchestrator id.
      const conversation = ConversationLog.open(runDirPath);
      const planEntry = conversation
        .all()
        .filter((entry) => entry.kind === "decision")
        .map((entry) => JSON.parse(entry.content) as { tasks?: Array<{ id: string }> })
        .find((decision) => Array.isArray(decision.tasks));
      expect(planEntry?.tasks?.[0]?.id).toBe(planId);

      // Landing uses the mapped id in the commit message and landing ref.
      expect(git(repo, "log", "-1", "--format=%s", landedCommit)).toBe(
        `land ${input.runId} ${expected}`,
      );
      expect(
        gitStatus(repo, "rev-parse", "--verify", "--quiet", `refs/harness/landing/${expected}`),
      ).toBe(0);
    }
  });

  test("briefTaskId maps, sanitizes and resolves the empty degenerate case", () => {
    expect(briefTaskId("T-2")).toBe("T-2");
    expect(briefTaskId("t1")).toBe("T-t1");
    expect(briefTaskId("my task/1")).toBe("T-my-task-1");
    expect(briefTaskId("")).toBe("T-task");
  });
});
