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
import { validateBrief } from "../src/brief/validate";
import {
  type ClarifyChannel,
  type ClarifyQuestion,
  type ClarifyResponse,
  type ClarifyTarget,
} from "../src/driver/clarify";
import {
  extractAmbiguityTarget,
  runClarifyFlow,
  type ClarifyFlowOptions,
} from "../src/driver/clarify-flow";
import { runBugfix, runFeature } from "../src/driver/feature";
import {
  DriverError,
  runDirect,
  type DecideFn,
  type DecideRequest,
  type DirectRunInput,
  type RoleRunRequest,
  type RunRoleFn,
} from "../src/driver/run";
import type { FsmEvent, FsmState, TransitionContext } from "../src/fsm/types";
import type { LedgerEvent } from "../src/ledger/events";
import { readEvents } from "../src/ledger/log";
import { replay } from "../src/ledger/replay";
import { projectId, storeRoot } from "../src/store/paths";

const coreDir = path.resolve(import.meta.dir, "..", "core");
const tempRoots: string[] = [];

function tempRoot(prefix = "harness-driver-clarify-"): string {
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

const QUESTION_SCOPE: ClarifyQuestion = {
  id: "scope",
  text: "Which paths may change?",
  default: "src/",
  impact: "Determines the review scope.",
};

const QUESTION_TESTS: ClarifyQuestion = {
  id: "tests",
  text: "Should new tests be added?",
  default: "yes",
  impact: "Controls the gate work.",
};

const PLAN_TASK = {
  id: "T-1",
  title: "Create the built marker file",
  role: "builder",
  deps: [],
  acceptance: ["built.txt exists with built content", "the gate passes"],
  paths: ["built.txt"],
};

const BUG_TASK = {
  id: "T-1",
  title: "Fix the broken bug marker",
  role: "builder",
  deps: [],
  acceptance: ["src/bug.txt says fixed and the reproduction test passes"],
  paths: ["src/bug.txt", "tests/repro.sh"],
};

function triageDecision(
  target: ClarifyTarget,
  taskClass: "feature" | "bugfix" = "feature",
): Record<string, unknown> {
  return {
    mode: "solo",
    task_class: taskClass,
    risk: "low",
    required_roles: ["builder"],
    profile: "1m",
    ambiguity_target: target,
    constraint_epoch: 0,
  };
}

interface FakeDecideConfig {
  triageTarget?: ClarifyTarget;
  triageDecision?: unknown;
  clarifyDecisions?: unknown[];
  onClarify?: (event: Record<string, unknown>, index: number) => unknown;
  planTasks?: unknown[];
}

interface FakeDecideResult {
  decide: DecideFn;
  calls: DecideRequest[];
  results: Array<{
    decision: unknown;
    decisionRef: string;
    conversationSeq: number;
  }>;
}

function fakeDecide(config: FakeDecideConfig = {}): FakeDecideResult {
  const calls: DecideRequest[] = [];
  const results: FakeDecideResult["results"] = [];
  let clarifyIndex = 0;

  const decide: DecideFn = async (request) => {
    calls.push(request);
    let decision: unknown;
    if (request.kind === "triage") {
      decision =
        config.triageDecision ?? triageDecision(config.triageTarget ?? "high");
    } else if (request.kind === "clarify") {
      if (config.onClarify !== undefined) {
        decision = config.onClarify(
          request.event as Record<string, unknown>,
          clarifyIndex,
        );
      } else {
        const queue = config.clarifyDecisions ?? [];
        if (clarifyIndex >= queue.length) {
          throw new Error("fake decide: clarify decisions exhausted");
        }
        decision = queue[clarifyIndex];
      }
      clarifyIndex += 1;
    } else if (request.kind === "plan") {
      decision = {
        tasks: config.planTasks ?? [PLAN_TASK],
        profile: "1m",
        constraint_epoch: 0,
      };
    } else {
      const event = request.event as Record<string, unknown>;
      decision = {
        task_id: event["task_id"],
        prior_findings: event["prior_findings"],
        strategy: "Fix the reported blockers",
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
    const result = {
      decision,
      decisionRef: stat.ref,
      conversationSeq: entry.seq,
    };
    results.push(result);
    return result;
  };
  return { decide, calls, results };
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

function verifierHandoff(brief: Record<string, unknown>): Record<string, unknown> {
  const acceptance = brief["acceptance_criteria"] as Array<{ id: string }>;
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
    next: "integrate",
    constraint_epoch: brief["constraint_epoch"],
    model_resolution: brief["model_resolution"],
    permission_profile: brief["permission_profile"],
    attempt: brief["attempt"],
    verdict: "pass",
    criteria: acceptance.map((criterion) => ({
      criterion_id: criterion.id,
      status: "pass",
      evidence_ref: "artifact://sha256/" + "e".repeat(64),
    })),
    findings: [],
    gates: [],
    residual_risk: [],
    recommendation: "integrate",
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

function makeInput(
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
    runId: "run-clarify",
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
  return makeInput(root, repo, decide, runRole, {
    runId: "run-bugfix-clarify",
    goal: "Fix the broken bug marker so the reproduction test passes",
    requestText:
      "Fix src/bug.txt so the reproduction test in tests/repro.sh passes.\n",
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
    ...overrides,
  });
}

interface FakeChannel {
  channel: ClarifyChannel;
  asks: Array<{
    target: ClarifyTarget;
    questions: readonly ClarifyQuestion[];
  }>;
}

function fakeChannel(
  responses:
    | ClarifyResponse[]
    | ((
        input: {
          target: ClarifyTarget;
          questions: readonly ClarifyQuestion[];
        },
      ) => ClarifyResponse | Promise<ClarifyResponse>),
): FakeChannel {
  const asks: FakeChannel["asks"] = [];
  let next = 0;
  const channel: ClarifyChannel = {
    async ask(input) {
      asks.push({ target: input.target, questions: input.questions });
      if (typeof responses === "function") return await responses(input);
      const response = responses[next];
      next += 1;
      if (response === undefined) {
        throw new Error("fake clarify channel exhausted");
      }
      return response;
    },
  };
  return { channel, asks };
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

function transitionRows(events: readonly LedgerEvent[]) {
  return stateEnteredEvents(events)
    .slice(1)
    .map((event) => ({
      from: event.from,
      to: event.state,
      event: event.event,
      guard: event.guard,
      actor: event.actor,
    }));
}

function statesIn(events: readonly LedgerEvent[]): string[] {
  return stateEnteredEvents(events).map((event) => event.state);
}

type ClarifyContext = NonNullable<TransitionContext["clarify"]>;

async function expectDriverError(
  promise: Promise<unknown>,
  step?: string,
): Promise<DriverError> {
  let thrown: unknown;
  try {
    await promise;
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(DriverError);
  const error = thrown as DriverError;
  if (step !== undefined) expect(error.step).toBe(step);
  return error;
}

describe("extractAmbiguityTarget", () => {
  test("reads low, medium and high from a triage decision", () => {
    expect(extractAmbiguityTarget({ ambiguity_target: "low" })).toBe("low");
    expect(extractAmbiguityTarget({ ambiguity_target: "medium" })).toBe("medium");
    expect(extractAmbiguityTarget({ ambiguity_target: "high" })).toBe("high");
  });

  test("fails closed with a triage DriverError for malformed decisions", () => {
    const cases: unknown[] = [
      null,
      undefined,
      [],
      "high",
      {},
      { ambiguity_target: "critical" },
      { ambiguity_target: "" },
      { ambiguity_target: 42 },
      { ambiguity_target: null },
    ];
    for (const value of cases) {
      let thrown: unknown;
      try {
        extractAmbiguityTarget(value);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(DriverError);
      expect((thrown as DriverError).step).toBe("triage");
    }
  });
});

interface FlowHarness {
  promise: Promise<unknown>;
  transitions: Array<{ event: FsmEvent; clarify: ClarifyContext }>;
  increments: number[];
}

function flowHarness(
  decisionOrDecide:
    | unknown
    | ((event: Record<string, unknown>) => unknown | Promise<unknown>),
  options: {
    channel?: ClarifyChannel;
    omitChannel?: boolean;
    target?: ClarifyTarget;
    constraintEpoch?: number;
  } = {},
): FlowHarness {
  const transitions: FlowHarness["transitions"] = [];
  const increments: number[] = [];
  let decideClarify: (event: Record<string, unknown>) => Promise<unknown>;
  if (typeof decisionOrDecide === "function") {
    const decide = decisionOrDecide as (
      event: Record<string, unknown>,
    ) => unknown | Promise<unknown>;
    decideClarify = async (event) => await decide(event);
  } else {
    decideClarify = async () => decisionOrDecide;
  }
  const base = {
    goal: "clarify goal",
    specRef: "artifact://sha256/spec",
    target: options.target ?? "low",
    constraintEpoch: options.constraintEpoch ?? 0,
    decideClarify,
    transition: (event: FsmEvent, clarify: ClarifyContext) => {
      transitions.push({ event, clarify });
    },
    onEpochIncrement: (epoch: number) => {
      increments.push(epoch);
    },
  } satisfies Omit<ClarifyFlowOptions, "channel">;
  const flowOptions: ClarifyFlowOptions = options.omitChannel
    ? base
    : {
        ...base,
        channel:
          options.channel ??
          ({
            async ask() {
              throw new Error("unexpected clarify ask");
            },
          } satisfies ClarifyChannel),
      };
  return {
    promise: runClarifyFlow(flowOptions),
    transitions,
    increments,
  };
}

describe("runClarifyFlow validation", () => {
  test("fails closed on malformed decisions and non-converged empty questions", async () => {
    const fourQuestions: ClarifyQuestion[] = [
      { id: "q1", text: "t1", default: "d1", impact: "i1" },
      { id: "q2", text: "t2", default: "d2", impact: "i2" },
      { id: "q3", text: "t3", default: "d3", impact: "i3" },
      { id: "q4", text: "t4", default: "d4", impact: "i4" },
    ];
    const cases: Array<{ name: string; decision: unknown }> = [
      { name: "null", decision: null },
      { name: "array", decision: [] },
      { name: "missing target", decision: { questions: [QUESTION_SCOPE], assumptions: [], converged: false } },
      { name: "invalid target", decision: { target: "critical", questions: [QUESTION_SCOPE], assumptions: [], converged: false } },
      { name: "non-boolean converged", decision: { target: "low", questions: [QUESTION_SCOPE], assumptions: [], converged: "yes" } },
      { name: "missing converged", decision: { target: "low", questions: [QUESTION_SCOPE], assumptions: [] } },
      { name: "non-array assumptions", decision: { target: "low", questions: [QUESTION_SCOPE], assumptions: "none", converged: false } },
      { name: "non-string assumption", decision: { target: "low", questions: [QUESTION_SCOPE], assumptions: ["ok", 42], converged: false } },
      { name: "non-array questions", decision: { target: "low", questions: {}, assumptions: [], converged: false } },
      { name: "too many questions", decision: { target: "low", questions: fourQuestions, assumptions: [], converged: false } },
      { name: "empty question id", decision: { target: "low", questions: [{ ...QUESTION_SCOPE, id: "" }], assumptions: [], converged: false } },
      { name: "non-string question text", decision: { target: "low", questions: [{ ...QUESTION_SCOPE, text: 42 }], assumptions: [], converged: false } },
      { name: "empty default", decision: { target: "low", questions: [{ ...QUESTION_SCOPE, default: "" }], assumptions: [], converged: false } },
      { name: "missing impact", decision: { target: "low", questions: [{ id: "scope", text: "t", default: "d" }], assumptions: [], converged: false } },
      { name: "duplicate ids", decision: { target: "low", questions: [QUESTION_SCOPE, { ...QUESTION_SCOPE, text: "Another?" }], assumptions: [], converged: false } },
      { name: "unknown decision field", decision: { target: "low", questions: [QUESTION_SCOPE], assumptions: [], converged: false, extra: true } },
      { name: "unknown question field", decision: { target: "low", questions: [{ ...QUESTION_SCOPE, extra: true }], assumptions: [], converged: false } },
      { name: "non-converged with zero questions", decision: { target: "low", questions: [], assumptions: [], converged: false } },
    ];

    for (const entry of cases) {
      const harness = flowHarness(entry.decision);
      const error = await expectDriverError(harness.promise, "clarify");
      expect(error.message.length).toBeGreaterThan(0);
      expect(harness.transitions).toEqual([]);
      expect(harness.increments).toEqual([]);
    }
  });

  test("fails closed when questions are needed but no channel is configured", async () => {
    const harness = flowHarness(
      {
        target: "low",
        questions: [QUESTION_SCOPE],
        assumptions: [],
        converged: false,
      },
      { omitChannel: true },
    );
    const error = await expectDriverError(harness.promise, "clarify");
    expect(error.message.toLowerCase()).toContain("channel");
    expect(harness.transitions).toEqual([]);
    expect(harness.increments).toEqual([]);
  });

  test("fails closed on medium timeout while in AWAIT_USER", async () => {
    const channelFake = fakeChannel([{ kind: "timeout" }]);
    const harness = flowHarness(
      {
        target: "medium",
        questions: [QUESTION_SCOPE],
        assumptions: [],
        converged: false,
      },
      { channel: channelFake.channel },
    );
    const error = await expectDriverError(harness.promise, "clarify");
    expect(error.message.toLowerCase()).toContain("medium");
    expect(error.message.toLowerCase()).toContain("timeout");
    expect(harness.transitions.map((entry) => entry.event)).toEqual([
      "clarify_needed",
    ]);
    expect(harness.transitions[0]?.clarify.target as ClarifyTarget).toBe("medium");
    expect(channelFake.asks).toHaveLength(1);
    expect(harness.increments).toEqual([]);
  });
});

describe("Feature/Bugfix/Direct clarify integration", () => {
  test("A1/A2/A3: feature triage low runs CLARIFY/AWAIT_USER, increments epoch and completes", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const decideFake = fakeDecide({
      triageTarget: "low",
      clarifyDecisions: [
        {
          target: "low",
          questions: [QUESTION_SCOPE],
          assumptions: ["Initial assumption"],
          converged: false,
        },
        {
          target: "low",
          questions: [],
          assumptions: ["Use src scope"],
          converged: true,
        },
      ],
    });
    const roleFake = fakeRunRole();
    const channelFake = fakeChannel([
      { kind: "answered", answers: { scope: "src/" } },
    ]);
    const input = makeInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-clarify-answered",
      clarify: channelFake.channel,
    });
    const before = mainState(repo);

    const result = await runFeature(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(result.landedCommit).toBeDefined();
    expect(result.tasks).toHaveLength(1);
    expect(result.integrationRef).toBe("refs/heads/harness/integration");
    expect(mainState(repo)).toEqual(before);
    const landedCommit = result.landedCommit;
    if (landedCommit === undefined) throw new Error("expected a landed commit");
    expect(git(repo, "rev-parse", "refs/heads/harness/integration")).toBe(
      landedCommit,
    );

    const expectedSpecRef = `artifact://sha256/${sha256Hex(input.requestText)}`;
    expect(decideFake.calls.map((call) => call.kind)).toEqual([
      "triage",
      "clarify",
      "clarify",
      "plan",
    ]);
    const clarifyCalls = decideFake.calls.filter(
      (call) => call.kind === "clarify",
    );
    expect(clarifyCalls).toHaveLength(2);
    expect(clarifyCalls[0]?.event).toEqual({
      goal: input.goal,
      spec_ref: expectedSpecRef,
      target: "low",
      answers: [],
      assumptions: [],
      constraint_epoch: 0,
    });
    expect(clarifyCalls[1]?.event).toEqual({
      goal: input.goal,
      spec_ref: expectedSpecRef,
      target: "low",
      answers: [{ questions: [QUESTION_SCOPE], answers: { scope: "src/" } }],
      assumptions: ["Initial assumption"],
      constraint_epoch: 1,
    });
    expect(channelFake.asks).toEqual([
      { target: "low", questions: [QUESTION_SCOPE] },
    ]);

    expect(roleFake.calls.map((call) => call.role)).toEqual([
      "builder",
      "verifier",
    ]);
    expect(roleFake.briefs).toHaveLength(2);
    for (const brief of roleFake.briefs) {
      expect(validateBrief(brief)).toEqual([]);
      expect(brief["constraint_epoch"]).toBe(1);
    }

    const runDirPath = path.join(storeRoot(repo), "runs", input.runId);
    const events = readEvents(path.join(runDirPath, "events.jsonl"));
    const state = replay(input.runId, events);
    expect(state.state).toBe("DONE");
    expect(state.outcome).toBe("done");
    expect(state.constraint_epoch).toBe(1);
    expect(eventsOfType(events, "constraint_epoch_changed").map(
      (event) => event.constraint_epoch,
    )).toEqual([1]);

    const awaitIndex = events.findIndex(
      (event) =>
        event.type === "state_entered" &&
        event.state === "AWAIT_USER",
    );
    const epochIndex = events.findIndex(
      (event) => event.type === "constraint_epoch_changed",
    );
    const answerIndex = events.findIndex(
      (event) =>
        event.type === "state_entered" &&
        event.from === "AWAIT_USER" &&
        event.state === "CLARIFY",
    );
    expect(awaitIndex).toBeGreaterThan(-1);
    expect(epochIndex).toBeGreaterThan(awaitIndex);
    expect(epochIndex).toBeLessThan(answerIndex);

    expect(statesIn(events)).toEqual([
      "INTAKE",
      "TRIAGE",
      "PROFILE",
      "CLARIFY",
      "AWAIT_USER",
      "CLARIFY",
      "PLAN",
      "DISPATCH",
      "BUILD",
      "GATE",
      "VERIFY",
      "INTEGRATE",
      "DONE",
    ]);
    const rows = transitionRows(events);
    const profileIndex = rows.findIndex(
      (row) => row.from === "PROFILE" && row.to === "CLARIFY",
    );
    expect(rows[profileIndex]).toEqual({
      from: "PROFILE",
      to: "CLARIFY",
      event: "profile_ok",
      guard: "profile_matches_and_needs_clarify",
      actor: "driver",
    });
    expect(rows.slice(profileIndex, profileIndex + 4)).toEqual([
      {
        from: "PROFILE",
        to: "CLARIFY",
        event: "profile_ok",
        guard: "profile_matches_and_needs_clarify",
        actor: "driver",
      },
      {
        from: "CLARIFY",
        to: "AWAIT_USER",
        event: "clarify_needed",
        guard: "target_not_met",
        actor: "driver",
      },
      {
        from: "AWAIT_USER",
        to: "CLARIFY",
        event: "clarify_answer",
        guard: "answer_valid",
        actor: "driver",
      },
      {
        from: "CLARIFY",
        to: "PLAN",
        event: "clarify_converged",
        guard: "all_blocking_minima_met",
        actor: "driver",
      },
    ]);

    const decisionEvents = eventsOfType(events, "decision");
    expect(decisionEvents.map((event) => event.kind)).toEqual([
      "triage",
      "clarify",
      "clarify",
      "plan",
    ]);
    expect(
      decisionEvents.map((event) => ({
        kind: event.kind,
        decision_ref: event.decision_ref,
        conversation_seq: event.conversation_seq,
      })),
    ).toEqual(
      decideFake.results.map((result, index) => ({
        kind: decideFake.calls[index]!.kind,
        decision_ref: result.decisionRef,
        conversation_seq: result.conversationSeq,
      })),
    );
  });

  test("A1/A3: medium triage goes T-05a and a converged clarify decision plans without asking", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const decideFake = fakeDecide({
      triageTarget: "medium",
      clarifyDecisions: [
        {
          target: "medium",
          questions: [],
          assumptions: ["Medium assumption"],
          converged: true,
        },
      ],
    });
    const roleFake = fakeRunRole();
    const channelFake = fakeChannel([]);
    const input = makeInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-clarify-medium-converged",
      clarify: channelFake.channel,
    });

    const result = await runFeature(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(channelFake.asks).toEqual([]);
    expect(decideFake.calls.map((call) => call.kind)).toEqual([
      "triage",
      "clarify",
      "plan",
    ]);
    const expectedSpecRef = `artifact://sha256/${sha256Hex(input.requestText)}`;
    expect(
      decideFake.calls.find((call) => call.kind === "clarify")?.event,
    ).toEqual({
      goal: input.goal,
      spec_ref: expectedSpecRef,
      target: "medium",
      answers: [],
      assumptions: [],
      constraint_epoch: 0,
    });
    for (const brief of roleFake.briefs) {
      expect(validateBrief(brief)).toEqual([]);
      expect(brief["constraint_epoch"]).toBe(0);
    }

    const events = readEvents(
      path.join(storeRoot(repo), "runs", input.runId, "events.jsonl"),
    );
    const state = replay(input.runId, events);
    expect(state.state).toBe("DONE");
    expect(state.constraint_epoch).toBe(0);
    expect(eventsOfType(events, "constraint_epoch_changed")).toHaveLength(0);
    expect(statesIn(events)).toEqual([
      "INTAKE",
      "TRIAGE",
      "PROFILE",
      "CLARIFY",
      "PLAN",
      "DISPATCH",
      "BUILD",
      "GATE",
      "VERIFY",
      "INTEGRATE",
      "DONE",
    ]);
    const rows = transitionRows(events);
    expect(rows[2]).toEqual({
      from: "PROFILE",
      to: "CLARIFY",
      event: "profile_ok",
      guard: "profile_matches_and_needs_clarify",
      actor: "driver",
    });
    expect(rows[3]).toEqual({
      from: "CLARIFY",
      to: "PLAN",
      event: "clarify_converged",
      guard: "all_blocking_minima_met",
      actor: "driver",
    });
  });

  test("A2: high timeout goes C-04 AWAIT_USER -> PLAN without epoch change", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const decideFake = fakeDecide({
      triageTarget: "low",
      clarifyDecisions: [
        {
          target: "high",
          questions: [QUESTION_TESTS],
          assumptions: ["High target assumption"],
          converged: false,
        },
      ],
    });
    const roleFake = fakeRunRole();
    const channelFake = fakeChannel([{ kind: "timeout" }]);
    const input = makeInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-clarify-timeout-high",
      clarify: channelFake.channel,
    });

    const result = await runFeature(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(decideFake.calls.map((call) => call.kind)).toEqual([
      "triage",
      "clarify",
      "plan",
    ]);
    expect(channelFake.asks).toEqual([
      { target: "high", questions: [QUESTION_TESTS] },
    ]);
    for (const brief of roleFake.briefs) {
      expect(brief["constraint_epoch"]).toBe(0);
    }

    const events = readEvents(
      path.join(storeRoot(repo), "runs", input.runId, "events.jsonl"),
    );
    const state = replay(input.runId, events);
    expect(state.state).toBe("DONE");
    expect(state.constraint_epoch).toBe(0);
    expect(eventsOfType(events, "constraint_epoch_changed")).toHaveLength(0);
    const rows = transitionRows(events);
    expect(
      rows.find(
        (row) =>
          row.from === "PROFILE" &&
          row.to === "CLARIFY" &&
          row.guard === "profile_matches_and_needs_clarify",
      ),
    ).toEqual({
      from: "PROFILE",
      to: "CLARIFY",
      event: "profile_ok",
      guard: "profile_matches_and_needs_clarify",
      actor: "driver",
    });
    expect(
      rows.find((row) => row.from === "AWAIT_USER" && row.to === "PLAN"),
    ).toEqual({
      from: "AWAIT_USER",
      to: "PLAN",
      event: "clarify_timeout",
      guard: "target_high",
      actor: "driver",
    });
    expect(statesIn(events)).toEqual([
      "INTAKE",
      "TRIAGE",
      "PROFILE",
      "CLARIFY",
      "AWAIT_USER",
      "PLAN",
      "DISPATCH",
      "BUILD",
      "GATE",
      "VERIFY",
      "INTEGRATE",
      "DONE",
    ]);
  });

  test("A2/A4: low timeout goes C-05 AWAIT_USER -> PAUSED without planning or landing", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const decideFake = fakeDecide({
      triageTarget: "medium",
      clarifyDecisions: [
        {
          target: "low",
          questions: [QUESTION_TESTS],
          assumptions: ["Low target assumption"],
          converged: false,
        },
      ],
    });
    const roleFake = fakeRunRole();
    const channelFake = fakeChannel([{ kind: "timeout" }]);
    const input = makeInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-clarify-timeout-low",
      clarify: channelFake.channel,
    });
    const before = mainState(repo);

    const result = await runFeature(input);
    expect(result.outcome).toBe("paused");
    expect(result.finalState).toBe("PAUSED");
    expect(result.tasks).toEqual([]);
    expect(result.advisories).toEqual([]);
    expect(result.landedCommit).toBeUndefined();
    expect(result.integrationRef).toBeUndefined();
    expect(result.gateTree).toBeUndefined();
    expect(result.taskId).toBeUndefined();
    expect(decideFake.calls.map((call) => call.kind)).toEqual([
      "triage",
      "clarify",
    ]);
    expect(roleFake.calls).toHaveLength(0);
    expect(channelFake.asks).toEqual([
      { target: "low", questions: [QUESTION_TESTS] },
    ]);
    expect(mainState(repo)).toEqual(before);
    expect(
      gitStatus(repo, "rev-parse", "--verify", "--quiet", "refs/heads/harness/integration"),
    ).not.toBe(0);
    expect(
      existsSync(path.join(input.worktreeRoot, projectId(repo), "tasks", input.runId)),
    ).toBe(false);

    const events = readEvents(
      path.join(storeRoot(repo), "runs", input.runId, "events.jsonl"),
    );
    expect(eventsOfType(events, "run_finished")).toHaveLength(0);
    expect(eventsOfType(events, "task_dispatched")).toHaveLength(0);
    expect(eventsOfType(events, "constraint_epoch_changed")).toHaveLength(0);
    const state = replay(input.runId, events);
    expect(state.state).toBe("PAUSED");
    expect(state.outcome).toBeNull();
    expect(state.constraint_epoch).toBe(0);
    expect(
      transitionRows(events).find(
        (row) => row.from === "AWAIT_USER" && row.to === "PAUSED",
      ),
    ).toEqual({
      from: "AWAIT_USER",
      to: "PAUSED",
      event: "clarify_timeout",
      guard: "target_low",
      actor: "driver",
    });
  });

  test("A2: user stop goes C-06 AWAIT_USER -> PLAN and completes", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const decideFake = fakeDecide({
      triageTarget: "low",
      clarifyDecisions: [
        {
          target: "low",
          questions: [QUESTION_SCOPE],
          assumptions: ["Assumed after stop"],
          converged: false,
        },
      ],
    });
    const roleFake = fakeRunRole();
    const channelFake = fakeChannel([{ kind: "stopped" }]);
    const input = makeInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-clarify-stop",
      clarify: channelFake.channel,
    });

    const result = await runFeature(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(decideFake.calls.map((call) => call.kind)).toEqual([
      "triage",
      "clarify",
      "plan",
    ]);
    for (const brief of roleFake.briefs) {
      expect(brief["constraint_epoch"]).toBe(0);
    }
    const events = readEvents(
      path.join(storeRoot(repo), "runs", input.runId, "events.jsonl"),
    );
    const state = replay(input.runId, events);
    expect(state.state).toBe("DONE");
    expect(state.constraint_epoch).toBe(0);
    expect(
      transitionRows(events).find(
        (row) => row.from === "AWAIT_USER" && row.to === "PLAN",
      ),
    ).toEqual({
      from: "AWAIT_USER",
      to: "PLAN",
      event: "clarify_user_stop",
      guard: "always",
      actor: "driver",
    });
  });

  test("A2: no progress with assumptions goes C-07a -> PLAN after two accepted rounds", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const repeated = {
      target: "low",
      questions: [QUESTION_SCOPE],
      assumptions: ["Assume default scope"],
      converged: false,
    };
    const decideFake = fakeDecide({
      triageTarget: "low",
      clarifyDecisions: [repeated, repeated, repeated],
    });
    const roleFake = fakeRunRole();
    const channelFake = fakeChannel([
      { kind: "answered", answers: { scope: "src/" } },
      { kind: "answered", answers: { scope: "src/" } },
    ]);
    const input = makeInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-clarify-no-progress-assume",
      clarify: channelFake.channel,
    });

    const result = await runFeature(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(decideFake.calls.map((call) => call.kind)).toEqual([
      "triage",
      "clarify",
      "clarify",
      "clarify",
      "plan",
    ]);
    const clarifyCalls = decideFake.calls.filter(
      (call) => call.kind === "clarify",
    );
    expect(
      clarifyCalls.map(
        (call) => (call.event as Record<string, unknown>)["constraint_epoch"],
      ),
    ).toEqual([0, 1, 2]);
    expect(channelFake.asks).toHaveLength(2);
    for (const brief of roleFake.briefs) {
      expect(validateBrief(brief)).toEqual([]);
      expect(brief["constraint_epoch"]).toBe(2);
    }

    const events = readEvents(
      path.join(storeRoot(repo), "runs", input.runId, "events.jsonl"),
    );
    const state = replay(input.runId, events);
    expect(state.state).toBe("DONE");
    expect(state.constraint_epoch).toBe(2);
    expect(
      eventsOfType(events, "constraint_epoch_changed").map(
        (event) => event.constraint_epoch,
      ),
    ).toEqual([1, 2]);
    expect(
      transitionRows(events).find(
        (row) => row.from === "CLARIFY" && row.to === "PLAN" && row.event === "no_progress",
      ),
    ).toEqual({
      from: "CLARIFY",
      to: "PLAN",
      event: "no_progress",
      guard: "clarify_assume",
      actor: "driver",
    });
  });

  test("A2: no progress without assumptions goes C-07b -> ESCALATE without planning", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const repeated = {
      target: "low",
      questions: [QUESTION_SCOPE],
      assumptions: [],
      converged: false,
    };
    const decideFake = fakeDecide({
      triageTarget: "low",
      clarifyDecisions: [repeated, repeated, repeated],
    });
    const roleFake = fakeRunRole();
    const channelFake = fakeChannel([
      { kind: "answered", answers: { scope: "src/" } },
      { kind: "answered", answers: { scope: "src/" } },
    ]);
    const input = makeInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-clarify-no-progress-escalate",
      clarify: channelFake.channel,
    });

    const result = await runFeature(input);
    expect(result.outcome).toBe("escalated");
    expect(result.finalState).toBe("ESCALATE");
    expect(result.tasks).toEqual([]);
    expect(result.advisories).toEqual([]);
    expect(result.taskId).toBeUndefined();
    expect(result.landedCommit).toBeUndefined();
    expect(result.integrationRef).toBeUndefined();
    expect(result.gateTree).toBeUndefined();
    expect(decideFake.calls.map((call) => call.kind)).toEqual([
      "triage",
      "clarify",
      "clarify",
      "clarify",
    ]);
    expect(roleFake.calls).toHaveLength(0);
    expect(channelFake.asks).toHaveLength(2);
    const events = readEvents(
      path.join(storeRoot(repo), "runs", input.runId, "events.jsonl"),
    );
    expect(eventsOfType(events, "run_finished")).toHaveLength(0);
    expect(eventsOfType(events, "task_dispatched")).toHaveLength(0);
    expect(
      eventsOfType(events, "constraint_epoch_changed").map(
        (event) => event.constraint_epoch,
      ),
    ).toEqual([1, 2]);
    const state = replay(input.runId, events);
    expect(state.state).toBe("ESCALATE");
    expect(state.outcome).toBeNull();
    expect(state.constraint_epoch).toBe(2);
    expect(
      transitionRows(events).find(
        (row) => row.from === "CLARIFY" && row.to === "ESCALATE",
      ),
    ).toEqual({
      from: "CLARIFY",
      to: "ESCALATE",
      event: "no_progress",
      guard: "clarify_escalate",
      actor: "driver",
    });
    expect(
      gitStatus(repo, "rev-parse", "--verify", "--quiet", "refs/heads/harness/integration"),
    ).not.toBe(0);
  });

  test("A2: missing channel fails closed in CLARIFY without C-01 or landing", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const decideFake = fakeDecide({
      triageTarget: "low",
      clarifyDecisions: [
        {
          target: "low",
          questions: [QUESTION_SCOPE],
          assumptions: [],
          converged: false,
        },
      ],
    });
    const roleFake = fakeRunRole();
    const input = makeInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-feature-clarify-missing-channel",
    });

    const error = await expectDriverError(runFeature(input), "clarify");
    expect(error.message.toLowerCase()).toContain("channel");
    expect(decideFake.calls.map((call) => call.kind)).toEqual([
      "triage",
      "clarify",
    ]);
    expect(roleFake.calls).toHaveLength(0);
    const events = readEvents(
      path.join(storeRoot(repo), "runs", input.runId, "events.jsonl"),
    );
    const state = replay(input.runId, events);
    expect(state.state).toBe("CLARIFY");
    expect(statesIn(events)).not.toContain("AWAIT_USER");
    expect(eventsOfType(events, "run_finished")).toHaveLength(0);
    expect(
      gitStatus(repo, "rev-parse", "--verify", "--quiet", "refs/heads/harness/integration"),
    ).not.toBe(0);
  });

  test("A2: malformed clarify decisions and medium timeout fail closed with no landing", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const before = mainState(repo);
    const fourQuestions: ClarifyQuestion[] = [
      { id: "q1", text: "t1", default: "d1", impact: "i1" },
      { id: "q2", text: "t2", default: "d2", impact: "i2" },
      { id: "q3", text: "t3", default: "d3", impact: "i3" },
      { id: "q4", text: "t4", default: "d4", impact: "i4" },
    ];
    const cases: Array<{
      name: string;
      decision: unknown;
      responses: ClarifyResponse[];
      expectedState: FsmState;
    }> = [
      {
        name: "invalid-target",
        decision: {
          target: "bogus",
          questions: [QUESTION_SCOPE],
          assumptions: [],
          converged: false,
        },
        responses: [],
        expectedState: "CLARIFY",
      },
      {
        name: "too-many-questions",
        decision: {
          target: "low",
          questions: fourQuestions,
          assumptions: [],
          converged: false,
        },
        responses: [],
        expectedState: "CLARIFY",
      },
      {
        name: "zero-questions",
        decision: {
          target: "low",
          questions: [],
          assumptions: [],
          converged: false,
        },
        responses: [],
        expectedState: "CLARIFY",
      },
      {
        name: "medium-timeout",
        decision: {
          target: "medium",
          questions: [QUESTION_SCOPE],
          assumptions: [],
          converged: false,
        },
        responses: [{ kind: "timeout" }],
        expectedState: "AWAIT_USER",
      },
    ];

    for (const entry of cases) {
      const runId = `run-feature-clarify-invalid-${entry.name}`;
      const decideFake = fakeDecide({
        triageTarget: "low",
        clarifyDecisions: [entry.decision],
      });
      const roleFake = fakeRunRole();
      const channelFake = fakeChannel(entry.responses);
      const input = makeInput(root, repo, decideFake.decide, roleFake.runRole, {
        runId,
        clarify: channelFake.channel,
      });

      await expectDriverError(runFeature(input), "clarify");
      expect(decideFake.calls.map((call) => call.kind)).toEqual([
        "triage",
        "clarify",
      ]);
      expect(roleFake.calls).toHaveLength(0);
      const events = readEvents(
        path.join(storeRoot(repo), "runs", runId, "events.jsonl"),
      );
      const state = replay(runId, events);
      expect(state.state).toBe(entry.expectedState);
      expect(eventsOfType(events, "run_finished")).toHaveLength(0);
      expect(eventsOfType(events, "task_dispatched")).toHaveLength(0);
      expect(eventsOfType(events, "constraint_epoch_changed")).toHaveLength(0);
      expect(
        gitStatus(repo, "rev-parse", "--verify", "--quiet", "refs/heads/harness/integration"),
      ).not.toBe(0);
      expect(mainState(repo)).toEqual(before);
    }
  });

  test("A1/A3: bugfix low triage runs clarify, increments epoch in every brief, and completes", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root, { "src/bug.txt": "broken\n" });
    const decideFake = fakeDecide({
      triageTarget: "low",
      triageDecision: triageDecision("low", "bugfix"),
      planTasks: [BUG_TASK],
      clarifyDecisions: [
        {
          target: "low",
          questions: [QUESTION_SCOPE],
          assumptions: [],
          converged: false,
        },
        {
          target: "low",
          questions: [],
          assumptions: ["Fix src/bug.txt"],
          converged: true,
        },
      ],
    });
    const roleFake = fakeRunRole((request, brief) => {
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
      return verifierHandoff(brief);
    });
    const channelFake = fakeChannel([
      { kind: "answered", answers: { scope: "src/bug.txt tests/repro.sh" } },
    ]);
    const input = bugfixInput(root, repo, decideFake.decide, roleFake.runRole, {
      clarify: channelFake.channel,
    });

    const result = await runBugfix(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(result.tasks).toHaveLength(1);
    expect(decideFake.calls.map((call) => call.kind)).toEqual([
      "triage",
      "clarify",
      "clarify",
      "plan",
    ]);
    expect(roleFake.briefs.length).toBeGreaterThanOrEqual(3);
    for (const brief of roleFake.briefs) {
      expect(validateBrief(brief)).toEqual([]);
      expect(brief["constraint_epoch"]).toBe(1);
    }
    const events = readEvents(
      path.join(storeRoot(repo), "runs", input.runId, "events.jsonl"),
    );
    const state = replay(input.runId, events);
    expect(state.state).toBe("DONE");
    expect(state.constraint_epoch).toBe(1);
    expect(
      eventsOfType(events, "constraint_epoch_changed").map(
        (event) => event.constraint_epoch,
      ),
    ).toEqual([1]);
    const rows = transitionRows(events);
    expect(
      rows.find(
        (row) => row.from === "PROFILE" && row.to === "CLARIFY",
      ),
    ).toEqual({
      from: "PROFILE",
      to: "CLARIFY",
      event: "profile_ok",
      guard: "profile_matches_and_needs_clarify",
      actor: "driver",
    });
    expect(
      rows.some(
        (row) =>
          row.from === "AWAIT_USER" &&
          row.to === "CLARIFY" &&
          row.event === "clarify_answer",
      ),
    ).toBe(true);
  });

  test("A1/A3: direct medium runs CLARIFY/AWAIT_USER, epoch 1 in brief, and lands", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const decideFake = fakeDecide({
      triageTarget: "medium",
      clarifyDecisions: [
        {
          target: "medium",
          questions: [QUESTION_SCOPE],
          assumptions: [],
          converged: false,
        },
        {
          target: "medium",
          questions: [],
          assumptions: ["Direct assumption"],
          converged: true,
        },
      ],
    });
    const roleFake = fakeRunRole();
    const channelFake = fakeChannel([
      { kind: "answered", answers: { scope: "src/" } },
    ]);
    const input = makeInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-direct-clarify-medium",
      clarify: channelFake.channel,
    });
    const before = mainState(repo);

    const result = await runDirect(input);
    expect(result.outcome).toBe("done");
    expect(result.finalState).toBe("DONE");
    expect(result.landedCommit).toBeDefined();
    expect(result.integrationRef).toBe("refs/heads/harness/integration");
    expect(mainState(repo)).toEqual(before);
    const landedCommit = result.landedCommit;
    if (landedCommit === undefined) throw new Error("expected a landed commit");
    expect(git(repo, "rev-parse", "refs/heads/harness/integration")).toBe(
      landedCommit,
    );
    expect(decideFake.calls.map((call) => call.kind)).toEqual([
      "triage",
      "clarify",
      "clarify",
      "plan",
    ]);
    expect(channelFake.asks).toEqual([
      { target: "medium", questions: [QUESTION_SCOPE] },
    ]);
    expect(roleFake.briefs).toHaveLength(1);
    const brief = roleFake.briefs[0]!;
    expect(validateBrief(brief)).toEqual([]);
    expect(brief["constraint_epoch"]).toBe(1);

    const events = readEvents(
      path.join(storeRoot(repo), "runs", input.runId, "events.jsonl"),
    );
    const state = replay(input.runId, events);
    expect(state.state).toBe("DONE");
    expect(state.constraint_epoch).toBe(1);
    expect(
      eventsOfType(events, "constraint_epoch_changed").map(
        (event) => event.constraint_epoch,
      ),
    ).toEqual([1]);
    expect(statesIn(events)).toEqual([
      "INTAKE",
      "TRIAGE",
      "PROFILE",
      "CLARIFY",
      "AWAIT_USER",
      "CLARIFY",
      "PLAN",
      "DISPATCH",
      "BUILD",
      "GATE",
      "INTEGRATE",
      "DONE",
    ]);
    const rows = transitionRows(events);
    expect(
      rows.slice(2, 6),
    ).toEqual([
      {
        from: "PROFILE",
        to: "CLARIFY",
        event: "profile_ok",
        guard: "profile_matches_and_needs_clarify",
        actor: "driver",
      },
      {
        from: "CLARIFY",
        to: "AWAIT_USER",
        event: "clarify_needed",
        guard: "target_not_met",
        actor: "driver",
      },
      {
        from: "AWAIT_USER",
        to: "CLARIFY",
        event: "clarify_answer",
        guard: "answer_valid",
        actor: "driver",
      },
      {
        from: "CLARIFY",
        to: "PLAN",
        event: "clarify_converged",
        guard: "all_blocking_minima_met",
        actor: "driver",
      },
    ]);
    expect(eventsOfType(events, "decision").map((event) => event.kind)).toEqual([
      "triage",
      "clarify",
      "clarify",
      "plan",
    ]);
  });

  test("A4: direct low timeout pauses without planning, role calls, or landing", async () => {
    const root = tempRoot();
    const { repo } = initRepo(root);
    const decideFake = fakeDecide({
      triageTarget: "medium",
      clarifyDecisions: [
        {
          target: "low",
          questions: [QUESTION_TESTS],
          assumptions: ["Low direct assumption"],
          converged: false,
        },
      ],
    });
    const roleFake = fakeRunRole();
    const channelFake = fakeChannel([{ kind: "timeout" }]);
    const input = makeInput(root, repo, decideFake.decide, roleFake.runRole, {
      runId: "run-direct-clarify-timeout-low",
      clarify: channelFake.channel,
    });
    const before = mainState(repo);

    const result = await runDirect(input);
    expect(result).toEqual({
      runId: input.runId,
      outcome: "paused",
      finalState: "PAUSED",
    });
    expect(decideFake.calls.map((call) => call.kind)).toEqual([
      "triage",
      "clarify",
    ]);
    expect(roleFake.calls).toHaveLength(0);
    expect(channelFake.asks).toEqual([
      { target: "low", questions: [QUESTION_TESTS] },
    ]);
    expect(mainState(repo)).toEqual(before);
    expect(
      gitStatus(repo, "rev-parse", "--verify", "--quiet", "refs/heads/harness/integration"),
    ).not.toBe(0);
    const events = readEvents(
      path.join(storeRoot(repo), "runs", input.runId, "events.jsonl"),
    );
    expect(eventsOfType(events, "run_finished")).toHaveLength(0);
    expect(eventsOfType(events, "task_dispatched")).toHaveLength(0);
    const state = replay(input.runId, events);
    expect(state.state).toBe("PAUSED");
    expect(state.outcome).toBeNull();
    expect(state.constraint_epoch).toBe(0);
    expect(
      transitionRows(events).find(
        (row) => row.from === "AWAIT_USER" && row.to === "PAUSED",
      ),
    ).toEqual({
      from: "AWAIT_USER",
      to: "PAUSED",
      event: "clarify_timeout",
      guard: "target_low",
      actor: "driver",
    });
  });
});

const REPRO_GOAL_PREFIX = "Write a failing reproduction test for: ";

function isReproBrief(brief: Record<string, unknown>): boolean {
  return (
    typeof brief["goal"] === "string" &&
    brief["goal"].startsWith(REPRO_GOAL_PREFIX)
  );
}
