import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import * as path from "node:path";
import { isDeepStrictEqual } from "node:util";

export interface OpenCodePermissionRule {
  action: string;
  resource: string;
  effect: "allow" | "deny" | "ask";
}

export interface OpenCodeAgentConfig {
  description: string;
  mode: "primary" | "subagent";
  hidden?: boolean;
  system: string;
  permissions: OpenCodePermissionRule[];
}

export interface HarnessAgentSet {
  agents: Record<string, OpenCodeAgentConfig>;
}

export interface InstallResult {
  changed: boolean;
  configPath: string;
  backupPath?: string;
  agentIds: string[];
  createdConfig: boolean;
}

type JsonObject = Record<string, unknown>;

const DEFAULT_SCHEMA = "https://opencode.ai/config.json";

const PROMPT_FILES = {
  "harness-orchestrator": "orchestrator.md",
  "harness-builder": "builder.md",
  "harness-verifier": "verifier.md",
  "harness-researcher": "researcher.md",
  "harness-architect": "architect.md",
} as const;

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readPrompt(coreDir: string, fileName: string): string {
  const promptPath = path.join(coreDir, "opencode", fileName);
  let content: string;
  try {
    content = readFileSync(promptPath, "utf8");
  } catch {
    throw new Error(`Missing harness prompt file: ${promptPath}`);
  }
  if (content.trim().length === 0) {
    throw new Error(`Empty harness prompt file: ${promptPath}`);
  }
  return content;
}

export function buildHarnessAgents(coreDir: string): HarnessAgentSet {
  const orchestratorPrompt = readPrompt(coreDir, PROMPT_FILES["harness-orchestrator"]);
  const builderPrompt = readPrompt(coreDir, PROMPT_FILES["harness-builder"]);
  const verifierPrompt = readPrompt(coreDir, PROMPT_FILES["harness-verifier"]);
  const researcherPrompt = readPrompt(coreDir, PROMPT_FILES["harness-researcher"]);
  const architectPrompt = readPrompt(coreDir, PROMPT_FILES["harness-architect"]);

  const agents: Record<string, OpenCodeAgentConfig> = {
    "harness-orchestrator": {
      description:
        "Coordinates coding work in OpenCode: clarifies user decisions, plans, delegates to harness subagents, verifies outcomes, and reports results.",
      mode: "primary",
      system: orchestratorPrompt,
      permissions: [
        { action: "question", resource: "*", effect: "allow" },
        { action: "edit", resource: "*", effect: "deny" },
        { action: "subagent", resource: "*", effect: "deny" },
        { action: "subagent", resource: "harness-builder", effect: "allow" },
        { action: "subagent", resource: "harness-verifier", effect: "allow" },
        { action: "subagent", resource: "harness-researcher", effect: "allow" },
        { action: "subagent", resource: "harness-architect", effect: "allow" },
      ],
    },
    "harness-builder": {
      description:
        "Single writer for a bounded task: implements the change and tests, runs checks, and returns a structured handoff.",
      mode: "subagent",
      hidden: true,
      system: builderPrompt,
      permissions: [
        { action: "question", resource: "*", effect: "deny" },
        { action: "subagent", resource: "*", effect: "deny" },
      ],
    },
    "harness-verifier": {
      description:
        "Independent read-only verifier: checks acceptance criteria, diff, tests, and evidence, and returns a binding verdict.",
      mode: "subagent",
      hidden: true,
      system: verifierPrompt,
      permissions: [
        { action: "question", resource: "*", effect: "deny" },
        { action: "edit", resource: "*", effect: "deny" },
        { action: "subagent", resource: "*", effect: "deny" },
      ],
    },
    "harness-researcher": {
      description:
        "Read-only researcher: answers a bounded question with cited evidence.",
      mode: "subagent",
      hidden: true,
      system: researcherPrompt,
      permissions: [
        { action: "question", resource: "*", effect: "deny" },
        { action: "edit", resource: "*", effect: "deny" },
        { action: "subagent", resource: "*", effect: "deny" },
      ],
    },
    "harness-architect": {
      description:
        "Read-only architect: produces decision-ready design options, tradeoffs, and a recommendation.",
      mode: "subagent",
      hidden: true,
      system: architectPrompt,
      permissions: [
        { action: "question", resource: "*", effect: "deny" },
        { action: "edit", resource: "*", effect: "deny" },
        { action: "shell", resource: "*", effect: "deny" },
        { action: "subagent", resource: "*", effect: "deny" },
      ],
    },
  };

  return { agents };
}

function backupTimestamp(): string {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function readExistingConfig(configPath: string): { exists: boolean; config: JsonObject } {
  if (!existsSync(configPath)) {
    return { exists: false, config: { $schema: DEFAULT_SCHEMA } };
  }

  const raw = readFileSync(configPath, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Invalid JSON in OpenCode config ${configPath}: ${messageOf(error)}`);
  }
  if (!isJsonObject(parsed)) {
    throw new Error(`OpenCode config ${configPath} must be a JSON object`);
  }
  return { exists: true, config: parsed };
}

function existingAgents(configPath: string, config: JsonObject): JsonObject {
  const value = config["agents"];
  if (value === undefined) return {};
  if (!isJsonObject(value)) {
    throw new Error(
      `Invalid "agents" field in OpenCode config ${configPath}: expected a JSON object`,
    );
  }
  return value;
}

function writeAtomically(configPath: string, content: string): void {
  const directory = path.dirname(configPath);
  mkdirSync(directory, { recursive: true });
  const tempPath = path.join(
    directory,
    `.${path.basename(configPath)}.${process.pid}.${randomUUID()}.tmp`,
  );
  try {
    writeFileSync(tempPath, content, "utf8");
    renameSync(tempPath, configPath);
  } catch (error) {
    try {
      unlinkSync(tempPath);
    } catch {
      // Temp file may not have been created; preserve the original error.
    }
    throw error;
  }
}

export function installHarnessOpenCodeConfig(options: {
  configPath: string;
  coreDir: string;
  backup?: boolean;
  dryRun?: boolean;
  timestamp?: string;
}): InstallResult {
  const { configPath, coreDir } = options;
  const { exists, config } = readExistingConfig(configPath);
  const currentAgents = existingAgents(configPath, config);
  const harness = buildHarnessAgents(coreDir);
  const agentIds = Object.keys(harness.agents).sort();
  const createdConfig = !exists;

  const upToDate = Object.entries(harness.agents).every(([id, desired]) =>
    isDeepStrictEqual(currentAgents[id], desired),
  );
  if (exists && upToDate) {
    return { changed: false, configPath, agentIds, createdConfig };
  }

  if (options.dryRun === true) {
    return { changed: true, configPath, agentIds, createdConfig };
  }

  let backupPath: string | undefined;
  if (exists && options.backup !== false) {
    const timestamp = options.timestamp ?? backupTimestamp();
    backupPath = `${configPath}.bak-pre-harness-${timestamp}`;
    copyFileSync(configPath, backupPath);
  }

  const mergedAgents: JsonObject = { ...currentAgents };
  for (const [id, agent] of Object.entries(harness.agents)) {
    mergedAgents[id] = agent;
  }
  const merged: JsonObject = { ...config, agents: mergedAgents };
  writeAtomically(configPath, `${JSON.stringify(merged, null, 2)}\n`);

  const result: InstallResult = {
    changed: true,
    configPath,
    agentIds,
    createdConfig,
  };
  if (backupPath !== undefined) result.backupPath = backupPath;
  return result;
}
