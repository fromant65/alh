# Task 0022 — CLI run, real wiring, and driver e2e probe (0.8b)

## Goal

Wire the real clients into the driver (`GoChatClient` for decisions, the OpenCode
adapter for roles), expose `harness run`, include the handoff schema/example
paths in the dispatch message, and run a real e2e probe with the local model.
The Go API key is currently unset in the environment; the CLI must fail closed
with a clear message when it is missing, and the probe must report what it could
and could not run.

## Context

- Decision: `docs/driver-design.md` (D-20, D-21); `docs/OPEN-DECISIONS.md` D-03.
- Driver: `runDirect` in `src/driver/run.ts` takes injected `decide` and
  `runRole` functions (0.8a). This slice supplies the real implementations.
- Go API: `GoChatClient` (`src/orchestrator/go-client.ts`) with
  `apiKey`, `model` (the API id, e.g. `deepseek-v4.1-flash`), default base URL.
  The registry uses `opencode-go/<id>`; the API id is `<id>` (strip the
  `opencode-go/` prefix).
- OpenCode: `runRole` (`src/adapter/run.ts`) needs `agentConfig` (a config
  fragment), `requestedModel` (`strata/strata-qwen4-1m`), worktree, tempDir,
  handoffPath, message. The agent config comes from `buildAgent` /
  `buildConfigFragment` (`src/adapter/agents.ts`): charter text, model, steps
  from `core/roles.yaml` (`builder` 60), permissions by role.
- The worker needs the handoff contract: include the schema and example paths
  in the dispatch message so it can validate/copy the shape.
- `OPENCODE_API_KEY` is unset in the current environment; no real Go call can be
  made until the user exports a Go key. The OpenCode local model
  `strata/strata-qwen4-1m` works.

## Scope (allowed paths)

- `src/driver/wiring.ts` (new)
- `src/driver/run.ts` (dispatch message only)
- `src/cli.ts` (add the `run` command)
- `package.json`, `bun.lock` (add `yaml` only)
- `tests/wiring.test.ts` (new)
- `tests/cli-run.test.ts` (new)
- `dev/probes/0022-driver-e2e.md` (new)

Do not edit anything else.

## Wiring API

```ts
// src/driver/wiring.ts
export interface WiringInput {
  runId: string;
  projectRoot: string;
  storeRoot: string;
  worktreeRoot: string;
  workerModel?: string;         // default strata/strata-qwen4-1m
  orchestratorModel?: string;   // default opencode-go/deepseek-v4.1-flash
  apiKey?: string;              // default process.env.OPENCODE_API_KEY
  fetch?: typeof fetch;         // tests only
  coreDir?: string;             // default <harness repo>/core
  runRoleImpl?: typeof runRole; // tests only
}
export function goApiModelId(registryModel: string): string;
export function createDecideFn(input: WiringInput): DecideFn;
export function createRunRoleFn(input: WiringInput): RunRoleFn;
export function workerSteps(role: HarnessRole, coreDir: string): number;
```

- `goApiModelId("opencode-go/deepseek-v4.1-flash") === "deepseek-v4.1-flash"`.
- `createDecideFn`: build `GoChatClient({apiKey, model: goApiModelId(orchestratorModel), fetch})`;
  missing/empty key -> throw a clear error naming `OPENCODE_API_KEY`. The
  returned `DecideFn` calls `decide({kind, event, conversation, artifacts,
  client, runId})` and returns `{decision, decisionRef, conversationSeq}`.
- `workerSteps`: parse `core/roles.yaml` with the `yaml` package and return
  `max_steps` for the role (builder 60, verifier 30, researcher 25, architect
  25). Missing role/field -> throw.
- `createRunRoleFn`: read the charter `core/charters/<role>.md`; build the agent
  config `buildConfigFragment({[\`harness-${role}\`]: buildAgent(role, {role,
  charter, model: workerModel, steps: workerSteps(role)})})`; call
  `runRoleImpl({role, worktree, tempDir, handoffPath, message, agentConfig,
  requestedModel: workerModel})` and return `{handoff}`.

## Driver message change

In `src/driver/run.ts` the dispatch message becomes:

```
Read the task brief at <briefPath> and follow it. Write your Builder handoff JSON to <handoffPath>. It must validate against <coreDir>/schemas/handoff.v1.1.json (with <coreDir>/schemas/common.v1.json); an example is at <coreDir>/examples/builder-handoff.valid.json. Do not commit.
```

