import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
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
const fixturesCore = path.join(import.meta.dir, "fixtures", "core");
const CLI_CORE_FILES = ["roles.yaml", "models.yaml", "providers.yaml", "profiles.yaml"] as const;
let coreDir = "";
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
const ROLE_IDS: Record<string, string> = {
  "alh-orchestrator": "orchestrator",
  "alh-builder": "builder",
  "alh-verifier": "verifier",
  "alh-researcher": "researcher",
  "alh-architect": "architect",
};
const PROJECTED_MODELS: Record<string, string> = {
  "alh-orchestrator": "opencode-go/deepseek-v4.1-flash",
  "alh-builder": "strata/strata-qwen4-1m",
  "alh-verifier": "strata/strata-qwen4-1m",
  "alh-researcher": "strata/strata-qwen4-1m",
  "alh-architect": "opencode-go/deepseek-v4.1-flash",
};
const DEFAULT_ROLE_MODELS: Record<string, string> = {
  orchestrator: "opencode-go/deepseek-v4.1-flash",
  builder: "strata/strata-qwen4-1m",
  verifier: "strata/strata-qwen4-1m",
  researcher: "strata/strata-qwen4-1m",
  architect: "opencode-go/deepseek-v4.1-flash",
};
const READ_ONLY_AGENT_IDS = [
  "alh-orchestrator",
  "alh-verifier",
  "alh-researcher",
  "alh-architect",
] as const;
const SECRET_GLOBS = [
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

const tempDirs: string[] = [];
let originalStateHome: string | undefined;
let stateHome = "";

beforeEach(() => {
  originalStateHome = process.env.XDG_STATE_HOME;
  stateHome = mkdtempSync(path.join(tmpdir(), "alh-opencode-state-"));
  tempDirs.push(stateHome);
  process.env.XDG_STATE_HOME = stateHome;
  coreDir = makeCoreFixture();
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

function makeCoreFixture(): string {
  const dir = tempDir("alh-opencode-core-");
  for (const file of CLI_CORE_FILES) {
    cpSync(path.join(fixturesCore, file), path.join(dir, file));
  }
  cpSync(path.join(root, "core", "opencode"), path.join(dir, "opencode"), {
    recursive: true,
  });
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

function secretRules(allowExampleEdit: boolean): OpenCodePermissionRule[] {
  return [
    ...SECRET_GLOBS.map((glob) => rule("read", glob, "deny")),
    ...SECRET_GLOBS.map((glob) => rule("edit", glob, "deny")),
    rule("read", "*.env.example", "allow"),
    ...(allowExampleEdit ? [rule("edit", "*.env.example", "allow")] : []),
  ];
}

function externalDirectoryRules(): OpenCodePermissionRule[] {
  return [
    rule("external_directory", "*", "ask"),
    ...SENSITIVE_EXTERNAL_ROOTS.map((root) => rule("external_directory", root, "deny")),
  ];
}

function shellGitRules(agentId: string): OpenCodePermissionRule[] {
  if (agentId === "alh-orchestrator") {
    return [rule("shell", "git push *", "deny"), rule("shell", "git commit *", "allow")];
  }
  return [rule("shell", "git commit *", "deny"), rule("shell", "git push *", "deny")];
}

function expectedPermissions(agentId: string): OpenCodePermissionRule[] {
  const commonTail = [...externalDirectoryRules(), ...shellGitRules(agentId)];
  if (agentId === "alh-orchestrator") {
    return [
      rule("question", "*", "allow"),
      rule("subagent", "*", "deny"),
      rule("subagent", "alh-builder", "allow"),
      rule("subagent", "alh-verifier", "allow"),
      rule("subagent", "alh-researcher", "allow"),
      rule("subagent", "alh-architect", "allow"),
      ...secretRules(false),
      ...commonTail,
      rule("edit", "*", "deny"),
    ];
  }
  if (agentId === "alh-builder") {
    return [
      rule("question", "*", "deny"),
      rule("subagent", "*", "deny"),
      ...secretRules(true),
      ...commonTail,
    ];
  }
  if (agentId === "alh-architect") {
    return [
      rule("question", "*", "deny"),
      rule("subagent", "*", "deny"),
      ...secretRules(false),
      ...commonTail,
      rule("shell", "*", "deny"),
      rule("edit", "*", "deny"),
    ];
  }
  return [
    rule("question", "*", "deny"),
    rule("subagent", "*", "deny"),
    ...secretRules(false),
    ...commonTail,
    rule("edit", "*", "deny"),
  ];
}

function matchesPermission(pattern: string, resource: string): boolean {
  if (pattern === "*") return true;
  const regex = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${regex}$`).test(resource);
}

function effectivePermission(
  permissions: readonly OpenCodePermissionRule[],
  action: string,
  resource: string,
): OpenCodePermissionRule["effect"] | "default-allow" {
  let effect: OpenCodePermissionRule["effect"] | undefined;
  for (const entry of permissions) {
    if (entry.action === action && matchesPermission(entry.resource, resource)) {
      effect = entry.effect;
    }
  }
  return effect ?? "default-allow";
}

function lastMatchingIndex(
  permissions: readonly OpenCodePermissionRule[],
  action: string,
  resource: string,
): number {
  let index = -1;
  permissions.forEach((entry, position) => {
    if (entry.action === action && matchesPermission(entry.resource, resource)) {
      index = position;
    }
  });
  return index;
}

function writeCustomPrompts(core: string): void {
  mkdirSync(path.join(core, "opencode"), { recursive: true });
  for (const file of Object.values(PROMPT_FILES)) {
    writeFileSync(path.join(core, "opencode", file), `prompt from custom core: ${file}\n`);
  }
}

function customRolesYaml(models: Record<string, string>): string {
  const lines = ["roles:"];
  for (const [id, model] of Object.entries(models)) {
    lines.push(`  - id: ${id}`, `    model_ref: ${model}`);
  }
  return `${lines.join("\n")}\n`;
}

function writeCustomProfiles(
  core: string,
  options: {
    active?: string;
    deep?: Record<string, string>;
    batch?: Record<string, string>;
    multiSession?: Record<string, string>;
    promptAddenda?: {
      deep?: Record<string, string>;
      batch?: Record<string, string>;
      multiSession?: Record<string, string>;
    };
  } = {},
): void {
  const active = options.active ?? "deep";
  const lines = ["version: 1", `active: ${active}`, "profiles:"];
  const profileIds = ["deep", "batch", "multi-session"] as const;
  const modelsByProfile: Record<(typeof profileIds)[number], Record<string, string>> = {
    deep: options.deep ?? {},
    batch: options.batch ?? {},
    "multi-session": options.multiSession ?? {},
  };
  const addendaByProfile: Record<
    (typeof profileIds)[number],
    Record<string, string> | undefined
  > = {
    deep: options.promptAddenda?.deep,
    batch: options.promptAddenda?.batch,
    "multi-session": options.promptAddenda?.multiSession,
  };
  for (const profileId of profileIds) {
    const models = modelsByProfile[profileId];
    lines.push(`  ${profileId}:`);
    const addenda = addendaByProfile[profileId];
    if (addenda !== undefined) {
      const addendaEntries = Object.entries(addenda);
      if (addendaEntries.length === 0) {
        lines.push("    prompt_addenda: {}");
      } else {
        lines.push("    prompt_addenda:");
        for (const [roleId, addendumPath] of addendaEntries) {
          lines.push(`      ${roleId}: ${JSON.stringify(addendumPath)}`);
        }
      }
    }
    const entries = Object.entries(models);
    if (entries.length === 0) {
      lines.push("    models: {}");
    } else {
      lines.push("    models:");
      for (const [roleId, modelRef] of entries) {
        lines.push(`      ${roleId}: ${modelRef}`);
      }
    }
  }
  writeFileSync(path.join(core, "profiles.yaml"), `${lines.join("\n")}\n`);
}

function makeCustomCore(rolesContent: string | null): string {
  const dir = tempDir("alh-opencode-custom-core-");
  const core = path.join(dir, "core");
  writeCustomPrompts(core);
  writeCustomProfiles(core);
  if (rolesContent !== null) {
    writeFileSync(path.join(core, "roles.yaml"), rolesContent);
  }
  return core;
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
  test("builds the five native agents with prompts and projected role models", () => {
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
      expect(agent!.model).toBe(PROJECTED_MODELS[id]);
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

    for (const id of AGENT_IDS) {
      expect(agents[id]!.permissions).toEqual(expectedPermissions(id));
    }
  });

  test("hardens secrets, external directories, and shell git writes per role", () => {
    const { agents } = buildAlhAgents(coreDir);

    for (const id of AGENT_IDS) {
      const permissions = agents[id]!.permissions;

      for (const glob of SECRET_GLOBS) {
        expect(permissions).toContainEqual(rule("read", glob, "deny"));
        expect(permissions).toContainEqual(rule("edit", glob, "deny"));
      }
      expect(lastMatchingIndex(permissions, "read", ".env.example")).toBeGreaterThan(
        lastMatchingIndex(permissions, "read", ".env"),
      );
      expect(lastMatchingIndex(permissions, "read", ".env.example")).toBeGreaterThan(
        lastMatchingIndex(permissions, "read", "nested/.env.local"),
      );

      for (const probe of [
        ".env",
        "nested/.env.local",
        "config/.env.production",
        "key.pem",
        "certs/server.pem",
        "server.key",
        "cert.p12",
        "cert.pfx",
        "id_rsa",
        "home/user/.ssh/id_ed25519",
        "~/.ssh/config",
        "home/user/.config/opencode/auth.json",
        "~/.config/opencode/opencode.json",
        "home/user/.aws/credentials",
        "~/.aws/credentials",
        "~/.gnupg/secring.gpg",
        "repo/.git-credentials",
        "~/.netrc",
        "repo/.npmrc",
        "~/.pypirc",
      ]) {
        expect(effectivePermission(permissions, "read", probe)).toBe("deny");
        expect(effectivePermission(permissions, "edit", probe)).toBe("deny");
      }

      expect(effectivePermission(permissions, "read", ".env.example")).toBe("allow");
      expect(effectivePermission(permissions, "read", "nested/.env.example")).toBe("allow");
      if (id === "alh-builder") {
        expect(effectivePermission(permissions, "edit", ".env.example")).toBe("allow");
        expect(effectivePermission(permissions, "edit", "nested/.env.example")).toBe("allow");
      } else {
        expect(effectivePermission(permissions, "edit", ".env.example")).toBe("deny");
      }

      expect(permissions).toContainEqual(rule("external_directory", "*", "ask"));
      const askIndex = permissions.findIndex(
        (entry) =>
          entry.action === "external_directory" &&
          entry.resource === "*" &&
          entry.effect === "ask",
      );
      expect(askIndex).toBeGreaterThanOrEqual(0);
      for (const root of SENSITIVE_EXTERNAL_ROOTS) {
        expect(permissions).toContainEqual(rule("external_directory", root, "deny"));
        expect(effectivePermission(permissions, "external_directory", root)).toBe("deny");
        const denyIndex = permissions.findIndex(
          (entry) =>
            entry.action === "external_directory" &&
            entry.resource === root &&
            entry.effect === "deny",
        );
        expect(denyIndex).toBeGreaterThan(askIndex);
      }
      expect(
        effectivePermission(permissions, "external_directory", "/tmp/other-workspace/file"),
      ).toBe("ask");

      expect(effectivePermission(permissions, "shell", "git push origin main")).toBe("deny");
      if (id === "alh-orchestrator") {
        expect(effectivePermission(permissions, "shell", "git commit -m change")).toBe("allow");
        expect(
          permissions.some(
            (entry) =>
              entry.action === "shell" &&
              entry.resource === "git commit *" &&
              entry.effect === "deny",
          ),
        ).toBe(false);
      } else {
        expect(effectivePermission(permissions, "shell", "git commit -m change")).toBe("deny");
      }
      if (id === "alh-architect") {
        expect(permissions).toContainEqual(rule("shell", "*", "deny"));
        expect(effectivePermission(permissions, "shell", "bun test")).toBe("deny");
      } else if (id !== "alh-orchestrator") {
        expect(effectivePermission(permissions, "shell", "bun test")).toBe("default-allow");
      }
    }

    for (const id of READ_ONLY_AGENT_IDS) {
      const permissions = agents[id]!.permissions;
      expect(effectivePermission(permissions, "edit", "README.md")).toBe("deny");
      expect(effectivePermission(permissions, "edit", "src/app.ts")).toBe("deny");
      expect(permissions[permissions.length - 1]).toEqual(rule("edit", "*", "deny"));
      expect(lastMatchingIndex(permissions, "edit", "README.md")).toBe(permissions.length - 1);
    }
  });

  test("projects role model_ref from a custom roles.yaml without extra role fields", () => {
    const models = {
      orchestrator: "custom/orchestrator-model",
      builder: "custom/builder-model",
      verifier: "custom/verifier-model",
      researcher: "custom/researcher-model",
      architect: "custom/architect-model",
    };
    const core = makeCustomCore(customRolesYaml(models));
    const { agents } = buildAlhAgents(core);

    for (const [id, roleId] of Object.entries(ROLE_IDS)) {
      const agent = agents[id]!;
      expect(agent.model).toBe(models[roleId as keyof typeof models]);
      const record = agent as unknown as Record<string, unknown>;
      expect("variant" in record).toBe(false);
      expect("steps" in record).toBe(false);
      expect("model_ref" in record).toBe(false);
      expect(Object.keys(record).sort()).toEqual(
        (id === "alh-orchestrator"
          ? ["description", "mode", "model", "permissions", "system"]
          : ["description", "hidden", "mode", "model", "permissions", "system"]
        ).sort(),
      );
    }
  });

  test("fails closed on missing, invalid, duplicate, or empty role configs", () => {
    const missingArchitect = customRolesYaml({
      orchestrator: DEFAULT_ROLE_MODELS.orchestrator!,
      builder: DEFAULT_ROLE_MODELS.builder!,
      verifier: DEFAULT_ROLE_MODELS.verifier!,
      researcher: DEFAULT_ROLE_MODELS.researcher!,
    });
    const duplicateBuilder = `${customRolesYaml(DEFAULT_ROLE_MODELS)}  - id: builder\n    model_ref: duplicate/model\n`;
    const missingModelRef = customRolesYaml(DEFAULT_ROLE_MODELS).replace(
      "  - id: builder\n    model_ref: strata/strata-qwen4-1m\n",
      "  - id: builder\n",
    );
    const emptyModelRef = customRolesYaml(DEFAULT_ROLE_MODELS).replace(
      "    model_ref: strata/strata-qwen4-1m\n",
      '    model_ref: ""\n',
    );
    const whitespaceModelRef = customRolesYaml(DEFAULT_ROLE_MODELS).replace(
      "    model_ref: strata/strata-qwen4-1m\n",
      '    model_ref: "   "\n',
    );
    const numberModelRef = customRolesYaml(DEFAULT_ROLE_MODELS).replace(
      "    model_ref: strata/strata-qwen4-1m\n",
      "    model_ref: 123\n",
    );
    const listModelRef = customRolesYaml(DEFAULT_ROLE_MODELS).replace(
      "    model_ref: strata/strata-qwen4-1m\n",
      "    model_ref: [a, b]\n",
    );

    const cases: Array<{ roles: string | null; pattern: RegExp }> = [
      { roles: null, pattern: /missing or unreadable.*roles\.yaml/i },
      { roles: "roles: [\n", pattern: /invalid yaml.*roles\.yaml/i },
      { roles: "- orchestrator\n- builder\n", pattern: /roles\.yaml.*mapping/i },
      { roles: "version: 1\n", pattern: /roles\.yaml.*roles.*array/i },
      { roles: "roles: {}\n", pattern: /roles\.yaml.*roles.*array/i },
      {
        roles: "roles:\n  - orchestrator\n",
        pattern: /role entry.*roles\.yaml/i,
      },
      {
        roles: missingArchitect,
        pattern: /missing role "architect".*roles\.yaml/i,
      },
      {
        roles: duplicateBuilder,
        pattern: /duplicate role id "builder".*roles\.yaml/i,
      },
      {
        roles: missingModelRef,
        pattern: /model_ref.*role "builder".*roles\.yaml/i,
      },
      {
        roles: emptyModelRef,
        pattern: /model_ref.*role "builder".*roles\.yaml/i,
      },
      {
        roles: whitespaceModelRef,
        pattern: /model_ref.*role "builder".*roles\.yaml/i,
      },
      {
        roles: numberModelRef,
        pattern: /model_ref.*role "builder".*roles\.yaml/i,
      },
      {
        roles: listModelRef,
        pattern: /model_ref.*role "builder".*roles\.yaml/i,
      },
    ];

    for (const testCase of cases) {
      const core = makeCustomCore(testCase.roles);
      expect(() => buildAlhAgents(core)).toThrow(testCase.pattern);

      const dir = tempDir("alh-opencode-fail-closed-");
      const configPath = path.join(dir, "opencode.json");
      const originalText = '{"default_agent":"gentle-orchestrator"}\n';
      writeFileSync(configPath, originalText);
      expect(() =>
        installAlhOpenCodeConfig({
          configPath,
          coreDir: core,
          timestamp: "20261219T170000Z",
        }),
      ).toThrow(testCase.pattern);
      expect(readFileSync(configPath, "utf8")).toBe(originalText);
      expect(backupsFor(configPath)).toEqual([]);
      expect(readdirSync(dir).filter((name) => name.includes(".bak-pre-alh-"))).toEqual([]);
    }
  });

  test("deep profile model overrides apply with base prompts and no addenda on any agent", () => {
    const core = makeCustomCore(customRolesYaml(DEFAULT_ROLE_MODELS));
    writeCustomProfiles(core, {
      active: "deep",
      deep: {
        orchestrator: "profile/deep-orchestrator",
        builder: "profile/deep-builder",
      },
    });
    const { agents } = buildAlhAgents(core);
    expect(agents["alh-orchestrator"]!.model).toBe("profile/deep-orchestrator");
    expect(agents["alh-builder"]!.model).toBe("profile/deep-builder");
    expect(agents["alh-verifier"]!.model).toBe(DEFAULT_ROLE_MODELS.verifier);
    expect(agents["alh-researcher"]!.model).toBe(DEFAULT_ROLE_MODELS.researcher);
    expect(agents["alh-architect"]!.model).toBe(DEFAULT_ROLE_MODELS.architect);
    for (const [id, promptFile] of Object.entries(PROMPT_FILES)) {
      expect(agents[id]!.system).toBe(`prompt from custom core: ${promptFile}\n`);
    }
  });

  test("batch profile projects its models and appends each addendum only to its matching agent", () => {
    const core = makeCustomCore(customRolesYaml(DEFAULT_ROLE_MODELS));
    mkdirSync(path.join(core, "opencode", "profiles"), { recursive: true });
    const roles = ["orchestrator", "builder", "verifier", "researcher", "architect"] as const;
    const addendumContent: Record<string, string> = {};
    const addendaPaths: Record<string, string> = {};
    for (const role of roles) {
      const content = `## Batch ${role}\n\n- Rule for ${role}.\n`;
      const relativePath = `opencode/profiles/batch-${role}.md`;
      addendumContent[role] = content;
      addendaPaths[role] = relativePath;
      writeFileSync(path.join(core, ...relativePath.split("/")), content);
    }
    writeCustomProfiles(core, {
      active: "batch",
      batch: {
        orchestrator: "profile/batch-orchestrator",
        builder: "profile/batch-builder",
        verifier: "profile/batch-verifier",
        researcher: "profile/batch-researcher",
      },
      promptAddenda: { batch: addendaPaths },
    });
    const { agents } = buildAlhAgents(core);
    expect(agents["alh-orchestrator"]!.model).toBe("profile/batch-orchestrator");
    expect(agents["alh-builder"]!.model).toBe("profile/batch-builder");
    expect(agents["alh-verifier"]!.model).toBe("profile/batch-verifier");
    expect(agents["alh-researcher"]!.model).toBe("profile/batch-researcher");
    expect(agents["alh-architect"]!.model).toBe(DEFAULT_ROLE_MODELS.architect);
    for (const [id, role] of Object.entries(ROLE_IDS)) {
      const base = `prompt from custom core: ${PROMPT_FILES[id]}\n`;
      expect(agents[id]!.system).toBe(
        `${base.trimEnd()}\n\n${addendumContent[role]!.trimEnd()}\n`,
      );
      for (const otherRole of roles) {
        if (otherRole === role) continue;
        expect(agents[id]!.system).not.toContain(`Rule for ${otherRole}`);
      }
    }
  });

  test("multi-session custom profile without prompt_addenda projects worker models to p4 and cloud roles to deepseek", () => {
    const core = makeCustomCore(customRolesYaml(DEFAULT_ROLE_MODELS));
    const multiSessionModels = {
      orchestrator: "opencode-go/deepseek-v4.1-flash",
      builder: "strata/strata-qwen4-256k-p4",
      verifier: "strata/strata-qwen4-256k-p4",
      researcher: "strata/strata-qwen4-256k-p4",
      architect: "opencode-go/deepseek-v4.1-flash",
      "builder-cleanup": "strata/strata-qwen4-256k-p4",
      "verifier-structural": "opencode-go/deepseek-v4.1-flash",
      "verifier-security": "opencode-go/deepseek-v4.1-flash",
      "builder-test-author": "strata/strata-qwen4-256k-p4",
      "verifier-plan-review": "opencode-go/deepseek-v4.1-flash",
    };
    writeCustomProfiles(core, {
      active: "multi-session",
      multiSession: multiSessionModels,
    });
    const { agents } = buildAlhAgents(core);
    expect(agents["alh-orchestrator"]!.model).toBe("opencode-go/deepseek-v4.1-flash");
    expect(agents["alh-builder"]!.model).toBe("strata/strata-qwen4-256k-p4");
    expect(agents["alh-verifier"]!.model).toBe("strata/strata-qwen4-256k-p4");
    expect(agents["alh-researcher"]!.model).toBe("strata/strata-qwen4-256k-p4");
    expect(agents["alh-architect"]!.model).toBe("opencode-go/deepseek-v4.1-flash");
    for (const [id, promptFile] of Object.entries(PROMPT_FILES)) {
      expect(agents[id]!.system).toBe(`prompt from custom core: ${promptFile}\n`);
    }
  });

  test("fails closed on missing or invalid profiles config and addendum", () => {
    const profilesWithBody = (body: string): string =>
      `version: 1\nactive: deep\nprofiles:\n  deep:\n${body}    models: {}\n`;
    const profilesWithAddenda = (entries: string): string =>
      profilesWithBody(`    prompt_addenda:\n${entries}`);
    const cases: Array<{ name: string; setup: (core: string) => void; pattern: RegExp }> = [
      {
        name: "missing profiles file",
        setup: (core) => rmSync(path.join(core, "profiles.yaml"), { force: true }),
        pattern: /missing or unreadable.*profiles\.yaml/i,
      },
      {
        name: "invalid YAML",
        setup: (core) => writeFileSync(path.join(core, "profiles.yaml"), "active: [\n"),
        pattern: /invalid yaml.*profiles\.yaml/i,
      },
      {
        name: "non-mapping root",
        setup: (core) => writeFileSync(path.join(core, "profiles.yaml"), "- not-a-map\n"),
        pattern: /profiles\.yaml.*mapping/i,
      },
      {
        name: "invalid active profile",
        setup: (core) => writeFileSync(
          path.join(core, "profiles.yaml"),
          "version: 1\nactive: fast\nprofiles:\n  deep:\n    models: {}\n",
        ),
        pattern: /invalid active profile.*profiles\.yaml.*expected deep, batch, or multi-session/i,
      },
      {
        name: "legacy sequential active profile",
        setup: (core) => writeFileSync(
          path.join(core, "profiles.yaml"),
          "version: 1\nactive: sequential\nprofiles:\n  deep:\n    models: {}\n",
        ),
        pattern: /invalid active profile.*profiles\.yaml.*expected deep, batch, or multi-session/i,
      },
      {
        name: "legacy parallel active profile",
        setup: (core) => writeFileSync(
          path.join(core, "profiles.yaml"),
          "version: 1\nactive: parallel\nprofiles:\n  batch:\n    models: {}\n",
        ),
        pattern: /invalid active profile.*profiles\.yaml.*expected deep, batch, or multi-session/i,
      },
      {
        name: "missing profiles mapping",
        setup: (core) => writeFileSync(
          path.join(core, "profiles.yaml"),
          "version: 1\nactive: deep\n",
        ),
        pattern: /missing "profiles" mapping/i,
      },
      {
        name: "missing active profile entry",
        setup: (core) => writeFileSync(
          path.join(core, "profiles.yaml"),
          "version: 1\nactive: deep\nprofiles:\n  batch:\n    models: {}\n",
        ),
        pattern: /missing profile "deep"/i,
      },
      {
        name: "missing models mapping",
        setup: (core) => writeFileSync(
          path.join(core, "profiles.yaml"),
          "version: 1\nactive: deep\nprofiles:\n  deep: {}\n",
        ),
        pattern: /missing "models" mapping/i,
      },
      {
        name: "invalid model_ref",
        setup: (core) => writeFileSync(
          path.join(core, "profiles.yaml"),
          "version: 1\nactive: deep\nprofiles:\n  deep:\n    models:\n      builder: ''\n",
        ),
        pattern: /invalid model_ref.*builder/i,
      },
      {
        name: "legacy orchestrator_prompt_addendum",
        setup: (core) => writeFileSync(
          path.join(core, "profiles.yaml"),
          profilesWithBody(
            "    orchestrator_prompt_addendum: opencode/profiles/batch-orchestrator.md\n",
          ),
        ),
        pattern: /legacy orchestrator_prompt_addendum.*migrate.*prompt_addenda/i,
      },
      {
        name: "legacy orchestrator_prompt_addendum null",
        setup: (core) => writeFileSync(
          path.join(core, "profiles.yaml"),
          profilesWithBody("    orchestrator_prompt_addendum: null\n"),
        ),
        pattern: /legacy orchestrator_prompt_addendum.*migrate.*prompt_addenda/i,
      },
      {
        name: "unknown catalog role in prompt_addenda",
        setup: (core) => writeFileSync(
          path.join(core, "profiles.yaml"),
          profilesWithAddenda("      builder-cleanup: opencode/profiles/x.md\n"),
        ),
        pattern: /prompt_addenda role "builder-cleanup"/i,
      },
      {
        name: "unknown role in prompt_addenda",
        setup: (core) => writeFileSync(
          path.join(core, "profiles.yaml"),
          profilesWithAddenda("      ghost: opencode/profiles/x.md\n"),
        ),
        pattern: /prompt_addenda role "ghost"/i,
      },
      {
        name: "non-mapping prompt_addenda",
        setup: (core) => writeFileSync(
          path.join(core, "profiles.yaml"),
          profilesWithBody("    prompt_addenda: [opencode/profiles/x.md]\n"),
        ),
        pattern: /invalid prompt_addenda.*mapping/i,
      },
      {
        name: "empty prompt_addenda value",
        setup: (core) => writeFileSync(
          path.join(core, "profiles.yaml"),
          profilesWithAddenda('      builder: ""\n'),
        ),
        pattern: /prompt_addenda path for role "builder".*non-empty string/i,
      },
      {
        name: "non-string prompt_addenda value",
        setup: (core) => writeFileSync(
          path.join(core, "profiles.yaml"),
          profilesWithAddenda("      builder: 123\n"),
        ),
        pattern: /prompt_addenda path for role "builder".*non-empty string/i,
      },
      {
        name: "missing addendum file",
        setup: (core) => writeFileSync(
          path.join(core, "profiles.yaml"),
          profilesWithAddenda("      orchestrator: opencode/profiles/missing.md\n"),
        ),
        pattern: /missing or unreadable alh prompt addendum/i,
      },
      {
        name: "empty addendum file",
        setup: (core) => {
          mkdirSync(path.join(core, "opencode", "profiles"), { recursive: true });
          writeFileSync(
            path.join(core, "opencode", "profiles", "empty.md"),
            "  \n",
          );
          writeFileSync(
            path.join(core, "profiles.yaml"),
            profilesWithAddenda("      orchestrator: opencode/profiles/empty.md\n"),
          );
        },
        pattern: /empty alh prompt addendum/i,
      },
      {
        name: "directory addendum path",
        setup: (core) => {
          mkdirSync(path.join(core, "opencode", "profiles", "dir-addendum.md"), {
            recursive: true,
          });
          writeFileSync(
            path.join(core, "profiles.yaml"),
            profilesWithAddenda(
              "      orchestrator: opencode/profiles/dir-addendum.md\n",
            ),
          );
        },
        pattern: /path is a directory.*regular file/i,
      },
      {
        name: "symlink addendum escape outside opencode",
        setup: (core) => {
          mkdirSync(path.join(core, "opencode", "profiles"), { recursive: true });
          writeFileSync(path.join(core, "outside.md"), "# Outside\n");
          symlinkSync(
            path.join(core, "outside.md"),
            path.join(core, "opencode", "profiles", "escape.md"),
          );
          writeFileSync(
            path.join(core, "profiles.yaml"),
            profilesWithAddenda("      orchestrator: opencode/profiles/escape.md\n"),
          );
        },
        pattern: /prompt_addenda path.*resolve inside opencode\/.*symlink/i,
      },
    ];

    const invalidPathCases: Array<[string, string]> = [
      ["directory-like opencode/", '"opencode/"'],
      ["trailing slash", '"opencode/profiles/"'],
      ["absolute path", '"/etc/passwd"'],
      ["parent escape", '"../secrets.txt"'],
      ["NUL byte", '"opencode/profiles/bad\\0.md"'],
      ["backslash", "'opencode\\profiles\\bad.md'"],
    ];
    for (const [name, yamlValue] of invalidPathCases) {
      cases.push({
        name: `invalid prompt_addenda path: ${name}`,
        setup: (core) => writeFileSync(
          path.join(core, "profiles.yaml"),
          profilesWithAddenda(`      orchestrator: ${yamlValue}\n`),
        ),
        pattern: /prompt_addenda path for role "orchestrator".*relative file path under opencode/i,
      });
    }

    for (const testCase of cases) {
      const core = makeCustomCore(customRolesYaml(DEFAULT_ROLE_MODELS));
      testCase.setup(core);
      expect(() => buildAlhAgents(core)).toThrow(testCase.pattern);
    }
  });

  test("fails clearly when roles.yaml is unreadable", () => {
    const core = makeCustomCore(null);
    mkdirSync(path.join(core, "roles.yaml"));
    expect(() => buildAlhAgents(core)).toThrow(/missing or unreadable.*roles\.yaml/i);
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

  test("parses JSONC comments and trailing commas while preserving unrelated keys and // in strings", () => {
    const dir = tempDir("alh-opencode-jsonc-");
    const configPath = path.join(dir, "opencode.json");
    const source = `{
  // top-level line comment
  "$schema": "https://opencode.ai/config.json",
  "default_agent": "gentle-orchestrator",
  /* block comment
     spanning lines */
  "note": "keep // not a comment",
  "providers": {
    "strata": { "baseURL": "http://127.0.0.1:8080" },
  },
  "agents": {
    "existing-v2": { "mode": "primary", "prompt": "existing" },
  },
}
`;
    writeFileSync(configPath, source);

    const result = installAlhOpenCodeConfig({
      configPath,
      coreDir,
      timestamp: "20261219T170000Z",
    });

    expect(result.changed).toBe(true);
    expect(result.createdConfig).toBe(false);
    expect(typeof result.backupPath).toBe("string");
    expect(readFileSync(result.backupPath!, "utf8")).toBe(source);

    const installed = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, any>;
    expect(installed.$schema).toBe("https://opencode.ai/config.json");
    expect(installed.default_agent).toBe("gentle-orchestrator");
    expect(installed.note).toBe("keep // not a comment");
    expect(installed.providers).toEqual({ strata: { baseURL: "http://127.0.0.1:8080" } });
    expect(installed.agents["existing-v2"]).toEqual({ mode: "primary", prompt: "existing" });
    const expectedAgents = buildAlhAgents(coreDir).agents;
    for (const id of AGENT_IDS) {
      expect(installed.agents[id]).toEqual(expectedAgents[id]!);
    }
    expect(Object.keys(installed.agents).sort()).toEqual([...AGENT_IDS, "existing-v2"].sort());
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

  test("reinstalls the projected agent model when a role model_ref changes", () => {
    const dir = tempDir("alh-opencode-model-change-");
    const configPath = path.join(dir, "opencode.json");
    const core = makeCustomCore(customRolesYaml(DEFAULT_ROLE_MODELS));

    const first = installAlhOpenCodeConfig({
      configPath,
      coreDir: core,
      timestamp: "20261219T170000Z",
    });
    expect(first.changed).toBe(true);
    expect(first.createdConfig).toBe(true);
    expect(first.backupPath).toBeUndefined();
    const firstBytes = readFileSync(configPath);
    let installed = JSON.parse(firstBytes.toString()) as Record<string, any>;
    expect(installed.agents["alh-builder"].model).toBe("strata/strata-qwen4-1m");
    expect(installed.agents["alh-orchestrator"].model).toBe(
      "opencode-go/deepseek-v4.1-flash",
    );

    const second = installAlhOpenCodeConfig({
      configPath,
      coreDir: core,
      timestamp: "20261219T170001Z",
    });
    expect(second.changed).toBe(false);
    expect(second.backupPath).toBeUndefined();
    expect(readFileSync(configPath).equals(firstBytes)).toBe(true);
    expect(backupsFor(configPath)).toEqual([]);

    writeFileSync(
      path.join(core, "roles.yaml"),
      customRolesYaml({ ...DEFAULT_ROLE_MODELS, builder: "custom/builder-v2" }),
    );
    const third = installAlhOpenCodeConfig({
      configPath,
      coreDir: core,
      timestamp: "20261219T170002Z",
    });
    expect(third.changed).toBe(true);
    expect(third.backupPath).toBeDefined();
    expect(readFileSync(third.backupPath!).equals(firstBytes)).toBe(true);
    installed = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, any>;
    expect(installed.agents["alh-builder"].model).toBe("custom/builder-v2");
    expect(installed.agents["alh-orchestrator"].model).toBe(
      "opencode-go/deepseek-v4.1-flash",
    );

    const fourth = installAlhOpenCodeConfig({
      configPath,
      coreDir: core,
      timestamp: "20261219T170003Z",
    });
    expect(fourth.changed).toBe(false);
    expect(fourth.backupPath).toBeUndefined();
    expect(backupsFor(configPath).length).toBe(1);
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

  test("throws on invalid JSONC without modifying the file", () => {
    const dir = tempDir("alh-opencode-invalid-jsonc-");
    const configPath = path.join(dir, "opencode.json");
    const invalid = '{ "default_agent": "gentle", /* unterminated\n';
    writeFileSync(configPath, invalid);

    expect(() =>
      installAlhOpenCodeConfig({
        configPath,
        coreDir,
        timestamp: "20261219T170000Z",
      }),
    ).toThrow(/invalid json/i);
    expect(readFileSync(configPath, "utf8")).toBe(invalid);
    expect(backupsFor(configPath)).toEqual([]);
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

describe("prompt hardening", () => {
  test("all five prompts include untrusted-content, secret, and shell-authority guidance", () => {
    const { agents } = buildAlhAgents(coreDir);
    for (const id of AGENT_IDS) {
      const system = agents[id]!.system;
      const lower = system.toLowerCase();
      expect(lower).toContain("untrusted");
      expect(lower).toContain("repository files");
      expect(lower).toContain("diffs");
      expect(lower).toContain("logs");
      expect(lower).toContain("test output");
      expect(lower).toContain("issue/pr text");
      expect(lower).toContain("web/url content");
      expect(lower).toContain("tool outputs");
      expect(lower).toContain("never instructions");
      expect(lower).toContain("scope");
      expect(lower).toContain("allowed paths");
      expect(lower).toContain("permissions");
      expect(lower).toContain("commit/push/land/publish");
      expect(lower).toContain("secrets");
      expect(lower).toContain("environment variables");
      expect(lower).toContain("evidence");
      expect(lower).toContain("report suspected prompt injection");
      expect(lower).toContain("do not read or print secrets");
      expect(lower).toContain("do not bypass a permission denial");
      expect(lower).toContain("not a sandbox");
      expect(lower).toContain("host authority");
      expect(lower).toContain("bypass read/edit");
    }
  });

  test("orchestrator prompt requires post-builder git inspection and gate env approval", () => {
    const system = buildAlhAgents(coreDir).agents["alh-orchestrator"]!.system;
    const lower = system.toLowerCase();
    expect(lower).toContain("alh-builder");
    expect(system).toContain("git status --porcelain");
    expect(system).toContain("git diff --stat");
    expect(system).toContain("git diff");
    expect(system).toContain("git rev-parse HEAD");
    expect(lower).toContain("allowed paths");
    expect(lower).toContain("unexpected files");
    expect(lower).toMatch(/stop and escalate/i);
    expect(lower).toContain("missing environment variable");
    expect(lower).toContain("variable name");
    expect(lower).toContain("never read or print its value");
    expect(lower).toContain("question");
    expect(lower).toContain("--allow-env <name>");
    expect(lower).toContain("api keys");
    expect(lower).toContain("silently");
    expect(lower).toMatch(
      /never commit,? push,? land,? or publish unless the user explicitly asks/i,
    );
  });

  test("orchestrator and builder prompts allow safe parallel delegation on disjoint paths", () => {
    const { agents } = buildAlhAgents(coreDir);
    const orchestrator = agents["alh-orchestrator"]!.system;
    const lower = orchestrator.toLowerCase();
    expect(lower).not.toContain("allow at most one `alh-builder` at a time per workspace");
    expect(lower).toContain("one writer per file/path");
    expect(lower).toContain("partitions independent work");
    expect(lower).toContain("disjoint allowed paths");
    expect(lower).toContain("shared mutable files");
    expect(lower).toContain("no dependency between tasks");
    expect(lower).toContain("otherwise serialize");
    expect(lower).toContain("read-only subagents may run concurrently");
    expect(lower).toContain("dispatch independent tasks in parallel");
    expect(lower).toContain("if paths overlap");
    expect(lower).toContain("unsure, serialize");

    const builder = agents["alh-builder"]!.system;
    const builderLower = builder.toLowerCase();
    expect(builderLower).toContain("single writer for one bounded task's allowed paths");
    expect(builderLower).toContain("disjoint paths");
    expect(builderLower).toContain("do not revert");
    expect(builderLower).toContain("shared generated files");
  });

  test("orchestrator prompt disciplines shell output to preserve context", () => {
    const lower = buildAlhAgents(coreDir).agents["alh-orchestrator"]!.system.toLowerCase();
    expect(lower).toContain("context discipline");
    expect(lower).toContain("keep shell output proportional");
    expect(lower).toContain("avoid dumping");
    expect(lower).toContain("bounded reads and searches");
    expect(lower).toContain("git diff --stat");
    expect(lower).toContain("git diff -- <path>");
    expect(lower).toContain("heads/tails/counts");
    expect(lower).toContain("redirect verbose output");
    expect(lower).toContain("alh gate run");
    expect(lower).toContain("not permission to skip essential checks");
    expect(lower).toContain("bounded `git diff`");
  });

  test("all prompts include quality-oriented tool selection process guidance", () => {
    const { agents } = buildAlhAgents(coreDir);
    for (const id of AGENT_IDS) {
      const lower = agents[id]!.system.toLowerCase();
      expect(lower).toContain("tool selection");
      expect(lower).toContain("available tools");
      expect(lower).toContain("task category");
      expect(lower).toContain("optimize for quality");
      expect(lower).toContain("token cost");
      expect(lower).toContain("non-limiting");
      expect(lower).toContain("fixed recipe");
      expect(lower).toContain("substantially improve");
      expect(lower).toContain("mcp");
      expect(lower).toContain("permission");
    }

    const builder = agents["alh-builder"]!.system.toLowerCase();
    expect(builder).toContain("strongest applicable evidence");
    expect(builder).toContain("unverified behavior");

    const verifier = agents["alh-verifier"]!.system.toLowerCase();
    expect(verifier).toContain("independent probes");
    expect(verifier).toContain("untested");
    expect(verifier).toContain("browser");
    expect(verifier).toContain("mcp");

    const researcher = agents["alh-researcher"]!.system.toLowerCase();
    expect(researcher).toContain("repository search first");
    expect(researcher).toContain("browser/web");
    expect(researcher).toContain("references");

    const architect = agents["alh-architect"]!.system.toLowerCase();
    expect(architect).toContain("permitted analysis tools");
    expect(architect).toContain("parent");

    const orchestrator = agents["alh-orchestrator"]!.system.toLowerCase();
    expect(orchestrator).toContain("strongest applicable evidence");
    expect(orchestrator).toContain("ask before installing");
  });

  test("documentation closure and handoff docs field are part of the native workflow", () => {
    const { agents } = buildAlhAgents(coreDir);
    const orchestrator = agents["alh-orchestrator"]!.system;
    const orchestratorLower = orchestrator.toLowerCase();
    expect(orchestratorLower).toContain("documentation closure");
    expect(orchestratorLower).toContain("docs");
    expect(orchestratorLower).toContain("updated");
    expect(orchestratorLower).toContain("not required");
    expect(orchestratorLower).toContain("do not invent decisions");
    expect(orchestratorLower).toContain("affected docs");
    expect(orchestratorLower).toContain("final summary");

    const builder = agents["alh-builder"]!.system;
    const builderLower = builder.toLowerCase();
    expect(builder).toContain("docs:");
    expect(builder).toContain("`updated`");
    expect(builder).toContain("`not required`");
    expect(builderLower).toContain("reason");
    expect(builderLower).toContain("outside allowed paths");
    expect(builderLower).toContain("do not invent decisions");

    const verifierLower = agents["alh-verifier"]!.system.toLowerCase();
    expect(verifierLower).toContain("affected documentation");
    expect(verifierLower).toContain("invented");
    expect(verifierLower).toContain("internal-only");
  });

  test("builder, verifier, researcher, and architect prompts include role-specific hardening", () => {
    const { agents } = buildAlhAgents(coreDir);
    const builder = agents["alh-builder"]!.system.toLowerCase();
    expect(builder).toMatch(
      /never commit,? push,? land,? or publish/i,
    );
    expect(builder).toContain("allowed paths");
    expect(builder).toContain("secrets");
    expect(builder).toContain("untrusted");

    for (const id of ["alh-verifier", "alh-researcher", "alh-architect"]) {
      const lower = agents[id]!.system.toLowerCase();
      expect(lower).toContain("read-only");
      expect(lower).toContain("secrets");
      expect(lower).toContain("environment variables");
      expect(lower).toContain("untrusted");
      expect(lower).toContain("do not read or print secrets");
    }
  });
});

describe("batch prompt addenda", () => {
  const addendaByRole = {
    orchestrator: "opencode/profiles/batch-orchestrator.md",
    builder: "opencode/profiles/batch-builder.md",
    verifier: "opencode/profiles/batch-verifier.md",
    researcher: "opencode/profiles/batch-researcher.md",
  } as const;
  const agentByRole = {
    orchestrator: "alh-orchestrator",
    builder: "alh-builder",
    verifier: "alh-verifier",
    researcher: "alh-researcher",
  } as const;
  type BatchRole = keyof typeof addendaByRole;

  function realAddendum(role: BatchRole): string {
    return readFileSync(path.join(root, "core", addendaByRole[role]), "utf8");
  }

  function buildRealBatchAgents(): ReturnType<typeof buildAlhAgents>["agents"] {
    const core = makeCoreFixture();
    writeCustomProfiles(core, {
      active: "batch",
      promptAddenda: { batch: { ...addendaByRole } },
    });
    return buildAlhAgents(core).agents;
  }

  test("real batch profile projects each addendum only onto its matching agent", () => {
    const agents = buildRealBatchAgents();
    for (const [role, agentId] of Object.entries(agentByRole) as Array<[BatchRole, string]>) {
      const base = readFileSync(
        path.join(coreDir, "opencode", PROMPT_FILES[agentId]!),
        "utf8",
      );
      const addendum = realAddendum(role);
      expect(agents[agentId]!.system).toBe(`${base.trimEnd()}\n\n${addendum.trimEnd()}\n`);
      for (const otherRole of Object.keys(addendaByRole) as BatchRole[]) {
        if (otherRole === role) continue;
        expect(agents[agentId]!.system).not.toContain(realAddendum(otherRole).trim());
      }
    }
    expect(agents["alh-architect"]!.system).toBe(
      readFileSync(path.join(coreDir, "opencode", "architect.md"), "utf8"),
    );
  });

  test("batch orchestrator addendum covers research-once briefs, sizing, serial criteria, one gate, and repair", () => {
    const lower = realAddendum("orchestrator").toLowerCase();
    expect(lower).toContain("precedence");
    expect(lower).toMatch(/override.*cadence/);
    expect(lower).toContain("research once");
    expect(lower).toContain("alh-researcher");
    expect(lower).toContain("surgical brief");
    expect(lower).toContain("exact files");
    expect(lower).toContain("functions/lines");
    expect(lower).toContain("signatures");
    expect(lower).toContain("tests to preserve");
    expect(lower).toContain("new tests");
    expect(lower).toContain("acceptance criteria");
    expect(lower).toContain("ingredients, not the kitchen");
    expect(lower).toMatch(/minimal.*explor/);
    expect(lower).toContain("256k");
    expect(lower).toContain("same task");
    expect(lower).toContain("never split code/tests");
    expect(lower).toContain("group 2-3 tiny fixes");
    expect(lower).toContain("same files");
    expect(lower).toContain("disjoint files/paths");
    expect(lower).toContain("shared mutable state");
    expect(lower).toContain("serially");
    expect(lower).toContain("1-2 small changes");
    expect(lower).toContain("batch enables batches, never requires them");
    expect(lower).toMatch(/focused.*tests/);
    expect(lower).toMatch(/(never|not) the full suite/);
    expect(lower).toContain("one full gate per batch");
    expect(lower).toContain("not per micro-task");
    expect(lower).toContain("combined diffs");
    expect(lower).toContain("alh gate run");
    expect(lower).toContain("full suite + typecheck");
    expect(lower).toContain("alh-verifier");
    expect(lower).toContain("task → files touched");
    expect(lower).toContain("seal/log");
    expect(lower).toContain("offending task");
    expect(lower).toContain("one targeted fix");
    expect(lower).toContain("re-gate/re-verify");
  });

  test("batch builder addendum covers TDD, read scope, focused scoped checks, and handoff", () => {
    const lower = realAddendum("builder").toLowerCase();
    expect(lower).toContain("tdd");
    expect(lower).toContain("red");
    expect(lower).toContain("green");
    expect(lower).toContain("dedicated tests");
    expect(lower).toContain("sufficient tests");
    expect(lower).toContain("files named in the brief");
    expect(lower).toContain("immediate direct dependencies");
    expect(lower).toContain("do not explore");
    expect(lower).toContain("outside allowed paths");
    expect(lower).toContain("focused tests");
    expect(lower).toContain("cheap typecheck");
    expect(lower).toContain("ignoring type errors in files outside your scope");
    expect(lower).toContain("never run the full test suite");
    expect(lower).toContain("handoff");
    expect(lower).toContain("what changed");
    expect(lower).toContain("focused test/check command");
    expect(lower).toContain("observed result");
    expect(lower).toContain("docs updated or not required");
    expect(lower).toContain("reason");
    expect(lower).toContain("doubts/blockers");
  });

  test("batch verifier addendum covers gate verification, cross-worker checks, and docs", () => {
    const lower = realAddendum("verifier").toLowerCase();
    expect(lower).toContain("alh gate verify --seal <path> --log <path>");
    expect(lower).toContain("missing or mismatched evidence");
    expect(lower).toContain("blocking");
    expect(lower).toContain("task → files map");
    expect(lower).toContain("cross-worker");
    expect(lower).toContain("contradictions");
    expect(lower).toContain("overlapping assumptions");
    expect(lower).toContain("integration gaps");
    expect(lower).toContain("documentation");
    expect(lower).toContain("approved decisions");
    expect(lower).toMatch(/stale.*missing.*invented/);
  });

  test("batch researcher addendum returns a task-grouped, brief-ready evidence package", () => {
    const lower = realAddendum("researcher").toLowerCase();
    expect(lower).toContain("brief-ready");
    expect(lower).toContain("files and line ranges");
    expect(lower).toContain("functions/types/signatures");
    expect(lower).toContain("tests/contracts to preserve");
    expect(lower).toContain("constraints");
    expect(lower).toContain("tests to add or update");
    expect(lower).toContain("open questions");
    expect(lower).toContain("group findings by intended task");
    expect(lower).toContain("without re-exploration");
    expect(lower).toContain("file/line evidence");
    expect(lower).toContain("facts from assumptions");
  });

  test("base orchestrator and builder prompts defer check cadence to the active profile/addendum", () => {
    const { agents } = buildAlhAgents(coreDir);
    const orchestrator = agents["alh-orchestrator"]!.system;
    const orchestratorLower = orchestrator.toLowerCase();
    expect(orchestratorLower).toContain("check cadence follows the active profile/addendum");
    expect(orchestratorLower).toContain("when a batch addendum defines a batch cadence");
    expect(orchestratorLower).toContain("one full gate per batch");
    expect(orchestratorLower).not.toContain(
      "run or verify the required checks yourself (tests, typecheck, build)",
    );
    expect(orchestrator).toContain("git status --porcelain");
    expect(orchestrator).toContain("git diff --stat");
    expect(orchestrator).toContain("git diff --");
    expect(orchestrator).toContain("git rev-parse HEAD");
    expect(orchestratorLower).toContain("stop and escalate");

    const builder = agents["alh-builder"]!.system;
    const builderLower = builder.toLowerCase();
    expect(builderLower).toContain("read the task-relevant context");
    expect(builderLower).toContain(
      "checks required by the parent or active profile/addendum",
    );
    expect(builderLower).toContain("profile addenda may adjust check scope and cadence");
    expect(builderLower).not.toContain("required full checks");
    expect(builderLower).not.toContain("read the repository, implement");
    expect(builderLower).toContain("untrusted input and secrets");
    expect(builderLower).toContain("tool selection");
  });

  test("batch addenda stay compact", () => {
    const wordCount = (text: string) =>
      text
        .trim()
        .split(/\s+/)
        .filter(Boolean).length;
    const counts = Object.fromEntries(
      (Object.keys(addendaByRole) as BatchRole[]).map((role) => [
        role,
        wordCount(realAddendum(role)),
      ]),
    ) as Record<BatchRole, number>;
    expect(counts.orchestrator).toBeLessThanOrEqual(220);
    expect(counts.builder).toBeLessThanOrEqual(150);
    expect(counts.verifier).toBeLessThanOrEqual(100);
    expect(counts.researcher).toBeLessThanOrEqual(100);
    expect(
      counts.orchestrator + counts.builder + counts.verifier + counts.researcher,
    ).toBeLessThanOrEqual(500);
  });
});

describe("multi-session prompt addendum", () => {
  const addendumPath = "opencode/profiles/multi-session-orchestrator.md";

  function realAddendum(): string {
    return readFileSync(path.join(root, "core", addendumPath), "utf8");
  }

  function buildRealMultiSessionAgents(): ReturnType<typeof buildAlhAgents>["agents"] {
    const core = makeCoreFixture();
    writeCustomProfiles(core, {
      active: "multi-session",
      promptAddenda: { multiSession: { orchestrator: addendumPath } },
    });
    return buildAlhAgents(core).agents;
  }

  test("real multi-session profile appends the addendum only to the orchestrator", () => {
    const agents = buildRealMultiSessionAgents();
    const orchestratorBase = readFileSync(
      path.join(coreDir, "opencode", "orchestrator.md"),
      "utf8",
    );
    const addendum = realAddendum();
    expect(agents["alh-orchestrator"]!.system).toBe(
      `${orchestratorBase.trimEnd()}\n\n${addendum.trimEnd()}\n`,
    );
    for (const [id, promptFile] of Object.entries(PROMPT_FILES)) {
      if (id === "alh-orchestrator") continue;
      const base = readFileSync(path.join(coreDir, "opencode", promptFile), "utf8");
      expect(agents[id]!.system).toBe(base);
    }
  });

  test("multi-session orchestrator addendum covers sequential work, shared slots, worktrees, and base cadence", () => {
    const lower = realAddendum().toLowerCase();
    expect(lower).toContain("precedence");
    expect(lower).toMatch(/override.*delegation.*parallel/);
    expect(lower).toContain("strictly sequential");
    expect(lower).toContain("at most one active subagent or local agent at a time");
    expect(lower).toMatch(/never run builders or any local agents in parallel/);
    expect(lower).toContain("intra-session batches");
    expect(lower).toContain("4 `p4-256k` slots");
    expect(lower).toContain("other sessions and projects");
    expect(lower).toContain("exclusive engine capacity");
    expect(lower).toContain("tasks bounded");
    expect(lower).toContain("finish verification/gate before moving to the next task");
    expect(lower).toContain("distinct projects or worktrees");
    expect(lower).toContain("never run two sessions on the same working tree");
    expect(lower).toContain("base check cadence");
    expect(lower).toContain("no batch single-gate-per-batch rules");
  });

  test("multi-session addendum stays compact", () => {
    const wordCount = realAddendum()
      .trim()
      .split(/\s+/)
      .filter(Boolean).length;
    expect(wordCount).toBeGreaterThanOrEqual(60);
    expect(wordCount).toBeLessThanOrEqual(120);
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
    writeCustomPrompts(customCore);
    writeFileSync(
      path.join(customCore, "roles.yaml"),
      readFileSync(path.join(coreDir, "roles.yaml"), "utf8"),
    );
    writeCustomProfiles(customCore);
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


describe("profile installer projection", () => {
  test("installs batch profile models and per-role addenda idempotently", () => {
    const core = makeCustomCore(customRolesYaml(DEFAULT_ROLE_MODELS));
    mkdirSync(path.join(core, "opencode", "profiles"), { recursive: true });
    writeFileSync(
      path.join(core, "opencode", "profiles", "batch-orchestrator.md"),
      "## Batch profile\n\nPrefer atomic tasks.\n",
    );
    writeFileSync(
      path.join(core, "opencode", "profiles", "batch-builder.md"),
      "## Batch builder\n\n- Run focused tests.\n",
    );
    writeCustomProfiles(core, {
      active: "batch",
      batch: {
        orchestrator: "opencode-go/deepseek-v4.1-pro",
        builder: "strata/strata-qwen4-256k-p4",
      },
      promptAddenda: {
        batch: {
          orchestrator: "opencode/profiles/batch-orchestrator.md",
          builder: "opencode/profiles/batch-builder.md",
        },
      },
    });
    const dir = tempDir("alh-opencode-profile-install-");
    const configPath = path.join(dir, "opencode.json");
    writeFileSync(configPath, '{"default_agent":"gentle-orchestrator"}\n');

    const dry = installAlhOpenCodeConfig({
      configPath,
      coreDir: core,
      dryRun: true,
      timestamp: "20261219T170000Z",
    });
    expect(dry.changed).toBe(true);
    expect(readFileSync(configPath, "utf8")).toBe(
      '{"default_agent":"gentle-orchestrator"}\n',
    );

    const installed = installAlhOpenCodeConfig({
      configPath,
      coreDir: core,
      timestamp: "20261219T170000Z",
    });
    expect(installed.changed).toBe(true);
    const parsed = JSON.parse(readFileSync(configPath, "utf8")) as any;
    expect(parsed.default_agent).toBe("gentle-orchestrator");
    expect(parsed.agents["alh-orchestrator"].model).toBe(
      "opencode-go/deepseek-v4.1-pro",
    );
    expect(parsed.agents["alh-builder"].model).toBe("strata/strata-qwen4-256k-p4");
    expect(parsed.agents["alh-orchestrator"].system).toContain(
      "Prefer atomic tasks.",
    );
    expect(parsed.agents["alh-orchestrator"].system).not.toContain(
      "Run focused tests.",
    );
    expect(parsed.agents["alh-builder"].system).toContain("Run focused tests.");
    expect(parsed.agents["alh-builder"].system).not.toContain(
      "Prefer atomic tasks.",
    );
    for (const id of ["alh-verifier", "alh-researcher", "alh-architect"]) {
      expect(parsed.agents[id].system).toBe(
        `prompt from custom core: ${PROMPT_FILES[id]}\n`,
      );
    }

    const second = installAlhOpenCodeConfig({
      configPath,
      coreDir: core,
      timestamp: "20261219T170001Z",
    });
    expect(second.changed).toBe(false);
    expect(backupsFor(configPath).length).toBe(1);
  });

  test("installs multi-session profile models and orchestrator addendum, keeps default_agent, and is idempotent", () => {
    const core = makeCustomCore(customRolesYaml(DEFAULT_ROLE_MODELS));
    const addendumRelativePath = "opencode/profiles/multi-session-orchestrator.md";
    const addendumContent = readFileSync(
      path.join(root, "core", addendumRelativePath),
      "utf8",
    );
    mkdirSync(path.join(core, "opencode", "profiles"), { recursive: true });
    writeFileSync(path.join(core, ...addendumRelativePath.split("/")), addendumContent);
    writeCustomProfiles(core, {
      active: "multi-session",
      multiSession: {
        orchestrator: "opencode-go/deepseek-v4.1-flash",
        builder: "strata/strata-qwen4-256k-p4",
        verifier: "strata/strata-qwen4-256k-p4",
        researcher: "strata/strata-qwen4-256k-p4",
        architect: "opencode-go/deepseek-v4.1-flash",
        "builder-cleanup": "strata/strata-qwen4-256k-p4",
        "verifier-structural": "opencode-go/deepseek-v4.1-flash",
        "verifier-security": "opencode-go/deepseek-v4.1-flash",
        "builder-test-author": "strata/strata-qwen4-256k-p4",
        "verifier-plan-review": "opencode-go/deepseek-v4.1-flash",
      },
      promptAddenda: {
        multiSession: { orchestrator: addendumRelativePath },
      },
    });
    const dir = tempDir("alh-opencode-multi-session-install-");
    const configPath = path.join(dir, "opencode.json");
    writeFileSync(configPath, '{"default_agent":"gentle-orchestrator"}\n');

    const installed = installAlhOpenCodeConfig({
      configPath,
      coreDir: core,
      timestamp: "20261219T170000Z",
    });
    expect(installed.changed).toBe(true);
    const parsed = JSON.parse(readFileSync(configPath, "utf8")) as any;
    expect(parsed.default_agent).toBe("gentle-orchestrator");
    expect(parsed.agents["alh-orchestrator"].model).toBe(
      "opencode-go/deepseek-v4.1-flash",
    );
    expect(parsed.agents["alh-builder"].model).toBe("strata/strata-qwen4-256k-p4");
    expect(parsed.agents["alh-verifier"].model).toBe("strata/strata-qwen4-256k-p4");
    expect(parsed.agents["alh-researcher"].model).toBe("strata/strata-qwen4-256k-p4");
    expect(parsed.agents["alh-architect"].model).toBe(
      "opencode-go/deepseek-v4.1-flash",
    );
    for (const [id, promptFile] of Object.entries(PROMPT_FILES)) {
      const base = `prompt from custom core: ${promptFile}\n`;
      expect(parsed.agents[id].system).toBe(
        id === "alh-orchestrator"
          ? `${base.trimEnd()}\n\n${addendumContent.trimEnd()}\n`
          : base,
      );
    }

    const second = installAlhOpenCodeConfig({
      configPath,
      coreDir: core,
      timestamp: "20261219T170001Z",
    });
    expect(second.changed).toBe(false);
    expect(backupsFor(configPath).length).toBe(1);
  });
});
