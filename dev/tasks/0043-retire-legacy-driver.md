# Task 0043 — Retire legacy driver/FSM/Go Orchestrator and move ledger to native v2

## Goal

Retire the external driver runtime now that the Orchestrator moves into OpenCode
(D-30): delete the driver, FSM, Go Orchestrator client/decision path, OpenCode
role adapter, brief pipeline, and their obsolete tests. Keep the deterministic
kernels that the native workflow still needs (gate, ledger, artifacts, landing,
store, OpenCode config installer). Rewrite the ledger to a minimal native v2
schema without any FSM/orchestrator dependency, and reduce the CLI to a minimal
temporary helper (`runs` and `log`) that the next slices will extend.

This slice does NOT rename the project to `alh` and does NOT add the new native
CLI tools; those come in follow-up slices. Do not touch `package.json`,
`core/`, `docs/`, `benchmark/`, `scripts/`, `src/opencode/`, `src/gate/`,
`src/landing/`, `src/artifacts/`, `src/store/`, `evaluator` tests or
`opencode-install` tests.

## Scope (allowed paths)

Delete:
- `src/driver/**`
- `src/orchestrator/**`
- `src/fsm/**`
- `src/adapter/**`
- `src/brief/**`
- `src/ledger/replay.ts`
- `tests/adapter-run.test.ts`
- `tests/adapter.test.ts`
- `tests/brief-pipeline.test.ts`
- `tests/brief.test.ts`
- `tests/clarify-channel.test.ts`
- `tests/cli-run.test.ts`
- `tests/driver-advisory.test.ts`
- `tests/driver-bugfix.test.ts`
- `tests/driver-clarify.test.ts`
- `tests/driver-direct.test.ts`
- `tests/driver-feature.test.ts`
- `tests/e2e-direct.test.ts`
- `tests/fsm.test.ts`
- `tests/go-client.test.ts`
- `tests/orchestrator.test.ts`
- `tests/wiring.test.ts`

Rewrite:
- `src/ledger/events.ts`
- `src/ledger/log.ts`
- `tests/ledger.test.ts`
- `src/cli.ts`

Do not edit anything else. If a retained test fails because it imports a
deleted module, report it instead of editing out-of-scope files (retained tests
should not import deleted modules, except the ledger test you are rewriting).

## Ledger v2 contract (`src/ledger/events.ts`, `src/ledger/log.ts`)

Remove every import from `fsm`, `orchestrator`, `driver`, `adapter`, `brief`.
Native ledger version is `2`. Keep the append-only JSONL envelope:

```ts
export const LEDGER_VERSION = 2 as const;
export type GateResult = "pass" | "fail" | "invalid";
export type RunOutcome = "done" | "failed" | "aborted";
export type PublishMethod = "update-ref" | "ff-merge" | "merge";
export interface EventEnvelope { v: typeof LEDGER_VERSION; seq: number; ts: string; run_id: string; }
export type NewEvent =
  | { type: "run_started"; goal: string }
  | { type: "gate_sealed"; task_id?: string; command_id: string; tree_hash: string; result: GateResult; seal_ref?: string; log_ref?: string }
  | { type: "landed"; task_id: string; base_commit: string; tree_hash: string; landed_commit: string; integration_ref: string }
  | { type: "published"; target_branch: string; landed_commit: string; published_commit: string; method: PublishMethod }
  | { type: "run_finished"; outcome: RunOutcome };
export type LedgerEvent = EventEnvelope & NewEvent;
export type LedgerEventType = NewEvent["type"];
```

Export `LEDGER_EVENT_TYPES`, `GATE_RESULTS`, `RUN_OUTCOMES`, `PUBLISH_METHODS`
readonly arrays alongside types.

### Validation (`parseEventLine`, `readEvents`)

- `parseEventLine(line, lineNo)` validates and decodes one JSONL line, like
  before: `LedgerCorruptError(line, message)` for invalid JSON, non-object,
  `v !== 2` (v1 or any other version must be rejected clearly), non-integer or
  negative `seq`, non-string/empty `ts`, non-string/empty `run_id`, non-string
  or unknown `type`.