`<coreDir>` defaults to `<harness repo>/core`.

## CLI `harness run`

Flags:

- `--cwd <dir>` (project root, default cwd)
- `--goal <text>` (required)
- `--spec-file <path>` (optional; if set, the verbatim request text is the file
  content; otherwise `goal`)
- `--run <id>` (optional; default `run-<timestamp>`)
- `--model <provider/model>` (worker; default `strata/strata-qwen4-1m`)
- `--orchestrator-model <provider/model>` (default
  `opencode-go/deepseek-v4.1-flash`)
- `--risk <low|medium>` (default low)
- `--profile <1m|p4-256k|current>` (default 1m)
- `--gate-command <shell string>` (default `bun test`)
- `--constraint <text>` (repeatable)

Behavior:

- Resolve project/store/worktree roots. Worktree root:
  `HARNESS_WORKTREE_ROOT` if set, else
  `${XDG_STATE_HOME:-~/.local/state}/local-harness/worktrees`.
- Read the Orchestrator charter from `core/charters/orchestrator.md`.
- `requires`: `{min_context_tokens: 131072, slots: 1, tool_calling: true}`.
- `commands`: `[{id: "gate.dev", cmd: gateCommand, cwd: ".", timeout_s: 300}]`;
  `gateCommand`: `["sh","-c",gateCommand]`; `gateCommandId: "gate.dev"`.
- Build the wiring; `createDecideFn` fails before the run if
  `OPENCODE_API_KEY` is missing (clear stderr, exit 1).
- Print the `runDirect` result as JSON. Exit 0 on `done`, 1 on `escalated` or
  error. Update the usage text.

## Tests

- `goApiModelId` mapping and unknown-prefix passthrough (if accepted) or clear
  error.
- `workerSteps` reads the four roles from `core/roles.yaml`.
- `createDecideFn` rejects a missing key; with a fake fetch it calls the Go
  endpoint and returns a decision (valid TriageDecision) and usage is ignored
  by DecideFn.
- `createRunRoleFn` with a fake `runRoleImpl` receives the agent config with
  `harness-builder`, the model, steps 60, the charter prompt, and permissions.
- CLI: missing `OPENCODE_API_KEY` on `harness run` exits 1 with the key name in
  stderr; `--help` lists `run`.
- No real network/model calls in the test suite.

## Real probe (required)

Write `dev/probes/0022-driver-e2e.md`:

1. Create a temp git repo with an initial commit and a trivial task:
   goal "Create hello.txt containing the word hello"; scripted triage/plan
   decisions (one builder task, acceptance "hello.txt exists and contains
   hello", paths ["."]); gate command `["sh","-c","test -f hello.txt"]`.
2. Use `runDirect` with the scripted `DecideFn` and the real
   `createRunRoleFn` (OpenCode, model `strata/strata-qwen4-1m`), and the real
   gate/landing. Record the exact commands, whether the worker created
   `hello.txt` and a valid handoff, the final state, and the landed commit.
   If the model's handoff is invalid or the run fails, report the exact error
   and the observed output; do not fake a handoff.
3. Try the CLI with a real Go decide only if `OPENCODE_API_KEY` is set; if it
   is unset, record that and show the CLI's fail-closed message instead.

## Acceptance

- A1 Wiring maps the Go model, requires the key, and builds the builder agent
  with charter/model/steps/permissions.
- A2 The dispatch message includes the handoff schema and example paths.
- A3 `harness run` parses the flags, fails closed without the key, prints the
  result JSON, and exits with the right code.
- A4 Unit tests pass with no real calls; typecheck passes; `yaml` is the only
  new dependency.
- A5 The probe document records the real worker result or the exact blocker,
  and the Go CLI check (or its absence).
- A6 Only the allowed files changed.

## Constraints

- Test-first for the unit tests.
- Probe after the wiring works; real local model allowed, no global config edits,
  no `--auto`, no faked handoff.
- Never commit, stage, or push the dev repo.
- Bun APIs or `node:` builtins; `yaml` only.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
bun add yaml
bun test
bun run typecheck
```

## Handoff

Same format as task 0001; put the probe outcome (worker result and Go key
status) in `summary`.
