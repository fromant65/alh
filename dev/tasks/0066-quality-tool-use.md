# Task 0066 — Quality-oriented tool selection guidance

## Goal

Implement the pending quality-oriented tool-use adjustment from
`docs/NEXT-SESSION.md` §6.9 across the native agent prompts.

Instead of a fixed patch recipe (for example hardcoded "UI => screenshot"
instructions), add a concise process/meta-instruction that makes each agent
reason about which available tools give the most precise evidence for the
task category, optimize quality over token cost (tokens are non-limiting
unless the parent imposes a limit), and request permission for extra
tools/MCPs when they would substantially improve the result.

Work ONLY in the linked worktree `/tmp/opencode/alh-workflow-adjustments`
(branch `feat/native-workflow-adjustments`). Never touch the main worktree's
dirty `core/models.yaml`, the old backup, or the real OpenCode config.

## Scope (allowed paths)

- `core/opencode/orchestrator.md`
- `core/opencode/builder.md`
- `core/opencode/verifier.md`
- `core/opencode/researcher.md`
- `core/opencode/architect.md`
- `tests/opencode-install.test.ts`
- `dev/tasks/0066-quality-tool-use.md`

Do not edit other code, tests, config, or docs in this slice. Documentation
updates are a separate docs slice.

## Behavior contract

1. All five prompts include a concise tool-selection process section:
   - decide which available tools (read/search, shell, browser/web, configured
     MCP servers) give the most precise evidence for the task category and
     risk, rather than defaulting by habit or cost;
   - prefer direct evidence of the behavior being changed over indirect
     proxies when tools can observe it;
   - optimize for quality, not token cost; tokens are non-limiting unless the
     parent sets a limit;
   - this is judgment/process guidance, not a fixed recipe or closed checklist;
   - if a missing tool or MCP would substantially improve correctness or
     confidence, request permission from the parent/user (with the concrete
     benefit and tradeoff) instead of installing or bypassing permissions.
2. Role-specific additions:
   - builder: use the strongest applicable evidence (tests/probes/runtime/
     browser/MCP when relevant) and report genuinely unverified behavior;
   - verifier: choose independent probes/evidence appropriate to the change;
     use browser/MCP evidence when stronger than static reading; mark criteria
     untested when tools cannot observe them;
   - researcher: use repository search first, then browser/web/MCP sources when
     primary/live evidence materially improves the answer, with references;
   - architect: use read/search and permitted analysis tools; return missing
     source/tool requests to the parent instead of guessing;
   - orchestrator: choose verification/delegation approach and evidence by
     task category/risk, ask the builder for the strongest applicable
     evidence, and ask before extra tool/MCP installation.
3. Prompt hardening tests in `tests/opencode-install.test.ts` assert the
   guidance is present in the installed agent systems.

## Constraints

- Test-first: add failing assertions, observe RED, then edit prompts.
- Do not hardcode a UI/screenshot recipe; examples are illustrative and not a
  closed list. Keep prompts concise English matching existing style.
- No new dependencies, no network, no local model calls, no secrets.

## Acceptance

- A1 All five prompts contain quality-oriented tool-selection process
  guidance without fixed recipes.
- A2 Role-specific evidence expectations are present (builder/verifier/
  researcher/architect/orchestrator).
- A3 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass;
  only allowed files changed.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
python3 core/schemas/validate.py
bun test
bun run typecheck
```
