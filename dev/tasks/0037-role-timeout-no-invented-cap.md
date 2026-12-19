# Task 0037 — Remove the invented 5-minute role timeout

## Goal

The real Feature smoke revealed that `src/adapter/run.ts` kills a healthy
`opencode run` role after a hardcoded 5 minutes
(`DEFAULT_RUN_TIMEOUT_MS = 5 * 60 * 1000`): a cold local-model start took
~3 min before the first event and the worker was making normal progress when
it was killed. This is exactly a harness-invented time budget, which NG-09 /
NEXT-SESSION reject ("no hard budget de calidad; tokens/tiempo son
telemetría; safety ceiling separado").

Remove the default timeout from the role runner and expose an optional
explicit timeout (`--role-timeout-ms <ms>` CLI flag / `roleTimeoutMs` wiring
input) for callers that want a safety deadline. No timeout by default means
wait until `opencode run` exits (normal termination, step ceiling, error) or
the OS/user interrupts it.

## Context

- `src/adapter/run.ts`:
  - `CommandRunner.run(command, options: {cwd, env, timeoutMs})`; tests'
    `FakeRunner` expects `timeoutMs: number`.
  - `const DEFAULT_RUN_TIMEOUT_MS = 5 * 60 * 1000;`
  - `defaultCommandRunner` passes `timeout: options.timeoutMs` to
    `spawnSync` unconditionally.
  - `runRole(input, runner)` resolves `const timeoutMs = input.timeoutMs ??
    DEFAULT_RUN_TIMEOUT_MS` and passes it to `runner.run`; `RunRoleInput`
    already has optional `timeoutMs?: number`.
- `src/driver/wiring.ts`: `WiringInput` has no timeout; `createRunRoleFn`
  calls `runRoleImpl` without `timeoutMs`.
- `src/cli.ts`: `harness run` flags; `runCommand` builds `WiringInput`; usage
  text lists run options.
- Existing test `tests/adapter-run.test.ts` asserts the default
  `call.options.timeoutMs` is `300_000`; update it to `undefined` and add an
  explicit-timeout case. The timeout failure test (`timedOut: true` from
  FakeRunner) still works with an explicitly passed `timeoutMs` or fake
  response.
- No docs/spec edits in this slice (orchestrator updates docs).

## Scope (allowed paths)

- `src/adapter/run.ts`
- `src/driver/wiring.ts`
- `src/cli.ts`
- `tests/adapter-run.test.ts`
- `tests/wiring.test.ts`
- `tests/cli-run.test.ts`

Do not edit anything else. If an out-of-scope test needs a change, report it
instead.

## Changes

1. `src/adapter/run.ts`:
   - Change `CommandRunner.run` options to `timeoutMs?: number`.
   - Remove `DEFAULT_RUN_TIMEOUT_MS`.
   - `defaultCommandRunner.run`: build `spawnSync` options and set
     `timeout` only when `options.timeoutMs !== undefined` (so no timeout
     when omitted).
   - `runRole`: use `const timeoutMs = input.timeoutMs;` (no fallback);
     pass `{ cwd, env, ...(timeoutMs !== undefined ? { timeoutMs } : {}) }`
     to `runner.run`; keep all timeout error wording/behavior when an
     explicit timeout fires.
2. `src/driver/wiring.ts`:
   - `WiringInput` gains optional `roleTimeoutMs?: number`.
   - `createRunRoleFn` forwards `timeoutMs: input.roleTimeoutMs` to
     `runRoleImpl` only when defined.
3. `src/cli.ts`:
   - Add `--role-timeout-ms <ms>` optional flag: if provided, must be a
     positive safe integer (digits only); otherwise throw a clear error
     naming the flag. Pass as `roleTimeoutMs` in `WiringInput`.
   - Document it in the usage text under run options; no default value.
4. Tests (test-first; capture RED before implementation):
   - `tests/adapter-run.test.ts`: update `RunOptions.timeoutMs?: number`;
     default happy path expects `call.options.timeoutMs` undefined and no
     timeout option set; add a test that explicit `timeoutMs: 1234` is
     forwarded to the runner; keep the timeout-failure test green (pass an
     explicit `timeoutMs` or rely on fake `timedOut: true`); ensure no test
     expects 300_000.
   - `tests/wiring.test.ts`: `createRunRoleFn` forwards `roleTimeoutMs` to
     `runRoleImpl` when set and omits it when absent.
   - `tests/cli-run.test.ts`: `--help` mentions `--role-timeout-ms`; invalid
     `--role-timeout-ms abc` / `0` exits 1 with the flag name in stderr
     (before any run); existing missing-key test stays green.

## Acceptance

- A1 No default timeout in `adapter/run.ts`; `spawnSync` has no `timeout`
  option unless the caller explicitly passed one.
- A2 `--role-timeout-ms` is validated and forwarded through wiring to
  `runRoleImpl`; omitted by default.
- A3 Tests cover default no-timeout, explicit timeout forwarding, wiring
  forwarding, CLI help/validation; all existing tests stay green.
- A4 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass;
  no new dependencies.
- A5 Only the allowed files changed.

## Constraints

- Test-first: add failing tests first and record the observed RED.
- Never commit, stage, or push. Never edit outside Scope. Never print secrets.
- Keep `runDirect`/driver behavior untouched; only timeout plumbing changes.
- Use Bun APIs or `node:` builtins; no new dependencies.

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
