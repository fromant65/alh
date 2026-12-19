import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import {
  runRole as adapterRunRole,
  type RunRoleInput,
  type RunRoleResult,
} from "../src/adapter/run";
import { ArtifactStore } from "../src/artifacts/store";
import {
  runDirect,
  type DecideFn,
  type RoleRunRequest,
  type RunRoleFn,
} from "../src/driver/run";
import {
  buildOrchestratorCharter,
  createDecideFn,
  createRunRoleFn,
  goApiModelId,
  workerSteps,
  type WiringInput,
} from "../src/driver/wiring";
import { ConversationLog } from "../src/orchestrator/conversation";
import { storeRoot } from "../src/store/paths";

const root = path.resolve(import.meta.dir, "..");
const coreDir = path.join(root, "core");
const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "harness-wiring-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function wiringInput(overrides: Partial<WiringInput> = {}): WiringInput {
  return {
    runId: "run-wiring-test",
    projectRoot: root,
    storeRoot: tempDir(),
    worktreeRoot: tempDir(),
    ...overrides,
  };
}

const TRIAGE_DECISION = {
  mode: "solo",
  task_class: "feature",
  risk: "low",
  required_roles: ["builder"],
  profile: "1m",
  ambiguity_target: "high",
  constraint_epoch: 0,
};

interface CapturedCall {
  url: string;
  init: RequestInit;
}

function completionResponse(content: string, usage?: unknown): Response {
  const payload: Record<string, unknown> = { choices: [{ message: { content } }] };
  if (usage !== undefined) payload["usage"] = usage;
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function fakeFetch(): { fetchImpl: typeof fetch; calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  const handler = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    calls.push({ url, init: init ?? {} });
    return completionResponse(JSON.stringify(TRIAGE_DECISION), {
      prompt_tokens: 120,
      completion_tokens: 30,
      completion_tokens_details: { reasoning_tokens: 4 },
    });
  };
  const fetchImpl = Object.assign(handler, {
    preconnect: (_url: string | URL): void => {},
  });
  return { fetchImpl, calls };
}

function fakeAdapterRunRole(): {
  impl: typeof adapterRunRole;
  calls: RunRoleInput[];
} {
  const calls: RunRoleInput[] = [];
  const impl = ((input: RunRoleInput): RunRoleResult => {
    calls.push(input);
    return {
      handoff: { status: "done", task_id: "T-1" },
      sessionId: "ses_test",
      effectiveModel: input.requestedModel,
      usage: { input: 10, output: 5, reasoning: 0, cache_read: 0, cache_write: 0 },
      logPath: "/tmp/opencode.log",
      outputPath: "/tmp/opencode.out.json",
      durationMs: 12,
    };
  }) satisfies typeof adapterRunRole;
  return { impl, calls };
}

function roleRequest(overrides: Partial<RoleRunRequest> = {}): RoleRunRequest {
  return {
    role: "builder",
    worktree: "/tmp/wt",
    tempDir: "/tmp/task-tmp",
    briefPath: "/tmp/task-tmp/brief.json",
    handoffPath: "/tmp/task-tmp/handoff.json",
    message: "Read the brief and do the task.",
    model: "strata/strata-qwen4-1m",
    ...overrides,
  };
}

describe("goApiModelId", () => {
  test("strips the opencode-go/ registry prefix and passes other ids through", () => {
    expect(goApiModelId("opencode-go/deepseek-v4.1-flash")).toBe(
      "deepseek-v4.1-flash",
    );
    expect(goApiModelId("strata/strata-qwen4-1m")).toBe("strata/strata-qwen4-1m");
    expect(goApiModelId("other-provider/some-model")).toBe("other-provider/some-model");
  });
});

