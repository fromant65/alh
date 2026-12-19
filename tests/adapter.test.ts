import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import {
  buildAgent,
  buildConfigFragment,
  type AgentConfig,
  type HarnessRole,
  type PermissionRule,
} from "../src/adapter/agents";
import { buildRunCommand } from "../src/adapter/command";
import {
  HandoffInvalidError,
  readHandoff,
  validateHandoff,
} from "../src/adapter/handoff";

const root = path.resolve(import.meta.dir, "..");
const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "harness-adapter-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function charter(role: HarnessRole): string {
  return readFileSync(path.join(root, "core", "charters", `${role}.md`), "utf8");
}

function exampleHandoff(name: "builder" | "verifier"): Record<string, unknown> {
  return JSON.parse(
    readFileSync(
      path.join(root, "core", "examples", `${name}-handoff.valid.json`),
      "utf8",
    ),
  ) as Record<string, unknown>;
}

function expectInvalid(fn: () => unknown): HandoffInvalidError {
  let thrown: unknown;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(HandoffInvalidError);
  const error = thrown as HandoffInvalidError;
  expect(error.message.length).toBeGreaterThan(0);
  return error;
}

function permissionPattern(dir: string): string {
  return `${path.resolve(dir).split(path.sep).join("/")}/*`;
}

describe("buildAgent", () => {
  const roles: HarnessRole[] = ["builder", "verifier", "researcher", "architect"];
  const steps: Record<HarnessRole, number> = {
    builder: 60,
    verifier: 30,
    researcher: 25,
    architect: 25,
  };

  function expectedPermissions(role: HarnessRole, taskTemp: string): PermissionRule[] {
    const tempPattern = permissionPattern(taskTemp);
    switch (role) {
      case "builder":
        return [
          { action: "edit", resource: "*", effect: "allow" },
          { action: "shell", resource: "*", effect: "allow" },
          { action: "subagent", resource: "*", effect: "deny" },
        ];
      case "verifier":
      case "researcher":
        return [
          { action: "edit", resource: "*", effect: "deny" },
          { action: "shell", resource: "*", effect: "allow" },
          { action: "subagent", resource: "*", effect: "deny" },
        ];
      case "architect":
        return [
          { action: "edit", resource: "*", effect: "deny" },
          { action: "edit", resource: tempPattern, effect: "allow" },
          { action: "shell", resource: "*", effect: "deny" },
          { action: "subagent", resource: "*", effect: "deny" },
        ];
    }
  }

  test("A1: builds all four roles with V2 shape, role permissions, model, steps and charter system", () => {
    const taskTemp = tempDir();
    for (const role of roles) {
      const text = charter(role);
      const config = buildAgent(role, {
        role,
        charter: text,
        model: "strata/strata-qwen4-1m",
        steps: steps[role],
        ...(role === "architect" ? { tempDir: taskTemp } : {}),
      });

      expect(config).toEqual({
        description: `Harness ${role} (local)`,
        mode: "primary",
        model: "strata/strata-qwen4-1m",
        steps: steps[role],
        system: text,
        permissions: expectedPermissions(role, taskTemp),
      });
      expect("prompt" in config).toBe(false);
      expect("permission" in config).toBe(false);
      expect("variant" in config).toBe(false);
    }
  });

  test("A2: architect uses the resolved absolute tempDir pattern with normalized separators", () => {
    const relativeTemp = path.join("tmp", "harness-relative-tmp");
    const config = buildAgent("architect", {
      role: "architect",
      charter: "charter",
      model: "strata/strata-qwen4-1m",
      steps: 25,
      tempDir: relativeTemp,
    });

    expect(config.permissions).toEqual([
      { action: "edit", resource: "*", effect: "deny" },
      { action: "edit", resource: permissionPattern(relativeTemp), effect: "allow" },
      { action: "shell", resource: "*", effect: "deny" },
      { action: "subagent", resource: "*", effect: "deny" },
    ]);
    expect(config.permissions[1]?.resource.startsWith("/")).toBe(true);
    expect(config.permissions[1]?.resource).not.toContain("\\");
  });

  test("A2: architect rejects a missing or wildcarded tempDir", () => {
    const base = {
      role: "architect" as const,
      charter: "charter",
      model: "strata/strata-qwen4-1m",
      steps: 25,
    };

    expect(() => buildAgent("architect", base)).toThrow(/tempDir/);
    expect(() => buildAgent("architect", { ...base, tempDir: "" })).toThrow(/tempDir/);
    expect(() => buildAgent("architect", { ...base, tempDir: "/tmp/foo*" })).toThrow(
      /tempDir.*wildcard|wildcard.*tempDir/i,
    );
    expect(() => buildAgent("architect", { ...base, tempDir: "/tmp/foo?" })).toThrow(
      /tempDir.*wildcard|wildcard.*tempDir/i,
    );
  });

  test("A1: encodes variant as a model suffix only when provided and honors a custom description", () => {
    const withVariant = buildAgent("builder", {
      role: "builder",
      charter: "charter",
      model: "opencode-go/deepseek-v4.1-flash",
      variant: "high",
      steps: 60,
      description: "Custom builder",
    });
    expect(withVariant.model).toBe("opencode-go/deepseek-v4.1-flash#high");
    expect("variant" in withVariant).toBe(false);
    expect(withVariant.description).toBe("Custom builder");

    const withoutVariant = buildAgent("builder", {
      role: "builder",
      charter: "charter",
      model: "opencode-go/deepseek-v4.1-flash",
      steps: 60,
    });
    expect(withoutVariant.model).toBe("opencode-go/deepseek-v4.1-flash");
    expect("variant" in withoutVariant).toBe(false);
    expect(withoutVariant.description).toBe("Harness builder (local)");
  });
});

