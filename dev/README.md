# Developing the harness with the harness

Dogfooding workflow. The driver does not exist yet, so the orchestrator is the
main session, the ledger is written through the public `RunLog` API, and the gate
is run by hand. Everything else follows the same philosophy.

## Flow

1. **TRIAGE / PLAN** — the orchestrator writes `dev/tasks/<id>-<slug>.md` with
   goal, context, scope (allowed paths), non-goals, acceptance and commands.
2. **DISPATCH** — one clean-context worker receives the brief path and nothing
   else. If the brief is not self-contained, the brief is wrong.
3. **BUILD** — the worker implements test-first and returns a structured
   handoff: status, files, observed RED/GREEN, commands, risks. It never commits.
4. **GATE** — the orchestrator runs the commands, computes `tree_hash` with git,
   saves the log, and seals result + hashes into the ledger.
5. **VERIFY** — only for high-risk slices: a second clean-context worker reviews
   the diff against the brief and returns a verdict.
6. **INTEGRATE** — the orchestrator commits with a conventional message and
   closes the run in the ledger.

## Ledger

Development runs live in the same store as real runs:

```
<git-common-dir>/harness/runs/dev-<id>/events.jsonl
```

FSM path for a Direct slice:

```
TRIAGE -> PROFILE -> PLAN -> DISPATCH -> BUILD -> GATE -> INTEGRATE -> DONE
```

The path is recorded with `state_entered` events; `from` must match the current
state (replay enforces it). Gate logs are kept under
`<git-common-dir>/harness/runs/dev-<id>/artifacts/`.

## What we are allowed to skip

- No automated dispatch: the orchestrator calls the worker by hand.
- No transition table validation in replay (only `from` continuity).
- No retries or escalation machinery yet.
- No Verifier unless a slice is high-risk.

## What we do not skip

- Self-contained briefs with explicit allowed paths.
- Test-first with observed RED.
- Gate evidence sealed in the ledger, never self-certified by the worker.
- Orchestrator owns git; workers never commit.

## Known limitations (accepted for now)

- `runGate` timeouts kill only the direct child process, not its descendants.
  A test runner could spawn orphans. Revisit when the driver owns process
  supervision; the seal marks the run `invalid`, so no false proof is kept.
- The seal JSON is written with a plain write, not temp+rename+fsync. A crash
  mid-write leaves an unreadable artifact, which the Verifier rejects.
- Gate refs accumulate one per distinct tree and are never evicted; a
  `harness gc` will be needed once the store grows.

