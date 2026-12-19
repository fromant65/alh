# Task 0035 — Clarify channel (interactive terminal + scripted answers)

## Goal

Add the host-agnostic Clarify answer channel used by the driver's CLARIFY /
AWAIT_USER flow, implementing option 1 for now:

- interactive terminal prompts (question text, recommended default, impact;
  empty line accepts the default; EOF means the user stopped);
- scripted answers loaded from JSON for e2e/benchmark/tests;
- a small `ClarifyChannel` interface so an OpenCode question-tool channel (or
  an agent text-with-options channel) can be plugged in later when the
  harness runs inside OpenCode.

This slice only adds the channel module + tests; driver/CLI wiring lands in
the next slice.

## Context

- `docs/fsm-spec.md` §3.2 / §11 and `core/policies/clarify.yaml`:
  `ClarifyDecision` questions are `{id, text, default, impact}`; batches are
  max 3; questions are in the user's language; answers may be free text; the
  recommended default applies when the user accepts it. Timeout semantics and
  the ambiguity vector scale are still open in the policy, so this module only
  transports questions/answers and returns a response kind
  (`answered` / `stopped` / `timeout`) — no FSM decisions here.
- Harness runtime: headless CLI (`src/cli.ts`), no daemon, TUI is
  management-only (D-11). OpenCode is only invoked one-shot via
  `opencode run --standalone` for worker roles; the Orchestrator is a direct
  Go HTTP call. There is no live OpenCode session owning a question tool for
  the driver yet, and OpenCode V2 integration is still setup work, so the
  channel is pluggable and interactive/scripted for now.
- Pure TS + Bun; use `node:` builtins (`node:readline`, `node:fs`). No new
  dependencies.

## Scope (allowed paths)

- `src/driver/clarify.ts` (new)
- `tests/clarify-channel.test.ts` (new)

Do not edit anything else (no CLI, driver, FSM, schemas, docs). If an
out-of-scope file needs a change, report it instead.

## API (`src/driver/clarify.ts`)

```ts
export interface ClarifyQuestion {
  id: string;
  text: string;
  default: string;
  impact: string;
}
export type ClarifyTarget = "low" | "medium" | "high";
export type ClarifyResponse =
  | { kind: "answered"; answers: Record<string, string> }
  | { kind: "stopped" }
  | { kind: "timeout" };
export interface ClarifyChannel {
  ask(input: {
    target: ClarifyTarget;
    questions: readonly ClarifyQuestion[];
  }): Promise<ClarifyResponse>;
}

export type ScriptedRound =
  | { answers: Record<string, string> }
  | { stop: true }
  | { timeout: true };

export class ClarifyChannelError extends Error { /* name = "ClarifyChannelError" */ }

/** Parse and validate scripted rounds JSON text (strict). */
export function parseScriptedRounds(text: string): ScriptedRound[];
/** Read a file and parse it; wrap read/parse errors with the path. */
export function loadScriptedRounds(filePath: string): ScriptedRound[];
export function createScriptedClarifyChannel(
  rounds: readonly ScriptedRound[],
): ClarifyChannel;

export function createTerminalClarifyChannel(options?: {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
}): ClarifyChannel;
```

## Behavior

### Scripted rounds

- JSON text must be an array (possibly empty) of round objects. Each object
  must contain **exactly one** of:
  - `answers`: a plain object whose keys and values are strings (question id
    -> answer text);
  - `stop: true`;
  - `timeout: true`.
  Reject non-arrays, non-objects, unknown/extra keys, wrong types, `stop:false`
  / `timeout:false`, or mixing keys in one object with `ClarifyChannelError`
  and a clear message.
- `loadScriptedRounds`: read UTF-8; missing/unreadable file or invalid JSON ->
  `ClarifyChannelError` mentioning the file path.
- `createScriptedClarifyChannel(rounds)`:
  - Each `ask()` consumes the next round in order.
  - `{stop:true}` -> `{kind:"stopped"}`; `{timeout:true}` -> `{kind:"timeout"}`.
  - `{answers}`: for every question in `input.questions`, use
    `answers[question.id]` when the key exists, otherwise
    `question.default`. If the round contains a key that is not a question id
    in this `ask`, throw `ClarifyChannelError` naming the unknown id (do not
    silently drop typos).
  - If `ask()` is called more times than rounds available, throw
    `ClarifyChannelError` (fail closed; do not hang or fake an answer).
  - Does not mutate the input `rounds` array.

### Terminal channel

- Default streams: `process.stdin` / `process.stdout`. Works with injected
  readable/writable streams (tests use PassThrough / Writable).
- For each `ask()`: for each question (in order), write a readable block to
  the output stream with the question text, the recommended default, the
  impact, and a prompt (`> ` or similar). Read one line:
  - EOF/stream close before a line arrives -> return `{kind:"stopped"}`;
  - empty or whitespace-only line -> answer = `question.default`;
  - otherwise answer = the trimmed line text.
  After all questions, return `{kind:"answered", answers}` with one entry per
  question id in input order.
- Never write secrets; no timers/timeout in this module (timeouts can be
  returned by injectable/scripted channels or added by callers later).
- Keep the implementation simple and testable with node builtins (avoid
  leaving open handles after `ask()` resolves/rejects; close interfaces).

## Tests (test-first; `tests/clarify-channel.test.ts`)

Add failing tests first and record the observed RED:

- `parseScriptedRounds`: valid answers/stop/timeout rounds; empty array;
  rejects non-array, non-object, extra keys, mixed keys, non-true stop/timeout,
  non-string answer values, invalid JSON via `loadScriptedRounds` (message
  includes path).
- Scripted channel: answers in order across multiple rounds; missing question
  id falls back to `question.default`; unknown answer key throws
  `ClarifyChannelError`; stop/timeout responses returned; exhausting rounds
  throws `ClarifyChannelError`; input rounds not mutated.
- Terminal channel with injected streams: prompt block contains question text,
  default and impact; typed answer returned trimmed; empty line uses default;
  multiple questions in one batch collected in order; EOF/close returns
  `{kind:"stopped"}`; no open handles (test completes cleanly).
- Existing 465 tests stay green.

## Acceptance

- A1 `ClarifyChannel` + `ClarifyQuestion`/`ClarifyResponse`/`ScriptedRound`
  types and functions exist as above; no FSM/driver/CLI changes.
- A2 Scripted rounds parse strictly, preserve defaults, fail closed on
  unknown keys/exhaustion/missing files.
- A3 Terminal channel is interactive, uses defaults on empty input, stops on
  EOF, works with injected streams.
- A4 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass;
  no new dependencies.
- A5 Only the allowed files changed.

## Constraints

- Test-first: add failing tests first and record the observed RED.
- Never commit, stage, or push. Never edit outside Scope. Never print secrets.
- Use Bun APIs or `node:` builtins; no new dependencies.
- Keep code small and consistent with existing style; English artifact
  strings/comments.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
python3 core/schemas/validate.py
bun test
bun run typecheck
```

## Handoff (return exactly this)

```text
status: completed | partial | blocked
summary: <what changed and why>
files_changed:
  - <path>: <change>
tdd:
  - RED: <observed failing test>
  - GREEN: <observed pass>
validation:
  - bun test: <result>
  - bun run typecheck: <result>
  - python3 core/schemas/validate.py: <result>
risks:
  - <remaining risk or none>
```
