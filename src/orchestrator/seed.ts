import type { ChatMessage, SeedInput } from "./types";

const SEED_HEADER = "harness/orchestrator-seed/v1";
const SEED_VERSION = 1;

/**
 * Build the deterministic Orchestrator conversation prefix. Same input ->
 * byte-identical messages, so provider prefix caches can hit. No timestamps,
 * run ids, counters, or environment values.
 */
export function buildSeed(input: SeedInput): [ChatMessage, ChatMessage] {
  const system: ChatMessage = {
    role: "system",
    content: `${SEED_HEADER}\n${input.charter}`,
  };

  // Explicit fixed key order; never depend on input object insertion order.
  const payload = {
    seed_version: SEED_VERSION,
    goal: input.goal,
    constraints: [...input.constraints],
    repo: {
      base_commit: input.repo.base_commit,
      branch: input.repo.branch,
      worktree: input.repo.worktree,
    },
    spec_ref: input.spec_ref,
    constraint_epoch: input.constraint_epoch,
  };

  const user: ChatMessage = {
    role: "user",
    content: JSON.stringify(payload),
  };

  return [system, user];
}

export type { ChatMessage, SeedInput } from "./types";
