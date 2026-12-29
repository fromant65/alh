import { existsSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parseDocument } from "yaml";
import {
  canonicalTargetPath,
  writeFileAtomic,
  type AtomicWriteOptions,
} from "./atomic";
import { createBackup, type CreateBackupInput } from "./backups";
import {
  PROMPT_ADDENDA_ROLE_KEYS,
  isHarnessProfileId,
  isPromptAddendaRoleKey,
  normalizeProfileAddendumPath,
  resolvePromptAddendumPath,
  type HarnessProfileId,
  type PromptAddendaRoleKey,
} from "./profiles";

export interface OpenCodePermissionRule {
  action: string;
  resource: string;
  effect: "allow" | "deny" | "ask";
}

export interface OpenCodeAgentConfig {
  description: string;
  mode: "primary" | "subagent";
  hidden?: boolean;
  model?: string;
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

const AGENT_ROLE_IDS = {
  "alh-orchestrator": "orchestrator",
  "alh-builder": "builder",
  "alh-verifier": "verifier",
  "alh-researcher": "researcher",
  "alh-architect": "architect",
} as const;

const SECRET_READ_EDIT_GLOBS = [
  "*.env",
  "*.env.*",
  "*.pem",
  "*.key",
  "*.p12",
  "*.pfx",
  "*id_rsa*",
  "*id_ed25519*",
  "*/.ssh/*",
  "~/.ssh/*",
  "*/.config/opencode/*",
  "~/.config/opencode/*",
  "*/.aws/*",
  "~/.aws/*",
  "*/.gnupg/*",
  "~/.gnupg/*",
  "*/.git-credentials",
  "*/.netrc",
  "*/.npmrc",
  "*/.pypirc",
] as const;

const SENSITIVE_EXTERNAL_ROOTS = [
  "~/.ssh/*",
  "~/.config/opencode/*",
  "~/.aws/*",
  "~/.gnupg/*",
  "~/.local/state/alh/backups/*",
] as const;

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

function readRoleModels(coreDir: string): Record<string, string> {
  const rolesPath = path.join(coreDir, "roles.yaml");
  let raw: string;
  try {
    raw = readFileSync(rolesPath, "utf8");
  } catch {
    throw new Error(`Missing or unreadable alh roles file: ${rolesPath}`);
  }

  let parsed: unknown;
  try {
    const document = parseDocument(raw);
    if (document.errors.length > 0) {
      throw new Error(document.errors[0]!.message);
    }
    parsed = document.toJS();
  } catch (error) {
    throw new Error(`Invalid YAML in alh roles file ${rolesPath}: ${messageOf(error)}`);
  }

  if (!isJsonObject(parsed)) {
    throw new Error(`Invalid alh roles file ${rolesPath}: expected a mapping at the root`);
  }
  const rolesValue = parsed["roles"];
  if (!Array.isArray(rolesValue)) {
    throw new Error(`Invalid alh roles file ${rolesPath}: missing "roles" array`);
  }

  const seenIds = new Set<string>();
  const rolesById = new Map<string, JsonObject>();
  for (const entry of rolesValue) {
    if (!isJsonObject(entry)) {
      throw new Error(`Invalid role entry in alh roles file ${rolesPath}: expected a mapping`);
    }
    const id = entry["id"];
    if (typeof id !== "string" || id.trim().length === 0) {
      throw new Error(
        `Invalid role id in alh roles file ${rolesPath}: expected a non-empty string`,
      );
    }
    if (seenIds.has(id)) {
      throw new Error(`Duplicate role id "${id}" in alh roles file ${rolesPath}`);
    }
    seenIds.add(id);
    rolesById.set(id, entry);
  }

  const models: Record<string, string> = {};
  for (const roleId of Object.values(AGENT_ROLE_IDS)) {
    const role = rolesById.get(roleId);
    if (role === undefined) {
      throw new Error(`Missing role "${roleId}" in alh roles file ${rolesPath}`);
    }
    const modelRef = role["model_ref"];
    if (typeof modelRef !== "string" || modelRef.trim().length === 0) {
      throw new Error(
        `Invalid model_ref for role "${roleId}" in alh roles file ${rolesPath}: expected a non-empty string`,
      );
    }
    models[roleId] = modelRef.trim();
  }
  return models;
}

interface InstallProfileSelection {
  active: HarnessProfileId;
  models: Record<string, string>;
  promptAddenda: Partial<Record<PromptAddendaRoleKey, string>>;
}

function readHarnessProfile(coreDir: string): InstallProfileSelection {
  const profilesPath = path.join(coreDir, "profiles.yaml");
  let raw: string;
  try {
    raw = readFileSync(profilesPath, "utf8");
  } catch {
    throw new Error(`Missing or unreadable alh profiles file: ${profilesPath}`);
  }

  let parsed: unknown;
  try {
    const document = parseDocument(raw);
    if (document.errors.length > 0) {
      throw new Error(document.errors[0]!.message);
    }
    parsed = document.toJS();
  } catch (error) {
    throw new Error(
      `Invalid YAML in alh profiles file ${profilesPath}: ${messageOf(error)}`,
    );
  }

  if (!isJsonObject(parsed)) {
    throw new Error(
      `Invalid alh profiles file ${profilesPath}: expected a mapping at the root`,
    );
  }
  const active = parsed["active"];
  if (!isHarnessProfileId(active)) {
    throw new Error(
      `Invalid active profile in alh profiles file ${profilesPath}: expected deep, batch, or multi-session`,
    );
  }
  const profilesValue = parsed["profiles"];
  if (!isJsonObject(profilesValue)) {
    throw new Error(
      `Invalid alh profiles file ${profilesPath}: missing "profiles" mapping`,
    );
  }
  const profileValue = profilesValue[active];
  if (!isJsonObject(profileValue)) {
    throw new Error(
      `Invalid alh profiles file ${profilesPath}: missing profile "${active}"`,
    );
  }

  const rawModels = profileValue["models"];
  if (!isJsonObject(rawModels)) {
    throw new Error(
      `Invalid profile "${active}" in alh profiles file ${profilesPath}: missing "models" mapping`,
    );
  }
  const models: Record<string, string> = {};
  for (const [roleId, value] of Object.entries(rawModels)) {
    if (roleId.trim().length === 0) {
      throw new Error(
        `Invalid profile "${active}" role id in alh profiles file ${profilesPath}: expected a non-empty string`,
      );
    }
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new Error(
        `Invalid model_ref for role "${roleId}" in profile "${active}" of ${profilesPath}: expected a non-empty string`,
      );
    }
    models[roleId] = value.trim();
  }

