import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import {
  buildHarnessAgents,
  installHarnessOpenCodeConfig,
  type OpenCodeAgentConfig,
  type OpenCodePermissionRule,
} from "../src/opencode/install";

const root = path.resolve(import.meta.dir, "..");
const coreDir = path.join(root, "core");
const cliScript = path.join(root, "scripts", "install-opencode.ts");
const AGENT_IDS = [
  "harness-architect",
  "harness-builder",
  "harness-orchestrator",
  "harness-researcher",
  "harness-verifier",
] as const;
const PROMPT_FILES: Record<string, string> = {
  "harness-orchestrator": "orchestrator.md",
  "harness-builder": "builder.md",
  "harness-verifier": "verifier.md",
  "harness-researcher": "researcher.md",
  "harness-architect": "architect.md",
};

const tempDirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function rule(
  action: string,
  resource: string,
  effect: OpenCodePermissionRule["effect"],
): OpenCodePermissionRule {
  return { action, resource, effect };
}

function runCli(args: readonly string[]) {
  return spawnSync(process.execPath, [cliScript, ...args], {
    cwd: root,
    encoding: "utf8",
  });
}

describe("buildHarnessAgents", () => {
  test("builds the five native agents with prompts and no model overrides", () => {
    const set = buildHarnessAgents(coreDir);
    expect(Object.keys(set.agents).sort()).toEqual([...AGENT_IDS]);

    const orchestrator = set.agents["harness-orchestrator"];
    expect(orchestrator).toBeDefined();
    expect(orchestrator!.mode).toBe("primary");
    expect(orchestrator!.hidden).toBeUndefined();
    expect("hidden" in orchestrator!).toBe(false);

    for (const [id, promptFile] of Object.entries(PROMPT_FILES)) {
      const agent = set.agents[id];
      expect(agent).toBeDefined();
      const prompt = readFileSync(path.join(coreDir, "opencode", promptFile), "utf8");
      expect(prompt.trim().length).toBeGreaterThan(0);
      expect(agent!.system).toBe(prompt);
      expect(agent!.description.trim().length).toBeGreaterThan(0);
      expect("model" in agent!).toBe(false);
      expect("steps" in agent!).toBe(false);
      expect("variant" in agent!).toBe(false);
      if (id !== "harness-orchestrator") {
        expect(agent!.mode).toBe("subagent");
        expect(agent!.hidden).toBe(true);
      }
    }
  });

  test("sets exact ordered permissions per role", () => {
    const { agents } = buildHarnessAgents(coreDir);

    expect(agents["harness-orchestrator"]!.permissions).toEqual([
      rule("question", "*", "allow"),
      rule("edit", "*", "deny"),
      rule("subagent", "*", "deny"),
      rule("subagent", "harness-builder", "allow"),
      rule("subagent", "harness-verifier", "allow"),
      rule("subagent", "harness-researcher", "allow"),
      rule("subagent", "harness-architect", "allow"),
    ]);
    expect(agents["harness-builder"]!.permissions).toEqual([
      rule("question", "*", "deny"),
      rule("subagent", "*", "deny"),
    ]);
    for (const id of ["harness-verifier", "harness-researcher"]) {
      expect(agents[id]!.permissions).toEqual([
        rule("question", "*", "deny"),
        rule("edit", "*", "deny"),
        rule("subagent", "*", "deny"),
      ]);
    }
    expect(agents["harness-architect"]!.permissions).toEqual([
      rule("question", "*", "deny"),
      rule("edit", "*", "deny"),
      rule("shell", "*", "deny"),
      rule("subagent", "*", "deny"),
    ]);

    const builderActions = agents["harness-builder"]!.permissions.map((entry) => entry.action);
    expect(builderActions).not.toContain("edit");
    expect(builderActions).not.toContain("shell");
    for (const id of ["harness-verifier", "harness-researcher"]) {
      expect(agents[id]!.permissions.some((entry) => entry.action === "shell")).toBe(false);
    }
  });

  test("throws a clear error when a prompt file is missing", () => {
    const dir = tempDir("harness-opencode-missing-");
    mkdirSync(path.join(dir, "opencode"), { recursive: true });
    writeFileSync(path.join(dir, "opencode", "builder.md"), "builder prompt");

    expect(() => buildHarnessAgents(dir)).toThrow(/missing.*orchestrator\.md/i);
  });

  test("throws a clear error when a prompt file is empty", () => {
    const dir = tempDir("harness-opencode-empty-");
    mkdirSync(path.join(dir, "opencode"), { recursive: true });
    writeFileSync(path.join(dir, "opencode", "orchestrator.md"), "  \n\t\n");

    expect(() => buildHarnessAgents(dir)).toThrow(/empty.*orchestrator\.md/i);
  });
});

