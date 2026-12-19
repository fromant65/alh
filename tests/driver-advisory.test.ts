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
import { ArtifactStore } from "../src/artifacts/store";
import { validateBrief } from "../src/brief/validate";
import { runBugfix, runFeature } from "../src/driver/feature";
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
import { projectId, storeRoot } from "../src/store/paths";

const coreDir = path.resolve(import.meta.dir, "..", "core");
const tempRoots: string[] = [];

function tempRoot(prefix = "harness-driver-advisory-"): string {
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

function initRepo(
  root: string,
  files: Record<string, string> = { "src/app.ts": "export const answer = 42;\n" },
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
      decision =
        options.plan ??
        planWith(options.planTasks ?? [PLAN_TASK]);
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

function researcherHandoff(
  brief: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    handoff_version: "1.1",
    task_id: brief["task_id"],
    run_id: brief["run_id"],
    role: "researcher",
    status: "done",
    summary: "Fake researcher completed the read-only research task.",
    artifacts: [],
    assumptions: ["Repository files are authoritative."],
    open_questions: [],
    risks: [],
    next: "integrate",
    constraint_epoch: brief["constraint_epoch"],
    model_resolution: brief["model_resolution"],
    permission_profile: brief["permission_profile"],
    attempt: brief["attempt"],
    research: {
      questions: ["What is the current behavior?"],
      findings: [
        {
          claim: "The marker is created by the builder.",
          evidence_ref: "src/app.ts:1",
        },
      ],
      sources: ["src/app.ts"],
    },
    ...overrides,
  };
}

function architectHandoff(
  brief: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    handoff_version: "1.1",
    task_id: brief["task_id"],
    run_id: brief["run_id"],
    role: "architect",
    status: "done",
    summary: "Fake architect produced a design handoff.",
    artifacts: [],
    assumptions: ["The current module boundary is stable."],
    open_questions: [],
    risks: [],
    next: "integrate",
    constraint_epoch: brief["constraint_epoch"],
    model_resolution: brief["model_resolution"],
    permission_profile: brief["permission_profile"],
    attempt: brief["attempt"],
    design: {
      adr_ref: "docs/adr/0001-idempotency-store.md",
      options: [
        {
          id: "OPT-A",
          title: "Reuse the existing request cache",
          tradeoffs: "Small diff and no new infrastructure.",
          recommendation: true,
        },
        {
          id: "OPT-B",
          title: "Add a dedicated table",
          tradeoffs: "Durable but requires a migration.",
        },
      ],
      recommendation: "Adopt OPT-A.",
    },
    ...overrides,
  };
}

type RoleHandler = (
  request: RoleRunRequest,
  brief: Record<string, unknown>,
  index: number,
) => Promise<Record<string, unknown>> | Record<string, unknown>;