describe("buildOrchestratorCharter", () => {
  test("appends the six decision schemas deterministically", () => {
    const first = buildOrchestratorCharter(coreDir);
    const second = buildOrchestratorCharter(coreDir);
    expect(first).toBe(second);

    const charter = readFileSync(
      path.join(coreDir, "charters", "orchestrator.md"),
      "utf8",
    );
    const decisions = JSON.parse(
      readFileSync(path.join(coreDir, "schemas", "decisions.v1.json"), "utf8"),
    ) as { $defs: Record<string, unknown> };
    const names = Object.keys(decisions.$defs);
    expect(names).toEqual([
      "triage_decision",
      "plan_decision",
      "repair_decision",
      "profile_decision",
      "clarify_decision",
      "integrate_decision",
    ]);

    expect(first.startsWith(charter)).toBe(true);
    expect(first).toContain("## Decision contracts (JSON Schema)");
    expect(first).toContain(
      "Return exactly one JSON object matching the schema for the requested kind.\n" +
        "Do not wrap it in prose or markdown fences.",
    );
    expect(first).toContain("```json\n" + JSON.stringify(decisions.$defs, null, 2));
    for (const name of names) {
      expect(first).toContain(name);
    }
  });

  test("the CLI uses the composed charter for the Orchestrator run", () => {
    const source = readFileSync(path.join(root, "src", "cli.ts"), "utf8");
    expect(source).toContain("buildOrchestratorCharter(HARNESS_CORE_DIR)");
    expect(source).not.toContain('"charters", "orchestrator.md"');
  });

  test("D-22: plan tasks are work units only and the plan schema excludes verifier", () => {
    const composed = buildOrchestratorCharter(coreDir);
    const charter = readFileSync(
      path.join(coreDir, "charters", "orchestrator.md"),
      "utf8",
    );
    expect(charter).toContain("work units only");
    expect(charter).toContain("must never plan verifier tasks");
    expect(charter).toContain("builder");
    expect(charter).toContain("researcher");
    expect(charter).toContain("architect");
    expect(composed).toContain(charter);

    const decisions = JSON.parse(
      readFileSync(path.join(coreDir, "schemas", "decisions.v1.json"), "utf8"),
    ) as {
      $defs: {
        plan_decision: {
          properties: {
            tasks: {
              items: {
                properties: {
                  role: { enum: string[] };
                };
              };
            };
          };
        };
      };
    };
    const roles =
      decisions.$defs.plan_decision.properties.tasks.items.properties.role.enum;
    expect(roles).toEqual(["builder", "researcher", "architect"]);
    expect(roles).not.toContain("verifier");
    expect(composed).toContain(JSON.stringify(decisions.$defs, null, 2));
  });
});

describe("workerSteps", () => {
  test("reads the four worker roles from core/roles.yaml", () => {
    expect(workerSteps("builder", coreDir)).toBe(60);
    expect(workerSteps("verifier", coreDir)).toBe(30);
    expect(workerSteps("researcher", coreDir)).toBe(25);
    expect(workerSteps("architect", coreDir)).toBe(25);
  });

  test("throws for a missing role or a missing max_steps field", () => {
    const dir = tempDir();
    mkdirSync(dir, { recursive: true });
    const rolesFile = path.join(dir, "roles.yaml");
    writeFileSync(rolesFile, "roles:\n  - id: builder\n    max_steps: 60\n");
    expect(workerSteps("builder", dir)).toBe(60);
    expect(() => workerSteps("verifier", dir)).toThrow(/verifier/);

    writeFileSync(rolesFile, "roles:\n  - id: builder\n    purpose: no steps\n");
    expect(() => workerSteps("builder", dir)).toThrow(/max_steps/);
  });
});

describe("createDecideFn", () => {
  test("fails closed with the key name when OPENCODE_API_KEY is missing or empty", () => {
    const previous = process.env.OPENCODE_API_KEY;
    delete process.env.OPENCODE_API_KEY;
    try {
      expect(() => createDecideFn(wiringInput())).toThrow(/OPENCODE_API_KEY/);
      expect(() => createDecideFn(wiringInput({ apiKey: "   " }))).toThrow(
        /OPENCODE_API_KEY/,
      );
    } finally {
      if (previous !== undefined) process.env.OPENCODE_API_KEY = previous;
    }
  });

  test("calls the Go endpoint with the API model id and returns a valid decision", async () => {
    const fake = fakeFetch();
    const decideFn = createDecideFn(
      wiringInput({
        runId: "run-session-binding",
        apiKey: "sk-test-key",
        orchestratorModel: "opencode-go/deepseek-v4.1-flash",
        fetch: fake.fetchImpl,
      }),
    );
    const artifacts = ArtifactStore.open(tempDir());
    const conversation = ConversationLog.open(tempDir());

    const result = await decideFn({
      kind: "triage",
      event: { goal: "Create hello.txt", spec_ref: "artifact://sha256/" + "0".repeat(64) },
      conversation,
      artifacts,
      runId: "run-wiring-test",
    });

    expect(fake.calls).toHaveLength(1);
    const call = fake.calls[0]!;
    expect(call.url).toBe(
      "https://opencode.ai/inference/go/openai/v1/chat/completions",
    );
    const body = JSON.parse(String(call.init.body)) as Record<string, unknown>;
    expect(body["model"]).toBe("deepseek-v4.1-flash");
    const headers = new Headers(call.init.headers);
    expect(headers.get("authorization")).toBe("Bearer sk-test-key");
    expect(headers.get("user-agent")).toBe("local-harness/0.1");
    expect(headers.get("x-opencode-session")).toBe("run-session-binding");

    expect(result.decision).toEqual(TRIAGE_DECISION);
    expect(result.decisionRef).toMatch(/^artifact:\/\/sha256\/[a-f0-9]{64}$/);
    expect(typeof result.conversationSeq).toBe("number");
    // Usage is provider telemetry, not part of the driver's DecideFn contract.
    expect("usage" in result).toBe(false);

    const stored = new TextDecoder().decode(artifacts.get(result.decisionRef));
    expect(stored).toBe(JSON.stringify(TRIAGE_DECISION));
  });
});