describe("installHarnessOpenCodeConfig", () => {
  test("merges V2 agents into a legacy config while preserving all existing data", () => {
    const dir = tempDir("harness-opencode-merge-");
    const configPath = path.join(dir, "opencode.json");
    const existingAgent = {
      mode: "primary",
      prompt: "existing agent",
      model: "opencode-go/deepseek-v4.1-flash",
    };
    const existing: Record<string, unknown> = {
      $schema: "https://opencode.ai/config.json",
      default_agent: "gentle-orchestrator",
      agent: {
        gentleman: { mode: "primary", prompt: "gentleman" },
        "gentle-orchestrator": { mode: "primary", prompt: "gentle" },
      },
      providers: { strata: { baseURL: "http://127.0.0.1:8080" } },
      plugins: [{ name: "plugin-a", enabled: true }],
      mcp: { local: { type: "local", command: ["node", "server.js"] } },
      agents: { "existing-v2": existingAgent },
    };
    writeFileSync(configPath, `${JSON.stringify(existing, null, 2)}\n`);

    const result = installHarnessOpenCodeConfig({
      configPath,
      coreDir,
      timestamp: "20261219T170000Z",
    });

    expect(result.changed).toBe(true);
    expect(result.configPath).toBe(configPath);
    expect(result.createdConfig).toBe(false);
    expect(result.backupPath).toBe(`${configPath}.bak-pre-harness-20261219T170000Z`);
    expect(result.agentIds).toEqual([...AGENT_IDS]);

    const installed = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    for (const key of ["$schema", "default_agent", "agent", "providers", "plugins", "mcp"]) {
      expect(installed[key]).toEqual(existing[key]);
    }
    const expectedAgents = buildHarnessAgents(coreDir).agents;
    const agents = installed.agents as Record<string, unknown>;
    expect(agents["existing-v2"]).toEqual(existingAgent);
    for (const id of AGENT_IDS) {
      expect(agents[id]).toEqual(expectedAgents[id]!);
    }
    expect(Object.keys(agents).sort()).toEqual([...AGENT_IDS, "existing-v2"].sort());
  });

  test("creates a missing config and parent directories", () => {
    const dir = tempDir("harness-opencode-create-");
    const configPath = path.join(dir, "nested", "opencode", "opencode.json");

    const result = installHarnessOpenCodeConfig({
      configPath,
      coreDir,
      timestamp: "20261219T170000Z",
    });

    expect(result.changed).toBe(true);
    expect(result.createdConfig).toBe(true);
    expect(result.backupPath).toBeUndefined();
    expect(result.agentIds).toEqual([...AGENT_IDS]);
    expect(existsSync(`${configPath}.bak-pre-harness-20261219T170000Z`)).toBe(false);
    expect(existsSync(configPath)).toBe(true);

    const parsed = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    expect(parsed.$schema).toBe("https://opencode.ai/config.json");
    const agents = parsed.agents as Record<string, OpenCodeAgentConfig>;
    expect(Object.keys(agents).sort()).toEqual([...AGENT_IDS]);
    expect(agents["harness-orchestrator"]).toEqual(
      buildHarnessAgents(coreDir).agents["harness-orchestrator"]!,
    );
  });

  test("is idempotent and writes identical bytes on a second run", () => {
    const dir = tempDir("harness-opencode-idempotent-");
    const configPath = path.join(dir, "opencode.json");
    writeFileSync(
      configPath,
      `${JSON.stringify({ default_agent: "gentle-orchestrator", agents: {} }, null, 2)}\n`,
    );

    const first = installHarnessOpenCodeConfig({
      configPath,
      coreDir,
      timestamp: "20261219T170000Z",
    });
    expect(first.changed).toBe(true);
    const afterFirst = readFileSync(configPath);

    const second = installHarnessOpenCodeConfig({
      configPath,
      coreDir,
      timestamp: "20261219T170001Z",
    });
    expect(second.changed).toBe(false);
    expect(second.backupPath).toBeUndefined();
    expect(second.createdConfig).toBe(false);
    expect(existsSync(`${configPath}.bak-pre-harness-20261219T170001Z`)).toBe(false);
    expect(readFileSync(configPath).equals(afterFirst)).toBe(true);
  });

  test("backs up exact original bytes when changing an existing config", () => {
    const dir = tempDir("harness-opencode-backup-");
    const configPath = path.join(dir, "opencode.json");
    const originalText = '{"default_agent":"gentle-orchestrator"}\n';
    writeFileSync(configPath, originalText);

    const result = installHarnessOpenCodeConfig({
      configPath,
      coreDir,
      timestamp: "20261219T170000Z",
    });

    const backupPath = `${configPath}.bak-pre-harness-20261219T170000Z`;
    expect(result.changed).toBe(true);
    expect(result.backupPath).toBe(backupPath);
    expect(readFileSync(backupPath, "utf8")).toBe(originalText);
    expect(readFileSync(configPath, "utf8")).not.toBe(originalText);
  });

  test("skips the backup when backup is false", () => {
    const dir = tempDir("harness-opencode-nobackup-");
    const configPath = path.join(dir, "opencode.json");
    writeFileSync(configPath, '{"default_agent":"gentle-orchestrator"}\n');

    const result = installHarnessOpenCodeConfig({
      configPath,
      coreDir,
      backup: false,
      timestamp: "20261219T170000Z",
    });

    expect(result.changed).toBe(true);
    expect(result.backupPath).toBeUndefined();
    expect(existsSync(`${configPath}.bak-pre-harness-20261219T170000Z`)).toBe(false);
    const parsed = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    expect(parsed.default_agent).toBe("gentle-orchestrator");
    expect(Object.keys(parsed.agents as Record<string, unknown>).sort()).toEqual([...AGENT_IDS]);
  });

  test("dryRun reports the change without writing or backing up", () => {
    const dir = tempDir("harness-opencode-dryrun-");
    const configPath = path.join(dir, "opencode.json");
    const originalText = '{"default_agent":"gentle-orchestrator"}\n';
    writeFileSync(configPath, originalText);

    const result = installHarnessOpenCodeConfig({
      configPath,
      coreDir,
      dryRun: true,
      timestamp: "20261219T170000Z",
    });

    expect(result.changed).toBe(true);
    expect(result.createdConfig).toBe(false);
    expect(result.backupPath).toBeUndefined();
    expect(readFileSync(configPath, "utf8")).toBe(originalText);
    expect(existsSync(`${configPath}.bak-pre-harness-20261219T170000Z`)).toBe(false);
  });

  test("dryRun on a missing config reports creation without creating directories", () => {
    const dir = tempDir("harness-opencode-dryrun-missing-");
    const configPath = path.join(dir, "nested", "opencode.json");

    const result = installHarnessOpenCodeConfig({
      configPath,
      coreDir,
      dryRun: true,
      timestamp: "20261219T170000Z",
    });

    expect(result.changed).toBe(true);
    expect(result.createdConfig).toBe(true);
    expect(result.backupPath).toBeUndefined();
    expect(existsSync(configPath)).toBe(false);
    expect(existsSync(path.dirname(configPath))).toBe(false);
  });

  test("throws on invalid JSON without modifying the file", () => {
    const dir = tempDir("harness-opencode-invalid-json-");
    const configPath = path.join(dir, "opencode.json");
    const invalid = '{ "default_agent": ';
    writeFileSync(configPath, invalid);

    expect(() =>
      installHarnessOpenCodeConfig({
        configPath,
        coreDir,
        timestamp: "20261219T170000Z",
      }),
    ).toThrow(/invalid json/i);
    expect(readFileSync(configPath, "utf8")).toBe(invalid);
    expect(existsSync(`${configPath}.bak-pre-harness-20261219T170000Z`)).toBe(false);
  });

  test("throws on non-object JSON configs without modifying the file", () => {
    const dir = tempDir("harness-opencode-nonobject-");
    for (const [index, content] of ["null\n", "[]\n", '"text"\n', "42\n"].entries()) {
      const configPath = path.join(dir, `opencode-${index}.json`);
      writeFileSync(configPath, content);
      expect(() => installHarnessOpenCodeConfig({ configPath, coreDir })).toThrow(/object/i);
      expect(readFileSync(configPath, "utf8")).toBe(content);
    }
  });

  test("throws when existing agents is not an object without modifying the file", () => {
    const dir = tempDir("harness-opencode-bad-agents-");
    const configPath = path.join(dir, "opencode.json");
    const content = '{"agents":[]}\n';
    writeFileSync(configPath, content);

    expect(() => installHarnessOpenCodeConfig({ configPath, coreDir })).toThrow(/agents/i);
    expect(readFileSync(configPath, "utf8")).toBe(content);
  });

  test("writes pretty JSON with a trailing newline and no temp files left", () => {
    const dir = tempDir("harness-opencode-format-");
    const configPath = path.join(dir, "opencode.json");
    writeFileSync(configPath, '{"default_agent":"gentle-orchestrator"}');

    installHarnessOpenCodeConfig({ configPath, coreDir, backup: false });

    const text = readFileSync(configPath, "utf8");
    expect(text.endsWith("\n")).toBe(true);
    expect(text.endsWith("\n\n")).toBe(false);
    const parsed = JSON.parse(text) as unknown;
    expect(text).toBe(`${JSON.stringify(parsed, null, 2)}\n`);
    expect(readdirSync(dir).filter((name) => name.includes(".tmp-"))).toEqual([]);
  });
});

