# Task 0018 — Go decide client and self-contained schemas (0.5c)

## Goal

Implement the real `ChatClient` for the Orchestrator: an OpenAI-compatible call
to the OpenCode Go inference endpoint, with the decision schema (self-contained,
no external `$ref`), usage extraction, and fail-closed errors. No network in the
test suite.

## Context

- Decision: `docs/OPEN-DECISIONS.md` D-03. Endpoint (verified from the Go docs):
  `https://opencode.ai/inference/go/openai/v1/chat/completions`,
  `Authorization: Bearer $OPENCODE_API_KEY`, OpenAI chat body.
- `decide` (`src/orchestrator/decide.ts`) already orchestrates: user event before
  the call, Ajv validation, one repair, decision artifact, assistant message.
- `compileDecisionSchema` (`src/orchestrator/schemas.ts`) returns the raw
  decision sub-schema with `$ref` values pointing at `common.v1.json#/$defs/...`.
  A remote `response_format` schema must be self-contained: bundle the referenced
  `common.v1.json` `$defs` into the sub-schema and rewrite the refs to
  `#/$defs/...`.
- The model has `structured_output: true` in the Go catalog, but OpenAI strict
  mode would require every property in `required`; our schemas have optional
  fields. Do **not** set `strict: true`; validate locally with Ajv.
- Usage should flow to `DecideResult` for metrics: prompt/completion/reasoning/
  cached tokens when the provider reports them.

## Scope (allowed paths)

- `src/orchestrator/go-client.ts` (new)
- `src/orchestrator/schemas.ts`
- `src/orchestrator/decide.ts`
- `src/orchestrator/types.ts`
- `tests/go-client.test.ts` (new)
- `tests/orchestrator.test.ts` (only if types require it)

Do not edit anything else.

## API

```ts
// src/orchestrator/go-client.ts
import type { ChatClient, ChatMessage } from "./types";

export interface ChatUsage {
  input?: number;
  output?: number;
  reasoning?: number;
  cachedRead?: number;
  cachedWrite?: number;
}

export interface GoChatClientOptions {
  apiKey: string;
  model: string;                 // provider/model for the body
  baseUrl?: string;              // default https://opencode.ai/inference/go
  fetch?: typeof fetch;          // injectable; default globalThis.fetch
  timeoutMs?: number;            // default 120_000
  maxTokens?: number;            // default 4096
  temperature?: number;          // default 0
}

export class ProviderError extends Error {
  constructor(message: string, readonly status?: number, readonly body?: string);
}

export class GoChatClient implements ChatClient {
  constructor(options: GoChatClientOptions);
  complete(input: {
    messages: ChatMessage[];
    schemaName: string;
    schema: object;
  }): Promise<{ text: string; usage?: ChatUsage }>;
}
```

Extend `ChatClient.complete` and `DecideResult` with optional `usage`. Existing
fake clients returning `{ text }` remain valid.

## Behavior

- POST `${baseUrl}/openai/v1/chat/completions`.
- Headers: `authorization: Bearer <apiKey>`, `content-type: application/json`.
- Body: `{ model, messages, response_format: { type: "json_schema",
  json_schema: { name: schemaName, schema } }, temperature, max_tokens }`.
- Never include the API key in errors, logs or returned bodies.
- Parse `choices[0].message.content`: a string, or an array of text parts joined
  in order. Missing/empty content -> `ProviderError`.
- Non-2xx -> `ProviderError` with status and a bounded body (<= 1000 chars).
- Network error, aborted/timed-out request (`AbortSignal.timeout`) ->
  `ProviderError` with the cause message and no key.
- Usage mapping from the OpenAI response `usage`:
  `prompt_tokens -> input`, `completion_tokens -> output`,
  `completion_tokens_details.reasoning_tokens -> reasoning`,
  `prompt_tokens_details.cached_tokens -> cachedRead`; `cachedWrite` only if a
  provider field is present. Omit absent values.
- `compileDecisionSchema` returns `schema` = self-contained sub-schema with a
  `$defs` map and `$schema` 2020-12; `validate` still uses the Ajv registries.
  Ref rewriting covers `common.v1.json#/$defs/<name>` (repair uses `finding`,
  integrate uses `artifact_ref`); copy referenced defs and recursively include
  any refs inside them (the current common defs have none).

## Tests (fake fetch)

- URL, method, auth header, content-type, model, messages, response_format
  name/schema, temperature and max_tokens.
- String content and array content extraction.
- Usage mapping including nested reasoning/cached fields.
- Non-2xx -> `ProviderError` with status and bounded body.
- Network rejection and timeout/abort -> `ProviderError` without the key.
- Bundled schema: for `repair` it has no `common.v1.json` refs and contains
  `$defs.finding`; the local Ajv validator still validates a repair decision.
- An end-to-end `decide` + `GoChatClient` with a fake fetch returning a valid
  `TriageDecision`: decision accepted, artifact stored, usage returned.
- No real network calls.

## Acceptance

- A1 The request matches the endpoint/headers/body contract.
- A2 Content and usage parse correctly; missing content fails closed.
- A3 Errors are `ProviderError`, bounded, and never leak the key.
- A4 The schema passed to the provider is self-contained and Ajv still validates.
- A5 `decide` returns the provider usage.
- A6 `bun test` and `bun run typecheck` pass; no new dependencies.
- A7 Only the allowed files changed.

## Constraints

- Test-first: write `tests/go-client.test.ts` first, capture the observed RED.
- Fake fetch only; never call the real API in tests.
- Never commit, stage, or push.
- Bun APIs or `node:` builtins.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
bun test
bun run typecheck
```

## Handoff

Same format as task 0001.