describe("buildConfigFragment", () => {
  test("A2: wraps the named harness agents under the V2 agents key", () => {
    const roles: HarnessRole[] = ["builder", "verifier", "researcher", "architect"];
    const taskTemp = tempDir();
    const agents: Record<string, AgentConfig> = {};
    for (const role of roles) {
      agents[`harness-${role}`] = buildAgent(role, {
        role,
        charter: charter(role),
        model: "strata/strata-qwen4-1m",
        steps: 10,
        ...(role === "architect" ? { tempDir: taskTemp } : {}),
      });
    }

    const fragment = buildConfigFragment(agents);

    expect(fragment).toEqual({
      $schema: "https://opencode.ai/config.json",
      agents,
    });
    expect("agent" in fragment).toBe(false);
    expect(Object.keys(fragment.agents)).toEqual([
      "harness-builder",
      "harness-verifier",
      "harness-researcher",
      "harness-architect",
    ]);
  });
});

describe("buildRunCommand", () => {
  test("A3: builds the base command with --standalone, the role agent, --archived and message last", () => {
    const cmd = buildRunCommand({ role: "builder", message: "Implement task 0016" });

    expect(cmd).toEqual([
      "opencode",
      "run",
      "--standalone",
      "--format",
      "json",
      "--agent",
      "harness-builder",
      "--archived",
      "Implement task 0016",
    ]);
  });

  test("A3: adds --session and --model when provided and keeps the message last", () => {
    const cmd = buildRunCommand({
      role: "verifier",
      message: "Verify the diff",
      sessionId: "ses_123",
      model: "opencode-go/deepseek-v4.1-flash#high",
    });

    expect(cmd.slice(0, 8)).toEqual([
      "opencode",
      "run",
      "--standalone",
      "--format",
      "json",
      "--agent",
      "harness-verifier",
      "--archived",
    ]);
    expect(cmd.indexOf("--session")).toBeGreaterThan(7);
    expect(cmd[cmd.indexOf("--session") + 1]).toBe("ses_123");
    expect(cmd.indexOf("--model")).toBeGreaterThan(7);
    expect(cmd[cmd.indexOf("--model") + 1]).toBe("opencode-go/deepseek-v4.1-flash#high");
    expect(cmd[cmd.length - 1]).toBe("Verify the diff");
    expect(cmd.filter((arg) => arg === "Verify the diff")).toHaveLength(1);
  });

  test("A3: never adds --auto, --worktree, -w or --continue", () => {
    for (const role of ["builder", "verifier", "researcher", "architect"] as const) {
      for (const sessionId of [undefined, "ses_1"] as const) {
        const cmd = buildRunCommand(
          sessionId === undefined
            ? { role, message: "do it" }
            : { role, message: "do it", sessionId },
        );

        expect(cmd).toContain("--standalone");
        expect(cmd).not.toContain("--auto");
        expect(cmd).not.toContain("--worktree");
        expect(cmd).not.toContain("-w");
        expect(cmd).not.toContain("--continue");
        expect(cmd).toContain(`harness-${role}`);
        expect(cmd).toContain("--archived");
        expect(cmd[cmd.length - 1]).toBe("do it");
      }
    }
  });

  test("keeps a multi-line message as one final argument", () => {
    const message = "line one\nline two with spaces";
    const cmd = buildRunCommand({ role: "researcher", message });

    expect(cmd[cmd.length - 1]).toBe(message);
    expect(cmd.filter((arg) => arg.includes("line two"))).toHaveLength(1);
  });
});