describe("scripts/install-opencode.ts", () => {
  test("dry-run prints JSON and leaves the config untouched", () => {
    const dir = tempDir("harness-opencode-cli-dry-");
    const configPath = path.join(dir, "opencode.json");
    const originalText = '{"default_agent":"gentle-orchestrator"}\n';
    writeFileSync(configPath, originalText);

    const result = runCli(["--config", configPath, "--dry-run"]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const output = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(output.changed).toBe(true);
    expect(output.createdConfig).toBe(false);
    expect(output.configPath).toBe(configPath);
    expect(output.agentIds).toEqual([...AGENT_IDS]);
    expect(output.backupPath).toBeUndefined();
    expect(readFileSync(configPath, "utf8")).toBe(originalText);
    expect(readdirSync(dir).filter((name) => name.includes(".bak-pre-harness-"))).toEqual([]);
  });

  test("real run updates the config and backs up by default", () => {
    const dir = tempDir("harness-opencode-cli-real-");
    const configPath = path.join(dir, "opencode.json");
    const originalText = '{"default_agent":"gentle-orchestrator"}\n';
    writeFileSync(configPath, originalText);

    const result = runCli(["--config", configPath, "--core", coreDir]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const output = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(output.changed).toBe(true);
    expect(output.createdConfig).toBe(false);
    expect(typeof output.backupPath).toBe("string");
    const backupPath = output.backupPath as string;
    expect(backupPath.startsWith(`${configPath}.bak-pre-harness-`)).toBe(true);
    expect(backupPath.endsWith("Z")).toBe(true);
    expect(readFileSync(backupPath, "utf8")).toBe(originalText);
    const installed = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    expect(installed.default_agent).toBe("gentle-orchestrator");
    expect(Object.keys(installed.agents as Record<string, unknown>).sort()).toEqual([...AGENT_IDS]);
  });

  test("supports --core, --no-backup, and creating a missing config", () => {
    const dir = tempDir("harness-opencode-cli-core-");
    const customCore = path.join(dir, "core");
    mkdirSync(path.join(customCore, "opencode"), { recursive: true });
    for (const file of Object.values(PROMPT_FILES)) {
      writeFileSync(path.join(customCore, "opencode", file), `prompt from custom core: ${file}\n`);
    }
    const configPath = path.join(dir, "new", "opencode.json");

    const result = runCli(["--config", configPath, "--core", customCore, "--no-backup"]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const output = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(output.changed).toBe(true);
    expect(output.createdConfig).toBe(true);
    expect(output.backupPath).toBeUndefined();
    const installed = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    const agents = installed.agents as Record<string, OpenCodeAgentConfig>;
    expect(agents["harness-orchestrator"]!.system).toBe(
      "prompt from custom core: orchestrator.md\n",
    );
    expect(
      readdirSync(path.dirname(configPath)).filter((name) => name.includes(".bak-pre-harness-")),
    ).toEqual([]);
  });
});
