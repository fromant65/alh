# Task 0026 — Remove the harness-invented completion cap

## Goal

Stop inventing a per-request completion cap. The Go provider applies the model's
own output limit when `max_tokens` is omitted, and the real probe confirms it
returns valid content with `finish_reason: "stop"`.

## Context

- `GoChatClient` defaulted `maxTokens` to 16384 (before that 4096). The 4096 cap
  was consumed by reasoning tokens (`finish_reason: "length"`, empty content).
- Real API probe with the composed charter + seed + triage event:
  - no `max_tokens`: HTTP 200, `finish_reason: "stop"`, content 379 chars,
    reasoning 461 chars, usage 198 completion / 111 reasoning.
  - `max_tokens: 131072`: HTTP 200, `finish_reason: "stop"`, content 395 chars,
    usage 165 / 73.
- Context window and output ceiling are different: 1M is the total context;
  the model's output limit is in the catalog (DeepSeek 384k, local Qwen 65k).
  The harness should not invent a completion cap.

## Scope (allowed paths)

- `src/orchestrator/go-client.ts`
- `tests/go-client.test.ts`
- `dev/probes/0022-driver-e2e.md` (addendum only)

Do not edit anything else.

## Changes

1. `GoChatClientOptions.maxTokens` stays optional, but there is **no default**:
   when undefined, the request body must omit `max_tokens` entirely; when
   provided, include it.
2. Remove the `DEFAULT_MAX_TOKENS` constant and the `#maxTokens` default.
   Keep the option override for callers that have a model-derived value.
3. Update tests: the default body has no `max_tokens` key; an explicit
   `maxTokens: 131072` includes it. Keep the rest of the request assertions.
4. Addendum in `dev/probes/0022-driver-e2e.md` with the probe table above and
   the rule: no harness-invented completion cap; if a cap is ever needed, derive
   it from the model's catalog `limit.output`, never from the context window.

## Acceptance

- A1 The default request body has no `max_tokens`.
- A2 An explicit `maxTokens` override is sent.
- A3 The real probe result is recorded (no-cap works, finish stop).
- A4 `bun test` and `bun run typecheck` pass; no new dependencies.
- A5 Only the allowed files changed.

## Constraints

- Do not print, log, or commit the API key.
- Never commit, stage, or push the dev repo.
- Test-first for the unit tests.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
bun test
bun run typecheck
```

## Handoff

Same format as task 0001; include the probe outcome in `summary`.
