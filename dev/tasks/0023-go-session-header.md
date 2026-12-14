# Task 0023 — Go client headers: session id and user agent

## Goal

Fix the Go API 400 `MissingSessionID`: send a stable `x-opencode-session` per
conversation and a `local-harness` User-Agent, as the Go docs require for agent
traffic.

## Context

- Real run `harness run` failed at triage with
  `provider request failed with status 400`.
- Direct probe of the Go endpoint returned:
  `{"type":"error","error":{"type":"MissingSessionID","message":"Request is missing x-opencode-session and cannot be routed efficiently..."}}`.
- Go docs (`https://opencode.ai/docs/console/go`, "Where can I use it?"):
  send typical coding-agent traffic, identify with your own user agent (e.g.
  `my-coding-agent/1.0`), and send a stable session ID in `x-opencode-session`
  for each conversation. Decision/embedding requests do not need it.
- Our driver has one conversation per run, so the stable session id is the
  `runId`.

## Scope (allowed paths)

- `src/orchestrator/go-client.ts`
- `src/driver/wiring.ts`
- `tests/go-client.test.ts`
- `tests/wiring.test.ts`
- `dev/probes/0022-driver-e2e.md` (addendum only)

Do not edit anything else.

## Changes

1. `GoChatClientOptions` gains `sessionId?: string`. When provided, send header
   `x-opencode-session: <sessionId>` on every request. Always send
   `user-agent: local-harness/0.1`.
2. `createDecideFn` in `src/driver/wiring.ts` passes `sessionId: input.runId`
   to `GoChatClient`.
3. Keep the API key redaction and all existing behavior.
4. Tests: assert both headers on the fake fetch request; wiring test asserts the
   session id is the run id; existing header assertions updated.
5. Addendum in `dev/probes/0022-driver-e2e.md`: record the 400, the fix, and the
   real re-probe result.

## Real re-probe (required)

The Go API key is set in fish universal variables. Run a real `GoChatClient`
probe **via fish** so it inherits the key, without printing the key:

```sh
fish -c 'cd ~/dev/local_harness; set -x PATH $HOME/.bun/bin $PATH; bun -e "<script>"'
```

The script constructs `GoChatClient({apiKey: process.env.OPENCODE_API_KEY,
model: "deepseek-v4.1-flash", sessionId: "probe-0023"})`, compiles the `triage`
schema with `compileDecisionSchema`, calls `complete` with a tiny message asking
for a TriageDecision for "create hello.txt containing hello", and prints the
result/status/body (never the key). Report whether it returns valid JSON content
and the usage values.

## Acceptance

- A1 The request carries `x-opencode-session: <runId>` and
  `user-agent: local-harness/0.1`.
- A2 `createDecideFn` passes the run id as the session id.
- A3 The real probe no longer returns 400 and returns a parseable TriageDecision
  (or a new exact error).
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

Same format as task 0001; include the real probe result in `summary`.
