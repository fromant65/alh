import { existsSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  canonicalTargetPath,
  writeFileAtomic,
  type AtomicWriteOptions,
} from "./atomic";
import { createBackup, type CreateBackupInput } from "./backups";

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

export interface AlhAgentSet {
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

const LEGACY_MANAGED_AGENT_IDS = [
  "harness-orchestrator",
  "harness-builder",
  "harness-verifier",
  "harness-researcher",
  "harness-architect",
] as const;

const PROMPT_FILES = {
  "alh-orchestrator": "orchestrator.md",
  "alh-builder": "builder.md",
  "alh-verifier": "verifier.md",
  "alh-researcher": "researcher.md",
  "alh-architect": "architect.md",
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
    throw new Error(`Missing alh prompt file: ${promptPath}`);
  }
  if (content.trim().length === 0) {
    throw new Error(`Empty alh prompt file: ${promptPath}`);
  }
  return content;
}

export function buildAlhAgents(coreDir: string): AlhAgentSet {
  const orchestratorPrompt = readPrompt(coreDir, PROMPT_FILES["alh-orchestrator"]);
  const builderPrompt = readPrompt(coreDir, PROMPT_FILES["alh-builder"]);
  const verifierPrompt = readPrompt(coreDir, PROMPT_FILES["alh-verifier"]);
  const researcherPrompt = readPrompt(coreDir, PROMPT_FILES["alh-researcher"]);
  const architectPrompt = readPrompt(coreDir, PROMPT_FILES["alh-architect"]);

  const agents: Record<string, OpenCodeAgentConfig> = {
    "alh-orchestrator": {
      description:
        "Coordinates coding work in OpenCode: clarifies user decisions, plans, delegates to alh subagents, verifies outcomes, and reports results.",
      mode: "primary",
      system: orchestratorPrompt,
      permissions: [
        { action: "question", resource: "*", effect: "allow" },
        { action: "edit", resource: "*", effect: "deny" },
        { action: "subagent", resource: "*", effect: "deny" },
        { action: "subagent", resource: "alh-builder", effect: "allow" },
        { action: "subagent", resource: "alh-verifier", effect: "allow" },
        { action: "subagent", resource: "alh-researcher", effect: "allow" },
        { action: "subagent", resource: "alh-architect", effect: "allow" },
      ],
    },
    "alh-builder": {
      description:
        "Single writer for a bounded alh task: implements the change and tests, runs checks, and returns a structured handoff.",
      mode: "subagent",
      hidden: true,
      system: builderPrompt,
      permissions: [
        { action: "question", resource: "*", effect: "deny" },
        { action: "subagent", resource: "*", effect: "deny" },
      ],
    },
    "alh-verifier": {
      description:
        "Independent read-only alh verifier: checks acceptance criteria, diff, tests, and evidence, and returns a binding verdict.",
      mode: "subagent",
      hidden: true,
      system: verifierPrompt,
      permissions: [
        { action: "question", resource: "*", effect: "deny" },
        { action: "edit", resource: "*", effect: "deny" },
        { action: "subagent", resource: "*", effect: "deny" },
      ],
    },
    "alh-researcher": {
      description: "Read-only alh researcher: answers a bounded question with cited evidence.",
      mode: "subagent",
      hidden: true,
      system: researcherPrompt,
      permissions: [
        { action: "question", resource: "*", effect: "deny" },
        { action: "edit", resource: "*", effect: "deny" },
        { action: "subagent", resource: "*", effect: "deny" },
      ],
    },
    "alh-architect": {
      description:
        "Read-only alh architect: produces decision-ready design options, tradeoffs, and a recommendation.",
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

type ExistingConfigState =
  | {
      exists: false;
      config: JsonObject;
      targetPath: string;
    }
  | {
      exists: true;
      config: JsonObject;
      targetPath: string;
      bytes: Buffer;
      mode: number;
    };

function readExistingConfig(configPath: string): ExistingConfigState {
  const targetPath = canonicalTargetPath(configPath);
  if (!existsSync(targetPath)) {
    return {
      exists: false,
      config: { $schema: DEFAULT_SCHEMA },
      targetPath,
    };
  }

  let bytes: Buffer;
  try {
    bytes = readFileSync(targetPath);
  } catch (error) {
    throw new Error(`cannot read OpenCode config ${configPath}: ${messageOf(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    throw new Error(`Invalid JSON in OpenCode config ${configPath}: ${messageOf(error)}`);
  }
  if (!isJsonObject(parsed)) {
    throw new Error(`OpenCode config ${configPath} must be a JSON object`);
  }
  return {
    exists: true,
    config: parsed,
    targetPath,
    bytes,
    mode: statSync(targetPath).mode & 0o7777,
  };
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

export function installAlhOpenCodeConfig(options: {
  configPath: string;
  coreDir: string;
  backup?: boolean;
  dryRun?: boolean;
  timestamp?: string;
  backupRoot?: string;
}): InstallResult {
  const { configPath, coreDir } = options;
  const existing = readExistingConfig(configPath);
  const { config } = existing;
  const currentAgents = existingAgents(configPath, config);
  const alh = buildAlhAgents(coreDir);
  const agentIds = Object.keys(alh.agents).sort();
  const createdConfig = !existing.exists;

  const hasLegacyManagedAgents = LEGACY_MANAGED_AGENT_IDS.some((id) =>
    Object.prototype.hasOwnProperty.call(currentAgents, id),
  );
  const upToDate =
    !hasLegacyManagedAgents &&
    Object.entries(alh.agents).every(([id, desired]) =>
      isDeepStrictEqual(currentAgents[id], desired),
    );
  if (existing.exists && upToDate) {
    return { changed: false, configPath, agentIds, createdConfig };
  }

  if (options.dryRun === true) {
    return { changed: true, configPath, agentIds, createdConfig };
  }

  let backupPath: string | undefined;
  if (existing.exists && options.backup !== false) {
    const backupInput: CreateBackupInput = {
      targetPath: existing.targetPath,
      bytes: existing.bytes,
      mode: existing.mode,
    };
    if (options.timestamp !== undefined) backupInput.timestamp = options.timestamp;
    if (options.backupRoot !== undefined) backupInput.backupRoot = options.backupRoot;
    backupPath = createBackup(backupInput).backupPath;
  }

  const mergedAgents: JsonObject = { ...currentAgents };
  for (const legacyId of LEGACY_MANAGED_AGENT_IDS) {
    delete mergedAgents[legacyId];
  }
  for (const [id, agent] of Object.entries(alh.agents)) {
    mergedAgents[id] = agent;
  }
  const merged: JsonObject = { ...config, agents: mergedAgents };
  const writeOptions: AtomicWriteOptions = { createParent: true };
  if (existing.exists) writeOptions.mode = existing.mode;
  writeFileAtomic(
    existing.targetPath,
    Buffer.from(`${JSON.stringify(merged, null, 2)}\n`, "utf8"),
    writeOptions,
  );

  const result: InstallResult = {
    changed: true,
    configPath,
    agentIds,
    createdConfig,
  };
  if (backupPath !== undefined) result.backupPath = backupPath;
  return result;
}