  if (Object.prototype.hasOwnProperty.call(profileValue, "orchestrator_prompt_addendum")) {
    throw new Error(
      `Invalid profile "${active}" in alh profiles file ${profilesPath}: legacy orchestrator_prompt_addendum is not supported; migrate it to prompt_addenda with an "orchestrator" key`,
    );
  }

  const promptAddenda: Partial<Record<PromptAddendaRoleKey, string>> = {};
  if (Object.prototype.hasOwnProperty.call(profileValue, "prompt_addenda")) {
    const rawAddenda = profileValue["prompt_addenda"];
    if (!isJsonObject(rawAddenda)) {
      throw new Error(
        `Invalid prompt_addenda in profile "${active}" of ${profilesPath}: expected a mapping of role to relative path under opencode/`,
      );
    }
    for (const [roleId, rawAddendum] of Object.entries(rawAddenda)) {
      if (!isPromptAddendaRoleKey(roleId)) {
        throw new Error(
          `Invalid prompt_addenda role "${roleId}" in profile "${active}" of ${profilesPath}: allowed roles are ${PROMPT_ADDENDA_ROLE_KEYS.join(", ")}`,
        );
      }
      if (typeof rawAddendum !== "string" || rawAddendum.trim().length === 0) {
        throw new Error(
          `Invalid prompt_addenda path for role "${roleId}" in profile "${active}" of ${profilesPath}: expected a non-empty string`,
        );
      }
      const normalized = normalizeProfileAddendumPath(rawAddendum);
      if (normalized === null) {
        throw new Error(
          `Invalid prompt_addenda path for role "${roleId}" in profile "${active}" of ${profilesPath}: expected a relative file path under opencode/`,
        );
      }
      const addendumPath = resolvePromptAddendumPath(coreDir, normalized);
      if (addendumPath === null) {
        throw new Error(
          `Invalid prompt_addenda path for role "${roleId}" in profile "${active}" of ${profilesPath}: must resolve inside opencode/ (symlink escape rejected)`,
        );
      }
      let stats: ReturnType<typeof statSync>;
      try {
        stats = statSync(addendumPath);
      } catch {
        throw new Error(
          `Missing or unreadable alh prompt addendum for role "${roleId}": ${addendumPath}`,
        );
      }
      if (!stats.isFile()) {
        const kind = stats.isDirectory() ? "directory" : "special file";
        throw new Error(
          `Invalid alh prompt addendum for role "${roleId}": path is a ${kind}, expected a readable regular file: ${addendumPath}`,
        );
      }
      let content: string;
      try {
        content = readFileSync(addendumPath, "utf8");
      } catch {
        throw new Error(
          `Missing or unreadable alh prompt addendum for role "${roleId}": ${addendumPath}`,
        );
      }
      if (content.trim().length === 0) {
        throw new Error(`Empty alh prompt addendum for role "${roleId}": ${addendumPath}`);
      }
      promptAddenda[roleId] = content;
    }
  }