describe("validateHandoff", () => {
  test("A4: accepts the valid builder and verifier handoff examples", () => {
    for (const name of ["builder", "verifier"] as const) {
      const handoff = exampleHandoff(name);
      expect(validateHandoff(handoff)).toBe(handoff);
    }
  });

  test("A4: rejects a missing required field and names it in the errors", () => {
    const handoff = exampleHandoff("builder");
    delete handoff["summary"];

    const error = expectInvalid(() => validateHandoff(handoff));

    expect(error.errors.length).toBeGreaterThan(0);
    expect(error.errors.some((entry) => entry.includes("summary"))).toBe(true);
    for (const entry of error.errors) {
      expect(entry).toMatch(/^.*: .+$/);
    }
  });

  test("A4: rejects an unknown top-level property", () => {
    const handoff = { ...exampleHandoff("builder"), unexpected: true };

    const error = expectInvalid(() => validateHandoff(handoff));

    expect(error.errors.some((entry) => entry.includes("additional"))).toBe(true);
  });

  test("A4: enforces role-specific required sections", () => {
    const verifier = exampleHandoff("verifier");
    delete verifier["verdict"];

    const error = expectInvalid(() => validateHandoff(verifier));

    expect(error.errors.some((entry) => entry.includes("verdict"))).toBe(true);
  });

  test("A4: honors a custom schemaDir", () => {
    const schemaDir = tempDir();
    cpSync(path.join(root, "core", "schemas"), schemaDir, { recursive: true });
    const handoff = exampleHandoff("verifier");

    expect(validateHandoff(handoff, schemaDir)).toBe(handoff);
  });

  test("rejects non-object input with HandoffInvalidError", () => {
    expectInvalid(() => validateHandoff(null));
    expectInvalid(() => validateHandoff([]));
  });
});

describe("readHandoff", () => {
  test("reads and validates a handoff file", () => {
    const file = path.join(tempDir(), "handoff.json");
    const handoff = exampleHandoff("builder");
    writeFileSync(file, JSON.stringify(handoff, null, 2));

    expect(readHandoff(file)).toEqual(handoff);
  });

  test("A5: missing file raises HandoffInvalidError", () => {
    const file = path.join(tempDir(), "does-not-exist.json");

    const error = expectInvalid(() => readHandoff(file));

    expect(error.errors.length).toBeGreaterThan(0);
  });

  test("A5: malformed JSON raises HandoffInvalidError", () => {
    const file = path.join(tempDir(), "handoff.json");
    writeFileSync(file, "{ not valid json");

    const error = expectInvalid(() => readHandoff(file));

    expect(error.errors.length).toBeGreaterThan(0);
  });

  test("A5: invalid handoff content raises HandoffInvalidError", () => {
    const file = path.join(tempDir(), "handoff.json");
    const handoff = exampleHandoff("builder");
    delete handoff["task_id"];
    writeFileSync(file, JSON.stringify(handoff));

    const error = expectInvalid(() => readHandoff(file));

    expect(error.errors.some((entry) => entry.includes("task_id"))).toBe(true);
  });
});
