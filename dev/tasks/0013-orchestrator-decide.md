# Task 0013 — Orchestrator decide: schema validation, one repair, decision event (0.5b)

## Goal

Implement `decide`: append the user event, call an injectable chat client with the
decision JSON schema, validate the response with Ajv, do at most one repair, store
the accepted decision as an artifact, append it as the assistant message, and
record a `decision` event in the ledger.

## Context

- Decisions: `docs/driver-design.md` §2 (D-17) and §4 (D-19); D-03 for the direct
  Go call (the real HTTP client is 0.6, this slice uses an injectable client).
- Decision schemas: `core/schemas/decisions.v1.json` (`$defs` per kind) and
  `core/schemas/common.v1.json` (`$ref` from repair/insert decisions).
- Existing modules: `src/orchestrator/{types,seed,conversation}.ts`,
  `src/artifacts/store.ts`, `src/ledger/{events,log,replay}.ts`.
- Ajv (Draft 2020-12) is the validator; add the dependency.

## Scope (allowed paths)

- `package.json`, `bun.lock` (Ajv only)
- `src/orchestrator/types.ts`
- `src/orchestrator/decide.ts` (new)
- `src/orchestrator/schemas.ts` (new)
- `src/ledger/events.ts`
- `src/ledger/log.ts`
- `src/ledger/replay.ts`
- `tests/orchestrator.test.ts`
- `tests/ledger.test.ts`

Do not edit anything else.

## Decision kinds

`triage | plan | repair | profile | clarify | integrate`, mapping to
`${kind}_decision` in `decisions.v1.json` (`triage_decision`, ...).

## API

```ts
export type DecisionKind =
  | "triage" | "plan" | "repair" | "profile" | "clarify" | "integrate";

export interface ChatClient {
  complete(input: {
    messages: ChatMessage[];
    schemaName: string;       // decision kind
    schema: object;           // sub-schema to request (self-contained is 0.6)
  }): Promise<{ text: string }>;
}

export interface DecideInput {
  kind: DecisionKind;
  event: unknown;             // plain JSON event payload appended before the call
  conversation: ConversationLog;
  artifacts: ArtifactStore;
  client: ChatClient;
  schemaDir?: string;         // default: core/schemas from the repo root
  runId: string;
  taskId?: string;
}

export interface DecideResult {
  decision: unknown;
  decisionRef: string;
  conversationSeq: number;
}

export class DecisionInvalidError extends Error {}
```

## Behavior

1. Append the user event to the conversation **before** the call:
   `kind: "event"`, `content = JSON.stringify({ event_kind: kind, payload: event })`.
   The event payload must be a plain JSON value; the caller owns its determinism.
2. Load and compile the schema with Ajv 2020 from `schemaDir` (default
   `core/schemas`). Register `common.v1.json` first so relative `$ref`s resolve.
3. Call `client.complete({ messages: conversation.messages(), schemaName: kind,
   schema })`.
4. Parse the text strictly as JSON (no markdown fences, no prose). Validate
   against the schema with Ajv.
5. On parse/validation failure, make **one** repair call: append a user message
   (`kind: "event"`, content with the validation error and the same decision
   kind) and call again with the same schema and the updated messages. If the
   second response also fails, append a short failure event and throw
   `DecisionInvalidError`.
6. On success: store the **raw accepted text** as an artifact
   (`kind: "report"`, producer `orchestrator`, `run_id`, optional `task_id`),
   append the assistant message (`kind: "decision"`, content = raw text,
   `ref = decisionRef`), and return `{decision, decisionRef, conversationSeq}`.

## Ledger

Add a `decision` event to the ledger union:

```ts
{ type: "decision"; kind: DecisionKind; decision_ref: string; conversation_seq: number }
```

- Validate `kind` (the six values), non-empty `decision_ref`, and a non-negative
  integer `conversation_seq` in `parseEventLine`.
- Replay folds it into `state.decisions: Array<{ kind; ref; conversation_seq }>`
  in order. Old logs without decisions still replay.
- The driver/driver-loop appends this event; `decide` only returns the ref/seq.

## Acceptance

- A1 The user event is appended before `client.complete` runs; a fake client can
  observe `conversation.hasPendingUser() === true` during the call.
- A2 A valid decision is appended as an assistant message, stored as an artifact
  whose bytes equal the raw text, and returned with its ref and seq.
- A3 Invalid JSON and invalid schema each trigger exactly one repair; a second
  failure throws `DecisionInvalidError` and leaves the exchange in the
  conversation.
- A4 Ajv accepts a valid decision and rejects an extra property; `common.v1.json`
  `$ref` resolves for a `repair` decision with a finding.
- A5 The ledger `decision` event parses and replays into `state.decisions`;
  existing logs and tests still pass.
- A6 `bun test` and `bun run typecheck` pass; only Ajv is added.
- A7 Only the allowed files changed.

## Constraints

- Test-first: add the failing decide/ledger tests first, capture the RED, then
  implement.
- The fake client is test-local; no network calls.
- Never commit, stage, or push.
- Bun APIs or `node:` builtins; Ajv is the only new dependency.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
bun add ajv
bun test
bun run typecheck
```

## Handoff

Same format as task 0001.
