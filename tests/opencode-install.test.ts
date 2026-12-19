import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { listBackups } from "../src/config/backups";
import {
  buildAlhAgents,
  installAlhOpenCodeConfig,
  type OpenCodeAgentConfig,
  type OpenCodePermissionRule,
} from "../src/config/opencode-install";

const root = path.resolve(import.meta.dir, "..");
const coreDir = path.join(root, "core");
const cliScript = path.join(root, "src", "cli.ts");
const AGENT_IDS = [
  "alh-architect",
  "alh-builder",
  "alh-orchestrator",
  "alh-researcher",
  "alh-verifier",
] as const;
const LEGACY_AGENT_IDS = [
  "harness-architect",
  "harness-builder",
  "harness-orchestrator",
  "harness-researcher",
  "harness-verifier",
] as const;
const PROMPT_FILES: Record<string, string> = {
  "alh-orchestrator": "orchestrator.md",
  "alh-builder": "builder.md",
  "alh-verifier": "verifier.md",
  "alh-researcher": "researcher.md",
  "alh-architect": "architect.md",
};

const tempDirs: string[] = [];
let originalStateHome: string | undefined;
let stateHome = "";

beforeEach(() => {
  originalStateHome = process.env.XDG_STATE_HOME;
  stateHome = mkdtempSync(path.join(tmpdir(), "alh-opencode-state-"));
  tempDirs.push(stateHome);
  process.env.XDG_STATE_HOME = stateHome;
});

afterEach(() => {
  if (originalStateHome === undefined) {
    delete process.env.XDG_STATE_HOME;
  } else {
    process.env.XDG_STATE_HOME = originalStateHome;
  }
  originalStateHome = undefined;
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function stateBackupRoot(): string {
  return path.join(stateHome, "alh", "backups");
}

function backupsFor(configPath: string) {
  return listBackups({
    backupRoot: stateBackupRoot(),
    targetPaths: [configPath],
  });
}

function rule(
  action: string,
  resource: string,
  effect: OpenCodePermissionRule["effect"],
): OpenCodePermissionRule {
  return { action, resource, effect };
}

function runCli(args: readonly string[]) {
  return spawnSync(process.execPath, [cliScript, "config", "install-open-code", ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, XDG_STATE_HOME: stateHome },
  });
}

function runTopCli(args: readonly string[]) {
  return spawnSync(process.execPath, [cliScript, ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, XDG_STATE_HOME: stateHome },
  });
}

describe("buildAlhAgents", () => {
  test("builds the five native agents with prompts and no model overrides", () => {
    const set = buildAlhAgents(coreDir);
    expect(Object.keys(set.agents).sort()).toEqual([...AGENT_IDS]);

    const orchestrator = set.agents["alh-orchestrator"];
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
      expect(agent!.description).toContain("alh");
      expect(agent!.description).not.toMatch(/harness/i);
      expect("model" in agent!).toBe(false);
      expect("steps" in agent!).toBe(false);
      expect("variant" in agent!).toBe(false);
      if (id !== "alh-orchestrator") {
        expect(agent!.mode).toBe("subagent");
        expect(agent!.hidden).toBe(true);
      }
    }
  });

  test("sets exact ordered permissions per role", () => {
    const { agents } = buildAlhAgents(coreDir);

    expect(agents["alh-orchestrator"]!.permissions).toEqual([
      rule("question", "*", "allow"),
      rule("edit", "*", "deny"),
      rule("subagent", "*", "deny"),
      rule("subagent", "alh-builder", "allow"),
      rule("subagent", "alh-verifier", "allow"),
      rule("subagent", "alh-researcher", "allow"),
      rule("subagent", "alh-architect", "allow"),
    ]);
    expect(agents["alh-builder"]!.permissions).toEqual([
      rule("question", "*", "deny"),
      rule("subagent", "*", "deny"),
    ]);
    for (const id of ["alh-verifier", "alh-researcher"]) {
      expect(agents[id]!.permissions).toEqual([
        rule("question", "*", "deny"),
        rule("edit", "*", "deny"),
        rule("subagent", "*", "deny"),
      ]);
    }
    expect(agents["alh-architect"]!.permissions).toEqual([
      rule("question", "*", "deny"),
      rule("edit", "*", "deny"),
      rule("shell", "*", "deny"),
      rule("subagent", "*", "deny"),
    ]);

    const builderActions = agents["alh-builder"]!.permissions.map((entry) => entry.action);
    expect(builderActions).not.toContain("edit");
    expect(builderActions).not.toContain("shell");
    for (const id of ["alh-verifier", "alh-researcher"]) {
      expect(agents[id]!.permissions.some((entry) => entry.action === "shell")).toBe(false);
    }
  });

  test("throws a clear error when a prompt file is missing", () => {
    const dir = tempDir("alh-opencode-missing-");
    mkdirSync(path.join(dir, "opencode"), { recursive: true });
    writeFileSync(path.join(dir, "opencode", "builder.md"), "builder prompt");

    expect(() => buildAlhAgents(dir)).toThrow(
      /Missing alh prompt file:.*orchestrator\.md/i,
    );
  });

  test("throws a clear error when a prompt file is empty", () => {
    const dir = tempDir("alh-opencode-empty-");
    mkdirSync(path.join(dir, "opencode"), { recursive: true });
    writeFileSync(path.join(dir, "opencode", "orchestrator.md"), "  \n\t\n");

    expect(() => buildAlhAgents(dir)).toThrow(/Empty alh prompt file:.*orchestrator\.md/i);
  });
});

