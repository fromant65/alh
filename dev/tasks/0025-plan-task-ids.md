# Task 0025 — Plan task ids: align with the brief task id contract

## Goal

The Go Orchestrator produced plan task ids `t1`/`t2`; the brief requires
`^T-[A-Za-z0-9._-]+$`, so the driver failed at brief render. Map plan ids to
brief-safe ids deterministically and align the plan schema so future plans use
the same namespace.

## Context

- Real run `real-e2e-3`: plan decision
  `{"tasks":[{"id":"t1",...},{"id":"t2",...}]}`; the driver passed `t1` as the
  brief `task_id` and `renderBrief` rejected it:
  `/task_id: must match pattern "^T-[A-Za-z0-9._-]+$"`.
- The plan's second task is a verifier (`t2`, deps `t1`). `runDirect` is the
  Direct slice: it runs the first builder task only; the gate covers
  acceptance. Do not implement Feature/Verifier here.
- The plan decision contract (`core/schemas/decisions.v1.json`,
  `plan_decision.tasks[].id`) is a free string today. Align it with the brief
  pattern.

## Scope (allowed paths)

- `src/driver/run.ts`
- `core/schemas/decisions.v1.json`
- `tests/driver-direct.test.ts`
- `tests/orchestrator.test.ts` (only if a plan fixture needs an id update)
- `dev/probes/0022-driver-e2e.md` (addendum only)

Do not edit anything else.

## Changes

1. In `runDirect`, derive the brief/ledger/gate/landing task id from the plan
   task id:
   - `briefTaskId = planId` when it already matches `^T-[A-Za-z0-9._-]+$`.
   - Otherwise `"T-" + planId.replace(/[^A-Za-z0-9._-]/g, "-")`; if the result is
     just `T-`, use `"T-task"` (or throw; pick one and test it).
   - Use `briefTaskId` everywhere the driver uses a task id (brief, ledger
     events, worktree branch, gate, landing). Keep the raw plan artifact as is.
2. `plan_decision.tasks[].id` gets
   `"pattern": "^T-[A-Za-z0-9._-]+$"` so the Orchestrator sees the namespace in
   the schema and `decide` repairs nonconforming plans.
3. Add a driver test: a plan id `t1` produces a valid brief and a DONE run with
   `T-t1` in the ledger; a plan id `T-2` stays `T-2`.
4. Addendum in `dev/probes/0022-driver-e2e.md` recording the mismatch and fix.

## Real retry (required)

After the fix, run the full `harness run` again via fish (the Go key is in fish
universal variables; never print it) on a fresh temp repo and a new run id:

```sh
fish -c 'cd ~/dev/local_harness; set -x PATH $HOME/.bun/bin $PATH; bun src/cli.ts run --cwd <temp-repo> --run real-e2e-5 --goal "Create hello.txt containing the word hello" --gate-command "test -f hello.txt && grep -qx hello hello.txt"'
```

Report the exact result: final JSON, whether it reached DONE, the landed commit,
or the exact new error. Do not claim success without the JSON result.

## Acceptance

- A1 Plan ids map deterministically to brief-safe ids; the brief validates.
- A2 The plan schema enforces the `^T-` pattern.
- A3 The driver test covers `t1` -> `T-t1` and an already valid id.
- A4 The real retry reaches DONE or reports the exact next blocker.
- A5 `bun test` and `bun run typecheck` pass; no new dependencies.
- A6 Only the allowed files changed.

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

Same format as task 0001; include the real retry result in `summary`.