function fakeRunRole(handler: RoleHandler): {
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
    const handoff = await handler(request, brief, index);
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
    runId: "run-advisory-feature",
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
    runId: "run-advisory-bugfix",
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

function isReproBrief(brief: Record<string, unknown>): boolean {
  return (
    typeof brief["goal"] === "string" &&
    brief["goal"].startsWith("Write a failing reproduction test for: ")
  );
}

describe("runFeature advisory tasks", () => {
  test("A1/A2/A3: researcher task runs via ADVISORY and feeds its handoff to a dependent builder", async () => {
    const root = tempRoot();
    const { repo, base } = initRepo(root);
    const tasks = [
      {
        id: "T-code",
        title: "Create built.txt after research",
        role: "builder",
        deps: ["T-research"],
        acceptance: ["built.txt exists with built content", "the gate passes"],
        paths: ["built.txt"],
      },
      {
        id: "T-research",
        title: "Research the approach",
        role: "researcher",
        deps: [],
        acceptance: ["research findings recorded"],
        paths: ["src/app.ts"],
      },
    ];
    const decideFake = fakeDecide({ planTasks: tasks });
    let researcherRecord: Record<string, unknown> | undefined;
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "researcher") {
        researcherRecord = researcherHandoff(brief);
        return researcherRecord;
      }
      if (request.role === "builder") {
        writeFileSync(path.join(request.worktree, "built.txt"), "built by fake\n");
        return builderHandoff(brief);
      }
      return verifierHandoff(brief);
    });
    const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-advisory-researcher-builder",
    });
    const before = mainState(repo);

    const result = await runFeature(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(result.tasks).toHaveLength(1);
    expect(result.tasks[0]?.taskId).toBe("T-code");
    expect(result.advisories).toHaveLength(1);
    const advisory = result.advisories[0]!;
    expect(advisory.taskId).toBe("T-research");
    expect(advisory.role).toBe("researcher");
    expect(advisory.handoffRef).toMatch(/^artifact:\/\/sha256\/[a-f0-9]{64}$/);
    expect(mainState(repo)).toEqual(before);

    const pid = projectId(repo);
    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const researcherTaskDir = path.join(runDirPath, "tasks", "T-research");
    const advisoryDir = path.join(researcherTaskDir, "advisory-1");
    const researcherWorktree = path.join(
      input.worktreeRoot,
      pid,
      "tasks",
      input.runId,
      "T-research",
    );

    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const state = replay(input.runId, events);
    expect(state.state).toBe("DONE");
    expect(state.outcome).toBe("done");
    const entered = stateEnteredEvents(events);
    expect(entered.map((event) => event.state)).toEqual([
      "INTAKE",
      "TRIAGE",
      "PROFILE",
      "PLAN",
      "DISPATCH",
      "ADVISORY",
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
          event.from === "DISPATCH" &&
          event.state === "ADVISORY" &&
          event.event === "task_ready" &&
          event.guard === "task_advisory_ready" &&
          event.actor === "driver" &&
          event.task_id === "T-research",
      ),
    ).toBe(true);
    expect(
      entered.some(
        (event) =>
          event.from === "ADVISORY" &&
          event.state === "DISPATCH" &&
          event.event === "worker_handoff" &&
          event.guard === "handoff_done_valid" &&
          event.actor === "driver" &&
          event.task_id === "T-research",
      ),
    ).toBe(true);

    expect(
      eventsOfType(events, "task_dispatched").map((event) => ({
        task_id: event.task_id,
        role: event.role,
        attempt: event.attempt,
      })),
    ).toEqual([
      { task_id: "T-research", role: "researcher", attempt: 1 },
      { task_id: "T-code", role: "builder", attempt: 1 },
    ]);
    expect(
      eventsOfType(events, "handoff_received").map((event) => ({
        task_id: event.task_id,
        status: event.status,
      })),
    ).toEqual([
      { task_id: "T-research", status: "done" },
      { task_id: "T-code", status: "done" },
    ]);
    expect(
      eventsOfType(events, "reproduce_dispatched").filter(
        (event) => event.task_id === "T-research",
      ),
    ).toHaveLength(0);
    expect(
      eventsOfType(events, "gate_sealed").filter(
        (event) => event.task_id === "T-research",
      ),
    ).toHaveLength(0);
    expect(
      eventsOfType(events, "verify_dispatched").filter(
        (event) => event.task_id === "T-research",
      ),
    ).toHaveLength(0);
    expect(
      eventsOfType(events, "verify_verdict").filter(
        (event) => event.task_id === "T-research",
      ),
    ).toHaveLength(0);

    expect(roleFake.calls.map((call) => call.role)).toEqual([
      "researcher",
      "builder",
      "verifier",
    ]);
    const researcherBriefPath = path.join(advisoryDir, "brief.json");
    const researcherHandoffPath = path.join(advisoryDir, "handoff.json");
    expect(roleFake.calls[0]).toEqual({
      role: "researcher",
      worktree: researcherWorktree,
      tempDir: advisoryDir,
      briefPath: researcherBriefPath,
      handoffPath: researcherHandoffPath,
      message:
        `Read the task brief at ${researcherBriefPath} and follow it. ` +
        `Write your Researcher handoff JSON to ${researcherHandoffPath}. ` +
        `It must validate against ${path.join(coreDir, "schemas", "handoff.v1.1.json")} ` +
        `(with ${path.join(coreDir, "schemas", "common.v1.json")}); ` +
        `an example is at ${path.join(coreDir, "examples", "researcher-handoff.valid.json")}. ` +
        `Do not modify files and do not commit.`,
      model: input.model,
    });

    const researcherBrief = roleFake.briefs[0]!;
    expect(validateBrief(researcherBrief)).toEqual([]);
    const expectedSpecRef = `artifact://sha256/${sha256Hex(input.requestText)}`;
    expect(researcherBrief).toMatchObject({
      brief_version: "1.1",
      task_id: "T-research",
      run_id: input.runId,
      role: "researcher",
      phase: "research",
      goal: "Research the approach",
      scope: ["src/app.ts"],
      constraints: [...input.constraints],
      spec_ref: expectedSpecRef,
      worktree: researcherWorktree,
      base_commit: base,
      temp_dir: advisoryDir,
      requires: input.requires,
      risk: "low",
      profile: "1m",
      constraint_epoch: 0,
      attempt: 1,
      model_resolution: {
        role: "researcher",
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
        external_dirs: [advisoryDir],
      },
      expected_output: "research_handoff_v1.1",
    });
    expect(researcherBrief["non_goals"]).toEqual(
      expect.arrayContaining([
        "Modify repository files, tests, or artifacts.",
        "Commit or push changes.",
      ]),
    );
    for (const forbidden of [
      "baseline_test_ref",
      "gate_ref",
      "prior_findings",
      "acceptance_criteria",
      "allowed_paths",
      "commands",
      "known_base_failures",
      "artifacts",
    ]) {
      expect(forbidden in researcherBrief).toBe(false);
    }
    expect(existsSync(path.join(advisoryDir, "brief.json"))).toBe(true);
    expect(git(researcherWorktree, "rev-parse", "HEAD")).toBe(base);
    expect(git(researcherWorktree, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
    expect(
      gitStatus(
        repo,
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/heads/harness/task/${input.runId}/T-research`,
      ),
    ).not.toBe(0);

    const artifacts = ArtifactStore.open(storeRoot(repo));
    const handoffStat = artifacts.stat(advisory.handoffRef);
    expect(handoffStat).toMatchObject({
      kind: "report",
      media_type: "application/json",
      producer: "researcher",
      run_id: input.runId,
      task_id: "T-research",
    });
    expect(advisory.handoffRef).toBe(`artifact://sha256/${handoffStat.sha256}`);
    expect(new TextDecoder().decode(artifacts.get(advisory.handoffRef))).toBe(
      JSON.stringify(researcherRecord!),
    );

    const builderBrief = roleFake.briefs[1]!;
    expect(validateBrief(builderBrief)).toEqual([]);
    expect(builderBrief).toMatchObject({
      role: "builder",
      task_id: "T-code",
      base_commit: base,
    });
    const builderArtifacts = builderBrief["artifacts"] as Array<{
      path: string;
      sha256: string;
      kind: string;
      description: string;
    }>;
    expect(builderArtifacts).toEqual([
      {
        path: advisory.handoffRef,
        sha256: handoffStat.sha256,
        kind: "report",
        description: "Handoff from T-research (researcher)",
      },
    ]);
  });

  test("A1/A4: architect-only plan closes DONE via D-03b without integration branch or worktree", async () => {
    const root = tempRoot();
    const { repo, base } = initRepo(root);
    const decideFake = fakeDecide({
      planTasks: [
        {
          id: "T-design",
          title: "Design the module boundary",
          role: "architect",
          deps: [],
          acceptance: ["design decision recorded"],
          paths: ["src/app.ts"],
        },
      ],
    });
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "architect") return architectHandoff(brief);
      throw new Error(`unexpected role ${request.role}`);
    });
    const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-advisory-architect-only",
    });
    const before = mainState(repo);

    const result = await runFeature(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(result.tasks).toEqual([]);
    expect(result.advisories).toHaveLength(1);
    expect(result.advisories[0]).toMatchObject({
      taskId: "T-design",
      role: "architect",
    });
    expect(result.advisories[0]?.handoffRef).toMatch(
      /^artifact:\/\/sha256\/[a-f0-9]{64}$/,
    );
    expect(result.landedCommit).toBeUndefined();
    expect(result.integrationRef).toBeUndefined();
    expect(result.gateTree).toBeUndefined();
    expect(mainState(repo)).toEqual(before);

    const pid = projectId(repo);
    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const advisoryDir = path.join(
      runDirPath,
      "tasks",
      "T-design",
      "advisory-1",
    );
    const architectWorktree = path.join(
      input.worktreeRoot,
      pid,
      "tasks",
      input.runId,
      "T-design",
    );
    expect(git(architectWorktree, "rev-parse", "HEAD")).toBe(base);
    expect(git(architectWorktree, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
    expect(
      gitStatus(
        repo,
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/heads/harness/task/${input.runId}/T-design`,
      ),
    ).not.toBe(0);
    expect(
      gitStatus(repo, "rev-parse", "--verify", "--quiet", "refs/heads/harness/integration"),
    ).not.toBe(0);
    expect(existsSync(path.join(input.worktreeRoot, pid, "integration"))).toBe(false);

    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const state = replay(input.runId, events);
    expect(state.state).toBe("DONE");
    expect(state.outcome).toBe("done");
    const entered = stateEnteredEvents(events);
    expect(entered.map((event) => event.state)).toEqual([
      "INTAKE",
      "TRIAGE",
      "PROFILE",
      "PLAN",
      "DISPATCH",
      "ADVISORY",
      "DISPATCH",
      "DONE",
    ]);
    const closing = entered[entered.length - 1]!;
    expect({
      from: closing.from,
      to: closing.state,
      event: closing.event,
      guard: closing.guard,
      actor: closing.actor,
    }).toEqual({
      from: "DISPATCH",
      to: "DONE",
      event: "no_task_ready",
      guard: "all_tasks_done_no_integration_pending",
      actor: "driver",
    });
    expect(state.last_transition).toEqual({
      from: "DISPATCH",
      to: "DONE",
      event: "no_task_ready",
      guard: "all_tasks_done_no_integration_pending",
      actor: "driver",
    });
    expect(eventsOfType(events, "run_finished").map((event) => event.outcome)).toEqual([
      "done",
    ]);

    expect(roleFake.calls.map((call) => call.role)).toEqual(["architect"]);
    const brief = roleFake.briefs[0]!;
    expect(validateBrief(brief)).toEqual([]);
    expect(brief).toMatchObject({
      role: "architect",
      phase: "design",
      goal: "Design the module boundary",
      expected_output: "design_handoff_v1.1",
      worktree: architectWorktree,
      base_commit: base,
      temp_dir: advisoryDir,
      scope: ["src/app.ts"],
      model_resolution: {
        role: "architect",
        tier: "lead",
        provider: "strata",
        model: input.model,
      },
      permission_profile: {
        read: "repo",
        write: "temp_dir",
        shell: "none",
        network: "none",
        secrets: "deny",
        external_dirs: [advisoryDir],
      },
    });
    expect(roleFake.calls[0]!.message).toBe(
      `Read the task brief at ${path.join(advisoryDir, "brief.json")} and follow it. ` +
        `Write your Architect handoff JSON to ${path.join(advisoryDir, "handoff.json")}. ` +
        `It must validate against ${path.join(coreDir, "schemas", "handoff.v1.1.json")} ` +
        `(with ${path.join(coreDir, "schemas", "common.v1.json")}); ` +
        `an example is at ${path.join(coreDir, "examples", "architect-handoff.valid.json")}. ` +
        `Do not modify files and do not commit.`,
    );

    const artifacts = ArtifactStore.open(storeRoot(repo));
    expect(artifacts.stat(result.advisories[0]!.handoffRef)).toMatchObject({
      kind: "report",
      media_type: "application/json",
      producer: "architect",
      run_id: input.runId,
      task_id: "T-design",
    });
  });

  test("A3: chained read-only tasks pass the researcher handoff to the dependent architect", async () => {
    const root = tempRoot();
    const { base, repo } = initRepo(root);
    const decideFake = fakeDecide({
      planTasks: [
        {
          id: "T-arch",
          title: "Design from research",
          role: "architect",
          deps: ["T-research"],
          acceptance: ["design ready"],
          paths: ["src/app.ts"],
        },
        {
          id: "T-research",
          title: "Research the code",
          role: "researcher",
          deps: [],
          acceptance: ["research ready"],
          paths: ["src/app.ts"],
        },
      ],
    });
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "researcher") return researcherHandoff(brief);
      if (request.role === "architect") return architectHandoff(brief);
      throw new Error(`unexpected role ${request.role}`);
    });
    const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-advisory-chained",
    });
    const before = mainState(repo);

    const result = await runFeature(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(result.tasks).toEqual([]);
    expect(result.advisories.map((entry) => ({
      taskId: entry.taskId,
      role: entry.role,
    }))).toEqual([
      { taskId: "T-research", role: "researcher" },
      { taskId: "T-arch", role: "architect" },
    ]);
    expect(mainState(repo)).toEqual(before);

    expect(roleFake.calls.map((call) => call.role)).toEqual(["researcher", "architect"]);
    const researcherBrief = roleFake.briefs[0]!;
    const architectBrief = roleFake.briefs[1]!;
    expect(validateBrief(researcherBrief)).toEqual([]);
    expect(validateBrief(architectBrief)).toEqual([]);
    expect("artifacts" in researcherBrief).toBe(false);
    expect(architectBrief).toMatchObject({ base_commit: base });
    const artifacts = ArtifactStore.open(storeRoot(repo));
    const researcherRef = result.advisories[0]!.handoffRef;
    const researcherStat = artifacts.stat(researcherRef);
    expect(architectBrief["artifacts"]).toEqual([
      {
        path: researcherRef,
        sha256: researcherStat.sha256,
        kind: "report",
        description: "Handoff from T-research (researcher)",
      },
    ]);
    expect(
      gitStatus(repo, "rev-parse", "--verify", "--quiet", "refs/heads/harness/integration"),
    ).not.toBe(0);

    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const entered = stateEnteredEvents(events);
    const advisoryReturns = entered.filter(
      (event) =>
        event.from === "ADVISORY" &&
        event.state === "DISPATCH" &&
        event.event === "worker_handoff" &&
        event.guard === "handoff_done_valid",
    );
    expect(advisoryReturns.map((event) => event.task_id)).toEqual([
      "T-research",
      "T-arch",
    ]);
  });

  test("A3/A4: builder handoff artifact flows to a dependent researcher at the landed commit", async () => {
    const root = tempRoot();
    const { repo, base } = initRepo(root);
    const decideFake = fakeDecide({
      planTasks: [
        {
          id: "T-code",
          title: "Create the built marker file",
          role: "builder",
          deps: [],
          acceptance: ["built.txt exists with built content", "the gate passes"],
          paths: ["built.txt"],
        },
        {
          id: "T-review",
          title: "Review the landed change",
          role: "researcher",
          deps: ["T-code"],
          acceptance: ["review findings recorded"],
          paths: ["built.txt"],
        },
      ],
    });
    let builderRecord: Record<string, unknown> | undefined;
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "builder") {
        writeFileSync(path.join(request.worktree, "built.txt"), "built by fake\n");
        builderRecord = builderHandoff(brief);
        return builderRecord;
      }
      if (request.role === "verifier") return verifierHandoff(brief);
      if (request.role === "researcher") return researcherHandoff(brief);
      throw new Error(`unexpected role ${request.role}`);
    });
    const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-advisory-builder-then-research",
    });
    const before = mainState(repo);

    const result = await runFeature(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(result.tasks).toHaveLength(1);
    const landed = result.tasks[0]!;
    expect(landed.taskId).toBe("T-code");
    expect(result.landedCommit).toBe(landed.landedCommit);
    expect(result.gateTree).toBe(landed.gateTree);
    expect(result.integrationRef).toBe("refs/heads/harness/integration");
    expect(result.advisories).toHaveLength(1);
    expect(result.advisories[0]).toMatchObject({
      taskId: "T-review",
      role: "researcher",
    });
    expect(mainState(repo)).toEqual(before);

    const pid = projectId(repo);
    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const reviewWorktree = path.join(
      input.worktreeRoot,
      pid,
      "tasks",
      input.runId,
      "T-review",
    );
    expect(roleFake.calls.map((call) => call.role)).toEqual([
      "builder",
      "verifier",
      "researcher",
    ]);
    const reviewBrief = roleFake.briefs[2]!;
    expect(validateBrief(reviewBrief)).toEqual([]);
    expect(reviewBrief).toMatchObject({
      role: "researcher",
      task_id: "T-review",
      base_commit: landed.landedCommit,
      worktree: reviewWorktree,
    });
    expect(git(reviewWorktree, "rev-parse", "HEAD")).toBe(landed.landedCommit);
    expect(git(reviewWorktree, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
    expect(
      gitStatus(
        repo,
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/heads/harness/task/${input.runId}/T-review`,
      ),
    ).not.toBe(0);

    const artifacts = ArtifactStore.open(storeRoot(repo));
    const reviewArtifacts = reviewBrief["artifacts"] as Array<{
      path: string;
      sha256: string;
      kind: string;
      description: string;
    }>;
    expect(reviewArtifacts).toHaveLength(1);
    const entry = reviewArtifacts[0]!;
    const builderStat = artifacts.stat(entry.path);
    expect(entry).toEqual({
      path: `artifact://sha256/${builderStat.sha256}`,
      sha256: builderStat.sha256,
      kind: "report",
      description: "Handoff from T-code (builder)",
    });
    expect(builderStat).toMatchObject({
      kind: "report",
      media_type: "application/json",
      producer: "builder",
      run_id: input.runId,
      task_id: "T-code",
    });
    expect(new TextDecoder().decode(artifacts.get(entry.path))).toBe(
      JSON.stringify(builderRecord!),
    );

    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    expect(
      eventsOfType(events, "task_dispatched").map((event) => ({
        task_id: event.task_id,
        role: event.role,
      })),
    ).toEqual([
      { task_id: "T-code", role: "builder" },
      { task_id: "T-review", role: "researcher" },
    ]);
  });

  test("A2: invalid read-only handoff retries once via A-02 and then succeeds", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const decideFake = fakeDecide({
      planTasks: [
        {
          id: "T-1",
          title: "Investigate retry behavior",
          role: "researcher",
          deps: [],
          acceptance: ["research complete"],
          paths: ["src/app.ts"],
        },
      ],
    });
    let researcherCalls = 0;
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role !== "researcher") throw new Error("unexpected role");
      researcherCalls += 1;
      if (researcherCalls === 1) return { bad: true };
      return researcherHandoff(brief);
    });
    const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-advisory-schema-retry",
    });

    const result = await runFeature(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(result.advisories).toHaveLength(1);

    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const advisoryDir = path.join(runDirPath, "tasks", "T-1", "advisory-1");
    expect(roleFake.calls).toHaveLength(2);
    const first = roleFake.calls[0]!;
    const second = roleFake.calls[1]!;
    expect(first.role).toBe("researcher");
    expect(second.role).toBe("researcher");
    expect(second.worktree).toBe(first.worktree);
    expect(second.tempDir).toBe(first.tempDir);
    expect(second.briefPath).toBe(first.briefPath);
    expect(second.handoffPath).toBe(first.handoffPath);
    expect(second.tempDir).toBe(advisoryDir);
    expect(second.message).toContain("The previous Researcher handoff was invalid");
    expect(second.message).toContain("handoff_version");
    expect(second.message).toContain(first.briefPath);
    expect(second.message).toContain(first.handoffPath);
    expect(second.message).toContain(
      path.join(coreDir, "schemas", "handoff.v1.1.json"),
    );
    expect(second.message).toContain(
      path.join(coreDir, "schemas", "common.v1.json"),
    );
    expect(second.message).toContain(
      path.join(coreDir, "examples", "researcher-handoff.valid.json"),
    );
    expect(second.message).toContain("Do not modify files and do not commit.");
    expect(existsSync(path.join(advisoryDir, "handoff.invalid-1.json"))).toBe(true);
    expect(readJson(path.join(advisoryDir, "handoff.invalid-1.json"))).toEqual({
      bad: true,
    });
    expect(existsSync(path.join(advisoryDir, "handoff.invalid-2.json"))).toBe(false);

    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const state = replay(input.runId, events);
    expect(state.state).toBe("DONE");
    expect(state.outcome).toBe("done");
    const entered = stateEnteredEvents(events);
    expect(
      entered.some(
        (event) =>
          event.from === "ADVISORY" &&
          event.state === "ADVISORY" &&
          event.event === "handoff_invalid" &&
          event.guard === "handoff_invalid_lt_2" &&
          event.task_id === "T-1",
      ),
    ).toBe(true);
    expect(eventsOfType(events, "task_dispatched")).toHaveLength(1);
    expect(
      eventsOfType(events, "handoff_received").map((event) => event.status),
    ).toEqual(["done"]);
  });

  test("A2: exhausted invalid read-only handoffs escalate via A-03", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const decideFake = fakeDecide({
      planTasks: [
        {
          id: "T-1",
          title: "Investigate retry behavior",
          role: "researcher",
          deps: [],
          acceptance: ["research complete"],
          paths: ["src/app.ts"],
        },
      ],
    });
    const roleFake = fakeRunRole(() => ({ bad: true }));
    const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-advisory-schema-exhaust",
    });
    const before = mainState(repo);

    const result = await runFeature(input);
    expect(result.outcome).toBe("escalated");
    expect(result.finalState).toBe("ESCALATE");
    expect(result.taskId).toBe("T-1");
    expect(result.tasks).toEqual([]);
    expect(result.advisories).toEqual([]);
    expect(result.landedCommit).toBeUndefined();
    expect(result.integrationRef).toBeUndefined();
    expect(result.gateTree).toBeUndefined();
    expect(mainState(repo)).toEqual(before);

    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const advisoryDir = path.join(runDirPath, "tasks", "T-1", "advisory-1");
    expect(roleFake.calls).toHaveLength(3);
    expect(roleFake.calls.every((call) => call.tempDir === advisoryDir)).toBe(true);
    expect(roleFake.calls.every((call) => call.briefPath === roleFake.calls[0]!.briefPath)).toBe(
      true,
    );
    expect(
      roleFake.calls.every((call) => call.handoffPath === roleFake.calls[0]!.handoffPath),
    ).toBe(true);
    for (const call of roleFake.calls.slice(1)) {
      expect(call.message).toContain("The previous Researcher handoff was invalid");
    }
    for (const file of [
      "handoff.invalid-1.json",
      "handoff.invalid-2.json",
      "handoff.invalid-3.json",
    ]) {
      expect(existsSync(path.join(advisoryDir, file))).toBe(true);
    }

    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const state = replay(input.runId, events);
    expect(state.state).toBe("ESCALATE");
    expect(state.outcome).toBeNull();
    expect(state.last_transition).toEqual({
      from: "ADVISORY",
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
          event.from === "ADVISORY" &&
          event.state === "ADVISORY" &&
          event.event === "handoff_invalid" &&
          event.guard === "handoff_invalid_lt_2",
      ),
    ).toHaveLength(2);
    expect(
      entered.filter(
        (event) =>
          event.from === "ADVISORY" &&
          event.state === "ESCALATE" &&
          event.event === "handoff_invalid" &&
          event.guard === "handoff_invalid_gte_2",
      ),
    ).toHaveLength(1);
    expect(events.some((event) => event.type === "run_finished")).toBe(false);
    expect(eventsOfType(events, "task_dispatched")).toHaveLength(1);
    expect(eventsOfType(events, "handoff_received")).toHaveLength(0);
    expect(
      gitStatus(repo, "rev-parse", "--verify", "--quiet", "refs/heads/harness/integration"),
    ).not.toBe(0);
  });

  test("A1: valid blocked read-only handoff throws DriverError in ADVISORY without transition", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const decideFake = fakeDecide({
      planTasks: [
        {
          id: "T-1",
          title: "Investigate blocked scope",
          role: "researcher",
          deps: [],
          acceptance: ["research complete"],
          paths: ["src/app.ts"],
        },
      ],
    });
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role !== "researcher") throw new Error("unexpected role");
      return researcherHandoff(brief, {
        status: "blocked",
        blocked_reason: "scope",
        next: "escalate",
      });
    });
    const input = featureInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-advisory-blocked",
    });
    const before = mainState(repo);

    let thrown: unknown;
    try {
      await runFeature(input);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DriverError);
    expect((thrown as Error).message).toContain("blocked");
    expect(mainState(repo)).toEqual(before);

    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const state = replay(input.runId, events);
    expect(state.state).toBe("ADVISORY");
    expect(state.outcome).toBeNull();
    expect(state.last_transition).toEqual({
      from: "DISPATCH",
      to: "ADVISORY",
      event: "task_ready",
      guard: "task_advisory_ready",
      actor: "driver",
      task_id: "T-1",
    });
    expect(
      eventsOfType(events, "handoff_received").map((event) => ({
        task_id: event.task_id,
        status: event.status,
      })),
    ).toEqual([{ task_id: "T-1", status: "blocked" }]);
    expect(
      stateEnteredEvents(events).some((event) => event.from === "ADVISORY"),
    ).toBe(false);
    expect(events.some((event) => event.type === "run_finished")).toBe(false);
    expect(eventsOfType(events, "gate_sealed")).toHaveLength(0);
    expect(eventsOfType(events, "verify_verdict")).toHaveLength(0);
    expect(
      gitStatus(repo, "rev-parse", "--verify", "--quiet", "refs/heads/harness/integration"),
    ).not.toBe(0);
  });
});

