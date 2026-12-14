# Task 0012 — Orchestrator seed and conversation log (0.5a)

## Goal

Implement the deterministic seed and the append-only conversation log for the
Orchestrator. `decide` (provider call, schema validation, repairs) is 0.5b.

## Context

- Decision: `docs/driver-design.md` §4 (D-19).
- The seed is built once per run from the charter, goal, constraints, repo and
  `spec_ref`; it must be byte-identical for the same inputs so the provider
  prefix cache can hit. No timestamps, no dynamic counters, no map-order
  dependence.
- The conversation is `<run>/conversation.jsonl`, append-only. The user event is
  appended before the provider call; the assistant decision is appended after it
  validates (0.5b).
- The ledger stays the source of truth for state; the conversation is the
  model's context.

## Scope (allowed paths)

- `src/orchestrator/types.ts` (new)
- `src/orchestrator/seed.ts` (new)
- `src/orchestrator/conversation.ts` (new)
- `tests/orchestrator.test.ts` (new)

Do not edit anything else.

## API

```ts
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
  charter: string;                 // system prompt (Orchestrator charter)
  goal: string;
  constraints: readonly string[];
  repo: { base_commit: string; branch: string; worktree: string };
  spec_ref: string;
  constraint_epoch: number;
}

export function buildSeed(input: SeedInput): [ChatMessage, ChatMessage];

export class ConversationCorruptError extends Error {
  constructor(readonly line: number, message: string);
}

export class ConversationLog {
  static open(runDir: string): ConversationLog;
  append(input: {
    role: ChatMessage["role"];
    kind: ConversationKind;
    content: string;
    ref?: string;
  }): ConversationEntry;
  all(): readonly ConversationEntry[];
  messages(): ChatMessage[];
  hasPendingUser(): boolean;
}
```

## Seed behavior

- Return `[system, user]`.
- System content: a stable header line `harness/orchestrator-seed/v1` followed by
  the charter text. Keep it byte-identical for the same charter.
- User content: canonical JSON with this fixed key order:
  `seed_version`, `goal`, `constraints`, `repo` (`base_commit`, `branch`,
  `worktree`), `spec_ref`, `constraint_epoch`.
- No `ts`, no run id, no counters, no environment values. `seed_version` is
  `1`.
- Constraints keep their input order; the caller is responsible for passing a
  stable order.
- Same input -> identical strings. Build the object explicitly; do not rely on
  `JSON.stringify` of an object assembled from map iteration.

## Conversation behavior

- File `<runDir>/conversation.jsonl`; one JSON object per line.
- `open`: missing file -> empty log. Read and validate every line: JSON object,
  `seq` continuous from 0, `ts` non-empty string, `role` valid, `kind` valid,
  `content` string, optional `ref` string. Throw `ConversationCorruptError`
  with the 1-based line number on any violation.
- `append`: `seq = entries.length`, `ts = new Date().toISOString()`, validate the
  role/kind pairing, write the line with `fsync`, then update memory. Return the
  entry.
- Role/kind pairing: `seed` -> `system` or `user`; `event` -> `user`;
  `decision` -> `assistant`. Anything else is an error.
- `messages()`: map entries to `{role, content}` in order.
- `hasPendingUser()`: true when the last entry is a `user` message (an event
  without an assistant decision yet).
- No rewriting, no truncation, no compaction in this slice.

## Acceptance

- A1 `buildSeed` returns exactly two messages and is byte-deterministic across
  calls; object key order in the input does not matter.
- A2 The seed contains the goal, constraints, repo facts, `spec_ref` and epoch;
  it contains no timestamp and no run id.
- A3 The same seed input with a different constraint produces a different seed.
- A4 `ConversationLog` append/reopen preserves seq continuity and message order.
- A5 `hasPendingUser` is true after an event and false after a decision.
- A6 A corrupt line, a seq gap, or an invalid role/kind pairing raises
  `ConversationCorruptError` with the right line number.
- A7 Temp dirs are used and cleaned; `bun test` and `bun run typecheck` pass; no
  new dependencies.
- A8 Only the allowed files are added.

## Constraints

- Test-first: write `tests/orchestrator.test.ts` first, capture the observed
  RED, then implement.
- No provider calls, no Ajv, no ledger changes in this slice.
- Never commit, stage, or push.
- Bun APIs or `node:` builtins only.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
bun test
bun run typecheck
```

## Handoff

Same format as task 0001.
