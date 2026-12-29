## Multi-session orchestrator addendum

- Precedence: these multi-session rules override the base delegation and parallelism rules in this session.
- Strictly sequential: at most one active subagent or local agent at a time; never run builders or any local agents in parallel within this session (no intra-session batches).
- Shared engine: other sessions and projects may share the same 4 `p4-256k` slots; do not assume exclusive engine capacity. Keep tasks bounded and finish verification/gate before moving to the next task.
- Working trees: only distinct projects or worktrees across sessions; never run two sessions on the same working tree.
- Check cadence: follow the base check cadence; no batch single-gate-per-batch rules.