- Validate each event's fields at runtime:
  - required non-empty strings (goal, command_id, tree_hash, task_id where
    required, base_commit, landed_commit, integration_ref, target_branch,
    published_commit); optional `task_id`, `seal_ref`, `log_ref` must be
    non-empty strings when present;
  - `gate_sealed.result` in `pass|fail|invalid`;
  - `run_finished.outcome` in `done|failed|aborted`;
  - `published.method` in `update-ref|ff-merge|merge`.
- `readEvents(file)`: missing file → `[]`; empty file → `[]`; trailing final
  newline allowed; interior blank line is corrupt; each parsed event must have
  `seq` equal to its 0-based line index, otherwise throw `LedgerCorruptError`
  with the line number and a clear message.
- `RunLog.open(root, runId)` reads/validates existing events (no replay).
  `RunLog.append(input: NewEvent)` builds the envelope with
  `seq = events.length`, `ts = new Date().toISOString()`, `run_id`, validates
  the serialized event via `parseEventLine` before writing, appends one JSONL
  line with fsync, pushes to the in-memory list, and returns the event.
  Keep `all()`, `nextSeq`, `file`, `runId`.
- `src/ledger/log.ts` must not re-export FSM types. Only export what is needed
  by native code/tests.

## Tests (`tests/ledger.test.ts`, rewrite)

Replace the old FSM/replay tests with focused tests for the native v2 ledger:

- store paths: `storeRoot` resolves to `<repo>/.git/harness` and invalid
  `run_id` is rejected (keep the existing store path behavior; rename happens
  in a later slice).
- `RunLog`: append each of the five event types; envelope has `v: 2`,
  sequential `seq`, `run_id`, ISO timestamp; `readEvents` round-trips; opening
  an existing log continues seq; file lines are valid JSONL.
- parser rejects: invalid JSON, non-object, `v: 1`, unknown type, missing
  required field, empty string field, wrong enum values, invalid optional
  field type, seq mismatch/out-of-order, interior blank line; errors are
  `LedgerCorruptError` with line number.
- `readEvents` missing/empty returns `[]`; trailing newline works.
- `NotAGitRepoError` for a temp non-repo dir; `runLogPath` rejects traversal
  `../escape`.

## CLI (`src/cli.ts`, minimal temporary helper)

Remove all driver/wiring/clarify imports and the `run` command. Keep only:

- `harness --help` / `-h` / `help` → usage text, exit 0.
- `harness runs [--cwd <dir>]` → `{ store, runs: sorted dirs }` JSON, same shape
  as before.
- `harness log --run <id> [--cwd <dir>]` → raw ledger file (empty output if
  missing), exit 0.
- unknown/missing command → usage to stderr, exit 2; thrown errors →
  `error: <message>` to stderr, exit 1.

No new native commands here (`gate`, `ledger`, `land`, etc. come in the next
slice). Keep `--cwd` flag handling simple and consistent.

## Constraints

- Test-first where practical: update/add ledger tests and observe RED before
  implementing the v2 ledger; record the observed failure.
- Do not delete or modify `src/gate`, `src/landing`, `src/artifacts`,
  `src/store`, `src/opencode`, or their tests.
- Do not touch `core/`, `docs/`, `package.json`, `scripts/`, `bun.lock`.
- Never commit, stage, push, print secrets, or add dependencies.
- Use Bun and `node:` builtins only; English artifacts.
- Commands must run with `export PATH="$HOME/.bun/bin:$PATH"`.

## Acceptance

- A1 Legacy directories/tests listed in Scope are deleted; no remaining
  imports of `src/driver`, `src/orchestrator`, `src/fsm`, `src/adapter`, or
  `src/brief` from `src/` or `tests/` (verify with grep).
- A2 Ledger v2 schema/parser/RunLog/tests match the contract above.
- A3 The retained deterministic modules/tests (artifacts, gate, landing,
  evaluator, opencode-install) stay untouched and green.
- A4 `python3 core/schemas/validate.py`, `bun test`, and `bun run typecheck`
  pass.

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