  return { active, models, promptAddenda };
}

function secretPermissionRules(allowExampleEdit: boolean): OpenCodePermissionRule[] {
  const rules: OpenCodePermissionRule[] = [
    ...SECRET_READ_EDIT_GLOBS.map((resource) => ({
      action: "read",
      resource,
      effect: "deny" as const,
    })),
    ...SECRET_READ_EDIT_GLOBS.map((resource) => ({
      action: "edit",
      resource,
      effect: "deny" as const,
    })),
    { action: "read", resource: "*.env.example", effect: "allow" },
  ];
  if (allowExampleEdit) {
    rules.push({ action: "edit", resource: "*.env.example", effect: "allow" });
  }
  return rules;
}

function externalDirectoryPermissionRules(): OpenCodePermissionRule[] {
  return [
    { action: "external_directory", resource: "*", effect: "ask" },
    ...SENSITIVE_EXTERNAL_ROOTS.map((resource) => ({
      action: "external_directory",
      resource,
      effect: "deny" as const,
    })),
  ];
}

function shellGitPermissionRules(agentId: keyof typeof AGENT_ROLE_IDS): OpenCodePermissionRule[] {
  if (agentId === "alh-orchestrator") {
    return [
      { action: "shell", resource: "git push *", effect: "deny" },
      { action: "shell", resource: "git commit *", effect: "allow" },
    ];
  }
  return [
    { action: "shell", resource: "git commit *", effect: "deny" },
    { action: "shell", resource: "git push *", effect: "deny" },
  ];
}

