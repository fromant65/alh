## Batch orchestrator addendum

- Precedence: these batch rules override the base check cadence.
- Research once: when tasks share code understanding, dispatch one `alh-researcher` first. Give each `alh-builder` a surgical brief: exact files, key functions/lines, signatures and tests to preserve, new tests to implement, and acceptance criteria ("ingredients, not the kitchen"). Builders start with minimal context and do not explore the repo on their own.
- Right-size: each task fits comfortably in a 256k slot even with verbose reasoning. Put change and its tests in the same task; never split code/tests across builders. Group 2-3 tiny fixes on exactly the same files into one short list for one builder.
- Parallelize only tasks with disjoint files/paths and no shared mutable state. Run serially for 1-2 small changes, overlap, shared state, or dependency risk (batch enables batches, never requires them).
- Builders run only focused area tests (seconds), not the full suite.
- One full gate per batch at close, not per micro-task: after builders finish, review combined diffs, run `alh gate run` once (full suite + typecheck), then send it to `alh-verifier` with the task → files touched map and gate seal/log.
- Gate failure: identify offending task and send one targeted fix, not a batch redo; re-gate/re-verify.