describe("installAlhOpenCodeConfig", () => {
  test("merges V2 agents into a legacy config while preserving all existing data", () => {
    const dir = tempDir("alh-opencode-merge-");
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
    const originalBytes = readFileSync(configPath);

    const result = installAlhOpenCodeConfig({
      configPath,
      coreDir,
      timestamp: "20261219T170000Z",
    });

    expect(result.changed).toBe(true);
    expect(result.configPath).toBe(configPath);
    expect(result.createdConfig).toBe(false);
    expect(typeof result.backupPath).toBe("string");
    expect(result.backupPath!.startsWith(`${stateBackupRoot()}${path.sep}`)).toBe(true);
    expect(existsSync(result.backupPath!)).toBe(true);
    expect(readFileSync(result.backupPath!).equals(originalBytes)).toBe(true);
    expect(readdirSync(dir).filter((name) => name.includes(".bak-pre-alh-"))).toEqual([]);
    expect(result.agentIds).toEqual([...AGENT_IDS]);

    const installed = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    for (const key of ["$schema", "default_agent", "agent", "providers", "plugins", "mcp"]) {
      expect(installed[key]).toEqual(existing[key]);
    }
    const expectedAgents = buildAlhAgents(coreDir).agents;
    const agents = installed.agents as Record<string, unknown>;
    expect(agents["existing-v2"]).toEqual(existingAgent);
    for (const id of AGENT_IDS) {
      expect(agents[id]).toEqual(expectedAgents[id]!);
    }
    expect(Object.keys(agents).sort()).toEqual([...AGENT_IDS, "existing-v2"].sort());
  });

  test("removes legacy managed harness agents and preserves everything else", () => {
    const dir = tempDir("alh-opencode-migration-");
    const configPath = path.join(dir, "opencode.json");
    const legacyAgent = {
      mode: "primary",
      prompt: "legacy managed agent",
      model: "opencode-go/deepseek-v4.1-flash",
    };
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
      agents: {
        "harness-orchestrator": legacyAgent,
        "harness-builder": { ...legacyAgent, mode: "subagent", hidden: true },
        "harness-verifier": { ...legacyAgent, mode: "subagent", hidden: true },
        "harness-researcher": { ...legacyAgent, mode: "subagent", hidden: true },
        "harness-architect": { ...legacyAgent, mode: "subagent", hidden: true },
        "custom-agent": existingAgent,
      },
    };
    const originalText = `${JSON.stringify(existing, null, 2)}\n`;
    writeFileSync(configPath, originalText);

    const result = installAlhOpenCodeConfig({
      configPath,
      coreDir,
      timestamp: "20261219T170000Z",
    });

    expect(result.changed).toBe(true);
    expect(result.createdConfig).toBe(false);
    expect(result.agentIds).toEqual([...AGENT_IDS]);
    expect(typeof result.backupPath).toBe("string");
    expect(result.backupPath!.startsWith(`${stateBackupRoot()}${path.sep}`)).toBe(true);
    expect(readFileSync(result.backupPath!, "utf8")).toBe(originalText);
    expect(readdirSync(dir).filter((name) => name.includes(".bak-pre-alh-"))).toEqual([]);

    const installed = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    for (const [key, value] of Object.entries(existing)) {
      if (key === "agents") continue;
      expect(installed[key]).toEqual(value);
    }
    expect(installed.default_agent).toBe("gentle-orchestrator");
    const agents = installed.agents as Record<string, unknown>;
    expect(agents["custom-agent"]).toEqual(existingAgent);
    for (const id of LEGACY_AGENT_IDS) {
      expect(Object.prototype.hasOwnProperty.call(agents, id)).toBe(false);
    }
    const expectedAgents = buildAlhAgents(coreDir).agents;
    for (const id of AGENT_IDS) {
      expect(agents[id]).toEqual(expectedAgents[id]!);
    }
    expect(Object.keys(agents).sort()).toEqual([...AGENT_IDS, "custom-agent"].sort());
  });

  test("reports a change and removes legacy agents when alh agents are already present", () => {
    const dir = tempDir("alh-opencode-migration-idempotent-");
    const configPath = path.join(dir, "opencode.json");
    const desired = buildAlhAgents(coreDir).agents;
    const originalText = `${JSON.stringify(
      {
        default_agent: "gentle-orchestrator",
        agents: {
          ...desired,
          "harness-builder": { mode: "subagent", system: "legacy" },
        },
      },
      null,
      2,
    )}\n`;
    writeFileSync(configPath, originalText);

    const first = installAlhOpenCodeConfig({
      configPath,
      coreDir,
      timestamp: "20261219T170000Z",
    });
    expect(first.changed).toBe(true);
    expect(first.createdConfig).toBe(false);
    expect(typeof first.backupPath).toBe("string");
    expect(first.backupPath!.startsWith(`${stateBackupRoot()}${path.sep}`)).toBe(true);
    expect(readFileSync(first.backupPath!, "utf8")).toBe(originalText);
    expect(readdirSync(dir).filter((name) => name.includes(".bak-pre-alh-"))).toEqual([]);

    const afterFirst = readFileSync(configPath);
    const parsed = JSON.parse(afterFirst.toString()) as Record<string, unknown>;
    expect(parsed.default_agent).toBe("gentle-orchestrator");
    const agents = parsed.agents as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(agents, "harness-builder")).toBe(false);
    expect(Object.keys(agents).sort()).toEqual([...AGENT_IDS]);
    for (const id of AGENT_IDS) {
      expect(agents[id]).toEqual(desired[id]!);
    }

    const second = installAlhOpenCodeConfig({
      configPath,
      coreDir,
      timestamp: "20261219T170001Z",
    });
    expect(second.changed).toBe(false);
    expect(second.backupPath).toBeUndefined();
    expect(second.createdConfig).toBe(false);
    expect(backupsFor(configPath).length).toBe(1);
    expect(readFileSync(configPath).equals(afterFirst)).toBe(true);
  });

  test("creates a missing config and parent directories", () => {
    const dir = tempDir("alh-opencode-create-");
    const configPath = path.join(dir, "nested", "opencode", "opencode.json");

    const result = installAlhOpenCodeConfig({
      configPath,
      coreDir,
      timestamp: "20261219T170000Z",
    });

    expect(result.changed).toBe(true);
    expect(result.createdConfig).toBe(true);
    expect(result.backupPath).toBeUndefined();
    expect(result.agentIds).toEqual([...AGENT_IDS]);
    expect(backupsFor(configPath)).toEqual([]);
    expect(existsSync(configPath)).toBe(true);

    const parsed = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    expect(parsed.$schema).toBe("https://opencode.ai/config.json");
    const agents = parsed.agents as Record<string, OpenCodeAgentConfig>;
    expect(Object.keys(agents).sort()).toEqual([...AGENT_IDS]);
    expect(agents["alh-orchestrator"]).toEqual(
      buildAlhAgents(coreDir).agents["alh-orchestrator"]!,
    );
  });

  test("is idempotent and writes identical bytes on a second run", () => {
    const dir = tempDir("alh-opencode-idempotent-");
    const configPath = path.join(dir, "opencode.json");
    writeFileSync(
      configPath,
      `${JSON.stringify({ default_agent: "gentle-orchestrator", agents: {} }, null, 2)}\n`,
    );

    const first = installAlhOpenCodeConfig({
      configPath,
      coreDir,
      timestamp: "20261219T170000Z",
    });
    expect(first.changed).toBe(true);
    const afterFirst = readFileSync(configPath);

    const second = installAlhOpenCodeConfig({
      configPath,
      coreDir,
      timestamp: "20261219T170001Z",
    });
    expect(second.changed).toBe(false);
    expect(second.backupPath).toBeUndefined();
    expect(second.createdConfig).toBe(false);
    expect(backupsFor(configPath).length).toBe(1);
    expect(readFileSync(configPath).equals(afterFirst)).toBe(true);
  });

  test("backs up exact original bytes when changing an existing config", () => {
    const dir = tempDir("alh-opencode-backup-");
    const configPath = path.join(dir, "opencode.json");
    const originalText = '{"default_agent":"gentle-orchestrator"}\n';
    writeFileSync(configPath, originalText);

    const result = installAlhOpenCodeConfig({
      configPath,
      coreDir,
      timestamp: "20261219T170000Z",
    });

    expect(result.changed).toBe(true);
    expect(typeof result.backupPath).toBe("string");
    const backupPath = result.backupPath!;
    expect(backupPath.startsWith(`${stateBackupRoot()}${path.sep}`)).toBe(true);
    expect(existsSync(backupPath)).toBe(true);
    expect(readFileSync(backupPath, "utf8")).toBe(originalText);
    expect(readFileSync(configPath, "utf8")).not.toBe(originalText);
    expect(readdirSync(dir).filter((name) => name.includes(".bak-pre-alh-"))).toEqual([]);
    expect(backupsFor(configPath).length).toBe(1);
  });

  test("skips the backup when backup is false", () => {
    const dir = tempDir("alh-opencode-nobackup-");
    const configPath = path.join(dir, "opencode.json");
    writeFileSync(configPath, '{"default_agent":"gentle-orchestrator"}\n');

    const result = installAlhOpenCodeConfig({
      configPath,
      coreDir,
      backup: false,
      timestamp: "20261219T170000Z",
    });

    expect(result.changed).toBe(true);
    expect(result.backupPath).toBeUndefined();
    expect(backupsFor(configPath)).toEqual([]);
    expect(existsSync(`${configPath}.bak-pre-alh-20261219T170000Z`)).toBe(false);
    const parsed = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    expect(parsed.default_agent).toBe("gentle-orchestrator");
    expect(Object.keys(parsed.agents as Record<string, unknown>).sort()).toEqual([...AGENT_IDS]);
  });

  test("dryRun reports the change without writing or backing up", () => {
    const dir = tempDir("alh-opencode-dryrun-");
    const configPath = path.join(dir, "opencode.json");
    const originalText = '{"default_agent":"gentle-orchestrator"}\n';
    writeFileSync(configPath, originalText);

    const result = installAlhOpenCodeConfig({
      configPath,
      coreDir,
      dryRun: true,
      timestamp: "20261219T170000Z",
    });

    expect(result.changed).toBe(true);
    expect(result.createdConfig).toBe(false);
    expect(result.backupPath).toBeUndefined();
    expect(readFileSync(configPath, "utf8")).toBe(originalText);
    expect(backupsFor(configPath)).toEqual([]);
    expect(existsSync(`${configPath}.bak-pre-alh-20261219T170000Z`)).toBe(false);
  });

  test("dryRun reports a legacy migration without writing or backing up", () => {
    const dir = tempDir("alh-opencode-dryrun-migration-");
    const configPath = path.join(dir, "opencode.json");
    const desired = buildAlhAgents(coreDir).agents;
    const originalText = `${JSON.stringify(
      {
        default_agent: "gentle-orchestrator",
        agents: {
          ...desired,
          "harness-orchestrator": { mode: "primary", system: "legacy" },
        },
      },
      null,
      2,
    )}\n`;
    writeFileSync(configPath, originalText);

    const result = installAlhOpenCodeConfig({
      configPath,
      coreDir,
      dryRun: true,
      timestamp: "20261219T170000Z",
    });

    expect(result.changed).toBe(true);
    expect(result.backupPath).toBeUndefined();
    expect(readFileSync(configPath, "utf8")).toBe(originalText);
    expect(backupsFor(configPath)).toEqual([]);
    expect(existsSync(`${configPath}.bak-pre-alh-20261219T170000Z`)).toBe(false);
  });

  test("dryRun on a missing config reports creation without creating directories", () => {
    const dir = tempDir("alh-opencode-dryrun-missing-");
    const configPath = path.join(dir, "nested", "opencode.json");

    const result = installAlhOpenCodeConfig({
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
    expect(backupsFor(configPath)).toEqual([]);
  });

  test("throws on invalid JSON without modifying the file", () => {
    const dir = tempDir("alh-opencode-invalid-json-");
    const configPath = path.join(dir, "opencode.json");
    const invalid = '{ "default_agent": ';
    writeFileSync(configPath, invalid);

    expect(() =>
      installAlhOpenCodeConfig({
        configPath,
        coreDir,
        timestamp: "20261219T170000Z",
      }),
    ).toThrow(/invalid json/i);
    expect(readFileSync(configPath, "utf8")).toBe(invalid);
    expect(existsSync(`${configPath}.bak-pre-alh-20261219T170000Z`)).toBe(false);
  });

  test("throws on non-object JSON configs without modifying the file", () => {
    const dir = tempDir("alh-opencode-nonobject-");
    for (const [index, content] of ["null\n", "[]\n", '"text"\n', "42\n"].entries()) {
      const configPath = path.join(dir, `opencode-${index}.json`);
      writeFileSync(configPath, content);
      expect(() => installAlhOpenCodeConfig({ configPath, coreDir })).toThrow(/object/i);
      expect(readFileSync(configPath, "utf8")).toBe(content);
    }
  });

  test("throws when existing agents is not an object without modifying the file", () => {
    const dir = tempDir("alh-opencode-bad-agents-");
    const configPath = path.join(dir, "opencode.json");
    const content = '{"agents":[]}\n';
    writeFileSync(configPath, content);

    expect(() => installAlhOpenCodeConfig({ configPath, coreDir })).toThrow(/agents/i);
    expect(readFileSync(configPath, "utf8")).toBe(content);
  });

  test("writes pretty JSON with a trailing newline and no temp files left", () => {
    const dir = tempDir("alh-opencode-format-");
    const configPath = path.join(dir, "opencode.json");
    writeFileSync(configPath, '{"default_agent":"gentle-orchestrator"}');

    installAlhOpenCodeConfig({ configPath, coreDir, backup: false });

    const text = readFileSync(configPath, "utf8");
    expect(text.endsWith("\n")).toBe(true);
    expect(text.endsWith("\n\n")).toBe(false);
    const parsed = JSON.parse(text) as unknown;
    expect(text).toBe(`${JSON.stringify(parsed, null, 2)}\n`);
    expect(readdirSync(dir).filter((name) => name.includes(".tmp"))).toEqual([]);
  });

  test("preserves exact 0600/0640 modes and keeps same-timestamp backups collision-safe", () => {
    const dir = tempDir("alh-opencode-mode-");
    const configPath = path.join(dir, "opencode.json");
    const originalText = '{"default_agent":"gentle-orchestrator"}\n';
    writeFileSync(configPath, originalText);
    chmodSync(configPath, 0o600);

    const first = installAlhOpenCodeConfig({
      configPath,
      coreDir,
      timestamp: "20261219T170000Z",
    });
    expect(first.changed).toBe(true);
    expect(typeof first.backupPath).toBe("string");
    expect(first.backupPath!.startsWith(`${stateBackupRoot()}${path.sep}`)).toBe(true);
    expect(first.backupPath!).toContain("20261219T170000Z");
    expect(statSync(configPath).mode & 0o7777).toBe(0o600);
    expect(statSync(first.backupPath!).mode & 0o7777).toBe(0o600);
    expect(readFileSync(first.backupPath!, "utf8")).toBe(originalText);

    const current = JSON.parse(readFileSync(configPath, "utf8")) as any;
    current.agents["harness-builder"] = { mode: "subagent", system: "legacy" };
    const secondOriginalText = `${JSON.stringify(current, null, 2)}\n`;
    writeFileSync(configPath, secondOriginalText);
    chmodSync(configPath, 0o640);

    const second = installAlhOpenCodeConfig({
      configPath,
      coreDir,
      timestamp: "20261219T170000Z",
    });
    expect(second.changed).toBe(true);
    expect(second.backupPath).toBeDefined();
    expect(second.backupPath).not.toBe(first.backupPath);
    expect(existsSync(first.backupPath!)).toBe(true);
    expect(existsSync(second.backupPath!)).toBe(true);
    expect(readFileSync(first.backupPath!, "utf8")).toBe(originalText);
    expect(readFileSync(second.backupPath!, "utf8")).toBe(secondOriginalText);
    expect(statSync(second.backupPath!).mode & 0o7777).toBe(0o640);
    expect(statSync(configPath).mode & 0o7777).toBe(0o640);
    expect(backupsFor(configPath).length).toBe(2);
    expect(readdirSync(dir).filter((name) => name.includes(".bak-pre-alh-"))).toEqual([]);
    expect(
      readdirSync(path.dirname(first.backupPath!)).filter((name) => name.includes(".tmp")),
    ).toEqual([]);
  });

  test("resolves a symlinked config target without replacing the symlink and preserves its mode", () => {
    const dir = tempDir("alh-opencode-symlink-");
    const realDir = path.join(dir, "real");
    mkdirSync(realDir, { recursive: true });
    const realPath = path.join(realDir, "opencode.json");
    const linkPath = path.join(dir, "opencode.json");
    const originalText = '{"default_agent":"gentle-orchestrator"}\n';
    writeFileSync(realPath, originalText);
    chmodSync(realPath, 0o600);
    symlinkSync(realPath, linkPath);

    const result = installAlhOpenCodeConfig({
      configPath: linkPath,
      coreDir,
      timestamp: "20261219T170000Z",
    });

    expect(result.changed).toBe(true);
    expect(result.configPath).toBe(linkPath);
    expect(lstatSync(linkPath).isSymbolicLink()).toBe(true);
    expect(readlinkSync(linkPath)).toBe(realPath);
    const installed = JSON.parse(readFileSync(realPath, "utf8")) as any;
    expect(installed.default_agent).toBe("gentle-orchestrator");
    expect(Object.keys(installed.agents as Record<string, unknown>).sort()).toEqual([...AGENT_IDS]);
    expect(statSync(realPath).mode & 0o7777).toBe(0o600);
    expect(typeof result.backupPath).toBe("string");
    expect(result.backupPath!.startsWith(`${stateBackupRoot()}${path.sep}`)).toBe(true);
    expect(readFileSync(result.backupPath!, "utf8")).toBe(originalText);
    expect(statSync(result.backupPath!).mode & 0o7777).toBe(0o600);
    expect(
      readdirSync(realDir).filter(
        (name) => name.includes(".tmp") || name.includes(".bak-pre-alh-"),
      ),
    ).toEqual([]);
    expect(
      readdirSync(dir).filter(
        (name) => name.includes(".tmp") || name.includes(".bak-pre-alh-"),
      ),
    ).toEqual([]);
    const backups = backupsFor(linkPath);
    expect(backups.length).toBe(1);
    expect(backups[0]!.targetPath).toBe(realpathSync(realPath));
  });
});

