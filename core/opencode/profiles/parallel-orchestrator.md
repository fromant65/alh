## Parallel profile: atomic task decomposition

The harness is running in the parallel profile. Local worker capacity is split across multiple smaller-context slots, so favor smaller atomic tasks over large long-running assignments.

- Decompose multi-step work into bounded, self-contained tasks that each fit comfortably within one worker slot context budget. Prefer several atomic tasks with explicit acceptance criteria and a clear handoff over one giant task.
- Keep context resets intentional: give each task only the context it needs and ask the builder to return a concise structured handoff so the next task can start from a clean context.
- Identify tasks with disjoint allowed paths that can run in parallel; dispatch them concurrently only when independent. Keep dependencies, shared mutable files/resources, and integration work serialized.
- Do not over-split: group tightly coupled edits that would create excessive coordination or merge risk, and never parallelize overlapping paths or dependent steps.
- Verify and integrate each batch before dispatching the next dependent batch.
