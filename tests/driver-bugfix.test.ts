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
import { runBugfix } from "../src/driver/feature";
import {
  DriverError,
  type DecideFn,
  type DecideRequest,
  type DirectRunInput,
  type RoleRunRequest,
  type RunRoleFn,
} from "../src/driver/run";
import { gitTreeHash } from "../src/gate/tree";
import type { LedgerEvent } from "../src/ledger/events";
import { readEvents } from "../src/ledger/log";
import { replay } from "../src/ledger/replay";
import { projectId, storeRoot } from "../src/store/paths";

const coreDir = path.resolve(import.meta.dir, "..", "core");
const tempRoots: string[] = [];

function tempRoot(prefix = "harness-driver-bugfix-"): string {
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

function initBugfixRepo(
  root: string,
  files: Record<string, string> = { "src/bug.txt": "broken\n" },
): { repo: string; base: string } {
  const repo = path.join(root, "repo");
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "driver-test");
  git(repo, "config", "user.email", "driver@test.invalid");
  git(repo, "config", "commit.gpgsign", "false");
  for (const [rel, content] of Object.entries(files)) {
    writeRepoFile(repo, rel, content);
  }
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

const BUG_TRIAGE_DECISION = {
  mode: "solo",
  task_class: "bugfix",
  risk: "low",
  required_roles: ["builder"],
  profile: "1m",
  ambiguity_target: "high",
  constraint_epoch: 0,
};

const BUG_TASK = {
  id: "T-1",
  title: "Fix the broken bug marker",
  role: "builder",
  deps: [],
  acceptance: ["src/bug.txt says fixed and the reproduction test passes"],
  paths: ["src/bug.txt", "tests/repro.sh"],
};

function planWith(tasks: unknown[]): Record<string, unknown> {
  return { tasks, profile: "1m", constraint_epoch: 0 };
}

interface FakeDecideOptions {
  planTasks?: unknown[];
  plan?: Record<string, unknown>;
  strategy?: string;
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
      decision = BUG_TRIAGE_DECISION;
    } else if (request.kind === "plan") {
      decision =
        options.plan ??
        planWith(options.planTasks ?? [BUG_TASK]);
    } else {
      const event = request.event as Record<string, unknown>;
      decision = {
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
    summary: "Fake builder produced the required change.",
    artifacts: [],
    changes: {
      files: ["src/bug.txt"],
      diff_ref: "diff://fake-builder",
      tree_hash: "0".repeat(40),
      diff_sha256: "0".repeat(64),
    },
    tests: [],
    acceptance: acceptance.map((criterion) => ({
      criterion_id: criterion.id,
      status: "met",
    })),
    assumptions: ["Builder assumed the patch is sufficient."],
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

function verifierHandoff(
  brief: Record<string, unknown>,
  options: {
    verdict?: "pass" | "fail" | "blocked";
    findings?: unknown[];
    recommendation?: "integrate" | "repair" | "escalate";
    next?: "verify" | "repair" | "integrate" | "escalate" | "done";
  } = {},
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
    status: "done",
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
    criteria: acceptance.map((criterion) => ({
      criterion_id: criterion.id,
      status: "pass",
      evidence_ref: "artifact://sha256/" + "e".repeat(64),
    })),
    findings: options.findings ?? [],
    gates: [],
    residual_risk: [],
    recommendation,
  };
}

type RoleHandler = (
  request: RoleRunRequest,
  brief: Record<string, unknown>,
  index: number,
) => Promise<Record<string, unknown>> | Record<string, unknown>;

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
    if (handler === undefined) {
      throw new Error("fakeRunRole: handler required");
    }
    const handoff = await handler(request, brief, index);
    writeFileSync(request.handoffPath, JSON.stringify(handoff, null, 2));
    return { handoff };
  };
  return { runRole, calls, briefs };
}