describe("alh config install-open-code CLI", () => {
  test("dry-run prints JSON and leaves the config untouched", () => {
    const dir = tempDir("alh-opencode-cli-dry-");
    const configPath = path.join(dir, "opencode.json");
    const originalText = '{"default_agent":"gentle-orchestrator"}\n';
    writeFileSync(configPath, originalText);

    const result = runCli(["--config", configPath, `--core=${coreDir}`, "--dry-run"]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const output = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(output.changed).toBe(true);
    expect(output.createdConfig).toBe(false);
    expect(output.configPath).toBe(configPath);
    expect(output.agentIds).toEqual([...AGENT_IDS]);
    expect(output.backupPath).toBeUndefined();
    expect("backupPath" in output).toBe(false);
    expect(readFileSync(configPath, "utf8")).toBe(originalText);
    expect(readdirSync(dir).filter((name) => name.includes(".bak-pre-alh-"))).toEqual([]);
    expect(backupsFor(configPath)).toEqual([]);
  });

  test("real run updates the config and backs up by default", () => {
    const dir = tempDir("alh-opencode-cli-real-");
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
    expect(backupPath.startsWith(`${stateBackupRoot()}${path.sep}`)).toBe(true);
    expect(path.basename(backupPath)).toMatch(/\.bak$/);
    expect(readFileSync(backupPath, "utf8")).toBe(originalText);
    expect(readdirSync(dir).filter((name) => name.includes(".bak-pre-alh-"))).toEqual([]);
    expect(backupsFor(configPath).length).toBe(1);
    const installed = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    expect(installed.default_agent).toBe("gentle-orchestrator");
    expect(Object.keys(installed.agents as Record<string, unknown>).sort()).toEqual([...AGENT_IDS]);
  });

  test("supports --config=..., --core <custom>, --no-backup, and creating a missing config", () => {
    const dir = tempDir("alh-opencode-cli-core-");
    const customCore = path.join(dir, "core");
    mkdirSync(path.join(customCore, "opencode"), { recursive: true });
    for (const file of Object.values(PROMPT_FILES)) {
      writeFileSync(path.join(customCore, "opencode", file), `prompt from custom core: ${file}\n`);
    }
    const configPath = path.join(dir, "new", "opencode.json");

    const result = runCli([`--config=${configPath}`, "--core", customCore, "--no-backup"]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const output = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(output.changed).toBe(true);
    expect(output.createdConfig).toBe(true);
    expect(output.configPath).toBe(configPath);
    expect(output.backupPath).toBeUndefined();
    expect(existsSync(path.dirname(configPath))).toBe(true);
    const installed = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    const agents = installed.agents as Record<string, OpenCodeAgentConfig>;
    expect(agents["alh-orchestrator"]!.system).toBe(
      "prompt from custom core: orchestrator.md\n",
    );
    expect(
      readdirSync(path.dirname(configPath)).filter((name) => name.includes(".bak-pre-alh-")),
    ).toEqual([]);
    expect(backupsFor(configPath)).toEqual([]);
  });

  test("rejects unknown options without modifying the config", () => {
    const dir = tempDir("alh-opencode-cli-unknown-");
    const configPath = path.join(dir, "opencode.json");
    const originalText = '{"default_agent":"gentle-orchestrator"}\n';
    writeFileSync(configPath, originalText);

    const result = runCli(["--config", configPath, "--bogus"]);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(/^error: /);
    expect(result.stderr).toMatch(/unknown option: --bogus/i);
    expect(readFileSync(configPath, "utf8")).toBe(originalText);
    expect(readdirSync(dir).filter((name) => name.includes(".bak-pre-alh-"))).toEqual([]);
    expect(backupsFor(configPath)).toEqual([]);
  });

  test("prints usage for --help, -h, and help", () => {
    for (const args of [["--help"], ["-h"], ["help"]]) {
      const result = runTopCli(args);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toContain("usage: alh <command> [options]");
      expect(result.stdout).toContain("config install-open-code [options]");
      expect(result.stdout).toContain("~/.config/opencode/opencode.json");
    }
  });
});
