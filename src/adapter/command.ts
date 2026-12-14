import type { HarnessRole } from "./agents";

export interface RunCommandInput {
  role: HarnessRole;
  message: string;
  sessionId?: string;
  model?: string;
}

export function buildRunCommand(input: RunCommandInput): string[] {
  const command = [
    "opencode",
    "run",
    "--standalone",
    "--format",
    "json",
    "--agent",
    `harness-${input.role}`,
    "--archived",
  ];
  if (input.sessionId !== undefined) {
    command.push("--session", input.sessionId);
  }
  if (input.model !== undefined) {
    command.push("--model", input.model);
  }
  command.push(input.message);
  return command;
}