describe("runBugfix advisory tasks", () => {
  test("A3/A4: bugfix mixed plan runs researcher via ADVISORY and passes its artifact to the repro builder brief", async () => {
    const root = tempRoot();
    const { repo, base } = initRepo(root, { "src/bug.txt": "broken\n" });
    const decideFake = fakeDecide({
      planTasks: [
        {
          id: "T-fix",
          title: "Fix the broken bug marker",
          role: "builder",
          deps: ["T-research"],
          acceptance: ["src/bug.txt says fixed and the reproduction test passes"],
          paths: ["src/bug.txt", "tests/repro.sh"],
        },
        {
          id: "T-research",
          title: "Research the bug",
          role: "researcher",
          deps: [],
          acceptance: ["research complete"],
          paths: ["src/bug.txt"],
        },
      ],
    });
    let researcherRecord: Record<string, unknown> | undefined;
    const roleFake = fakeRunRole((request, brief) => {
      if (request.role === "researcher") {
        researcherRecord = researcherHandoff(brief);
        return researcherRecord;
      }
      if (request.role === "builder") {
        if (isReproBrief(brief)) {
          writeRepoFile(
            request.worktree,
            "tests/repro.sh",
            "grep -qx fixed src/bug.txt\n",
          );
          return builderHandoff(brief);
        }
        writeRepoFile(request.worktree, "src/bug.txt", "fixed\n");
        return builderHandoff(brief);
      }
      if (request.role === "verifier") return verifierHandoff(brief);
      throw new Error(`unexpected role ${request.role}`);
    });
    const input = bugfixInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-advisory-bugfix-mixed",
    });
    const before = mainState(repo);

    const result = await runBugfix(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(result.tasks).toHaveLength(1);
    expect(result.tasks[0]?.taskId).toBe("T-fix");
    expect(result.advisories).toHaveLength(1);
    expect(result.advisories[0]).toMatchObject({
      taskId: "T-research",
      role: "researcher",
    });
    expect(mainState(repo)).toEqual(before);

    expect(roleFake.calls.map((call) => call.role)).toEqual([
      "researcher",
      "builder",
      "builder",
      "verifier",
    ]);
    const researcherBrief = roleFake.briefs[0]!;
    const reproBrief = roleFake.briefs[1]!;
    const buildBrief = roleFake.briefs[2]!;
    expect(validateBrief(researcherBrief)).toEqual([]);
    expect(validateBrief(reproBrief)).toEqual([]);
    expect(validateBrief(buildBrief)).toEqual([]);
    expect(isReproBrief(reproBrief)).toBe(true);
    expect(isReproBrief(buildBrief)).toBe(false);
    expect(researcherBrief).toMatchObject({
      role: "researcher",
      base_commit: base,
    });
    expect(buildBrief).toMatchObject({
      role: "builder",
      task_id: "T-fix",
      base_commit: base,
    });

    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const taskDir = path.join(runDirPath, "tasks", "T-fix");
    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    expect(
      eventsOfType(events, "reproduce_dispatched").map((event) => ({
        task_id: event.task_id,
        attempt: event.attempt,
      })),
    ).toEqual([{ task_id: "T-fix", attempt: 1 }]);
    expect(
      eventsOfType(events, "reproduce_dispatched").filter(
        (event) => event.task_id === "T-research",
      ),
    ).toHaveLength(0);
    const entered = stateEnteredEvents(events);
    expect(
      entered.some(
        (event) =>
          event.from === "DISPATCH" &&
          event.state === "ADVISORY" &&
          event.event === "task_ready" &&
          event.guard === "task_advisory_ready" &&
          event.task_id === "T-research",
      ),
    ).toBe(true);

    const researcherRef = result.advisories[0]!.handoffRef;
    const artifacts = ArtifactStore.open(storeRoot(repo));
    const researcherStat = artifacts.stat(researcherRef);
    expect(new TextDecoder().decode(artifacts.get(researcherRef))).toBe(
      JSON.stringify(researcherRecord!),
    );
    const reproLogRef = artifactRefForFile(path.join(taskDir, "repro-1.log"));
    const reproSealRef = artifactRefForFile(path.join(taskDir, "repro-1.seal.json"));
    const buildArtifacts = buildBrief["artifacts"] as Array<{
      path: string;
      sha256: string;
      kind: string;
      description?: string;
    }>;
    expect(buildArtifacts.map((entry) => entry.path).sort()).toEqual(
      [researcherRef, reproLogRef, reproSealRef].sort(),
    );
    expect(buildArtifacts.find((entry) => entry.path === researcherRef)).toEqual({
      path: researcherRef,
      sha256: researcherStat.sha256,
      kind: "report",
      description: "Handoff from T-research (researcher)",
    });
    expect(buildArtifacts.find((entry) => entry.path === reproLogRef)?.kind).toBe(
      "log",
    );
    expect(buildArtifacts.find((entry) => entry.path === reproSealRef)?.kind).toBe(
      "report",
    );
  });
});
