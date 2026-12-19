import * as path from "node:path";

export type HarnessRole = "builder" | "verifier" | "researcher" | "architect";

export interface PermissionRule {
  action: string;
  resource: string;
  effect: "allow" | "deny" | "ask";
}

export interface AgentInput {
  role: HarnessRole;
  charter: string;
  model: string;
  variant?: string;
  steps: number;
  description?: string;
  tempDir?: string;
}

export interface AgentConfig {
  description: string;
  mode: "primary";
  model: string;
  steps: number;
  system: string;
  permissions: PermissionRule[];
}

function editPattern(tempDir: string): string {
  const resolved = path.resolve(tempDir);
  if (resolved.includes("*") || resolved.includes("?")) {
    throw new Error(
      `architect tempDir must not contain wildcard characters (* or ?): ${resolved}`,
    );
  }
  return `${resolved.split(path.sep).join("/")}/*`;
}

function rolePermissions(role: HarnessRole, tempDir: string | undefined): PermissionRule[] {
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
    case "architect": {
      if (tempDir === undefined || tempDir.trim().length === 0) {
        throw new Error("architect requires a non-empty tempDir for its edit allow rule");
      }
      return [
        { action: "edit", resource: "*", effect: "deny" },
        { action: "edit", resource: editPattern(tempDir), effect: "allow" },
        { action: "shell", resource: "*", effect: "deny" },
        { action: "subagent", resource: "*", effect: "deny" },
      ];
    }
  }
}

export function buildAgent(role: HarnessRole, input: AgentInput): AgentConfig {
  const variant = input.variant;
  return {
    description: input.description ?? `Harness ${role} (local)`,
    mode: "primary",
    model: variant !== undefined ? `${input.model}#${variant}` : input.model,
    steps: input.steps,
    system: input.charter,
    permissions: rolePermissions(role, input.tempDir),
  };
}

export function buildConfigFragment(agents: Record<string, AgentConfig>): {
  $schema: "https://opencode.ai/config.json";
  agents: Record<string, AgentConfig>;
} {
  return {
    $schema: "https://opencode.ai/config.json",
    agents,
  };
}
