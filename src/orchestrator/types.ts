export type DecisionKind =
  | "triage"
  | "plan"
  | "repair"
  | "profile"
  | "clarify"
  | "integrate";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export type ConversationKind = "seed" | "event" | "decision";

export interface ConversationEntry {
  seq: number;
  ts: string;
  role: ChatMessage["role"];
  kind: ConversationKind;
  content: string;
  ref?: string;
}

export interface SeedInput {
  charter: string;
  goal: string;
  constraints: readonly string[];
  repo: { base_commit: string; branch: string; worktree: string };
  spec_ref: string;
  constraint_epoch: number;
}
