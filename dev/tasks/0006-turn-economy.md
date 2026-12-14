# Task 0006 — Turn economy and tool-output caps

## Goal

Implement P-02 from the harness-comparison report: reduce model calls and input
tokens without hiding evidence.

- Turn-economy rules in the worker charters.
- A core policy for tool-output pruning (head + notice + tail + artifact ref).
- An explicit `max_steps` per worker role instead of a hidden host default.

## Context

- Report: `docs/research/harness-comparison.md` P-02, T4, T5, S8, S9, M5, TS2.
- Evidence: Gentle-Pi worker prompt ("every turn is a full model call"; batch
  calls; no status-only turns), DSH tool-result pruner (8192 -> 4096 head +
  marker + 1024 tail), Claude Code test-output hook (last 100 lines), SWE-agent
  ACI viewer (100 lines). Vendor numbers are n=1; adopt the mechanisms.
- Current charters: `core/charters/{builder,verifier,researcher}.md`.
- `core/roles.yaml` has no step ceiling; the host default is hidden.
- `docs/runtime-spec.md` TODO-32 asks for the tool-output policy.

## Scope (allowed paths)

- `core/policies/tool-output.yaml` (new)
- `core/policies/README.md`
- `core/roles.yaml`
- `core/charters/builder.md`
- `core/charters/verifier.md`
- `core/charters/researcher.md`
- `docs/runtime-spec.md` (TODO-32 only)

Do not edit schemas, code, examples, or the FSM.

## Required changes

### 1. `core/policies/tool-output.yaml`

Define, in the policies' YAML style:

- `inline_max_chars: 8192`, `head_chars: 4096`, `tail_chars: 1024`.
- A notice format that includes the pruned character count and the artifact ref.
- `never_truncate`: exit code, exact command, file paths, first error block.
- Test logs: keep the first error block and the last 100 lines.
- The full output always goes to a content-addressed artifact with a SHA-256;
  the model sees head + notice + tail.
- If the output fits, pass it whole with no notice.
- `sources` with the three references above.

### 2. Charters

Add a short `## Turn economy` section to the Builder, Verifier and Researcher
charters:

- Batch independent tool calls in one turn; every turn is a full model call.
- Read each relevant file whole once; do not re-read after a successful edit.
- Make all edits to one file in one edit call when possible.
- Never spend a turn only on a status or todo update.
- Run the focused test and the suite in one command; do not repeat a command
  that already passed.
- If the step ceiling is reached, return `blocked` with
  `blocked_reason=environment`, the work done, and the exact next action; never a
  summary-only turn. The step ceiling is an execution-environment limit, not a
  code failure.

### 3. `core/roles.yaml`

Add `max_steps` to the four worker roles: builder 60, verifier 30, researcher
25, architect 25. The Orchestrator is not a worker and gets no `max_steps`.
Add assumption `RL-8` (`status: ASSUMPTION`) noting these are initial ceilings
to be tuned by the benchmark, not measured optima.

### 4. Docs

- Add `tool-output.yaml` to the policies README table.
- Replace `docs/runtime-spec.md` TODO-32 with a resolved pointer to the policy
  and the charters.

## Acceptance

- A1 `tool-output.yaml` has the caps, notice, never-truncate list, test-log rule,
  artifact/SHA rule and sources.
- A2 All three worker charters have the Turn economy section with the six rules.
- A3 `roles.yaml` has explicit `max_steps` for builder/verifier/researcher/
  architect and the RL-8 assumption; the Orchestrator has none.
- A4 `core/policies/README.md` lists `tool-output.yaml`.
- A5 `docs/runtime-spec.md` TODO-32 points to the policy and is marked resolved.
- A6 No schema or code change; validator 7 valid / 5 invalid; `bun test` and
  `bun run typecheck` pass.

## Constraints

- Prose/policy change: test-first does not apply. Verify by reading the diff
  against A1-A5 and citing sections in the handoff.
- Keep the charters' voice and structure; do not restructure unrelated sections.
- Never commit, stage, or push. Never edit outside Scope.
- No new dependencies.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
python3 core/schemas/validate.py
bun test
bun run typecheck
```

## Handoff

Same format as task 0001.
