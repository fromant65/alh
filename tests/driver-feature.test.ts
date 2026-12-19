import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { HandoffInvalidError } from "../src/adapter/handoff";
import { ArtifactStore } from "../src/artifacts/store";
import { validateBrief } from "../src/brief/validate";
import {
  incrementVerifyCount,
  MAX_VERIFY_PER_TASK,
  runFeature,
} from "../src/driver/feature";
import {
  DriverError,
  type DecideFn,
  type DecideRequest,
  type DirectRunInput,
  type RoleRunRequest,
  type RunRoleFn,
} from "../src/driver/run";
import type { LedgerEvent } from "../src/ledger/events";
import { readEvents } from "../src/ledger/log";
import { replay } from "../src/ledger/replay";
import { compileDecisionSchema } from "../src/orchestrator/schemas";
import { projectId, storeRoot } from "../src/store/paths";

const coreDir = path.resolve(import.meta.dir, "..", "core");
const tempRoots: string[] = [];

function tempRoot(prefix = "harness-driver-feature-"): string {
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

function writeRepoFile(dir: string, rel: string, content: string): void {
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
  writeRepoFile(repo, "src/app.ts", "export const answer = 42;\n");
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

function artifactRefForFile(file: string): string {
  const hex = createHash("sha256").update(readFileSync(file)).digest("hex");
  return `artifact://sha256/${hex}`;
}

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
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

function planWith(
  tasks: unknown[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return { tasks, profile: "1m", constraint_epoch: 0, ...extra };
}

interface FakeDecideOptions {
  planTasks?: unknown[];
  plan?: Record<string, unknown>;
  strategy?: string;
  repairDecision?: (event: Record<string, unknown>) => unknown;
}

function fakeDecide(options: FakeDecideOptions = {}): {
  decide: DecideFn;
  calls: DecideRequest[];
} {
  const calls: DecideRequest[] = [];
  const decide: DecideFn = async (request) => {
    calls.push(request);
    let decision: unknown;
    if (request.kind === "triage") {
      decision = TRIAGE_DECISION;
    } else if (request.kind === "plan") {
      decision = options.plan ?? {
        tasks: options.planTasks ?? [PLAN_TASK],
        profile: "1m",
        constraint_epoch: 0,
      };
    } else {
      const event = request.event as Record<string, unknown>;
      decision = options.repairDecision?.(event) ?? {
        task_id: event["task_id"],
        prior_findings: event["prior_findings"],
        strategy: options.strategy ?? "Fix the reported blockers",
        attempt: event["attempt"],
      };
    }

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

function builderHandoff(
  brief: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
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
    assumptions: ["Builder assumed built.txt is enough."],
    open_questions: [],
    risks: ["Builder risk: gate may fail."],
    next: "verify",
    constraint_epoch: brief["constraint_epoch"],
    model_resolution: brief["model_resolution"],
    permission_profile: brief["permission_profile"],
    attempt: brief["attempt"],
    tdd: { status: "followed" },
    ...overrides,
  };
}

interface VerifierHandoffOptions {
  verdict?: "pass" | "fail" | "blocked";
  findings?: unknown[];
  criteria?: unknown[];
  status?: "done" | "blocked" | "failed";
  recommendation?: "integrate" | "repair" | "escalate";
  next?: "verify" | "repair" | "integrate" | "escalate" | "done";
  overrides?: Record<string, unknown>;
}

function verifierHandoff(
  brief: Record<string, unknown>,
  options: VerifierHandoffOptions = {},
): Record<string, unknown> {
  const acceptance = brief["acceptance_criteria"] as Array<{ id: string }>;
  const verdict = options.verdict ?? "pass";
  const recommendation =
    options.recommendation ??
    (verdict === "pass" ? "integrate" : verdict === "fail" ? "repair" : "escalate");
  const next =
    options.next ??
    (verdict === "pass" ? "integrate" : verdict === "fail" ? "repair" : "escalate");
  return {
    handoff_version: "1.1",
    task_id: brief["task_id"],
    run_id: brief["run_id"],
    role: "verifier",
    status: options.status ?? "done",
    summary: "Fake verifier checked the task.",
    artifacts: [],
    assumptions: [],
    open_questions: [],
    risks: [],
    next,
    constraint_epoch: brief["constraint_epoch"],
    model_resolution: brief["model_resolution"],
    permission_profile: brief["permission_profile"],
    attempt: brief["attempt"],
    verdict,
    criteria:
      options.criteria ??
      acceptance.map((criterion) => ({
        criterion_id: criterion.id,
        status: "pass",
        evidence_ref: "artifact://sha256/" + "e".repeat(64),
      })),
    findings: options.findings ?? [],
    gates: [],
    residual_risk: [],
    recommendation,
    ...(options.overrides ?? {}),
  };
}

type RoleHandler = (
  request: RoleRunRequest,
  brief: Record<string, unknown>,
  index: number,
) => Promise<Record<string, unknown>> | Record<string, unknown>;

function defaultRoleHandler(
  request: RoleRunRequest,
  brief: Record<string, unknown>,
): Record<string, unknown> {
  if (request.role === "builder") {
    writeFileSync(path.join(request.worktree, "built.txt"), "built by fake\n");
    return builderHandoff(brief);
  }
  return verifierHandoff(brief);
}

function fakeRunRole(handler?: RoleHandler): {
  runRole: RunRoleFn;
  calls: RoleRunRequest[];
  briefs: Record<string, unknown>[];
} {
  const calls: RoleRunRequest[] = [];
  const briefs: Record<string, unknown>[] = [];
  const runRole: RunRoleFn = async (request) => {
    const index = calls.length;
    calls.push(request);
    const brief = readJson(request.briefPath);
    briefs.push(brief);
    const handoff = await (handler ?? defaultRoleHandler)(request, brief, index);
    writeFileSync(request.handoffPath, JSON.stringify(handoff, null, 2));
    return { handoff };
  };
  return { runRole, calls, briefs };
}

function featureInput(
  root: string,
  repo: string,
  decide: DecideFn,
  runRole: RunRoleFn,
  overrides: Partial<DirectRunInput> = {},
): DirectRunInput {
  return {
    projectRoot: repo,
    storeRoot: storeRoot(repo),
    worktreeRoot: path.join(root, "worktrees"),
    runId: "run-feature-happy",
    goal: "Create the built marker file",
    requestText:
      "Create built.txt. It must contain built content and the gate must pass.\n",
    constraints: ["Do not modify the main worktree."],
    charter: "You are the Orchestrator. Decide next steps.",
    model: "strata/strata-qwen4-1m",
    risk: "low",
    profile: "1m",
    requires: { min_context_tokens: 4096, slots: 1, tool_calling: true },
    commands: [{ id: "test.unit", cmd: "sh -c true", cwd: ".", timeout_s: 60 }],
    gateCommand: ["sh", "-c", "true"],
    gateCommandId: "test.unit",
    decide,
    runRole,
    coreDir,
    ...overrides,
  };
}

function stateEnteredEvents(events: readonly LedgerEvent[]) {
  return events.filter(
    (event): event is Extract<LedgerEvent, { type: "state_entered" }> =>
      event.type === "state_entered",
  );
}

function eventsOfType<T extends LedgerEvent["type"]>(
  events: readonly LedgerEvent[],
  type: T,
): Array<Extract<LedgerEvent, { type: T }>> {
  return events.filter(
    (event): event is Extract<LedgerEvent, { type: T }> => event.type === type,
  );
}

describe("incrementVerifyCount", () => {
  test("A1: enforces a per-task verify ceiling of 3 and names the task", () => {
    expect(MAX_VERIFY_PER_TASK).toBe(3);
    expect(incrementVerifyCount(0, "T-1")).toBe(1);
    expect(incrementVerifyCount(1, "T-1")).toBe(2);
    expect(incrementVerifyCount(2, "T-1")).toBe(3);

    let thrown: unknown;
    try {
      incrementVerifyCount(3, "T-1");
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DriverError);
    const message = (thrown as Error).message;
    expect(message).toContain("T-1");
    expect(message).toContain("3");
    expect(message.toLowerCase()).toContain("ceiling");

    expect(incrementVerifyCount(0, "T-2")).toBe(1);
  });
});

describe("runFeature", () => {
  test("A1/A2: happy path runs gate, clean-context verifier, and lands the verified tree", async () => {
    const root = tempRoot();
    const { repo, base } = initRepo(root);
    const decideFake = fakeDecide();
    const roleFake = fakeRunRole();
    const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-happy",
    });
    const before = mainState(repo);

    const result = await runFeature(input);
    const gateTree = result.gateTree;
    const landedCommit = result.landedCommit;
    if (gateTree === undefined || landedCommit === undefined) {
      throw new Error("expected a landed commit and a gate tree");
    }

    expect(result.runId).toBe(input.runId);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(result.integrationRef).toBe("refs/heads/harness/integration");
    expect(landedCommit).toMatch(/^[a-f0-9]{40}$/);
    expect(gateTree).toMatch(/^[a-f0-9]{40}$/);
    expect(result.tasks).toEqual([{ taskId: "T-1", landedCommit, gateTree }]);

    const pid = projectId(repo);
    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const taskDir = path.join(runDirPath, "tasks", "T-1");
    const worktree = path.join(input.worktreeRoot, pid, "tasks", input.runId, "T-1");
    const buildDir = path.join(taskDir, "build-1");
    const verifyDir = path.join(taskDir, "verify-1");
    const expectedSpecRef = `artifact://sha256/${sha256Hex(input.requestText)}`;

    // Ledger and exact FSM path.
    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const state = replay(input.runId, events);
    expect(events[0]).toMatchObject({
      type: "run_started",
      mode: "feature",
      goal: input.goal,
      constraint_epoch: 0,
    });
    expect(state.state).toBe("DONE");
    expect(state.outcome).toBe("done");
    expect(state.mode).toBe("feature");
    expect(state.goal).toBe(input.goal);
    expect(state.decisions.map((decision) => decision.kind)).toEqual(["triage", "plan"]);
    expect(state.tasks["T-1"]).toMatchObject({
      task_id: "T-1",
      role: "builder",
      attempt: 1,
      status: "done",
      gate: {
        command_id: input.gateCommandId,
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
      "VERIFY",
      "INTEGRATE",
      "DONE",
    ]);
    expect(entered[0]?.from).toBeNull();
    expect(entered[0]?.event).toBeUndefined();
    expect(entered[0]?.guard).toBeUndefined();
    expect(entered[0]?.actor).toBeUndefined();
    expect(
      entered.slice(1).map((event) => ({
        from: event.from,
        to: event.state,
        event: event.event,
        guard: event.guard,
        actor: event.actor,
        task_id: event.task_id,
      })),
    ).toEqual([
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
        to: "VERIFY",
        event: "gate_pass",
        guard: "gate_pass_orchestrated",
        actor: "driver",
        task_id: "T-1",
      },
      {
        from: "VERIFY",
        to: "INTEGRATE",
        event: "verify_pass",
        guard: "verify_pass_ready",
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

    // Decide calls and spec artifact.
    expect(decideFake.calls.map((call) => call.kind)).toEqual(["triage", "plan"]);
    for (const call of decideFake.calls) {
      expect(call.event).toEqual({ goal: input.goal, spec_ref: expectedSpecRef });
      expect(call.runId).toBe(input.runId);
    }
    const artifacts = ArtifactStore.open(storeRoot(repo));
    expect(new TextDecoder().decode(artifacts.get(expectedSpecRef))).toBe(input.requestText);
    expect(artifacts.stat(expectedSpecRef)).toMatchObject({
      kind: "report",
      producer: "driver",
      run_id: input.runId,
    });

    // Builder then verifier role calls.
    expect(roleFake.calls.map((call) => call.role)).toEqual(["builder", "verifier"]);
    const builderCall = roleFake.calls[0]!;
    const verifierCall = roleFake.calls[1]!;
    expect(builderCall).toEqual({
      role: "builder",
      worktree,
      tempDir: buildDir,
      briefPath: path.join(buildDir, "brief.json"),
      handoffPath: path.join(buildDir, "handoff.json"),
      message:
        `Read the task brief at ${path.join(buildDir, "brief.json")} and follow it. ` +
        `Write your Builder handoff JSON to ${path.join(buildDir, "handoff.json")}. ` +
        `It must validate against ${path.join(coreDir, "schemas", "handoff.v1.1.json")} ` +
        `(with ${path.join(coreDir, "schemas", "common.v1.json")}); ` +
        `an example is at ${path.join(coreDir, "examples", "builder-handoff.valid.json")}. ` +
        `Do not commit.`,
      model: input.model,
    });
    expect(verifierCall).toEqual({
      role: "verifier",
      worktree,
      tempDir: verifyDir,
      briefPath: path.join(verifyDir, "brief.json"),
      handoffPath: path.join(verifyDir, "handoff.json"),
      message:
        `Read the verification brief at ${path.join(verifyDir, "brief.json")} and follow it. ` +
        `Write your Verifier handoff JSON to ${path.join(verifyDir, "handoff.json")}. ` +
        `It must validate against ${path.join(coreDir, "schemas", "handoff.v1.1.json")} ` +
        `(with ${path.join(coreDir, "schemas", "common.v1.json")}); ` +
        `an example is at ${path.join(coreDir, "examples", "verifier-handoff.valid.json")}. ` +
        `Do not modify files and do not commit.`,
      model: input.model,
    });

    // Builder brief.
    const builderBrief = readJson(builderCall.briefPath);
    expect(validateBrief(builderBrief)).toEqual([]);
    expect(builderBrief).toMatchObject({
      brief_version: "1.1",
      task_id: "T-1",
      run_id: input.runId,
      role: "builder",
      phase: "implement",
      goal: input.goal,
      context: input.goal,
      spec_ref: expectedSpecRef,
      allowed_paths: ["built.txt"],
      scope: ["built.txt"],
      constraints: [...input.constraints],
      non_goals: [],
      worktree,
      base_commit: base,
      temp_dir: buildDir,
      commands: [...input.commands],
      requires: input.requires,
      known_base_failures: [],
      risk: "low",
      profile: "1m",
      constraint_epoch: 0,
      attempt: 1,
      model_resolution: {
        role: "builder",
        tier: "exec",
        provider: "strata",
        model: input.model,
      },
      permission_profile: {
        read: "repo",
        write: "worktree",
        shell: "allowlist",
        network: "none",
        secrets: "deny",
        external_dirs: [buildDir],
      },
      expected_output: "builder_handoff_v1.1",
    });
    expect(builderBrief["acceptance_criteria"]).toEqual([
      {
        id: "T-1-AC1",
        text: "built.txt exists with built content",
        verification_method: "test",
      },
      { id: "T-1-AC2", text: "the gate passes", verification_method: "test" },
    ]);

    // Verifier brief: schema-valid, clean context, evidence refs and permissions.
    const verifierBrief = readJson(verifierCall.briefPath);
    expect(validateBrief(verifierBrief)).toEqual([]);
    expect(verifierBrief).toMatchObject({
      brief_version: "1.1",
      task_id: "T-1",
      run_id: input.runId,
      role: "verifier",
      phase: "verify",
      goal: "Independently verify task T-1 against its acceptance criteria and sealed gate evidence.",
      spec_ref: expectedSpecRef,
      scope: ["built.txt"],
      non_goals: [],
      constraints: [...input.constraints],
      worktree,
      base_commit: base,
      temp_dir: verifyDir,
      commands: [...input.commands],
      requires: input.requires,
      known_base_failures: [],
      risk: "low",
      profile: "1m",
      constraint_epoch: 0,
      attempt: 1,
      gate_command_id: input.gateCommandId,
      changed_files: ["built.txt"],
      builder_assumptions: ["Builder assumed built.txt is enough."],
      builder_risks: ["Builder risk: gate may fail."],
      model_resolution: {
        role: "verifier",
        tier: "review",
        provider: "strata",
        model: input.model,
      },
      permission_profile: {
        read: "repo",
        write: "temp_dir",
        shell: "allowlist",
        network: "none",
        secrets: "deny",
        external_dirs: [verifyDir],
      },
      expected_output: "verifier_handoff_v1.1",
    });
    expect(verifierBrief["acceptance_criteria"]).toEqual(
      builderBrief["acceptance_criteria"],
    );
    expect("prior_findings" in verifierBrief).toBe(false);

    const gateRef = verifierBrief["gate_ref"] as string;
    const baselineRef = verifierBrief["baseline_test_ref"] as string;
    const diffRef = verifierBrief["diff_ref"] as string;
    expect(gateRef).toMatch(/^artifact:\/\/sha256\/[a-f0-9]{64}$/);
    expect(baselineRef).toMatch(/^artifact:\/\/sha256\/[a-f0-9]{64}$/);
    expect(diffRef).toMatch(/^artifact:\/\/sha256\/[a-f0-9]{64}$/);

    const gateSealPath = path.join(taskDir, "gate-1.seal.json");
    const gateLogPath = path.join(taskDir, "gate-1.log");
    expect(gateRef).toBe(artifactRefForFile(gateSealPath));
    const sealArtifactStat = artifacts.stat(gateRef);
    expect(sealArtifactStat).toMatchObject({
      kind: "report",
      media_type: "application/json",
      producer: "gate",
      run_id: input.runId,
      task_id: "T-1",
    });
    const sealArtifact = JSON.parse(
      new TextDecoder().decode(artifacts.get(gateRef)),
    ) as { result: string; tree_hash: string; command_id: string };
    expect(sealArtifact.result).toBe("pass");
    expect(sealArtifact.tree_hash).toBe(gateTree);
    expect(sealArtifact.command_id).toBe(input.gateCommandId);

    expect(artifacts.has(baselineRef)).toBe(true);
    expect(artifacts.stat(baselineRef)).toMatchObject({
      kind: "log",
      media_type: "text/plain",
      producer: "gate",
      run_id: input.runId,
      task_id: "T-1",
    });
    expect(artifacts.has(diffRef)).toBe(true);
    expect(artifacts.stat(diffRef)).toMatchObject({
      kind: "diff",
      media_type: "text/x-diff",
      producer: "driver",
      run_id: input.runId,
      task_id: "T-1",
    });
    const diffText = new TextDecoder().decode(artifacts.get(diffRef));
    expect(diffText).toContain("built.txt");
    expect(diffText).toContain("built by fake");

    const gateLogRef = artifactRefForFile(gateLogPath);
    expect(artifacts.stat(gateLogRef)).toMatchObject({
      kind: "log",
      media_type: "text/plain",
      producer: "gate",
      run_id: input.runId,
      task_id: "T-1",
    });
    const briefArtifacts = verifierBrief["artifacts"] as Array<{
      path: string;
      sha256: string;
      kind: string;
      description?: string;
    }>;
    expect(briefArtifacts.map((entry) => entry.path)).toEqual(
      expect.arrayContaining([gateLogRef, gateRef, baselineRef, diffRef]),
    );
    expect(briefArtifacts.find((entry) => entry.path === gateRef)?.sha256).toBe(
      sealArtifactStat.sha256,
    );

    // Verifier handoff artifact and ledger verdict.
    const verdicts = eventsOfType(events, "verify_verdict");
    expect(verdicts).toHaveLength(1);
    expect(verdicts[0]).toMatchObject({
      task_id: "T-1",
      verdict: "pass",
    });
    const handoffRef = verdicts[0]!.handoff_ref;
    expect(artifacts.has(handoffRef)).toBe(true);
    expect(artifacts.stat(handoffRef)).toMatchObject({
      kind: "report",
      media_type: "application/json",
      producer: "verifier",
      run_id: input.runId,
      task_id: "T-1",
    });
    const persistedHandoff = JSON.parse(
      new TextDecoder().decode(artifacts.get(handoffRef)),
    ) as Record<string, unknown>;
    expect(persistedHandoff).toMatchObject({
      role: "verifier",
      task_id: "T-1",
      run_id: input.runId,
      verdict: "pass",
      status: "done",
      attempt: 1,
    });

    // Landing and untouched main worktree.
    expect(git(repo, "rev-parse", "refs/heads/harness/integration")).toBe(landedCommit);
    expect(git(repo, "rev-parse", "refs/heads/harness/integration^{tree}")).toBe(gateTree);
    const integrationWorktree = path.join(input.worktreeRoot, pid, "integration");
    expect(git(integrationWorktree, "rev-parse", "HEAD")).toBe(landedCommit);
    expect(git(integrationWorktree, "rev-parse", "HEAD^{tree}")).toBe(gateTree);
    expect(readFileSync(path.join(integrationWorktree, "built.txt"), "utf8")).toBe(
      "built by fake\n",
    );
    expect(git(repo, "log", "-1", "--format=%s", landedCommit)).toBe(
      `land ${input.runId} T-1`,
    );
    expect(mainState(repo)).toEqual(before);

    // No repair cycle was entered.
    expect(decideFake.calls.some((call) => call.kind === "repair")).toBe(false);
    expect(entered.some((event) => event.state === "REPAIR")).toBe(false);
  });

  test("A3: gate fail creates one synthetic blocker batch, repairs once, then verifies and lands", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const gateCommand = ["sh", "-c", "test -f built.txt && grep -q fixed built.txt"];
    const decideFake = fakeDecide({ strategy: "Write fixed content to built.txt" });
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "builder") {
        const content = brief["phase"] === "repair" ? "fixed\n" : "broken\n";
        writeFileSync(path.join(request.worktree, "built.txt"), content);
        return builderHandoff(brief);
      }
      return verifierHandoff(brief);
    });
    const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-gate-repair",
      gateCommand,
      gateCommandId: "gate.dev",
    });
    const before = mainState(repo);

    const result = await runFeature(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(result.landedCommit).toBeDefined();
    expect(result.integrationRef).toBe("refs/heads/harness/integration");
    expect(result.tasks).toHaveLength(1);
    expect(result.tasks[0]?.taskId).toBe("T-1");
    expect(mainState(repo)).toEqual(before);

    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const taskDir = path.join(runDirPath, "tasks", "T-1");
    const seal1Reg = artifactRefForFile(path.join(taskDir, "gate-1.seal.json"));
    const log1Reg = artifactRefForFile(path.join(taskDir, "gate-1.log"));
    const expectedBlocker = {
      severity: "blocker",
      issue: `gate failed: ${gateCommand.join(" ")}`,
      evidence_ref: seal1Reg,
    };

    const repairCalls = decideFake.calls.filter((call) => call.kind === "repair");
    expect(repairCalls).toHaveLength(1);
    expect(repairCalls[0]?.event).toEqual({
      task_id: "T-1",
      attempt: 1,
      source: "gate",
      prior_findings: [expectedBlocker],
      evidence_refs: [seal1Reg, log1Reg],
    });

    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const state = replay(input.runId, events);
    expect(state.state).toBe("DONE");
    expect(state.outcome).toBe("done");
    expect(state.decisions.map((decision) => decision.kind)).toEqual([
      "triage",
      "plan",
      "repair",
    ]);

    const decisionEvents = eventsOfType(events, "decision");
    const repairDecisionEvent = decisionEvents[2]!;
    expect(repairDecisionEvent.kind).toBe("repair");
    expect(repairDecisionEvent.decision_ref.startsWith("artifact://sha256/")).toBe(true);
    const artifacts = ArtifactStore.open(storeRoot(repo));
    expect(artifacts.has(repairDecisionEvent.decision_ref)).toBe(true);
    const repairDecisionArtifact = JSON.parse(
      new TextDecoder().decode(artifacts.get(repairDecisionEvent.decision_ref)),
    ) as Record<string, unknown>;
    expect(repairDecisionArtifact).toMatchObject({
      task_id: "T-1",
      strategy: "Write fixed content to built.txt",
      attempt: 1,
      prior_findings: [expectedBlocker],
    });

    const entered = stateEnteredEvents(events);
    expect(
      entered.some(
        (event) =>
          event.from === "GATE" &&
          event.state === "REPAIR" &&
          event.event === "gate_fail" &&
          event.guard === "gate_repair_ok" &&
          event.actor === "driver" &&
          event.task_id === "T-1",
      ),
    ).toBe(true);
    expect(
      entered.some(
        (event) =>
          event.from === "REPAIR" &&
          event.state === "BUILD" &&
          event.event === "repair_ready" &&
          event.guard === "repair_counter_lt_2" &&
          event.actor === "driver" &&
          event.task_id === "T-1",
      ),
    ).toBe(true);

    // Repair brief.
    const repairDir = path.join(taskDir, "build-2");
    const repairBriefPath = path.join(repairDir, "brief.json");
    expect(existsSync(repairBriefPath)).toBe(true);
    const repairBrief = readJson(repairBriefPath);
    expect(validateBrief(repairBrief)).toEqual([]);
    expect(repairBrief).toMatchObject({
      role: "builder",
      phase: "repair",
      task_id: "T-1",
      attempt: 2,
      temp_dir: repairDir,
      prior_findings: [expectedBlocker],
      known_base_failures: [
        { command: gateCommand.join(" "), note: "baseline gate failed" },
      ],
    });
    expect(repairBrief["context"] as string).toContain("Write fixed content to built.txt");
    expect(repairBrief["context"] as string).toContain(
      "address only prior_findings and direct regressions; do not expand scope",
    );
    const repairArtifacts = repairBrief["artifacts"] as Array<{
      path: string;
      sha256: string;
      kind: string;
    }>;
    expect(repairArtifacts.map((entry) => entry.path)).toEqual(
      expect.arrayContaining([seal1Reg, log1Reg]),
    );
    expect(repairArtifacts.find((entry) => entry.path === seal1Reg)?.kind).toBe("report");
    expect(repairArtifacts.find((entry) => entry.path === log1Reg)?.kind).toBe("log");

    const dispatched = eventsOfType(events, "task_dispatched");
    expect(
      dispatched.map((event) => ({ role: event.role, attempt: event.attempt })),
    ).toEqual([
      { role: "builder", attempt: 1 },
      { role: "builder", attempt: 2 },
    ]);

    const gateSealed = eventsOfType(events, "gate_sealed");
    expect(gateSealed.map((event) => event.result)).toEqual(["fail", "pass"]);
    expect(existsSync(path.join(taskDir, "gate-1.log"))).toBe(true);
    expect(existsSync(path.join(taskDir, "gate-2.log"))).toBe(true);
    expect(existsSync(path.join(taskDir, "gate-2.seal.json"))).toBe(true);

    expect(roleFake.calls.map((call) => call.role)).toEqual([
      "builder",
      "builder",
      "verifier",
    ]);
    const verifierBrief = readJson(roleFake.calls[2]!.briefPath);
    expect(verifierBrief["attempt"]).toBe(1);
    expect(verifierBrief["gate_ref"]).toBe(
      artifactRefForFile(path.join(taskDir, "gate-2.seal.json")),
    );
    expect("prior_findings" in verifierBrief).toBe(false);
  });

  test("A3: gate repair exhaustion escalates after two repair builds", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const gateCommand = ["sh", "-c", "exit 1"];
    const decideFake = fakeDecide();
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "builder") {
        writeFileSync(path.join(request.worktree, "built.txt"), "built by fake\n");
        return builderHandoff(brief);
      }
      return verifierHandoff(brief);
    });
    const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-gate-exhaust",
      gateCommand,
      gateCommandId: "gate.dev",
    });
    const before = mainState(repo);

    const result = await runFeature(input);
    expect(result.outcome).toBe("escalated");
    expect(result.finalState).toBe("ESCALATE");
    expect(result.landedCommit).toBeUndefined();
    expect(result.integrationRef).toBeUndefined();
    expect(result.tasks).toEqual([]);
    expect(result.gateTree).toMatch(/^[a-f0-9]{40}$/);

    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const taskDir = path.join(runDirPath, "tasks", "T-1");
    const seal3 = readJson(path.join(taskDir, "gate-3.seal.json")) as {
      tree_hash: string;
    };
    expect(result.gateTree).toBe(seal3.tree_hash);
    expect(existsSync(path.join(taskDir, "gate-3.log"))).toBe(true);

    const events = readEvents(path.join(runDirPath, "events.jsonl"));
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
    expect(events.some((event) => event.type === "run_finished")).toBe(false);

    const gateSealed = eventsOfType(events, "gate_sealed");
    expect(gateSealed).toHaveLength(3);
    expect(gateSealed.map((event) => event.result)).toEqual(["fail", "fail", "fail"]);
    const dispatched = eventsOfType(events, "task_dispatched");
    expect(dispatched.map((event) => event.attempt)).toEqual([1, 2, 3]);
    expect(roleFake.calls.map((call) => call.role)).toEqual([
      "builder",
      "builder",
      "builder",
    ]);

    const repairCalls = decideFake.calls.filter((call) => call.kind === "repair");
    expect(repairCalls).toHaveLength(2);
    for (const [index, call] of repairCalls.entries()) {
      const attemptNumber = index + 1;
      const sealRef = artifactRefForFile(
        path.join(taskDir, `gate-${attemptNumber}.seal.json`),
      );
      const logRef = artifactRefForFile(
        path.join(taskDir, `gate-${attemptNumber}.log`),
      );
      expect(call.event).toEqual({
        task_id: "T-1",
        attempt: attemptNumber,
        source: "gate",
        prior_findings: [
          {
            severity: "blocker",
            issue: `gate failed: ${gateCommand.join(" ")}`,
            evidence_ref: sealRef,
          },
        ],
        evidence_refs: [sealRef, logRef],
      });
    }

    const entered = stateEnteredEvents(events);
    expect(
      entered.filter(
        (event) =>
          event.from === "GATE" &&
          event.state === "REPAIR" &&
          event.guard === "gate_repair_ok",
      ),
    ).toHaveLength(2);
    expect(
      entered.filter(
        (event) =>
          event.from === "REPAIR" &&
          event.state === "BUILD" &&
          event.guard === "repair_counter_lt_2",
      ),
    ).toHaveLength(2);
    expect(
      entered.filter(
        (event) =>
          event.from === "GATE" &&
          event.state === "ESCALATE" &&
          event.guard === "gate_repair_exhausted",
      ),
    ).toHaveLength(1);

    expect(
      gitStatus(repo, "rev-parse", "--verify", "--quiet", "refs/heads/harness/integration"),
    ).not.toBe(0);
    expect(existsSync(path.join(input.worktreeRoot, projectId(repo), "integration"))).toBe(
      false,
    );
    expect(mainState(repo)).toEqual(before);
  });

  test("A3: verifier fail triggers one repair batch and blocker-scoped recheck passes", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const blockerA = {
      severity: "blocker",
      file: "built.txt",
      line: 1,
      issue: "built.txt lacks fixed content",
      evidence_ref: "built.txt:1",
      suggested_fix: "write fixed content",
    };
    const decideFake = fakeDecide({ strategy: "Fix the verifier blocker" });
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "builder") {
        writeFileSync(path.join(request.worktree, "built.txt"), "built by fake\n");
        return builderHandoff(brief);
      }
      if (brief["attempt"] === 1) {
        return verifierHandoff(brief, {
          verdict: "fail",
          findings: [blockerA],
          recommendation: "repair",
          next: "repair",
        });
      }
      return verifierHandoff(brief, { verdict: "pass" });
    });
    const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-verify-repair",
    });

    const result = await runFeature(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(result.tasks).toHaveLength(1);

    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const taskDir = path.join(runDirPath, "tasks", "T-1");
    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const verdicts = eventsOfType(events, "verify_verdict");
    expect(verdicts.map((event) => event.verdict)).toEqual(["fail", "pass"]);
    const handoffRef1 = verdicts[0]!.handoff_ref;

    const repairCalls = decideFake.calls.filter((call) => call.kind === "repair");
    expect(repairCalls).toHaveLength(1);
    expect(repairCalls[0]?.event).toEqual({
      task_id: "T-1",
      attempt: 1,
      source: "verify",
      prior_findings: [blockerA],
      evidence_refs: [handoffRef1],
    });
    const decisionEvents = eventsOfType(events, "decision");
    expect(decisionEvents.map((event) => event.kind)).toEqual([
      "triage",
      "plan",
      "repair",
    ]);

    const repairBrief = readJson(path.join(taskDir, "build-2", "brief.json"));
    expect(validateBrief(repairBrief)).toEqual([]);
    expect(repairBrief).toMatchObject({
      phase: "repair",
      attempt: 2,
      prior_findings: [blockerA],
    });
    expect(repairBrief["context"] as string).toContain("Fix the verifier blocker");
    const repairArtifacts = repairBrief["artifacts"] as Array<{
      path: string;
      kind: string;
    }>;
    expect(repairArtifacts.map((entry) => entry.path)).toContain(handoffRef1);
    expect(repairArtifacts.find((entry) => entry.path === handoffRef1)?.kind).toBe(
      "report",
    );

    expect(roleFake.calls.map((call) => call.role)).toEqual([
      "builder",
      "verifier",
      "builder",
      "verifier",
    ]);
    const verifierCall2 = roleFake.calls[3]!;
    expect(verifierCall2.tempDir).toBe(path.join(taskDir, "verify-2"));
    const verifierBrief2 = readJson(verifierCall2.briefPath);
    expect(validateBrief(verifierBrief2)).toEqual([]);
    expect(verifierBrief2).toMatchObject({
      attempt: 2,
      prior_findings: [blockerA],
      temp_dir: path.join(taskDir, "verify-2"),
    });

    const entered = stateEnteredEvents(events);
    expect(
      entered.some(
        (event) =>
          event.from === "VERIFY" &&
          event.state === "REPAIR" &&
          event.event === "verify_fail" &&
          event.guard === "verify_repair_ok",
      ),
    ).toBe(true);
    expect(
      entered.some(
        (event) =>
          event.from === "REPAIR" &&
          event.state === "BUILD" &&
          event.event === "repair_ready" &&
          event.guard === "repair_counter_lt_2",
      ),
    ).toBe(true);
    expect(
      entered.some(
        (event) =>
          event.from === "VERIFY" &&
          event.state === "INTEGRATE" &&
          event.event === "verify_pass" &&
          event.guard === "verify_pass_ready",
      ),
    ).toBe(true);

    const dispatched = eventsOfType(events, "task_dispatched");
    expect(dispatched.map((event) => event.attempt)).toEqual([1, 2]);
    const verifyDispatched = eventsOfType(events, "verify_dispatched");
    expect(verifyDispatched.map((event) => event.attempt)).toEqual([1, 2]);
  });

  test("A3/R3: new blocker on verifier recheck is demoted to advisory and the task passes", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const blockerA = {
      severity: "blocker",
      file: "built.txt",
      line: 1,
      issue: "first blocker",
      evidence_ref: "built.txt:1",
    };
    const blockerB = {
      severity: "blocker",
      file: "built.txt",
      line: 2,
      issue: "newly discovered blocker",
      evidence_ref: "built.txt:2",
    };
    const decideFake = fakeDecide();
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "builder") {
        writeFileSync(path.join(request.worktree, "built.txt"), "built by fake\n");
        return builderHandoff(brief);
      }
      if (brief["attempt"] === 1) {
        return verifierHandoff(brief, {
          verdict: "fail",
          findings: [blockerA],
          recommendation: "repair",
          next: "repair",
        });
      }
      return verifierHandoff(brief, {
        verdict: "fail",
        findings: [blockerB],
        recommendation: "repair",
        next: "repair",
      });
    });
    const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-advisory",
    });

    const result = await runFeature(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(result.tasks).toHaveLength(1);
    expect(result.tasks[0]?.taskId).toBe("T-1");

    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const state = replay(input.runId, events);
    expect(state.state).toBe("DONE");
    expect(state.decisions.map((decision) => decision.kind)).toEqual([
      "triage",
      "plan",
      "repair",
    ]);
    expect(decideFake.calls.filter((call) => call.kind === "repair")).toHaveLength(1);

    const verdicts = eventsOfType(events, "verify_verdict");
    expect(verdicts.map((event) => event.verdict)).toEqual(["fail", "pass"]);
    const artifacts = ArtifactStore.open(storeRoot(repo));
    const handoffArtifact = JSON.parse(
      new TextDecoder().decode(artifacts.get(verdicts[1]!.handoff_ref)),
    ) as Record<string, unknown>;
    expect(handoffArtifact).toMatchObject({ verdict: "fail" });
    expect(handoffArtifact["findings"]).toEqual([blockerB]);

    const verifierCall2 = roleFake.calls[3]!;
    const verifierBrief2 = readJson(verifierCall2.briefPath);
    expect(verifierBrief2).toMatchObject({
      attempt: 2,
      prior_findings: [blockerA],
    });
    const entered = stateEnteredEvents(events);
    expect(
      entered.filter(
        (event) =>
          event.from === "VERIFY" && event.state === "REPAIR" && event.guard === "verify_repair_ok",
      ),
    ).toHaveLength(1);
    expect(
      entered.some(
        (event) =>
          event.from === "VERIFY" &&
          event.state === "INTEGRATE" &&
          event.event === "verify_pass" &&
          event.guard === "verify_pass_ready",
      ),
    ).toBe(true);
    expect(
      gitStatus(repo, "rev-parse", "--verify", "--quiet", "refs/heads/harness/integration"),
    ).toBe(0);
  });

  test("A1/R3: normalized matching keeps a rephrased prior blocker blocking on recheck", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const priorBlocker = {
      severity: "blocker",
      file: "built.txt",
      line: 1,
      issue: "Missing footer message.",
      evidence_ref: "built.txt:1",
    };
    const recheckBlocker = {
      severity: "blocker",
      file: "built.txt",
      line: 1,
      issue: "  missing   FOOTER message ",
      evidence_ref: "built.txt:1",
    };
    const decideFake = fakeDecide();
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "builder") {
        writeFileSync(path.join(request.worktree, "built.txt"), "built by fake\n");
        return builderHandoff(brief);
      }
      if (brief["attempt"] === 1) {
        return verifierHandoff(brief, {
          verdict: "fail",
          findings: [priorBlocker],
          recommendation: "repair",
          next: "repair",
        });
      }
      if (brief["attempt"] === 2) {
        return verifierHandoff(brief, {
          verdict: "fail",
          findings: [recheckBlocker],
          recommendation: "repair",
          next: "repair",
        });
      }
      return verifierHandoff(brief, { verdict: "pass" });
    });
    const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-r3-normalized",
    });

    const result = await runFeature(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");

    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const verdicts = eventsOfType(events, "verify_verdict");
    expect(verdicts.map((event) => event.verdict)).toEqual(["fail", "fail", "pass"]);
    const repairCalls = decideFake.calls.filter((call) => call.kind === "repair");
    expect(repairCalls).toHaveLength(2);
    expect(roleFake.calls[3]?.tempDir).toBe(
      path.join(runDirPath, "tasks", "T-1", "verify-2"),
    );
  });

  test("A3: verify repair exhaustion escalates after two repair builds", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const blockerA = {
      severity: "blocker",
      file: "built.txt",
      line: 1,
      issue: "still broken",
      evidence_ref: "built.txt:1",
    };
    const decideFake = fakeDecide();
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "builder") {
        writeFileSync(path.join(request.worktree, "built.txt"), "built by fake\n");
        return builderHandoff(brief);
      }
      return verifierHandoff(brief, {
        verdict: "fail",
        findings: [blockerA],
        recommendation: "repair",
        next: "repair",
      });
    });
    const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-verify-exhaust",
    });
    const before = mainState(repo);

    const result = await runFeature(input);
    expect(result.outcome).toBe("escalated");
    expect(result.finalState).toBe("ESCALATE");
    expect(result.landedCommit).toBeUndefined();
    expect(result.integrationRef).toBeUndefined();
    expect(result.tasks).toEqual([]);
    expect(result.gateTree).toMatch(/^[a-f0-9]{40}$/);

    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const taskDir = path.join(runDirPath, "tasks", "T-1");
    const seal3 = readJson(path.join(taskDir, "gate-3.seal.json")) as {
      tree_hash: string;
    };
    expect(result.gateTree).toBe(seal3.tree_hash);

    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const state = replay(input.runId, events);
    expect(state.state).toBe("ESCALATE");
    expect(state.outcome).toBeNull();
    expect(state.last_transition).toEqual({
      from: "VERIFY",
      to: "ESCALATE",
      event: "verify_fail",
      guard: "verify_repair_exhausted",
      actor: "driver",
      task_id: "T-1",
    });
    expect(events.some((event) => event.type === "run_finished")).toBe(false);

    const verdicts = eventsOfType(events, "verify_verdict");
    expect(verdicts.map((event) => event.verdict)).toEqual(["fail", "fail", "fail"]);
    const repairCalls = decideFake.calls.filter((call) => call.kind === "repair");
    expect(repairCalls).toHaveLength(2);
    expect(
      repairCalls.map((call) => ({
        attempt: (call.event as Record<string, unknown>)["attempt"],
        source: (call.event as Record<string, unknown>)["source"],
        prior_findings: (call.event as Record<string, unknown>)["prior_findings"],
        evidence_refs: (call.event as Record<string, unknown>)["evidence_refs"],
      })),
    ).toEqual([
      {
        attempt: 1,
        source: "verify",
        prior_findings: [blockerA],
        evidence_refs: [verdicts[0]!.handoff_ref],
      },
      {
        attempt: 2,
        source: "verify",
        prior_findings: [blockerA],
        evidence_refs: [verdicts[1]!.handoff_ref],
      },
    ]);
    expect(roleFake.calls.map((call) => call.role)).toEqual([
      "builder",
      "verifier",
      "builder",
      "verifier",
      "builder",
      "verifier",
    ]);
    const dispatched = eventsOfType(events, "task_dispatched");
    expect(dispatched.map((event) => event.attempt)).toEqual([1, 2, 3]);
    const verifyDispatched = eventsOfType(events, "verify_dispatched");
    expect(verifyDispatched.map((event) => event.attempt)).toEqual([1, 2, 3]);
    const gateSealed = eventsOfType(events, "gate_sealed");
    expect(gateSealed.map((event) => event.result)).toEqual(["pass", "pass", "pass"]);

    expect(
      gitStatus(repo, "rev-parse", "--verify", "--quiet", "refs/heads/harness/integration"),
    ).not.toBe(0);
    expect(existsSync(path.join(input.worktreeRoot, projectId(repo), "integration"))).toBe(
      false,
    );
    expect(mainState(repo)).toEqual(before);
  });

  test("A4: invalid builder handoff retries once with correction and then completes", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    let builderCalls = 0;
    const decideFake = fakeDecide();
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "builder") {
        builderCalls += 1;
        if (builderCalls === 1) {
          writeFileSync(request.handoffPath, JSON.stringify({ bad: true }));
          throw new HandoffInvalidError("invalid handoff: missing tdd", [
            "/: 'tdd' is a required property",
          ]);
        }
        writeFileSync(path.join(request.worktree, "built.txt"), "built by fake\n");
        return builderHandoff(brief);
      }
      return verifierHandoff(brief);
    });
    const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-schema-repair",
    });

    const result = await runFeature(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");

    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const buildDir = path.join(runDirPath, "tasks", "T-1", "build-1");
    expect(roleFake.calls.map((call) => call.role)).toEqual([
      "builder",
      "builder",
      "verifier",
    ]);
    const firstBuilder = roleFake.calls[0]!;
    const retryBuilder = roleFake.calls[1]!;
    expect(retryBuilder.tempDir).toBe(firstBuilder.tempDir);
    expect(retryBuilder.briefPath).toBe(firstBuilder.briefPath);
    expect(retryBuilder.handoffPath).toBe(firstBuilder.handoffPath);
    expect(retryBuilder.tempDir).toBe(buildDir);

    const correction = retryBuilder.message;
    expect(correction).toContain("missing tdd");
    expect(correction).toContain("'tdd' is a required property");
    expect(correction).toContain(retryBuilder.briefPath);
    expect(correction).toContain(retryBuilder.handoffPath);
    expect(correction).toContain(path.join(coreDir, "schemas", "handoff.v1.1.json"));
    expect(correction).toContain(path.join(coreDir, "schemas", "common.v1.json"));
    expect(correction).toContain(
      path.join(coreDir, "examples", "builder-handoff.valid.json"),
    );

    expect(existsSync(path.join(buildDir, "handoff.invalid-1.json"))).toBe(true);
    expect(readJson(path.join(buildDir, "handoff.invalid-1.json"))).toEqual({ bad: true });

    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const state = replay(input.runId, events);
    expect(state.state).toBe("DONE");
    const entered = stateEnteredEvents(events);
    expect(
      entered.filter(
        (event) =>
          event.from === "BUILD" &&
          event.state === "BUILD" &&
          event.event === "handoff_invalid" &&
          event.guard === "handoff_invalid_lt_2" &&
          event.actor === "driver" &&
          event.task_id === "T-1",
      ),
    ).toHaveLength(1);
    expect(eventsOfType(events, "task_dispatched")).toHaveLength(1);
    expect(eventsOfType(events, "task_dispatched")[0]?.attempt).toBe(1);
    const handoffs = eventsOfType(events, "handoff_received");
    expect(handoffs).toHaveLength(1);
    expect(handoffs[0]).toMatchObject({ task_id: "T-1", status: "done" });
    expect(roleFake.briefs[0]?.["attempt"]).toBe(1);
    expect(roleFake.briefs[1]?.["attempt"]).toBe(1);
  });

  test("A4: three invalid builder handoffs exhaust schema repair and escalate without verification", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const decideFake = fakeDecide();
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "builder") {
        return { ...builderHandoff(brief), role: "verifier" };
      }
      return verifierHandoff(brief);
    });
    const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-schema-exhaust",
    });
    const before = mainState(repo);

    const result = await runFeature(input);
    expect(result.outcome).toBe("escalated");
    expect(result.finalState).toBe("ESCALATE");
    expect(result.tasks).toEqual([]);
    expect(result.landedCommit).toBeUndefined();
    expect(result.integrationRef).toBeUndefined();
    expect(result.gateTree).toBeUndefined();

    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const buildDir = path.join(runDirPath, "tasks", "T-1", "build-1");
    expect(roleFake.calls).toHaveLength(3);
    expect(roleFake.calls.every((call) => call.role === "builder")).toBe(true);
    expect(roleFake.calls.every((call) => call.tempDir === buildDir)).toBe(true);
    expect(existsSync(path.join(buildDir, "handoff.invalid-1.json"))).toBe(true);
    expect(existsSync(path.join(buildDir, "handoff.invalid-2.json"))).toBe(true);

    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const state = replay(input.runId, events);
    expect(state.state).toBe("ESCALATE");
    expect(state.outcome).toBeNull();
    expect(state.last_transition).toEqual({
      from: "BUILD",
      to: "ESCALATE",
      event: "handoff_invalid",
      guard: "handoff_invalid_gte_2",
      actor: "driver",
      task_id: "T-1",
    });
    const entered = stateEnteredEvents(events);
    expect(
      entered.filter(
        (event) =>
          event.from === "BUILD" &&
          event.state === "BUILD" &&
          event.event === "handoff_invalid" &&
          event.guard === "handoff_invalid_lt_2",
      ),
    ).toHaveLength(2);
    expect(
      entered.filter(
        (event) =>
          event.from === "BUILD" &&
          event.state === "ESCALATE" &&
          event.event === "handoff_invalid" &&
          event.guard === "handoff_invalid_gte_2",
      ),
    ).toHaveLength(1);
    expect(eventsOfType(events, "task_dispatched")).toHaveLength(1);
    expect(eventsOfType(events, "handoff_received")).toHaveLength(0);
    expect(eventsOfType(events, "gate_sealed")).toHaveLength(0);
    expect(events.some((event) => event.type === "run_finished")).toBe(false);
    expect(
      gitStatus(repo, "rev-parse", "--verify", "--quiet", "refs/heads/harness/integration"),
    ).not.toBe(0);
    expect(mainState(repo)).toEqual(before);
  });

  test("A4: invalid verifier handoff retries in the same temp dir with correction and completes", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    let verifierCalls = 0;
    const decideFake = fakeDecide();
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "builder") {
        writeFileSync(path.join(request.worktree, "built.txt"), "built by fake\n");
        return builderHandoff(brief);
      }
      verifierCalls += 1;
      if (verifierCalls === 1) {
        return { handoff_version: "1.1", role: "verifier" };
      }
      return verifierHandoff(brief);
    });
    const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-verifier-retry",
    });

    const result = await runFeature(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");

    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const verifyDir = path.join(runDirPath, "tasks", "T-1", "verify-1");
    expect(roleFake.calls.map((call) => call.role)).toEqual([
      "builder",
      "verifier",
      "verifier",
    ]);
    const firstVerifier = roleFake.calls[1]!;
    const retryVerifier = roleFake.calls[2]!;
    expect(retryVerifier.tempDir).toBe(firstVerifier.tempDir);
    expect(retryVerifier.tempDir).toBe(verifyDir);
    expect(retryVerifier.briefPath).toBe(firstVerifier.briefPath);
    expect(retryVerifier.handoffPath).toBe(firstVerifier.handoffPath);
    expect(retryVerifier.message).toContain("invalid handoff");
    expect(retryVerifier.message).toContain(retryVerifier.briefPath);
    expect(retryVerifier.message).toContain(retryVerifier.handoffPath);
    expect(retryVerifier.message).toContain(
      path.join(coreDir, "schemas", "handoff.v1.1.json"),
    );
    expect(retryVerifier.message).toContain(
      path.join(coreDir, "schemas", "common.v1.json"),
    );
    expect(retryVerifier.message).toContain(
      path.join(coreDir, "examples", "verifier-handoff.valid.json"),
    );
    expect(retryVerifier.message).toContain("Do not modify files and do not commit.");

    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const state = replay(input.runId, events);
    expect(state.state).toBe("DONE");
    const entered = stateEnteredEvents(events);
    expect(entered.map((event) => event.state)).toEqual([
      "INTAKE",
      "TRIAGE",
      "PROFILE",
      "PLAN",
      "DISPATCH",
      "BUILD",
      "GATE",
      "VERIFY",
      "INTEGRATE",
      "DONE",
    ]);
    const verdicts = eventsOfType(events, "verify_verdict");
    expect(verdicts.map((event) => event.verdict)).toEqual(["pass"]);
    const verifyDispatched = eventsOfType(events, "verify_dispatched");
    expect(verifyDispatched.map((event) => event.attempt)).toEqual([1, 1]);
  });

  test("A4: invalid verifier handoffs exhaust after two retries and throw DriverError in VERIFY", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const decideFake = fakeDecide();
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "builder") {
        writeFileSync(path.join(request.worktree, "built.txt"), "built by fake\n");
        return builderHandoff(brief);
      }
      return { handoff_version: "1.1", role: "verifier" };
    });
    const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-verifier-exhaust",
    });
    const before = mainState(repo);

    let thrown: unknown;
    try {
      await runFeature(input);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DriverError);
    expect((thrown as Error).message).toContain("verifier");

    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const taskDir = path.join(runDirPath, "tasks", "T-1");
    expect(roleFake.calls.map((call) => call.role)).toEqual([
      "builder",
      "verifier",
      "verifier",
      "verifier",
    ]);
    expect(roleFake.calls[1]?.tempDir).toBe(path.join(taskDir, "verify-1"));
    expect(roleFake.calls[2]?.tempDir).toBe(path.join(taskDir, "verify-1"));
    expect(roleFake.calls[3]?.tempDir).toBe(path.join(taskDir, "verify-1"));

    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const state = replay(input.runId, events);
    expect(state.state).toBe("VERIFY");
    expect(state.outcome).toBeNull();
    expect(state.last_transition).toEqual({
      from: "GATE",
      to: "VERIFY",
      event: "gate_pass",
      guard: "gate_pass_orchestrated",
      actor: "driver",
      task_id: "T-1",
    });
    expect(eventsOfType(events, "verify_verdict")).toHaveLength(0);
    expect(events.some((event) => event.type === "run_finished")).toBe(false);
    expect(
      gitStatus(repo, "rev-parse", "--verify", "--quiet", "refs/heads/harness/integration"),
    ).not.toBe(0);
    expect(mainState(repo)).toEqual(before);
  });

  test("A5: plan contract rejects verifier roles and design-required plans", async () => {
    const cases: Array<{ name: string; plan: Record<string, unknown> }> = [
      {
        name: "verifier-role",
        plan: {
          tasks: [{ ...PLAN_TASK, role: "verifier" }],
          profile: "1m",
          constraint_epoch: 0,
        },
      },
      {
        name: "design-task",
        plan: {
          tasks: [{ ...PLAN_TASK, design_required: true }],
          profile: "1m",
          constraint_epoch: 0,
        },
      },
      {
        name: "design-plan",
        plan: {
          tasks: [PLAN_TASK],
          profile: "1m",
          constraint_epoch: 0,
          design_required: true,
        },
      },
    ];

    for (const entry of cases) {
      const root = tempRoot();
      const { repo } = initRepo(root);
      const decideFake = fakeDecide({ plan: entry.plan });
      const roleFake = fakeRunRole();
      const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
        runId: `run-plan-${entry.name}`,
      });

      await expect(runFeature(input)).rejects.toBeInstanceOf(DriverError);
      expect(roleFake.calls).toHaveLength(0);
      const events = readEvents(
        path.join(storeRoot(repo), "runs", input.runId, "events.jsonl"),
      );
      expect(events.some((event) => event.type === "task_dispatched")).toBe(false);
      expect(events.some((event) => event.type === "run_finished")).toBe(false);
      expect(replay(input.runId, events).state).toBe("DISPATCH");
      expect(
        existsSync(path.join(input.worktreeRoot, projectId(repo), "integration")),
      ).toBe(false);
    }

    const { validate } = compileDecisionSchema("plan");
    const validPlan = {
      tasks: [PLAN_TASK],
      profile: "1m",
      constraint_epoch: 0,
    };
    expect(validate(validPlan)).toBe(true);
    expect(
      validate({
        ...validPlan,
        tasks: [{ ...PLAN_TASK, role: "verifier" }],
      }),
    ).toBe(false);
  });

  test("A2/A3: two independent builder tasks run in plan order with chained landings", async () => {
    const root = tempRoot();
    const { repo, base } = initRepo(root);
    const taskA = {
      id: "T-a",
      title: "Create a.txt",
      role: "builder",
      deps: [],
      acceptance: ["a.txt exists"],
      paths: ["a.txt"],
    };
    const taskB = {
      id: "T-b",
      title: "Create b.txt",
      role: "builder",
      deps: [],
      acceptance: ["b.txt exists"],
      paths: ["b.txt"],
    };
    const decideFake = fakeDecide({ planTasks: [taskA, taskB] });
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "builder") {
        const taskId = brief["task_id"] as string;
        const file = taskId === "T-a" ? "a.txt" : "b.txt";
        writeFileSync(path.join(request.worktree, file), `${taskId}\n`);
        return builderHandoff(brief);
      }
      return verifierHandoff(brief);
    });
    const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-multi-independent",
    });
    const before = mainState(repo);

    const result = await runFeature(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(result.integrationRef).toBe("refs/heads/harness/integration");
    expect(result.tasks).toHaveLength(2);
    const first = result.tasks[0]!;
    const second = result.tasks[1]!;
    expect(result.tasks.map((task) => task.taskId)).toEqual(["T-a", "T-b"]);
    expect(result.landedCommit).toBe(second.landedCommit);
    expect(result.gateTree).toBe(second.gateTree);

    const pid = projectId(repo);
    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const worktreeA = path.join(input.worktreeRoot, pid, "tasks", input.runId, "T-a");
    const worktreeB = path.join(input.worktreeRoot, pid, "tasks", input.runId, "T-b");
    expect(roleFake.calls.map((call) => call.role)).toEqual([
      "builder",
      "verifier",
      "builder",
      "verifier",
    ]);
    expect(roleFake.briefs.map((brief) => brief["task_id"])).toEqual([
      "T-a",
      "T-a",
      "T-b",
      "T-b",
    ]);
    expect(roleFake.calls[0]!.worktree).toBe(worktreeA);
    expect(roleFake.calls[1]!.worktree).toBe(worktreeA);
    expect(roleFake.calls[2]!.worktree).toBe(worktreeB);
    expect(roleFake.calls[3]!.worktree).toBe(worktreeB);
    expect(roleFake.calls[0]!.tempDir).toBe(
      path.join(runDirPath, "tasks", "T-a", "build-1"),
    );
    expect(roleFake.calls[1]!.tempDir).toBe(
      path.join(runDirPath, "tasks", "T-a", "verify-1"),
    );
    expect(roleFake.calls[2]!.tempDir).toBe(
      path.join(runDirPath, "tasks", "T-b", "build-1"),
    );
    expect(roleFake.calls[3]!.tempDir).toBe(
      path.join(runDirPath, "tasks", "T-b", "verify-1"),
    );
    expect(roleFake.briefs[0]!["base_commit"]).toBe(base);
    expect(roleFake.briefs[1]!["base_commit"]).toBe(base);
    expect(roleFake.briefs[2]!["base_commit"]).toBe(first.landedCommit);
    expect(roleFake.briefs[3]!["base_commit"]).toBe(first.landedCommit);
    expect(roleFake.briefs[3]!["changed_files"]).toEqual(["b.txt"]);
    expect(readFileSync(path.join(worktreeB, "a.txt"), "utf8")).toBe("T-a\n");
    expect(readFileSync(path.join(worktreeB, "b.txt"), "utf8")).toBe("T-b\n");
    expect(git(worktreeB, "rev-parse", "HEAD")).toBe(first.landedCommit);

    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const state = replay(input.runId, events);
    expect(state.state).toBe("DONE");
    expect(state.outcome).toBe("done");
    expect(state.tasks["T-a"]).toMatchObject({
      task_id: "T-a",
      status: "done",
      gate: { tree_hash: first.gateTree, result: "pass" },
    });
    expect(state.tasks["T-b"]).toMatchObject({
      task_id: "T-b",
      status: "done",
      gate: { tree_hash: second.gateTree, result: "pass" },
    });
    const entered = stateEnteredEvents(events);
    expect(entered.map((event) => event.state)).toEqual([
      "INTAKE",
      "TRIAGE",
      "PROFILE",
      "PLAN",
      "DISPATCH",
      "BUILD",
      "GATE",
      "VERIFY",
      "INTEGRATE",
      "DISPATCH",
      "BUILD",
      "GATE",
      "VERIFY",
      "INTEGRATE",
      "DONE",
    ]);
    // I-01a: INTEGRATE -> DISPATCH while tasks remain.
    expect(
      entered.find((event) => event.from === "INTEGRATE" && event.state === "DISPATCH"),
    ).toMatchObject({
      from: "INTEGRATE",
      state: "DISPATCH",
      event: "integrate_ok",
      guard: "integrate_ok_tasks_remaining",
      actor: "driver",
      task_id: "T-a",
    });
    // I-01b: INTEGRATE -> DONE when the last task lands.
    expect(
      entered.find((event) => event.from === "INTEGRATE" && event.state === "DONE"),
    ).toMatchObject({
      from: "INTEGRATE",
      state: "DONE",
      event: "integrate_ok",
      guard: "integrate_ok_direct",
      actor: "driver",
      task_id: "T-b",
    });
    expect(eventsOfType(events, "task_dispatched").map((event) => ({
      task_id: event.task_id,
      role: event.role,
      attempt: event.attempt,
    }))).toEqual([
      { task_id: "T-a", role: "builder", attempt: 1 },
      { task_id: "T-b", role: "builder", attempt: 1 },
    ]);
    expect(eventsOfType(events, "handoff_received").map((event) => event.task_id)).toEqual([
      "T-a",
      "T-b",
    ]);
    expect(eventsOfType(events, "gate_sealed").map((event) => ({
      task_id: event.task_id,
      result: event.result,
      tree_hash: event.tree_hash,
    }))).toEqual([
      { task_id: "T-a", result: "pass", tree_hash: first.gateTree },
      { task_id: "T-b", result: "pass", tree_hash: second.gateTree },
    ]);
    expect(eventsOfType(events, "verify_verdict").map((event) => ({
      task_id: event.task_id,
      verdict: event.verdict,
    }))).toEqual([
      { task_id: "T-a", verdict: "pass" },
      { task_id: "T-b", verdict: "pass" },
    ]);
    expect(eventsOfType(events, "run_finished")).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: "run_finished", outcome: "done" });

    const integrationRef = "refs/heads/harness/integration";
    expect(git(repo, "rev-parse", integrationRef)).toBe(second.landedCommit);
    expect(git(repo, "rev-parse", `${second.landedCommit}^`)).toBe(first.landedCommit);
    expect(git(repo, "rev-parse", `${first.landedCommit}^`)).toBe(base);
    expect(git(repo, "rev-parse", `${integrationRef}^{tree}`)).toBe(second.gateTree);
    expect(git(repo, "rev-list", "--count", `${base}..${integrationRef}`)).toBe("2");
    expect(git(repo, "log", "-1", "--format=%s", first.landedCommit)).toBe(
      `land ${input.runId} T-a`,
    );
    expect(git(repo, "log", "-1", "--format=%s", second.landedCommit)).toBe(
      `land ${input.runId} T-b`,
    );
    const integrationWorktree = path.join(input.worktreeRoot, pid, "integration");
    expect(git(integrationWorktree, "rev-parse", "HEAD")).toBe(second.landedCommit);
    expect(readFileSync(path.join(integrationWorktree, "a.txt"), "utf8")).toBe("T-a\n");
    expect(readFileSync(path.join(integrationWorktree, "b.txt"), "utf8")).toBe("T-b\n");
    expect(mainState(repo)).toEqual(before);
  });

  test("A2: dependency order runs a dependent task after its prerequisite", async () => {
    const root = tempRoot();
    const { repo, base } = initRepo(root);
    const taskA = {
      id: "T-a",
      title: "Create a.txt",
      role: "builder",
      deps: [],
      acceptance: ["a.txt exists"],
      paths: ["a.txt"],
    };
    const taskB = {
      id: "T-b",
      title: "Create b.txt",
      role: "builder",
      deps: ["T-a"],
      acceptance: ["b.txt exists"],
      paths: ["b.txt"],
    };
    const decideFake = fakeDecide({ planTasks: [taskB, taskA] });
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "builder") {
        const taskId = brief["task_id"] as string;
        writeFileSync(
          path.join(request.worktree, taskId === "T-a" ? "a.txt" : "b.txt"),
          `${taskId}\n`,
        );
        return builderHandoff(brief);
      }
      return verifierHandoff(brief);
    });
    const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-deps",
    });

    const result = await runFeature(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(result.tasks.map((task) => task.taskId)).toEqual(["T-a", "T-b"]);
    expect(roleFake.briefs.map((brief) => brief["task_id"])).toEqual([
      "T-a",
      "T-a",
      "T-b",
      "T-b",
    ]);
    expect(roleFake.briefs[2]!["base_commit"]).toBe(result.tasks[0]!.landedCommit);
    const events = readEvents(
      path.join(storeRoot(repo), "runs", input.runId, "events.jsonl"),
    );
    const entered = stateEnteredEvents(events);
    expect(
      entered
        .filter((event) => event.state === "BUILD")
        .map((event) => event.task_id),
    ).toEqual(["T-a", "T-b"]);
    const integrationRef = "refs/heads/harness/integration";
    expect(git(repo, "rev-parse", `${result.tasks[1]!.landedCommit}^`)).toBe(
      result.tasks[0]!.landedCommit,
    );
    expect(git(repo, "rev-parse", `${result.tasks[0]!.landedCommit}^`)).toBe(base);
    expect(git(repo, "rev-parse", `${integrationRef}^{tree}`)).toBe(result.gateTree!);
  });

  test("A2: three-task graph runs A, B, C despite plan order C, B, A", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const taskA = {
      id: "T-a",
      title: "A",
      role: "builder",
      deps: [],
      acceptance: ["a"],
      paths: ["a.txt"],
    };
    const taskB = {
      id: "T-b",
      title: "B",
      role: "builder",
      deps: ["T-a"],
      acceptance: ["b"],
      paths: ["b.txt"],
    };
    const taskC = {
      id: "T-c",
      title: "C",
      role: "builder",
      deps: ["T-a", "T-b"],
      acceptance: ["c"],
      paths: ["c.txt"],
    };
    const decideFake = fakeDecide({ planTasks: [taskC, taskB, taskA] });
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "builder") {
        const taskId = brief["task_id"] as string;
        const file = taskId === "T-a" ? "a.txt" : taskId === "T-b" ? "b.txt" : "c.txt";
        writeFileSync(path.join(request.worktree, file), `${taskId}\n`);
        return builderHandoff(brief);
      }
      return verifierHandoff(brief);
    });
    const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-diamond",
    });

    const result = await runFeature(input);
    expect(result.outcome).toBe("done");
    expect(result.tasks.map((task) => task.taskId)).toEqual(["T-a", "T-b", "T-c"]);
    expect(
      roleFake.calls
        .filter((call) => call.role === "builder")
        .map((call, index) => roleFake.briefs[index * 2]!["task_id"]),
    ).toEqual(["T-a", "T-b", "T-c"]);
    expect(git(repo, "rev-parse", `${result.tasks[2]!.landedCommit}^`)).toBe(
      result.tasks[1]!.landedCommit,
    );
    expect(git(repo, "rev-parse", `${result.tasks[1]!.landedCommit}^`)).toBe(
      result.tasks[0]!.landedCommit,
    );
  });

  test("A2/A5: raw plan ids map to brief-safe ids and deps resolve", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const rawT1 = {
      id: "t1",
      title: "Raw task one",
      role: "builder",
      deps: [],
      acceptance: ["t1 done"],
      paths: ["t1.txt"],
    };
    const rawT2 = {
      id: "t2",
      title: "Raw task two",
      role: "builder",
      deps: ["t1"],
      acceptance: ["t2 done"],
      paths: ["t2.txt"],
    };
    const decideFake = fakeDecide({ planTasks: [rawT2, rawT1] });
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "builder") {
        const taskId = brief["task_id"] as string;
        writeFileSync(
          path.join(request.worktree, taskId === "T-t1" ? "t1.txt" : "t2.txt"),
          `${taskId}\n`,
        );
        return builderHandoff(brief);
      }
      return verifierHandoff(brief);
    });
    const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-raw-ids",
    });

    const result = await runFeature(input);
    expect(result.outcome).toBe("done");
    expect(result.tasks.map((task) => task.taskId)).toEqual(["T-t1", "T-t2"]);
    expect(roleFake.briefs.map((brief) => brief["task_id"])).toEqual([
      "T-t1",
      "T-t1",
      "T-t2",
      "T-t2",
    ]);
    const pid = projectId(repo);
    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const worktreeT1 = path.join(input.worktreeRoot, pid, "tasks", input.runId, "T-t1");
    const worktreeT2 = path.join(input.worktreeRoot, pid, "tasks", input.runId, "T-t2");
    expect(roleFake.calls[0]!.worktree).toBe(worktreeT1);
    expect(roleFake.calls[2]!.worktree).toBe(worktreeT2);
    expect(roleFake.calls[0]!.tempDir).toBe(
      path.join(runDirPath, "tasks", "T-t1", "build-1"),
    );
    expect(roleFake.calls[2]!.tempDir).toBe(
      path.join(runDirPath, "tasks", "T-t2", "build-1"),
    );
    expect(existsSync(path.join(runDirPath, "tasks", "T-t1", "gate-1.seal.json"))).toBe(
      true,
    );
    expect(existsSync(path.join(runDirPath, "tasks", "T-t2", "gate-1.seal.json"))).toBe(
      true,
    );
    expect(existsSync(path.join(runDirPath, "tasks", "t1"))).toBe(false);
    expect(existsSync(path.join(runDirPath, "tasks", "t2"))).toBe(false);

    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    expect(eventsOfType(events, "task_dispatched").map((event) => event.task_id)).toEqual([
      "T-t1",
      "T-t2",
    ]);
    expect(eventsOfType(events, "verify_verdict").map((event) => event.task_id)).toEqual([
      "T-t1",
      "T-t2",
    ]);
    expect(git(repo, "log", "-1", "--format=%s", result.tasks[0]!.landedCommit)).toBe(
      `land ${input.runId} T-t1`,
    );
    expect(git(repo, "log", "-1", "--format=%s", result.tasks[1]!.landedCommit)).toBe(
      `land ${input.runId} T-t2`,
    );
    expect(git(repo, "rev-parse", "refs/harness/landing/T-t1")).toBe(
      result.tasks[0]!.landedCommit,
    );
    expect(git(repo, "rev-parse", "refs/harness/landing/T-t2")).toBe(
      result.tasks[1]!.landedCommit,
    );
    expect(
      gitStatus(repo, "rev-parse", "--verify", "--quiet", "refs/harness/landing/t1"),
    ).not.toBe(0);
    expect(
      gitStatus(repo, "rev-parse", "--verify", "--quiet", "refs/harness/landing/t2"),
    ).not.toBe(0);

    const conversationEntries = readFileSync(
      path.join(runDirPath, "conversation.jsonl"),
      "utf8",
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const planEntry = conversationEntries.find((entry) => {
      if (entry["kind"] !== "decision") return false;
      const content = JSON.parse(String(entry["content"])) as Record<string, unknown>;
      return Array.isArray(content["tasks"]);
    });
    expect(planEntry).toBeDefined();
    const planContent = JSON.parse(String(planEntry!["content"])) as {
      tasks: Array<{ id: string; deps: string[] }>;
    };
    expect(planContent.tasks.map((task) => task.id)).toEqual(["t2", "t1"]);
    expect(planContent.tasks[0]!.deps).toEqual(["t1"]);
    expect(planContent.tasks[1]!.deps).toEqual([]);
  });

  test("A1: invalid plan graphs fail closed before dispatch, worktree, or landing", async () => {
    const cases: Array<{ name: string; plan: Record<string, unknown> }> = [
      {
        name: "unknown-dep",
        plan: planWith([{ ...PLAN_TASK, deps: ["T-missing"] }]),
      },
      {
        name: "self-dep",
        plan: planWith([{ ...PLAN_TASK, deps: ["T-1"] }]),
      },
      {
        name: "cycle",
        plan: planWith([
          { ...PLAN_TASK, id: "T-a", deps: ["T-b"] },
          { ...PLAN_TASK, id: "T-b", deps: ["T-a"] },
        ]),
      },
      {
        name: "duplicate-mapped-id",
        plan: planWith([
          { ...PLAN_TASK, id: "t1", deps: [] },
          { ...PLAN_TASK, id: "T-t1", deps: [] },
        ]),
      },
      {
        name: "verifier-role",
        plan: planWith([{ ...PLAN_TASK, role: "verifier" }]),
      },
      {
        name: "plan-design-required",
        plan: planWith([PLAN_TASK], { design_required: true }),
      },
      {
        name: "task-design-required",
        plan: planWith([{ ...PLAN_TASK, design_required: true }]),
      },
      {
        name: "empty-acceptance",
        plan: planWith([{ ...PLAN_TASK, acceptance: [] }]),
      },
    ];

    for (const entry of cases) {
      const root = tempRoot();
      const { repo } = initRepo(root);
      const decideFake = fakeDecide({ plan: entry.plan });
      const roleFake = fakeRunRole();
      const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
        runId: `run-plan-${entry.name}`,
      });

      await expect(runFeature(input)).rejects.toBeInstanceOf(DriverError);
      expect(roleFake.calls).toHaveLength(0);
      const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
      const events = readEvents(path.join(runDirPath, "events.jsonl"));
      expect(events.some((event) => event.type === "task_dispatched")).toBe(false);
      expect(events.some((event) => event.type === "run_finished")).toBe(false);
      expect(replay(input.runId, events).state).toBe("DISPATCH");
      expect(
        existsSync(path.join(input.worktreeRoot, projectId(repo), "tasks", input.runId)),
      ).toBe(false);
      expect(
        gitStatus(repo, "rev-parse", "--verify", "--quiet", "refs/heads/harness/integration"),
      ).not.toBe(0);
    }
  });

  test("A4: per-task state resets while counters stay run-global", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const blockerA = {
      severity: "blocker",
      file: "task1.txt",
      line: 1,
      issue: "task1.txt needs a repair",
      evidence_ref: "task1.txt:1",
    };
    const task1 = {
      id: "T-1",
      title: "Task one",
      role: "builder",
      deps: [],
      acceptance: ["task1 done"],
      paths: ["task1.txt"],
    };
    const task2 = {
      id: "T-2",
      title: "Task two",
      role: "builder",
      deps: [],
      acceptance: ["task2 done"],
      paths: ["task2.txt"],
    };
    const gateCommand = ["sh", "-c", "test ! -f fail-once.txt"];
    const decideFake = fakeDecide({ planTasks: [task1, task2] });
    const roleFake = fakeRunRole((request, brief) => {
      const taskId = brief["task_id"] as string;
      if (request.role === "builder") {
        if (taskId === "T-1") {
          writeFileSync(
            path.join(request.worktree, "task1.txt"),
            brief["phase"] === "repair" ? "fixed\n" : "draft\n",
          );
          return builderHandoff(brief);
        }
        if (brief["phase"] === "implement") {
          writeFileSync(path.join(request.worktree, "fail-once.txt"), "fail\n");
        } else {
          rmSync(path.join(request.worktree, "fail-once.txt"), { force: true });
        }
        writeFileSync(path.join(request.worktree, "task2.txt"), "task2\n");
        return builderHandoff(brief);
      }
      if (taskId === "T-1" && brief["attempt"] === 1) {
        return verifierHandoff(brief, {
          verdict: "fail",
          findings: [blockerA],
          recommendation: "repair",
          next: "repair",
        });
      }
      return verifierHandoff(brief, { verdict: "pass" });
    });
    const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-reset",
      gateCommand,
      gateCommandId: "gate.once",
    });

    const result = await runFeature(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(result.tasks.map((task) => task.taskId)).toEqual(["T-1", "T-2"]);

    expect(roleFake.calls.map((call) => call.role)).toEqual([
      "builder",
      "verifier",
      "builder",
      "verifier",
      "builder",
      "builder",
      "verifier",
    ]);
    expect(
      roleFake.briefs.map((brief) => ({
        task_id: brief["task_id"],
        role: brief["role"],
        phase: brief["phase"],
        attempt: brief["attempt"],
      })),
    ).toEqual([
      { task_id: "T-1", role: "builder", phase: "implement", attempt: 1 },
      { task_id: "T-1", role: "verifier", phase: "verify", attempt: 1 },
      { task_id: "T-1", role: "builder", phase: "repair", attempt: 2 },
      { task_id: "T-1", role: "verifier", phase: "verify", attempt: 2 },
      { task_id: "T-2", role: "builder", phase: "implement", attempt: 1 },
      { task_id: "T-2", role: "builder", phase: "repair", attempt: 2 },
      { task_id: "T-2", role: "verifier", phase: "verify", attempt: 1 },
    ]);

    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const task2Dir = path.join(runDirPath, "tasks", "T-2");
    expect(roleFake.calls[4]!.tempDir).toBe(path.join(task2Dir, "build-1"));
    expect(roleFake.calls[5]!.tempDir).toBe(path.join(task2Dir, "build-2"));
    expect(roleFake.calls[6]!.tempDir).toBe(path.join(task2Dir, "verify-1"));
    const task2VerifierBrief = roleFake.briefs[6]!;
    expect(task2VerifierBrief).toMatchObject({
      task_id: "T-2",
      attempt: 1,
      temp_dir: path.join(task2Dir, "verify-1"),
    });
    expect("prior_findings" in task2VerifierBrief).toBe(false);
    expect(roleFake.briefs[3]!["prior_findings"]).toEqual([blockerA]);

    const repairCalls = decideFake.calls.filter((call) => call.kind === "repair");
    expect(
      repairCalls.map((call) => {
        const event = call.event as Record<string, unknown>;
        return {
          task_id: event["task_id"],
          attempt: event["attempt"],
          source: event["source"],
        };
      }),
    ).toEqual([
      { task_id: "T-1", attempt: 1, source: "verify" },
      { task_id: "T-2", attempt: 2, source: "gate" },
    ]);

    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    expect(eventsOfType(events, "task_dispatched").map((event) => ({
      task_id: event.task_id,
      attempt: event.attempt,
    }))).toEqual([
      { task_id: "T-1", attempt: 1 },
      { task_id: "T-1", attempt: 2 },
      { task_id: "T-2", attempt: 1 },
      { task_id: "T-2", attempt: 2 },
    ]);
    expect(eventsOfType(events, "verify_dispatched").map((event) => ({
      task_id: event.task_id,
      attempt: event.attempt,
    }))).toEqual([
      { task_id: "T-1", attempt: 1 },
      { task_id: "T-1", attempt: 2 },
      { task_id: "T-2", attempt: 1 },
    ]);
    expect(replay(input.runId, events).state).toBe("DONE");
  });

  test("A4: mid-plan escalation keeps landed task and skips later tasks", async () => {
    const root = tempRoot();
    const { repo, base } = initRepo(root);
    const task1 = {
      id: "T-1",
      title: "Task one",
      role: "builder",
      deps: [],
      acceptance: ["task1 done"],
      paths: ["task1.txt"],
    };
    const task2 = {
      id: "T-2",
      title: "Task two",
      role: "builder",
      deps: [],
      acceptance: ["task2 done"],
      paths: ["break-task2.txt"],
    };
    const gateCommand = ["sh", "-c", "test ! -f break-task2.txt"];
    const decideFake = fakeDecide({ planTasks: [task1, task2] });
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "builder") {
        if (brief["task_id"] === "T-1") {
          writeFileSync(path.join(request.worktree, "task1.txt"), "task1\n");
        } else {
          writeFileSync(path.join(request.worktree, "break-task2.txt"), "broken\n");
        }
        return builderHandoff(brief);
      }
      return verifierHandoff(brief);
    });
    const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-mid-escalate",
      gateCommand,
      gateCommandId: "gate.mid",
    });
    const before = mainState(repo);

    const result = await runFeature(input);
    expect(result.outcome).toBe("escalated");
    expect(result.finalState).toBe("ESCALATE");
    expect(result.taskId).toBe("T-2");
    expect(result.tasks).toHaveLength(1);
    const first = result.tasks[0]!;
    expect(first.taskId).toBe("T-1");
    expect(result.landedCommit).toBe(first.landedCommit);
    expect(result.integrationRef).toBe("refs/heads/harness/integration");

    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const task2Dir = path.join(runDirPath, "tasks", "T-2");
    const seal3 = readJson(path.join(task2Dir, "gate-3.seal.json")) as {
      tree_hash: string;
    };
    expect(result.gateTree).toBe(seal3.tree_hash);

    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const state = replay(input.runId, events);
    expect(state.state).toBe("ESCALATE");
    expect(state.outcome).toBeNull();
    expect(state.last_transition).toEqual({
      from: "GATE",
      to: "ESCALATE",
      event: "gate_fail",
      guard: "gate_repair_exhausted",
      actor: "driver",
      task_id: "T-2",
    });
    expect(events.some((event) => event.type === "run_finished")).toBe(false);
    expect(eventsOfType(events, "gate_sealed").map((event) => ({
      task_id: event.task_id,
      result: event.result,
    }))).toEqual([
      { task_id: "T-1", result: "pass" },
      { task_id: "T-2", result: "fail" },
      { task_id: "T-2", result: "fail" },
      { task_id: "T-2", result: "fail" },
    ]);
    expect(eventsOfType(events, "task_dispatched").map((event) => ({
      task_id: event.task_id,
      attempt: event.attempt,
    }))).toEqual([
      { task_id: "T-1", attempt: 1 },
      { task_id: "T-2", attempt: 1 },
      { task_id: "T-2", attempt: 2 },
      { task_id: "T-2", attempt: 3 },
    ]);
    const repairCalls = decideFake.calls.filter((call) => call.kind === "repair");
    expect(repairCalls).toHaveLength(2);
    expect(repairCalls.map((call) => {
      const event = call.event as Record<string, unknown>;
      return { task_id: event["task_id"], attempt: event["attempt"] };
    })).toEqual([
      { task_id: "T-2", attempt: 1 },
      { task_id: "T-2", attempt: 2 },
    ]);
    const entered = stateEnteredEvents(events);
    expect(
      entered.some(
        (event) =>
          event.from === "INTEGRATE" &&
          event.state === "DISPATCH" &&
          event.guard === "integrate_ok_tasks_remaining" &&
          event.task_id === "T-1",
      ),
    ).toBe(true);
    expect(
      entered.some(
        (event) =>
          event.from === "INTEGRATE" &&
          event.state === "DONE",
      ),
    ).toBe(false);

    const integrationRef = "refs/heads/harness/integration";
    expect(git(repo, "rev-parse", integrationRef)).toBe(first.landedCommit);
    expect(git(repo, "log", "--format=%s", `${base}..${integrationRef}`)).toBe(
      `land ${input.runId} T-1`,
    );
    const integrationWorktree = path.join(
      input.worktreeRoot,
      projectId(repo),
      "integration",
    );
    expect(readFileSync(path.join(integrationWorktree, "task1.txt"), "utf8")).toBe(
      "task1\n",
    );
    expect(existsSync(path.join(integrationWorktree, "break-task2.txt"))).toBe(false);
    expect(mainState(repo)).toEqual(before);
  });

  test("A2/A3: verify counter resets per task and allows 4 total verifications across two tasks", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const taskA = {
      id: "T-a",
      title: "Create a.txt",
      role: "builder",
      deps: [],
      acceptance: ["a.txt exists"],
      paths: ["a.txt"],
    };
    const taskB = {
      id: "T-b",
      title: "Create b.txt",
      role: "builder",
      deps: [],
      acceptance: ["b.txt exists"],
      paths: ["b.txt"],
    };
    const blocker = {
      severity: "blocker",
      file: "a.txt",
      line: 1,
      issue: "a.txt still needs the requested content",
      evidence_ref: "a.txt:1",
    };
    const decideFake = fakeDecide({ planTasks: [taskA, taskB] });
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "builder") {
        const taskId = brief["task_id"] as string;
        const file = taskId === "T-a" ? "a.txt" : "b.txt";
        writeFileSync(path.join(request.worktree, file), `${taskId}\n`);
        return builderHandoff(brief);
      }
      const taskId = brief["task_id"] as string;
      if (taskId === "T-a" && brief["attempt"] !== 3) {
        return verifierHandoff(brief, {
          verdict: "fail",
          findings: [blocker],
          recommendation: "repair",
          next: "repair",
        });
      }
      return verifierHandoff(brief, { verdict: "pass" });
    });
    const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-verify-per-task",
    });

    const result = await runFeature(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(result.tasks.map((task) => task.taskId)).toEqual(["T-a", "T-b"]);

    const repairCalls = decideFake.calls.filter((call) => call.kind === "repair");
    expect(repairCalls).toHaveLength(2);
    for (const call of repairCalls) {
      const event = call.event as Record<string, unknown>;
      expect(event["task_id"]).toBe("T-a");
      expect(event["source"]).toBe("verify");
    }

    const events = readEvents(
      path.join(storeRoot(repo), "runs", input.runId, "events.jsonl"),
    );
    const repairDecisions = eventsOfType(events, "decision").filter(
      (event) => event.kind === "repair",
    );
    expect(repairDecisions).toHaveLength(2);
    const artifacts = ArtifactStore.open(storeRoot(repo));
    for (const decisionEvent of repairDecisions) {
      const decision = JSON.parse(
        new TextDecoder().decode(artifacts.get(decisionEvent.decision_ref)),
      ) as Record<string, unknown>;
      expect(decision["task_id"]).toBe("T-a");
      expect(typeof decision["strategy"]).toBe("string");
      expect((decision["strategy"] as string).length).toBeGreaterThan(0);
    }
    expect(
      eventsOfType(events, "verify_verdict").map((event) => ({
        task_id: event.task_id,
        verdict: event.verdict,
      })),
    ).toEqual([
      { task_id: "T-a", verdict: "fail" },
      { task_id: "T-a", verdict: "fail" },
      { task_id: "T-a", verdict: "pass" },
      { task_id: "T-b", verdict: "pass" },
    ]);
    expect(
      eventsOfType(events, "verify_dispatched").map((event) => ({
        task_id: event.task_id,
        attempt: event.attempt,
      })),
    ).toEqual([
      { task_id: "T-a", attempt: 1 },
      { task_id: "T-a", attempt: 2 },
      { task_id: "T-a", attempt: 3 },
      { task_id: "T-b", attempt: 1 },
    ]);
    expect(replay(input.runId, events).state).toBe("DONE");
  });
});
