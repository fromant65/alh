export type HarnessRole = "builder" | "verifier" | "researcher" | "architect";

export interface AgentInput {
  role: HarnessRole;
  charter: string;
  model: string;
  variant?: string;
  steps: number;
  description?: string;
}

export interface AgentConfig {
  description: string;
  mode: "primary";
  model: string;
  variant?: string;
  steps: number;
  permission: {
    edit: "allow" | "deny";
    write: "allow" | "deny";
    bash: "allow" | "deny";
    task: "deny";
  };
  prompt: string;
}

const PERMISSIONS: Record<HarnessRole, AgentConfig["permission"]> = {
  builder: { edit: "allow", write: "allow", bash: "allow", task: "deny" },
  verifier: { edit: "deny", write: "deny", bash: "allow", task: "deny" },
  researcher: { edit: "deny", write: "deny", bash: "allow", task: "deny" },
  architect: { edit: "deny", write: "deny", bash: "deny", task: "deny" },
};

export function buildAgent(role: HarnessRole, input: AgentInput): AgentConfig {
  const variant = input.variant;
  return {
    description: input.description ?? `Harness ${role} (local)`,
    mode: "primary",
    model: input.model,
    ...(variant !== undefined ? { variant } : {}),
    steps: input.steps,
    permission: { ...PERMISSIONS[role] },
    prompt: input.charter,
  };
}

export function buildConfigFragment(agents: Record<string, AgentConfig>): {
  $schema: "https://opencode.ai/config.json";
  agent: Record<string, AgentConfig>;
} {
  return {
    $schema: "https://opencode.ai/config.json",
    agent: agents,
  };
}