describe("createRunRoleFn", () => {
  test("builds the harness-builder agent from the charter, model, steps and permissions", async () => {
    const fake = fakeAdapterRunRole();
    const runRoleFn = createRunRoleFn(
      wiringInput({ workerModel: "strata/strata-qwen4-1m", runRoleImpl: fake.impl }),
    );

    const result = await runRoleFn(roleRequest());

    expect(result.handoff).toEqual({ status: "done", task_id: "T-1" });
    expect(fake.calls).toHaveLength(1);
    const call = fake.calls[0]!;
    expect(call.role).toBe("builder");
    expect(call.worktree).toBe("/tmp/wt");
    expect(call.tempDir).toBe("/tmp/task-tmp");
    expect(call.handoffPath).toBe("/tmp/task-tmp/handoff.json");
    expect(call.message).toBe("Read the brief and do the task.");
    expect(call.requestedModel).toBe("strata/strata-qwen4-1m");

    const fragment = call.agentConfig as {
      agents: Record<string, Record<string, unknown>>;
    };
    const agent = fragment.agents["harness-builder"]!;
    const charter = readFileSync(path.join(coreDir, "charters", "builder.md"), "utf8");
    expect(agent["model"]).toBe("strata/strata-qwen4-1m");
    expect(agent["steps"]).toBe(60);
    expect(agent["system"]).toBe(charter);
    expect(agent["permissions"]).toEqual([
      { action: "edit", resource: "*", effect: "allow" },
      { action: "shell", resource: "*", effect: "allow" },
      { action: "subagent", resource: "*", effect: "deny" },
    ]);
  });

  test("uses the worker model override and the per-role charter and steps", async () => {
    const fake = fakeAdapterRunRole();
    const runRoleFn = createRunRoleFn(
      wiringInput({
        workerModel: "strata/strata-qwen4-256k-p4",
        runRoleImpl: fake.impl,
      }),
    );

    await runRoleFn(roleRequest({ role: "verifier" }));

    const call = fake.calls[0]!;
    expect(call.requestedModel).toBe("strata/strata-qwen4-256k-p4");
    const fragment = call.agentConfig as {
      agents: Record<string, Record<string, unknown>>;
    };
    const agent = fragment.agents["harness-verifier"]!;
    const charter = readFileSync(path.join(coreDir, "charters", "verifier.md"), "utf8");
    expect(agent["model"]).toBe("strata/strata-qwen4-256k-p4");
    expect(agent["steps"]).toBe(30);
    expect(agent["system"]).toBe(charter);
    expect(agent["permissions"]).toEqual([
      { action: "edit", resource: "*", effect: "deny" },
      { action: "shell", resource: "*", effect: "allow" },
      { action: "subagent", resource: "*", effect: "deny" },
    ]);
  });

  test("passes tempDir to the architect config: edit denied except under tempDir, shell denied", async () => {
    const fake = fakeAdapterRunRole();
    const runRoleFn = createRunRoleFn(wiringInput({ runRoleImpl: fake.impl }));
    const taskTemp = tempDir();

    await runRoleFn(roleRequest({ role: "architect", tempDir: taskTemp }));

    const call = fake.calls[0]!;
    expect(call.tempDir).toBe(taskTemp);
    const fragment = call.agentConfig as {
      agents: Record<string, Record<string, unknown>>;
    };
    const agent = fragment.agents["harness-architect"]!;
    const charter = readFileSync(path.join(coreDir, "charters", "architect.md"), "utf8");
    const resolvedTemp = path.resolve(taskTemp).split(path.sep).join("/");
    expect(agent["model"]).toBe("strata/strata-qwen4-1m");
    expect(agent["steps"]).toBe(25);
    expect(agent["system"]).toBe(charter);
    expect(agent["permissions"]).toEqual([
      { action: "edit", resource: "*", effect: "deny" },
      { action: "edit", resource: `${resolvedTemp}/*`, effect: "allow" },
      { action: "shell", resource: "*", effect: "deny" },
      { action: "subagent", resource: "*", effect: "deny" },
    ]);
  });

  test("forwards roleTimeoutMs to runRoleImpl when set and omits it when absent", async () => {
    const withTimeout = fakeAdapterRunRole();
    const withTimeoutFn = createRunRoleFn(
      wiringInput({ roleTimeoutMs: 4321, runRoleImpl: withTimeout.impl }),
    );

    await withTimeoutFn(roleRequest());

    expect(withTimeout.calls).toHaveLength(1);
    expect(withTimeout.calls[0]!.timeoutMs).toBe(4321);

    const withoutTimeout = fakeAdapterRunRole();
    const withoutTimeoutFn = createRunRoleFn(
      wiringInput({ runRoleImpl: withoutTimeout.impl }),
    );

    await withoutTimeoutFn(roleRequest());

    expect(withoutTimeout.calls).toHaveLength(1);
    expect(withoutTimeout.calls[0]!.timeoutMs).toBeUndefined();
    expect("timeoutMs" in withoutTimeout.calls[0]!).toBe(false);
  });
});