function bugfixInput(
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
    runId: "run-bugfix-happy",
    goal: "Fix the broken bug marker so the reproduction test passes",
    requestText:
      "Fix src/bug.txt so the reproduction test in tests/repro.sh passes.\n",
    constraints: ["Do not modify the main worktree."],
    charter: "You are the Orchestrator. Decide next steps.",
    model: "strata/strata-qwen4-1m",
    risk: "low",
    profile: "1m",
    requires: { min_context_tokens: 4096, slots: 1, tool_calling: true },
    commands: [
      {
        id: "test.repro",
        cmd: "sh -c 'sh tests/repro.sh'",
        cwd: ".",
        timeout_s: 60,
      },
    ],
    gateCommand: ["sh", "-c", "sh tests/repro.sh"],
    gateCommandId: "test.repro",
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

const REPRO_GOAL_PREFIX = "Write a failing reproduction test for: ";

function isReproBrief(brief: Record<string, unknown>): boolean {
  return (
    typeof brief["goal"] === "string" &&
    brief["goal"].startsWith(REPRO_GOAL_PREFIX)
  );
}

const REPRO_TEST_PASSES_ON_BASE = "true\n";
const REPRO_TEST_FAILS_ON_BASE = "grep -qx fixed src/bug.txt\n";

function happyHandler(
  request: RoleRunRequest,
  brief: Record<string, unknown>,
): Record<string, unknown> {
  if (request.role === "builder") {
    if (isReproBrief(brief)) {
      writeRepoFile(request.worktree, "tests/repro.sh", REPRO_TEST_FAILS_ON_BASE);
      return builderHandoff(brief);
    }
    writeRepoFile(request.worktree, "src/bug.txt", "fixed\n");
    return builderHandoff(brief);
  }
  return verifierHandoff(brief);
}

function artifactEntries(brief: Record<string, unknown>): Array<{
  path: string;
  sha256: string;
  kind: string;
  description: string;
}> {
  return brief["artifacts"] as Array<{
    path: string;
    sha256: string;
    kind: string;
    description: string;
  }>;
}

describe("runBugfix", () => {
  test("A1/A2/A4: happy path reproduces on clean base, seals red, builds, verifies and lands", async () => {
    const root = tempRoot();
    const { repo, base } = initBugfixRepo(root);
    const decideFake = fakeDecide();
    const roleFake = fakeRunRole(happyHandler);
    const input = bugfixInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-bugfix-happy",
    });
    const before = mainState(repo);

    const result = await runBugfix(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(result.runId).toBe(input.runId);
    expect(result.integrationRef).toBe("refs/heads/harness/integration");
    expect(result.tasks).toHaveLength(1);
    const landed = result.tasks[0]!;
    expect(landed.taskId).toBe("T-1");
    expect(landed.landedCommit).toMatch(/^[a-f0-9]{40}$/);
    expect(landed.gateTree).toMatch(/^[a-f0-9]{40}$/);
    expect(result.landedCommit).toBe(landed.landedCommit);
    expect(result.gateTree).toBe(landed.gateTree);

    const pid = projectId(repo);
    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const taskDir = path.join(runDirPath, "tasks", "T-1");
    const worktree = path.join(input.worktreeRoot, pid, "tasks", input.runId, "T-1");
    const reproDir = path.join(taskDir, "repro-1");
    const buildDir = path.join(taskDir, "build-1");
    const verifyDir = path.join(taskDir, "verify-1");
    const reproWt = path.join(
      input.worktreeRoot,
      pid,
      "repro",
      input.runId,
      "T-1-attempt-1",
    );
    const reproLogPath = path.join(taskDir, "repro-1.log");
    const reproSealPath = path.join(taskDir, "repro-1.seal.json");
    const reproLogRef = artifactRefForFile(reproLogPath);
    const reproSealRef = artifactRefForFile(reproSealPath);
    const expectedSpecRef = `artifact://sha256/${sha256Hex(input.requestText)}`;

    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const state = replay(input.runId, events);
    expect(events[0]).toMatchObject({
      type: "run_started",
      mode: "bugfix",
      goal: input.goal,
      constraint_epoch: 0,
    });
    expect(state.state).toBe("DONE");
    expect(state.outcome).toBe("done");
    expect(state.mode).toBe("bugfix");
    expect(state.decisions.map((decision) => decision.kind)).toEqual(["triage", "plan"]);
    expect(events.at(-1)).toMatchObject({ type: "run_finished", outcome: "done" });

    const entered = stateEnteredEvents(events);
    expect(entered.map((event) => event.state)).toEqual([
      "INTAKE",
      "TRIAGE",
      "PROFILE",
      "PLAN",
      "DISPATCH",
      "REPRODUCE",
      "DISPATCH",
      "BUILD",
      "GATE",
      "VERIFY",
      "INTEGRATE",
      "DONE",
    ]);
    expect(entered[0]?.from).toBeNull();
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
        to: "REPRODUCE",
        event: "task_ready",
        guard: "task_bugfix_unreproduced",
        actor: "driver",
        task_id: "T-1",
      },
      {
        from: "REPRODUCE",
        to: "DISPATCH",
        event: "reproduced",
        guard: "reproduced_on_base",
        actor: "driver",
        task_id: "T-1",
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
    expect(entered.some((event) => event.state === "CLARIFY")).toBe(false);

    expect(roleFake.calls.map((call) => call.role)).toEqual([
      "builder",
      "builder",
      "verifier",
    ]);
    const reproCall = roleFake.calls[0]!;
    const buildCall = roleFake.calls[1]!;
    const verifierCall = roleFake.calls[2]!;
    expect(reproCall).toEqual({
      role: "builder",
      worktree,
      tempDir: reproDir,
      briefPath: path.join(reproDir, "brief.json"),
      handoffPath: path.join(reproDir, "handoff.json"),
      message:
        `Read the task brief at ${path.join(reproDir, "brief.json")} and follow it. ` +
        `Write your Builder handoff JSON to ${path.join(reproDir, "handoff.json")}. ` +
        `It must validate against ${path.join(coreDir, "schemas", "handoff.v1.1.json")} ` +
        `(with ${path.join(coreDir, "schemas", "common.v1.json")}); ` +
        `an example is at ${path.join(coreDir, "examples", "builder-handoff.valid.json")}. ` +
        `Do not commit.`,
      model: input.model,
    });
    expect(buildCall).toEqual({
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
    expect(verifierCall.tempDir).toBe(verifyDir);
    expect(verifierCall.message).toContain("Do not modify files and do not commit.");

    // Reproduction brief.
    const reproBrief = readJson(reproCall.briefPath);
    expect(validateBrief(reproBrief)).toEqual([]);
    expect(reproBrief).toMatchObject({
      brief_version: "1.1",
      task_id: "T-1",
      run_id: input.runId,
      role: "builder",
      phase: "implement",
      goal: `Write a failing reproduction test for: ${input.goal}`,
      spec_ref: expectedSpecRef,
      allowed_paths: ["src/bug.txt", "tests/repro.sh"],
      scope: ["src/bug.txt", "tests/repro.sh"],
      constraints: [...input.constraints],
      worktree,
      base_commit: base,
      temp_dir: reproDir,
      commands: [...input.commands],
      requires: input.requires,
      known_base_failures: [
        {
          command: input.gateCommand.join(" "),
          note: "baseline gate failed",
        },
      ],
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
        external_dirs: [reproDir],
      },
      expected_output: "builder_handoff_v1.1",
    });
    expect(reproBrief["acceptance_criteria"]).toEqual([
      {
        id: "T-1-AC1",
        text: "src/bug.txt says fixed and the reproduction test passes",
        verification_method: "test",
      },
    ]);
    const reproContext = reproBrief["context"] as string;
    expect(reproContext.length).toBeLessThanOrEqual(4000);
    expect(reproContext).toContain("REPRODUCE");
    expect(reproContext).toContain("ONLY the reproduction test");
    expect(reproContext).toContain("unmodified base commit");
    expect(reproContext).toContain("do not implement the fix");
    expect(reproContext).toContain("clean base-commit worktree");
    expect(reproContext).toContain("runs the task commands there");

    // Repro ledger events and red artifacts.
    const reproDispatched = eventsOfType(events, "reproduce_dispatched");
    expect(reproDispatched).toHaveLength(1);
    expect(reproDispatched[0]).toMatchObject({ task_id: "T-1", attempt: 1 });
    const reproSealed = eventsOfType(events, "reproduce_sealed");
    expect(reproSealed).toHaveLength(1);
    const reproSeal = readJson(reproSealPath) as {
      result: string;
      tree_hash: string;
      command_id: string;
    };
    expect(reproSeal.result).toBe("fail");
    expect(reproSeal.command_id).toBe(input.gateCommandId);
    expect(reproSealed[0]).toMatchObject({
      task_id: "T-1",
      attempt: 1,
      command_id: input.gateCommandId,
      tree_hash: reproSeal.tree_hash,
      result: "fail",
    });
    expect(existsSync(reproLogPath)).toBe(true);
    expect(existsSync(reproSealPath)).toBe(true);
    expect(existsSync(path.join(reproDir, "repro.patch"))).toBe(true);

    const artifacts = ArtifactStore.open(storeRoot(repo));
    expect(artifacts.has(reproLogRef)).toBe(true);
    expect(artifacts.stat(reproLogRef)).toMatchObject({
      kind: "log",
      media_type: "text/plain",
      producer: "gate",
      run_id: input.runId,
      task_id: "T-1",
    });
    expect(new TextDecoder().decode(artifacts.get(reproLogRef))).toBe(
      readFileSync(reproLogPath, "utf8"),
    );
    expect(artifacts.has(reproSealRef)).toBe(true);
    expect(artifacts.stat(reproSealRef)).toMatchObject({
      kind: "report",
      media_type: "application/json",
      producer: "gate",
      run_id: input.runId,
      task_id: "T-1",
    });
    expect(new TextDecoder().decode(artifacts.get(reproSealRef))).toBe(
      readFileSync(reproSealPath, "utf8"),
    );

    // Clean base worktree was used for the red gate run.
    expect(git(reproWt, "rev-parse", "HEAD")).toBe(base);
    expect(gitStatus(reproWt, "symbolic-ref", "-q", "--short", "HEAD")).not.toBe(0);
    expect(readFileSync(path.join(reproWt, "tests/repro.sh"), "utf8")).toBe(
      REPRO_TEST_FAILS_ON_BASE,
    );
    expect(readFileSync(path.join(reproWt, "src/bug.txt"), "utf8")).toBe("broken\n");
    expect(gitTreeHash(reproWt)).toBe(reproSeal.tree_hash);

    // Ordering: reproduce events precede the build dispatch.
    const reproDispatchedIndex = events.findIndex(
      (event) => event.type === "reproduce_dispatched",
    );
    const reproSealedIndex = events.findIndex(
      (event) => event.type === "reproduce_sealed",
    );
    const taskDispatchedIndex = events.findIndex(
      (event) => event.type === "task_dispatched",
    );
    expect(reproDispatchedIndex).toBeGreaterThan(-1);
    expect(reproSealedIndex).toBeGreaterThan(reproDispatchedIndex);
    expect(taskDispatchedIndex).toBeGreaterThan(reproSealedIndex);

    // Initial builder brief carries the sealed red evidence.
    const buildBrief = readJson(buildCall.briefPath);
    expect(validateBrief(buildBrief)).toEqual([]);
    expect(buildBrief).toMatchObject({
      brief_version: "1.1",
      task_id: "T-1",
      run_id: input.runId,
      role: "builder",
      phase: "implement",
      goal: input.goal,
      spec_ref: expectedSpecRef,
      allowed_paths: ["src/bug.txt", "tests/repro.sh"],
      scope: ["src/bug.txt", "tests/repro.sh"],
      constraints: [...input.constraints],
      worktree,
      base_commit: base,
      temp_dir: buildDir,
      commands: [...input.commands],
      requires: input.requires,
      known_base_failures: [
        {
          command: input.gateCommand.join(" "),
          note: "baseline gate failed",
        },
      ],
      risk: "low",
      profile: "1m",
      constraint_epoch: 0,
      attempt: 1,
      baseline_test_ref: reproLogRef,
      expected_output: "builder_handoff_v1.1",
    });
    const buildContext = buildBrief["context"] as string;
    expect(buildContext.length).toBeLessThanOrEqual(4000);
    expect(buildContext).toContain("already in the worktree");
    expect(buildContext).toContain("failed in the sealed base run");
    expect(buildContext).toContain("keep the reproduction test");
    const buildArtifacts = artifactEntries(buildBrief);
    expect(buildArtifacts.map((entry) => entry.path)).toEqual([
      reproLogRef,
      reproSealRef,
    ]);
    expect(buildArtifacts[0]).toMatchObject({
      path: reproLogRef,
      sha256: artifacts.stat(reproLogRef).sha256,
      kind: "log",
    });
    expect(buildArtifacts[1]).toMatchObject({
      path: reproSealRef,
      sha256: artifacts.stat(reproSealRef).sha256,
      kind: "report",
    });
    expect(buildArtifacts[0]!.description.length).toBeGreaterThan(0);
    expect(buildArtifacts[1]!.description.length).toBeGreaterThan(0);

    // Verifier brief carries the red log as baseline_test_ref and red artifacts.
    const verifierBrief = readJson(verifierCall.briefPath);
    expect(validateBrief(verifierBrief)).toEqual([]);
    expect(verifierBrief).toMatchObject({
      brief_version: "1.1",
      task_id: "T-1",
      run_id: input.runId,
      role: "verifier",
      phase: "verify",
      baseline_test_ref: reproLogRef,
      worktree,
      base_commit: base,
      temp_dir: verifyDir,
      known_base_failures: [
        {
          command: input.gateCommand.join(" "),
          note: "baseline gate failed",
        },
      ],
      gate_command_id: input.gateCommandId,
      changed_files: ["src/bug.txt", "tests/repro.sh"],
      expected_output: "verifier_handoff_v1.1",
    });
    const gateSealRef = artifactRefForFile(path.join(taskDir, "gate-1.seal.json"));
    const gateLogRef = artifactRefForFile(path.join(taskDir, "gate-1.log"));
    expect(verifierBrief["gate_ref"]).toBe(gateSealRef);
    const diffRef = verifierBrief["diff_ref"] as string;
    expect(artifacts.has(diffRef)).toBe(true);
    const verifierArtifacts = artifactEntries(verifierBrief);
    const baselineLogEntry = verifierArtifacts.find(
      (entry) => entry.description === "Baseline gate log at base commit",
    );
    expect(baselineLogEntry).toBeDefined();
    expect(verifierBrief["baseline_test_ref"]).not.toBe(baselineLogEntry!.path);
    expect(verifierArtifacts.map((entry) => entry.path)).toEqual(
      expect.arrayContaining([
        gateLogRef,
        gateSealRef,
        baselineLogEntry!.path,
        diffRef,
        reproLogRef,
        reproSealRef,
      ]),
    );
    expect(
      verifierArtifacts.find((entry) => entry.path === reproLogRef),
    ).toMatchObject({
      kind: "log",
      sha256: artifacts.stat(reproLogRef).sha256,
    });
    expect(
      verifierArtifacts.find((entry) => entry.path === reproSealRef),
    ).toMatchObject({
      kind: "report",
      sha256: artifacts.stat(reproSealRef).sha256,
    });

    // Gate, verify and landing evidence.
    const gateSealed = eventsOfType(events, "gate_sealed");
    expect(gateSealed).toHaveLength(1);
    expect(gateSealed[0]).toMatchObject({
      task_id: "T-1",
      command_id: input.gateCommandId,
      tree_hash: landed.gateTree,
      result: "pass",
    });
    const verdicts = eventsOfType(events, "verify_verdict");
    expect(verdicts).toHaveLength(1);
    expect(verdicts[0]).toMatchObject({ task_id: "T-1", verdict: "pass" });
    expect(state.tasks["T-1"]).toMatchObject({
      task_id: "T-1",
      status: "done",
      gate: {
        command_id: input.gateCommandId,
        tree_hash: landed.gateTree,
        result: "pass",
      },
    });

    expect(git(repo, "rev-parse", "refs/heads/harness/integration")).toBe(
      landed.landedCommit,
    );
    expect(git(repo, "rev-parse", "refs/heads/harness/integration^{tree}")).toBe(
      landed.gateTree,
    );
    const integrationWorktree = path.join(input.worktreeRoot, pid, "integration");
    expect(git(integrationWorktree, "rev-parse", "HEAD")).toBe(landed.landedCommit);
    expect(readFileSync(path.join(integrationWorktree, "src/bug.txt"), "utf8")).toBe(
      "fixed\n",
    );
    expect(
      readFileSync(path.join(integrationWorktree, "tests/repro.sh"), "utf8"),
    ).toBe(REPRO_TEST_FAILS_ON_BASE);
    expect(git(repo, "log", "-1", "--format=%s", landed.landedCommit)).toBe(
      `land ${input.runId} T-1`,
    );
    expect(mainState(repo)).toEqual(before);
  });

  test("A2/A3: not reproduced on attempt 1 retries with a fresh clean worktree and succeeds red on attempt 2", async () => {
    const root = tempRoot();
    const { repo, base } = initBugfixRepo(root);
    const decideFake = fakeDecide();
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "builder") {
        if (isReproBrief(brief)) {
          const content =
            brief["attempt"] === 1
              ? REPRO_TEST_PASSES_ON_BASE
              : REPRO_TEST_FAILS_ON_BASE;
          writeRepoFile(request.worktree, "tests/repro.sh", content);
          return builderHandoff(brief);
        }
        writeRepoFile(request.worktree, "src/bug.txt", "fixed\n");
        return builderHandoff(brief);
      }
      return verifierHandoff(brief);
    });
    const input = bugfixInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-bugfix-retry",
    });
    const before = mainState(repo);

    const result = await runBugfix(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(result.tasks).toHaveLength(1);
    expect(mainState(repo)).toEqual(before);

    const pid = projectId(repo);
    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const taskDir = path.join(runDirPath, "tasks", "T-1");
    const reproDir1 = path.join(taskDir, "repro-1");
    const reproDir2 = path.join(taskDir, "repro-2");
    const reproWt1 = path.join(
      input.worktreeRoot,
      pid,
      "repro",
      input.runId,
      "T-1-attempt-1",
    );
    const reproWt2 = path.join(
      input.worktreeRoot,
      pid,
      "repro",
      input.runId,
      "T-1-attempt-2",
    );
    const attempt1LogPath = path.join(taskDir, "repro-1.log");
    const attempt1SealPath = path.join(taskDir, "repro-1.seal.json");
    const attempt2LogPath = path.join(taskDir, "repro-2.log");
    const attempt2SealPath = path.join(taskDir, "repro-2.seal.json");
    const attempt1LogRef = artifactRefForFile(attempt1LogPath);
    const attempt2LogRef = artifactRefForFile(attempt2LogPath);
    const attempt2SealRef = artifactRefForFile(attempt2SealPath);

    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const state = replay(input.runId, events);
    expect(state.state).toBe("DONE");
    expect(state.mode).toBe("bugfix");

    const entered = stateEnteredEvents(events);
    expect(entered.map((event) => event.state)).toEqual([
      "INTAKE",
      "TRIAGE",
      "PROFILE",
      "PLAN",
      "DISPATCH",
      "REPRODUCE",
      "REPRODUCE",
      "DISPATCH",
      "BUILD",
      "GATE",
      "VERIFY",
      "INTEGRATE",
      "DONE",
    ]);
    expect(
      entered.find(
        (event) =>
          event.from === "REPRODUCE" &&
          event.event === "not_reproduced",
      ),
    ).toMatchObject({
      from: "REPRODUCE",
      state: "REPRODUCE",
      event: "not_reproduced",
      guard: "reproduce_attempts_lt_2",
      actor: "driver",
      task_id: "T-1",
    });

    const reproDispatched = eventsOfType(events, "reproduce_dispatched");
    expect(
      reproDispatched.map((event) => ({
        task_id: event.task_id,
        attempt: event.attempt,
      })),
    ).toEqual([
      { task_id: "T-1", attempt: 1 },
      { task_id: "T-1", attempt: 2 },
    ]);
    const reproSealed = eventsOfType(events, "reproduce_sealed");
    expect(
      reproSealed.map((event) => ({
        attempt: event.attempt,
        result: event.result,
      })),
    ).toEqual([
      { attempt: 1, result: "pass" },
      { attempt: 2, result: "fail" },
    ]);

    const taskDispatched = eventsOfType(events, "task_dispatched");
    expect(taskDispatched).toHaveLength(1);
    expect(taskDispatched[0]).toMatchObject({
      task_id: "T-1",
      role: "builder",
      attempt: 1,
    });
    const taskDispatchedIndex = events.findIndex(
      (event) => event.type === "task_dispatched",
    );
    const firstReproSealedIndex = events.findIndex(
      (event) => event.type === "reproduce_sealed",
    );
    const secondReproSealedIndex = events.findIndex(
      (event, index) => index > firstReproSealedIndex && event.type === "reproduce_sealed",
    );
    expect(taskDispatchedIndex).toBeGreaterThan(secondReproSealedIndex);

    // Two distinct clean base worktrees; attempt 2 carries the updated repro test.
    expect(git(reproWt1, "rev-parse", "HEAD")).toBe(base);
    expect(git(reproWt2, "rev-parse", "HEAD")).toBe(base);
    expect(readFileSync(path.join(reproWt1, "tests/repro.sh"), "utf8")).toBe(
      REPRO_TEST_PASSES_ON_BASE,
    );
    expect(readFileSync(path.join(reproWt2, "tests/repro.sh"), "utf8")).toBe(
      REPRO_TEST_FAILS_ON_BASE,
    );

    const artifacts = ArtifactStore.open(storeRoot(repo));
    for (const logRef of [attempt1LogRef, attempt2LogRef]) {
      expect(artifacts.has(logRef)).toBe(true);
      expect(artifacts.stat(logRef)).toMatchObject({
        kind: "log",
        media_type: "text/plain",
        producer: "gate",
        run_id: input.runId,
        task_id: "T-1",
      });
    }
    expect(artifacts.has(attempt2SealRef)).toBe(true);
    expect(artifacts.stat(attempt2SealRef)).toMatchObject({
      kind: "report",
      media_type: "application/json",
      producer: "gate",
      run_id: input.runId,
      task_id: "T-1",
    });
    expect(existsSync(attempt1SealPath)).toBe(true);

    expect(roleFake.calls.map((call) => call.role)).toEqual([
      "builder",
      "builder",
      "builder",
      "verifier",
    ]);
    expect(roleFake.calls[0]!.tempDir).toBe(reproDir1);
    expect(roleFake.calls[1]!.tempDir).toBe(reproDir2);
    expect(roleFake.calls[2]!.tempDir).toBe(path.join(taskDir, "build-1"));
    expect(roleFake.calls[3]!.tempDir).toBe(path.join(taskDir, "verify-1"));

    const attempt1Brief = readJson(roleFake.calls[0]!.briefPath);
    const attempt2Brief = readJson(roleFake.calls[1]!.briefPath);
    expect(validateBrief(attempt1Brief)).toEqual([]);
    expect(validateBrief(attempt2Brief)).toEqual([]);
    expect(attempt1Brief["attempt"]).toBe(1);
    expect(attempt2Brief["attempt"]).toBe(2);
    const attempt2Context = attempt2Brief["context"] as string;
    expect(attempt2Context).toContain("previous reproduction did not fail on base");
    const attempt2Artifacts = artifactEntries(attempt2Brief);
    expect(attempt2Artifacts.map((entry) => entry.path)).toEqual([attempt1LogRef]);
    expect(attempt2Artifacts[0]).toMatchObject({
      path: attempt1LogRef,
      kind: "log",
      sha256: artifacts.stat(attempt1LogRef).sha256,
    });
    expect(attempt2Artifacts[0]!.description.length).toBeGreaterThan(0);

    // The build and verify briefs point at the red attempt-2 log.
    const buildBrief = readJson(roleFake.calls[2]!.briefPath);
    const verifierBrief = readJson(roleFake.calls[3]!.briefPath);
    expect(buildBrief["baseline_test_ref"]).toBe(attempt2LogRef);
    expect(verifierBrief["baseline_test_ref"]).toBe(attempt2LogRef);
    expect(artifactEntries(buildBrief).map((entry) => entry.path)).toEqual([
      attempt2LogRef,
      attempt2SealRef,
    ]);
    expect(artifactEntries(verifierBrief).map((entry) => entry.path)).toEqual(
      expect.arrayContaining([attempt2LogRef, attempt2SealRef]),
    );
  });

  test("A3/D-08b: not reproduced twice escalates without clarifier, build, verifier or landing", async () => {
    const root = tempRoot();
    const { repo } = initBugfixRepo(root);
    const decideFake = fakeDecide();
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "builder" && isReproBrief(brief)) {
        writeRepoFile(request.worktree, "tests/repro.sh", REPRO_TEST_PASSES_ON_BASE);
        return builderHandoff(brief);
      }
      throw new Error("unexpected role call after failed reproduction");
    });
    const input = bugfixInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-bugfix-escalate",
    });
    const before = mainState(repo);

    const result = await runBugfix(input);
    expect(result.outcome).toBe("escalated");
    expect(result.finalState).toBe("ESCALATE");
    expect(result.taskId).toBe("T-1");
    expect(result.tasks).toEqual([]);
    expect(result.landedCommit).toBeUndefined();
    expect(result.integrationRef).toBeUndefined();
    expect(result.gateTree).toBeUndefined();
    expect(mainState(repo)).toEqual(before);

    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const taskDir = path.join(runDirPath, "tasks", "T-1");
    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const state = replay(input.runId, events);
    expect(state.state).toBe("ESCALATE");
    expect(state.outcome).toBeNull();
    expect(state.last_transition).toEqual({
      from: "REPRODUCE",
      to: "ESCALATE",
      event: "not_reproduced",
      guard: "reproduce_attempts_gte_2_not_ambiguous",
      actor: "driver",
      task_id: "T-1",
    });
    const entered = stateEnteredEvents(events);
    expect(entered.map((event) => event.state)).toEqual([
      "INTAKE",
      "TRIAGE",
      "PROFILE",
      "PLAN",
      "DISPATCH",
      "REPRODUCE",
      "REPRODUCE",
      "ESCALATE",
    ]);
    expect(entered.some((event) => event.state === "CLARIFY")).toBe(false);
    expect(
      entered.some(
        (event) => event.guard === "reproduce_attempts_gte_2_ambiguous",
      ),
    ).toBe(false);
    expect(events.some((event) => event.type === "run_finished")).toBe(false);
    expect(eventsOfType(events, "task_dispatched")).toHaveLength(0);
    expect(eventsOfType(events, "gate_sealed")).toHaveLength(0);
    expect(eventsOfType(events, "verify_dispatched")).toHaveLength(0);
    expect(eventsOfType(events, "verify_verdict")).toHaveLength(0);
    expect(roleFake.calls).toHaveLength(2);
    expect(roleFake.calls.every((call) => call.role === "builder")).toBe(true);
    expect(roleFake.briefs.every((brief) => isReproBrief(brief))).toBe(true);
    expect(eventsOfType(events, "reproduce_dispatched").map((e) => e.attempt)).toEqual(
      [1, 2],
    );
    expect(eventsOfType(events, "reproduce_sealed").map((e) => e.result)).toEqual([
      "pass",
      "pass",
    ]);

    const artifacts = ArtifactStore.open(storeRoot(repo));
    for (const attempt of [1, 2]) {
      const logPath = path.join(taskDir, `repro-${attempt}.log`);
      const sealPath = path.join(taskDir, `repro-${attempt}.seal.json`);
      expect(existsSync(logPath)).toBe(true);
      expect(existsSync(sealPath)).toBe(true);
      expect(artifacts.has(artifactRefForFile(logPath))).toBe(true);
      expect(artifacts.has(artifactRefForFile(sealPath))).toBe(true);
    }
    expect(
      gitStatus(repo, "rev-parse", "--verify", "--quiet", "refs/heads/harness/integration"),
    ).not.toBe(0);
    expect(existsSync(path.join(input.worktreeRoot, projectId(repo), "integration"))).toBe(
      false,
    );
  });

  test("A3: empty reproduction patch is not reproduced without gate artifacts, then attempt 2 goes red", async () => {
    const root = tempRoot();
    const { repo } = initBugfixRepo(root);
    const decideFake = fakeDecide();
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "builder") {
        if (isReproBrief(brief)) {
          if (brief["attempt"] === 2) {
            writeRepoFile(
              request.worktree,
              "tests/repro.sh",
              REPRO_TEST_FAILS_ON_BASE,
            );
          }
          return builderHandoff(brief);
        }
        writeRepoFile(request.worktree, "src/bug.txt", "fixed\n");
        return builderHandoff(brief);
      }
      return verifierHandoff(brief);
    });
    const input = bugfixInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-bugfix-empty-patch",
    });

    const result = await runBugfix(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");

    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const taskDir = path.join(runDirPath, "tasks", "T-1");
    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    expect(eventsOfType(events, "reproduce_dispatched").map((e) => e.attempt)).toEqual(
      [1, 2],
    );
    const reproSealed = eventsOfType(events, "reproduce_sealed");
    expect(
      reproSealed.map((event) => ({
        attempt: event.attempt,
        result: event.result,
      })),
    ).toEqual([{ attempt: 2, result: "fail" }]);
    expect(existsSync(path.join(taskDir, "repro-1.log"))).toBe(false);
    expect(existsSync(path.join(taskDir, "repro-1.seal.json"))).toBe(false);
    expect(existsSync(path.join(taskDir, "repro-2.log"))).toBe(true);
    expect(existsSync(path.join(taskDir, "repro-2.seal.json"))).toBe(true);

    const entered = stateEnteredEvents(events);
    expect(
      entered.some(
        (event) =>
          event.from === "REPRODUCE" &&
          event.event === "not_reproduced" &&
          event.guard === "reproduce_attempts_lt_2",
      ),
    ).toBe(true);
    const attempt2Brief = readJson(
      path.join(taskDir, "repro-2", "brief.json"),
    );
    expect(validateBrief(attempt2Brief)).toEqual([]);
    expect(attempt2Brief["context"] as string).toContain(
      "previous reproduction did not fail on base",
    );
    expect("artifacts" in attempt2Brief).toBe(false);
    expect(roleFake.calls.map((call) => call.role)).toEqual([
      "builder",
      "builder",
      "builder",
      "verifier",
    ]);
  });

  test("A4: bugfix repair brief keeps the red log/seal evidence and baseline_test_ref", async () => {
    const root = tempRoot();
    const { repo } = initBugfixRepo(root);
    const decideFake = fakeDecide();
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "builder") {
        if (isReproBrief(brief)) {
          writeRepoFile(request.worktree, "tests/repro.sh", REPRO_TEST_FAILS_ON_BASE);
          return builderHandoff(brief);
        }
        if (brief["phase"] === "repair") {
          writeRepoFile(request.worktree, "src/bug.txt", "fixed\n");
          return builderHandoff(brief);
        }
        writeRepoFile(request.worktree, "src/bug.txt", "still broken\n");
        return builderHandoff(brief);
      }
      return verifierHandoff(brief);
    });
    const input = bugfixInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-bugfix-repair",
    });
    const before = mainState(repo);

    const result = await runBugfix(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(result.tasks).toHaveLength(1);
    expect(mainState(repo)).toEqual(before);

    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const taskDir = path.join(runDirPath, "tasks", "T-1");
    const reproLogRef = artifactRefForFile(path.join(taskDir, "repro-1.log"));
    const reproSealRef = artifactRefForFile(path.join(taskDir, "repro-1.seal.json"));
    const gate1LogRef = artifactRefForFile(path.join(taskDir, "gate-1.log"));
    const gate1SealRef = artifactRefForFile(path.join(taskDir, "gate-1.seal.json"));

    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const state = replay(input.runId, events);
    expect(state.state).toBe("DONE");
    expect(state.outcome).toBe("done");
    expect(eventsOfType(events, "gate_sealed").map((event) => event.result)).toEqual([
      "fail",
      "pass",
    ]);
    const repairCalls = decideFake.calls.filter((call) => call.kind === "repair");
    expect(repairCalls).toHaveLength(1);
    expect(repairCalls[0]?.event).toMatchObject({
      task_id: "T-1",
      attempt: 1,
      source: "gate",
    });
    const entered = stateEnteredEvents(events);
    expect(
      entered.filter(
        (event) =>
          event.from === "GATE" &&
          event.state === "REPAIR" &&
          event.guard === "gate_repair_ok",
      ),
    ).toHaveLength(1);

    expect(roleFake.calls.map((call) => call.role)).toEqual([
      "builder",
      "builder",
      "builder",
      "verifier",
    ]);
    const repairCall = roleFake.calls[2]!;
    expect(repairCall.tempDir).toBe(path.join(taskDir, "build-2"));
    const repairBrief = readJson(repairCall.briefPath);
    expect(validateBrief(repairBrief)).toEqual([]);
    expect(repairBrief).toMatchObject({
      role: "builder",
      phase: "repair",
      task_id: "T-1",
      attempt: 2,
      temp_dir: path.join(taskDir, "build-2"),
      baseline_test_ref: reproLogRef,
    });
    const repairArtifacts = artifactEntries(repairBrief);
    expect(repairArtifacts.map((entry) => entry.path)).toEqual(
      expect.arrayContaining([
        gate1SealRef,
        gate1LogRef,
        reproLogRef,
        reproSealRef,
      ]),
    );
    expect(
      repairArtifacts.find((entry) => entry.path === reproLogRef),
    ).toMatchObject({ path: reproLogRef, kind: "log" });
    expect(
      repairArtifacts.find((entry) => entry.path === reproSealRef),
    ).toMatchObject({ path: reproSealRef, kind: "report" });
    expect(
      repairArtifacts.find((entry) => entry.path === gate1SealRef),
    ).toMatchObject({ path: gate1SealRef, kind: "report" });
    expect(
      repairArtifacts.find((entry) => entry.path === gate1LogRef),
    ).toMatchObject({ path: gate1LogRef, kind: "log" });

    const verifierBrief = readJson(roleFake.calls[3]!.briefPath);
    expect(validateBrief(verifierBrief)).toEqual([]);
    expect(verifierBrief["baseline_test_ref"]).toBe(reproLogRef);
    expect(artifactEntries(verifierBrief).map((entry) => entry.path)).toEqual(
      expect.arrayContaining([reproLogRef, reproSealRef]),
    );
  });

  test("A1/A2/A4: multi-task bugfix reproduces per task with independent red evidence and resets attempts", async () => {
    const root = tempRoot();
    const { repo, base } = initBugfixRepo(root, {
      "src/bug.txt": "broken\n",
      "src/bug2.txt": "broken2\n",
    });
    const task1 = {
      id: "T-1",
      title: "Fix bug one",
      role: "builder",
      deps: [],
      acceptance: ["tests/repro1.sh passes"],
      paths: ["src/bug.txt", "tests/repro1.sh"],
    };
    const task2 = {
      id: "T-2",
      title: "Fix bug two",
      role: "builder",
      deps: ["T-1"],
      acceptance: ["tests/repro2.sh passes"],
      paths: ["src/bug2.txt", "tests/repro2.sh"],
    };
    const gateScript =
      'for f in tests/repro*.sh; do [ -e "$f" ] || continue; sh "$f" || exit 1; done';
    const gateCommand = ["sh", "-c", gateScript];
    const task1FailTest =
      "grep -qx fixed src/bug.txt || { echo repro1-failed; exit 1; }\n";
    const task2FailTest =
      "grep -qx fixed2 src/bug2.txt || { echo repro2-failed; exit 1; }\n";
    const decideFake = fakeDecide({ planTasks: [task2, task1] });
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "builder") {
        const taskId = brief["task_id"] as string;
        if (isReproBrief(brief)) {
          if (taskId === "T-1") {
            if (brief["attempt"] === 1) {
              writeRepoFile(
                request.worktree,
                "tests/repro1.sh",
                REPRO_TEST_PASSES_ON_BASE,
              );
            } else {
              writeRepoFile(request.worktree, "tests/repro1.sh", task1FailTest);
            }
          } else {
            writeRepoFile(request.worktree, "tests/repro2.sh", task2FailTest);
          }
          return builderHandoff(brief);
        }
        if (taskId === "T-1") {
          writeRepoFile(request.worktree, "src/bug.txt", "fixed\n");
        } else {
          writeRepoFile(request.worktree, "src/bug2.txt", "fixed2\n");
        }
        return builderHandoff(brief);
      }
      return verifierHandoff(brief);
    });
    const input = bugfixInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-bugfix-multi",
      gateCommand,
      gateCommandId: "gate.multi",
    });
    const before = mainState(repo);

    const result = await runBugfix(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(result.tasks.map((task) => task.taskId)).toEqual(["T-1", "T-2"]);
    expect(result.landedCommit).toBe(result.tasks[1]!.landedCommit);
    expect(result.gateTree).toBe(result.tasks[1]!.gateTree);
    expect(mainState(repo)).toEqual(before);

    const pid = projectId(repo);
    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const task1Dir = path.join(runDirPath, "tasks", "T-1");
    const task2Dir = path.join(runDirPath, "tasks", "T-2");
    const task1RedLogRef = artifactRefForFile(path.join(task1Dir, "repro-2.log"));
    const task1RedSealRef = artifactRefForFile(
      path.join(task1Dir, "repro-2.seal.json"),
    );
    const task2RedLogRef = artifactRefForFile(path.join(task2Dir, "repro-1.log"));
    const task2RedSealRef = artifactRefForFile(
      path.join(task2Dir, "repro-1.seal.json"),
    );
    expect(task1RedLogRef).not.toBe(task2RedLogRef);
    expect(task1RedSealRef).not.toBe(task2RedSealRef);

    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const state = replay(input.runId, events);
    expect(state.state).toBe("DONE");
    expect(state.outcome).toBe("done");
    expect(state.mode).toBe("bugfix");

    const entered = stateEnteredEvents(events);
    expect(entered.map((event) => event.state)).toEqual([
      "INTAKE",
      "TRIAGE",
      "PROFILE",
      "PLAN",
      "DISPATCH",
      "REPRODUCE",
      "REPRODUCE",
      "DISPATCH",
      "BUILD",
      "GATE",
      "VERIFY",
      "INTEGRATE",
      "DISPATCH",
      "REPRODUCE",
      "DISPATCH",
      "BUILD",
      "GATE",
      "VERIFY",
      "INTEGRATE",
      "DONE",
    ]);
    expect(
      entered
        .filter((event) => event.state === "BUILD")
        .map((event) => event.task_id),
    ).toEqual(["T-1", "T-2"]);
    expect(
      entered
        .filter((event) => event.state === "REPRODUCE")
        .map((event) => event.task_id),
    ).toEqual(["T-1", "T-1", "T-2"]);

    const reproDispatched = eventsOfType(events, "reproduce_dispatched");
    expect(
      reproDispatched.map((event) => ({
        task_id: event.task_id,
        attempt: event.attempt,
      })),
    ).toEqual([
      { task_id: "T-1", attempt: 1 },
      { task_id: "T-1", attempt: 2 },
      { task_id: "T-2", attempt: 1 },
    ]);
    const reproSealed = eventsOfType(events, "reproduce_sealed");
    expect(
      reproSealed.map((event) => ({
        task_id: event.task_id,
        attempt: event.attempt,
        result: event.result,
      })),
    ).toEqual([
      { task_id: "T-1", attempt: 1, result: "pass" },
      { task_id: "T-1", attempt: 2, result: "fail" },
      { task_id: "T-2", attempt: 1, result: "fail" },
    ]);
    expect(eventsOfType(events, "task_dispatched").map((event) => ({
      task_id: event.task_id,
      attempt: event.attempt,
    }))).toEqual([
      { task_id: "T-1", attempt: 1 },
      { task_id: "T-2", attempt: 1 },
    ]);

    expect(roleFake.calls.map((call) => call.role)).toEqual([
      "builder",
      "builder",
      "builder",
      "verifier",
      "builder",
      "builder",
      "verifier",
    ]);
    expect(
      roleFake.briefs.map((brief) => ({
        task_id: brief["task_id"],
        repro: isReproBrief(brief),
        phase: brief["phase"],
      })),
    ).toEqual([
      { task_id: "T-1", repro: true, phase: "implement" },
      { task_id: "T-1", repro: true, phase: "implement" },
      { task_id: "T-1", repro: false, phase: "implement" },
      { task_id: "T-1", repro: false, phase: "verify" },
      { task_id: "T-2", repro: true, phase: "implement" },
      { task_id: "T-2", repro: false, phase: "implement" },
      { task_id: "T-2", repro: false, phase: "verify" },
    ]);

    const task1BuildBrief = readJson(roleFake.calls[2]!.briefPath);
    const task1VerifyBrief = readJson(roleFake.calls[3]!.briefPath);
    expect(task1BuildBrief["baseline_test_ref"]).toBe(task1RedLogRef);
    expect(task1VerifyBrief["baseline_test_ref"]).toBe(task1RedLogRef);
    expect(artifactEntries(task1BuildBrief).map((entry) => entry.path)).toEqual([
      task1RedLogRef,
      task1RedSealRef,
    ]);
    expect(artifactEntries(task1VerifyBrief).map((entry) => entry.path)).toEqual(
      expect.arrayContaining([task1RedLogRef, task1RedSealRef]),
    );

    const task2ReproBrief = readJson(roleFake.calls[4]!.briefPath);
    const task2BuildBrief = readJson(roleFake.calls[5]!.briefPath);
    const task2VerifyBrief = readJson(roleFake.calls[6]!.briefPath);
    expect(validateBrief(task2ReproBrief)).toEqual([]);
    expect(validateBrief(task2BuildBrief)).toEqual([]);
    expect(validateBrief(task2VerifyBrief)).toEqual([]);
    const firstLandedCommit = result.tasks[0]!.landedCommit;
    expect(task2ReproBrief["base_commit"]).toBe(firstLandedCommit);
    expect(task2BuildBrief["base_commit"]).toBe(firstLandedCommit);
    expect(task2BuildBrief["baseline_test_ref"]).toBe(task2RedLogRef);
    expect(task2VerifyBrief["baseline_test_ref"]).toBe(task2RedLogRef);
    const task2BuildArtifacts = artifactEntries(task2BuildBrief);
    expect(task2BuildArtifacts.map((entry) => entry.path)).toEqual(
      expect.arrayContaining([task2RedLogRef, task2RedSealRef]),
    );
    expect(task2BuildArtifacts).toHaveLength(3);
    const task1BuilderHandoffEntry = task2BuildArtifacts.find(
      (entry) => entry.description === "Handoff from T-1 (builder)",
    );
    expect(task1BuilderHandoffEntry).toMatchObject({
      kind: "report",
      description: "Handoff from T-1 (builder)",
    });
    const task1HandoffStat = ArtifactStore.open(storeRoot(repo)).stat(
      task1BuilderHandoffEntry!.path,
    );
    expect(task1HandoffStat).toMatchObject({
      kind: "report",
      media_type: "application/json",
      producer: "builder",
      run_id: input.runId,
      task_id: "T-1",
    });
    expect(task1BuilderHandoffEntry!.sha256).toBe(task1HandoffStat.sha256);
    expect(task1BuilderHandoffEntry!.path).toBe(
      `artifact://sha256/${task1HandoffStat.sha256}`,
    );
    expect(artifactEntries(task2VerifyBrief).map((entry) => entry.path)).toEqual(
      expect.arrayContaining([task2RedLogRef, task2RedSealRef]),
    );

    // The second task's clean repro worktree is based on the first landed change.
    const task2ReproWt = path.join(
      input.worktreeRoot,
      pid,
      "repro",
      input.runId,
      "T-2-attempt-1",
    );
    expect(git(task2ReproWt, "rev-parse", "HEAD")).toBe(firstLandedCommit);
    expect(readFileSync(path.join(task2ReproWt, "src/bug.txt"), "utf8")).toBe(
      "fixed\n",
    );
    expect(readFileSync(path.join(task2ReproWt, "tests/repro1.sh"), "utf8")).toBe(
      task1FailTest,
    );
    expect(existsSync(path.join(task2ReproWt, "tests/repro2.sh"))).toBe(true);

    // Both tasks land in a chain from the original base.
    expect(git(repo, "rev-parse", `${result.tasks[1]!.landedCommit}^`)).toBe(
      firstLandedCommit,
    );
    expect(git(repo, "rev-parse", `${firstLandedCommit}^`)).toBe(base);
    const integrationWorktree = path.join(input.worktreeRoot, pid, "integration");
    expect(readFileSync(path.join(integrationWorktree, "src/bug.txt"), "utf8")).toBe(
      "fixed\n",
    );
    expect(readFileSync(path.join(integrationWorktree, "src/bug2.txt"), "utf8")).toBe(
      "fixed2\n",
    );
    expect(existsSync(path.join(integrationWorktree, "tests/repro1.sh"))).toBe(true);
    expect(existsSync(path.join(integrationWorktree, "tests/repro2.sh"))).toBe(true);
  });

  test("A4: invalid repro handoff retries once with the correction message in the same temp dir", async () => {
    const root = tempRoot();
    const { repo } = initBugfixRepo(root);
    let reproCalls = 0;
    const decideFake = fakeDecide();
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "builder" && isReproBrief(brief)) {
        reproCalls += 1;
        if (reproCalls === 1) {
          writeFileSync(request.handoffPath, JSON.stringify({ bad: true }));
          throw new HandoffInvalidError("invalid handoff: missing tdd", [
            "/: 'tdd' is a required property",
          ]);
        }
        writeRepoFile(request.worktree, "tests/repro.sh", REPRO_TEST_FAILS_ON_BASE);
        return builderHandoff(brief);
      }
      if (request.role === "builder") {
        writeRepoFile(request.worktree, "src/bug.txt", "fixed\n");
        return builderHandoff(brief);
      }
      return verifierHandoff(brief);
    });
    const input = bugfixInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-bugfix-schema-repair",
    });

    const result = await runBugfix(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");

    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const taskDir = path.join(runDirPath, "tasks", "T-1");
    const reproDir = path.join(taskDir, "repro-1");
    expect(roleFake.calls.map((call) => call.role)).toEqual([
      "builder",
      "builder",
      "builder",
      "verifier",
    ]);
    const firstRepro = roleFake.calls[0]!;
    const retryRepro = roleFake.calls[1]!;
    expect(firstRepro.tempDir).toBe(reproDir);
    expect(retryRepro.tempDir).toBe(reproDir);
    expect(retryRepro.briefPath).toBe(firstRepro.briefPath);
    expect(retryRepro.handoffPath).toBe(firstRepro.handoffPath);
    expect(retryRepro.tempDir).toBe(reproDir);
    const correction = retryRepro.message;
    expect(correction).toContain("The previous Builder handoff was invalid");
    expect(correction).toContain("missing tdd");
    expect(correction).toContain("'tdd' is a required property");
    expect(correction).toContain(retryRepro.briefPath);
    expect(correction).toContain(retryRepro.handoffPath);
    expect(correction).toContain(
      path.join(coreDir, "schemas", "handoff.v1.1.json"),
    );
    expect(correction).toContain(
      path.join(coreDir, "examples", "builder-handoff.valid.json"),
    );
    expect(correction).toContain("Do not commit.");
    expect(firstRepro.message).toContain("Read the task brief at");

    expect(existsSync(path.join(reproDir, "handoff.invalid-1.json"))).toBe(true);
    expect(readJson(path.join(reproDir, "handoff.invalid-1.json"))).toEqual({
      bad: true,
    });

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
      "REPRODUCE",
      "DISPATCH",
      "BUILD",
      "GATE",
      "VERIFY",
      "INTEGRATE",
      "DONE",
    ]);
    expect(
      entered.some(
        (event) =>
          event.from === "REPRODUCE" &&
          event.state === "REPRODUCE" &&
          event.event === "handoff_invalid",
      ),
    ).toBe(false);
    expect(eventsOfType(events, "reproduce_dispatched")).toHaveLength(1);
    expect(eventsOfType(events, "reproduce_dispatched")[0]?.attempt).toBe(1);
    expect(eventsOfType(events, "reproduce_sealed")).toHaveLength(1);
    expect(eventsOfType(events, "task_dispatched")).toHaveLength(1);
    expect(eventsOfType(events, "handoff_received")).toHaveLength(1);
  });

  test("A4: exhausted invalid repro handoffs throw DriverError in REPRODUCE without landing", async () => {
    const root = tempRoot();
    const { repo } = initBugfixRepo(root);
    const decideFake = fakeDecide();
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "builder" && isReproBrief(brief)) {
        return { handoff_version: "1.1", role: "builder" };
      }
      throw new Error("unexpected role call");
    });
    const input = bugfixInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-bugfix-schema-exhaust",
    });
    const before = mainState(repo);

    let thrown: unknown;
    try {
      await runBugfix(input);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DriverError);
    expect((thrown as Error).message).toContain("handoff");

    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const taskDir = path.join(runDirPath, "tasks", "T-1");
    const reproDir = path.join(taskDir, "repro-1");
    expect(roleFake.calls.map((call) => call.role)).toEqual([
      "builder",
      "builder",
      "builder",
    ]);
    expect(roleFake.calls.every((call) => call.tempDir === reproDir)).toBe(true);
    expect(existsSync(path.join(reproDir, "handoff.invalid-1.json"))).toBe(true);
    expect(existsSync(path.join(reproDir, "handoff.invalid-2.json"))).toBe(true);

    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const state = replay(input.runId, events);
    expect(state.state).toBe("REPRODUCE");
    expect(state.outcome).toBeNull();
    expect(state.last_transition).toEqual({
      from: "DISPATCH",
      to: "REPRODUCE",
      event: "task_ready",
      guard: "task_bugfix_unreproduced",
      actor: "driver",
      task_id: "T-1",
    });
    expect(eventsOfType(events, "reproduce_dispatched")).toHaveLength(1);
    expect(eventsOfType(events, "reproduce_sealed")).toHaveLength(0);
    expect(eventsOfType(events, "task_dispatched")).toHaveLength(0);
    expect(events.some((event) => event.type === "run_finished")).toBe(false);
    expect(existsSync(path.join(taskDir, "repro-1.log"))).toBe(false);
    expect(existsSync(path.join(taskDir, "repro-1.seal.json"))).toBe(false);
    expect(
      gitStatus(repo, "rev-parse", "--verify", "--quiet", "refs/heads/harness/integration"),
    ).not.toBe(0);
    expect(mainState(repo)).toEqual(before);
  });

  test("A4: schema-valid repro handoff with status other than done throws DriverError in REPRODUCE", async () => {
    const root = tempRoot();
    const { repo } = initBugfixRepo(root);
    const decideFake = fakeDecide();
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "builder" && isReproBrief(brief)) {
        return builderHandoff(brief, {
          status: "blocked",
          blocked_reason: "brief",
        });
      }
      throw new Error("unexpected role call");
    });
    const input = bugfixInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-bugfix-not-done",
    });

    let thrown: unknown;
    try {
      await runBugfix(input);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DriverError);
    expect((thrown as Error).message).toContain("status 'blocked'");

    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const state = replay(input.runId, events);
    expect(state.state).toBe("REPRODUCE");
    expect(eventsOfType(events, "reproduce_sealed")).toHaveLength(0);
    expect(eventsOfType(events, "task_dispatched")).toHaveLength(0);
    expect(events.some((event) => event.type === "run_finished")).toBe(false);
  });
});
