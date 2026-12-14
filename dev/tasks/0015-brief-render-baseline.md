# Task 0015 — Brief renderer and baseline gate (0.7b)

## Goal

Render a task brief in the fixed order and validate it against
`task-brief.v1.1`; run and cache the baseline gate so `known_base_failures` comes
from real base-commit evidence, not a guess.

## Context

- Decision: `docs/driver-design.md` §6 (D-21); report P-04/P-06.
- `task-brief.v1.1.json` requires builder/verifier fields (`spec_ref`,
  `known_base_failures`, `requires`, `model_resolution`, permissions, etc.).
- The renderer does not decide task content; the caller builds the draft from
  `PlanDecision` + policy + artifacts. The renderer orders, validates and
  serializes deterministically.
- The baseline gate runs the prescribed command on a worktree checked out at
  `base_commit`; the caller provides that worktree. It reuses `runGate`.
- `environmentHash(worktree)` is private in `src/gate/run.ts`; export it so the
  baseline cache key can be computed before running. No behavior change.

## Scope (allowed paths)

- `src/brief/render.ts` (new)
- `src/brief/validate.ts` (new)
- `src/brief/baseline.ts` (new)
- `src/gate/run.ts` (export `environmentHash` only)
- `tests/brief-pipeline.test.ts` (new)

Do not edit anything else.

## Renderer API

```ts
export const BRIEF_KEY_ORDER: readonly string[];

export class BriefInvalidError extends Error {
  constructor(message: string, readonly errors: readonly string[]);
}

export function orderBrief(draft: Record<string, unknown>): Record<string, unknown>;
export function renderBrief(
  draft: Record<string, unknown>,
  schemaDir?: string,
): { brief: Record<string, unknown>; json: string };
```

- If `brief_version` is absent, add `"1.1"`.
- Key order: `brief_version`, `task_id`, `run_id`, `role`, `phase`, `goal`,
  `acceptance_criteria`, `constraints`, `allowed_paths`, `spec_ref`, `artifacts`,
  `worktree`, `base_commit`, `temp_dir`, `commands`, `requires`,
  `known_base_failures`, `risk`, `profile`, `constraint_epoch`, `attempt`,
  `model_resolution`, `permission_profile`, `expected_output`, then every other
  key in stable alphabetical order.
- Validate with Ajv 2020 against `task-brief.v1.1.json`, registering
  `common.v1.json` first for relative `$ref`s. Invalid -> `BriefInvalidError`
  with `instancePath: message` strings.
- `json = JSON.stringify(brief)`; deterministic for the same draft.

## Baseline API

```ts
export interface BaselineFailure { command: string; note?: string }

export interface BaselineResult {
  version: 1;
  base_commit: string;
  command_id: string;
  command: string;          // display string: command.join(" ")
  env_hash: string;
  result: "pass" | "fail" | "invalid";
  failures: BaselineFailure[];
  created_at: string;
  log_path: string;
  seal_path: string;
}

export class BaselineError extends Error {}

export function runBaseline(input: {
  worktree: string;
  baseCommit: string;
  command: string[];
  commandId: string;
  storeRoot: string;
  timeoutMs?: number;
}): BaselineResult;
```

Behavior:

1. `git -C worktree rev-parse HEAD` must equal `baseCommit`; otherwise throw
   `BaselineError`.
2. Compute `env_hash = environmentHash(worktree)`.
3. Cache key: `sha256(JSON.stringify({base_commit, command_id, command,
   env_hash}))`; cache file `<storeRoot>/baseline/<key>.json`.
4. If the cache file exists and parses with the same key fields and version,
   return it without running the command.
5. Run `runGate` with log/seal under `<storeRoot>/baseline/<key>.log|.seal.json`.
6. `pass` -> `failures: []`; `fail` -> `failures: [{command: command.join(" "),
   note: "baseline gate failed"}]`; `invalid` -> `failures: []`, and do **not**
   cache it.
7. Write the cache file atomically (temp + fsync + rename) for pass/fail only.

## Tests

- Render: load `core/examples/builder-brief.valid.json`, render it, assert the
  key order prefix, validity, and byte-identical output across two calls.
- Render invalid: a draft missing `worktree`, and a draft with an unknown extra
  property -> `BriefInvalidError`.
- Baseline pass: a temp repo with a commit; `["sh","-c","true"]` -> pass, no
  failures; a second call returns the cached result.
- Baseline fail: a command that appends to a counter **outside** the worktree and
  exits 1; result fail with one failure; a second call does not append again.
- Baseline invalid: a command that modifies a tracked file during the run
  (`echo x >> tracked.txt; exit 0`) -> invalid and no cache file.
- Wrong `baseCommit` -> `BaselineError`.
- Temp repos configure `user.email`/`user.name` locally and clean up.

## Acceptance

- A1 Renderer adds `brief_version` when absent and orders keys as specified.
- A2 A valid builder brief example renders and validates; missing/extra fields
  raise `BriefInvalidError`.
- A3 Render is deterministic.
- A4 Baseline verifies HEAD, computes `env_hash`, and caches by the four parts.
- A5 pass/fail produce the expected `failures`; invalid is not cached.
- A6 The cached path does not re-execute the command.
- A7 `bun test` and `bun run typecheck` pass; no new dependencies.
- A8 Only the allowed files changed.

## Constraints

- Test-first: write `tests/brief-pipeline.test.ts` first, capture the observed
  RED, then implement.
- Do not change `runGate` behavior; only export `environmentHash`.
- Never commit, stage, or push.
- Bun APIs or `node:` builtins; Ajv is already installed.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
bun test
bun run typecheck
```

## Handoff

Same format as task 0001.