describe("runDirect dispatch message", () => {
  test("includes the handoff schema and example paths when coreDir is set", async () => {
    const rootDir = tempDir();
    const repo = path.join(rootDir, "repo");
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]): void => {
      execFileSync("git", args, { cwd: repo, stdio: ["ignore", "ignore", "ignore"] });
    };
    git("init", "-q", "-b", "main");
    git("config", "user.name", "wiring-test");
    git("config", "user.email", "wiring-test@test.invalid");
    git("config", "commit.gpgsign", "false");
    writeFileSync(path.join(repo, "README.md"), "initial\n");
    git("add", "-A");
    git("commit", "-qm", "initial");

    const worktreeRoot = path.join(rootDir, "worktrees");
    const captured: RoleRunRequest[] = [];
    const decideFn: DecideFn = async (request) => {
      const decision =
        request.kind === "triage"
          ? TRIAGE_DECISION
          : {
              tasks: [
                {
                  id: "T-1",
                  title: "Create hello.txt",
                  role: "builder",
                  deps: [],
                  acceptance: ["hello.txt exists and contains hello"],
                  paths: ["."],
                },
              ],
              profile: "1m",
              constraint_epoch: 0,
            };
      const stat = request.artifacts.putBytes(
        new TextEncoder().encode(JSON.stringify(decision)),
        { kind: "report", producer: "orchestrator", run_id: request.runId },
      );
      const entry = request.conversation.append({
        role: "assistant",
        kind: "decision",
        content: JSON.stringify(decision),
        ref: stat.ref,
      });
      return { decision, decisionRef: stat.ref, conversationSeq: entry.seq };
    };
    const runRoleFn: RunRoleFn = async (request) => {
      captured.push(request);
      const handoff = { status: "done" };
      writeFileSync(request.handoffPath, JSON.stringify(handoff));
      return { handoff };
    };

    const result = await runDirect({
      projectRoot: repo,
      storeRoot: storeRoot(repo),
      worktreeRoot,
      runId: "run-message-test",
      goal: "Create hello.txt containing the word hello",
      requestText: "Create hello.txt containing the word hello",
      constraints: [],
      charter: "You are the Orchestrator.",
      model: "strata/strata-qwen4-1m",
      risk: "low",
      profile: "1m",
      requires: { min_context_tokens: 131072, slots: 1, tool_calling: true },
      commands: [{ id: "gate.dev", cmd: "true", cwd: ".", timeout_s: 60 }],
      gateCommand: ["sh", "-c", "true"],
      gateCommandId: "gate.dev",
      decide: decideFn,
      runRole: runRoleFn,
      coreDir,
    });

    expect(result.outcome).toBe("done");
    expect(captured).toHaveLength(1);
    const call = captured[0]!;
    expect(call.message).toBe(
      `Read the task brief at ${call.briefPath} and follow it. ` +
        `Write your Builder handoff JSON to ${call.handoffPath}. ` +
        `It must validate against ${path.join(coreDir, "schemas", "handoff.v1.1.json")} ` +
        `(with ${path.join(coreDir, "schemas", "common.v1.json")}); ` +
        `an example is at ${path.join(coreDir, "examples", "builder-handoff.valid.json")}. ` +
        `Do not commit.`,
    );
  });
});
