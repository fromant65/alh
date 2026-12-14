# Task 0017 — Adapter execution: server, real run, handoff, model check (0.6b)

## Goal

Run one role through OpenCode headlessly: ensure the server, pass the generated
agent config, execute `opencode run --format json`, verify the effective model,
and read/validate the handoff file. Unit tests use an injected runner; a real
probe against the installed OpenCode/local model is required and must be
reported honestly.

## Context

- Decision: `docs/driver-design.md` §5 (D-20).
- Pure parts exist: `src/adapter/{agents,command,handoff,schema}.ts`.
- OpenCode CLI: `opencode run --format json --agent <name> --model <p/m#v>
  --session <id> --archived <message>`, `opencode service start|status`.
- The agent config fragment is `{"$schema":"https://opencode.ai/config.json",
  "agent":{...}}`. The open question is **how to pass it per run** without
  touching the user's global config. Candidates to verify in order:
  1. `OPENCODE_CONFIG_CONTENT` env var with the JSON string (the binary has a
     virtual config source with that name).
  2. A config file path via an env/flag if 2.3.0 supports one.
  3. A project-local `opencode.json` in a throwaway cwd (only for the probe;
     never in the real worktree).
  Do not edit `~/.config/opencode/opencode.json`.
- Local model for the probe: `strata/qwen4-1m` (loaded on 8080) or another
  `strata/*` id from `opencode models`. Keep the prompt tiny.

## Scope (allowed paths)

- `src/adapter/run.ts` (new)
- `tests/adapter-run.test.ts` (new)
- `dev/probes/0017-opencode-probe.md` (new; exact commands and observed output)

Do not edit anything else. If `opencode` needs a config surface we do not have,
report it as a blocker instead of changing global config.

## API

```ts
export interface CommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: string;          // spawn error message
  timedOut?: boolean;
}

export interface CommandRunner {
  run(command: string[], options: {
    cwd: string;
    env: Record<string, string | undefined>;
    timeoutMs: number;
  }): CommandResult;
}

export interface EnsureServerResult {
  started: boolean;
  status: string;
}

export function ensureServer(runner: CommandRunner, timeoutMs?: number): EnsureServerResult;

export interface RunRoleInput {
  role: HarnessRole;
  worktree: string;
  tempDir: string;
  handoffPath: string;      // usually tempDir/handoff.json
  message: string;
  agentConfig: Record<string, unknown>;  // OpenCode config fragment
  requestedModel: string;   // provider/model as requested
  sessionId?: string;
  timeoutMs?: number;
}

export interface RunRoleResult {
  handoff: Record<string, unknown>;
  sessionId?: string;
  effectiveModel?: string;
  logPath: string;
  outputPath: string;
  durationMs: number;
}

export class AdapterError extends Error {}
```

## Behavior

1. `ensureServer`: run `opencode service status`; if the status reports running,
   return `{started:false, status}`. Otherwise run `opencode service start`; on
   failure throw `AdapterError`. Report the observed status text.
2. `runRole`:
   - Write `agentConfig` to `<tempDir>/opencode.config.json` for audit.
   - Pass it to OpenCode via the verified mechanism (prefer
     `OPENCODE_CONFIG_CONTENT`); record the chosen mechanism in the result/log.
   - Build the command with `buildRunCommand`; spawn with `cwd = worktree`,
     `timeoutMs` (default 5 min), capture stdout/stderr, and write both to
     `<tempDir>/opencode.log` and stdout to `<tempDir>/opencode.out.json`.
   - Parse stdout as JSON; if that fails, try JSONL and use the last event that
     carries session/model. The probe must document the real shape.
   - Extract `sessionId` and the effective model. If the effective model is
     missing or differs from `requestedModel`, throw `AdapterError` (fail closed;
     a model variant suffix may be normalized, document it).
   - Read `handoffPath` with `readHandoff`; missing/invalid propagates.
   - A timeout (`timedOut` or null status) throws `AdapterError` with the log
     path. Do not claim the child tree is clean.
3. The default `CommandRunner` uses `spawnSync` with `encoding: "utf8"`,
   `maxBuffer`, `timeout`, and `killSignal: "SIGKILL"`. Document that only the
   direct child is killed (known limitation).

## Tests (fake runner)

- `ensureServer`: running -> no start; stopped -> start; start fails -> error.
- `runRole` happy path: fake runner writes a valid handoff file and returns a
  JSON output with session + model; assert the result, the config env is passed,
  and the log/out files exist.
- Missing handoff -> `HandoffInvalidError`.
- Model mismatch or missing effective model -> `AdapterError`.
- Timeout (status null + timedOut) -> `AdapterError` naming the log.
- The command includes the role agent and the message; never `--auto`.

## Real probe (required)

- Run a minimal headless session with a harness agent and a local model, e.g.
  `opencode run --format json --agent harness-probe --model strata/qwen4-1m
  --archived "Reply with exactly: ok"` using the verified config mechanism.
- Capture the exact command, the config mechanism, the first ~40 lines of
  stdout, the exit code, the effective model and session id.
- Attempt a second probe where the agent is asked to write
  `tempDir/handoff.json` with a minimal valid builder handoff, and confirm the
  adapter reads it. If the model cannot produce a valid handoff in one shot,
  report the observed output; do not fake a handoff.
- Write `dev/probes/0017-opencode-probe.md` with the commands, observations and
  any blocker. If the probe cannot run (server/model/auth), report the exact
  error; that is a valid result.

## Acceptance

- A1 `ensureServer` attaches or starts and fails closed.
- A2 The agent config is passed via a verified mechanism; no global config edit.
- A3 The CLI output is parsed; session/model extraction is documented from the
  real probe, and a missing/mismatched model fails closed.
- A4 A valid handoff is read and validated; missing/invalid fails.
- A5 Timeout produces `AdapterError` with the log path.
- A6 Unit tests with the fake runner pass; typecheck passes.
- A7 The probe document exists with real commands/output and an honest result
  (success or exact blocker).
- A8 Only the allowed files are added.

## Constraints

- Probe first: establish the config mechanism and output shape before writing
  the parser.
- Test-first for the unit tests.
- Never commit, stage, or push.
- No new dependencies.
- Do not edit the user's global OpenCode config.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
bun test
bun run typecheck
```

## Handoff

Same format as task 0001; include the probe result and the exact config
mechanism in `summary`.