export function buildAlhAgents(coreDir: string): AlhAgentSet {
  const basePrompts: Record<keyof typeof AGENT_ROLE_IDS, string> = {
    "alh-orchestrator": readPrompt(coreDir, PROMPT_FILES["alh-orchestrator"]),
    "alh-builder": readPrompt(coreDir, PROMPT_FILES["alh-builder"]),
    "alh-verifier": readPrompt(coreDir, PROMPT_FILES["alh-verifier"]),
    "alh-researcher": readPrompt(coreDir, PROMPT_FILES["alh-researcher"]),
    "alh-architect": readPrompt(coreDir, PROMPT_FILES["alh-architect"]),
  };
  const roleModels = readRoleModels(coreDir);
  const profile = readHarnessProfile(coreDir);
  const modelFor = (agentId: keyof typeof AGENT_ROLE_IDS): string => {
    const roleId = AGENT_ROLE_IDS[agentId];
    return profile.models[roleId] ?? roleModels[roleId]!;
  };
  const systemFor = (agentId: keyof typeof AGENT_ROLE_IDS): string => {
    const basePrompt = basePrompts[agentId];
    const addendum = profile.promptAddenda[AGENT_ROLE_IDS[agentId]];
    if (addendum === undefined) return basePrompt;
    return `${basePrompt.trimEnd()}\n\n${addendum.trimEnd()}\n`;
  };

  const agents: Record<string, OpenCodeAgentConfig> = {
    "alh-orchestrator": {
      description:
        "Coordinates coding work in OpenCode: clarifies user decisions, plans, delegates to alh subagents, verifies outcomes, and reports results.",
      mode: "primary",
      model: modelFor("alh-orchestrator"),
      system: systemFor("alh-orchestrator"),
      permissions: [
        { action: "question", resource: "*", effect: "allow" },
        { action: "subagent", resource: "*", effect: "deny" },
        { action: "subagent", resource: "alh-builder", effect: "allow" },
        { action: "subagent", resource: "alh-verifier", effect: "allow" },
        { action: "subagent", resource: "alh-researcher", effect: "allow" },
        { action: "subagent", resource: "alh-architect", effect: "allow" },
        ...secretPermissionRules(false),
        ...externalDirectoryPermissionRules(),
        ...shellGitPermissionRules("alh-orchestrator"),
        { action: "edit", resource: "*", effect: "deny" },
      ],
    },
    "alh-builder": {
      description:
        "Single writer for a bounded alh task: implements the change and tests, runs checks, and returns a structured handoff.",
      mode: "subagent",
      hidden: true,
      model: modelFor("alh-builder"),
      system: systemFor("alh-builder"),
      permissions: [
        { action: "question", resource: "*", effect: "deny" },
        { action: "subagent", resource: "*", effect: "deny" },
        ...secretPermissionRules(true),
        ...externalDirectoryPermissionRules(),
        ...shellGitPermissionRules("alh-builder"),
      ],
    },
    "alh-verifier": {
      description:
        "Independent read-only alh verifier: checks acceptance criteria, diff, tests, and evidence, and returns a binding verdict.",
      mode: "subagent",
      hidden: true,
      model: modelFor("alh-verifier"),
      system: systemFor("alh-verifier"),
      permissions: [
        { action: "question", resource: "*", effect: "deny" },
        { action: "subagent", resource: "*", effect: "deny" },
        ...secretPermissionRules(false),
        ...externalDirectoryPermissionRules(),
        ...shellGitPermissionRules("alh-verifier"),
        { action: "edit", resource: "*", effect: "deny" },
      ],
    },
    "alh-researcher": {
      description: "Read-only alh researcher: answers a bounded question with cited evidence.",
      mode: "subagent",
      hidden: true,
      model: modelFor("alh-researcher"),
      system: systemFor("alh-researcher"),
      permissions: [
        { action: "question", resource: "*", effect: "deny" },
        { action: "subagent", resource: "*", effect: "deny" },
        ...secretPermissionRules(false),
        ...externalDirectoryPermissionRules(),
        ...shellGitPermissionRules("alh-researcher"),
        { action: "edit", resource: "*", effect: "deny" },
      ],
    },
    "alh-architect": {
      description:
        "Read-only alh architect: produces decision-ready design options, tradeoffs, and a recommendation.",
      mode: "subagent",
      hidden: true,
      model: modelFor("alh-architect"),
      system: systemFor("alh-architect"),
      permissions: [
        { action: "question", resource: "*", effect: "deny" },
        { action: "subagent", resource: "*", effect: "deny" },
        ...secretPermissionRules(false),
        ...externalDirectoryPermissionRules(),
        ...shellGitPermissionRules("alh-architect"),
        { action: "shell", resource: "*", effect: "deny" },
        { action: "edit", resource: "*", effect: "deny" },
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
    parsed = Bun.JSONC.parse(bytes.toString("utf8"));
  } catch (error) {
    throw new Error(`Invalid JSON/JSONC in OpenCode config ${configPath}: ${messageOf(error)}`);
  }
  if (!isJsonObject(parsed)) {
    throw new Error(`OpenCode config ${configPath} must be a JSON/JSONC object`);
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
  // Rewrites normalize JSONC comments and trailing commas to pretty JSON.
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
