# Task 0024 — Real Go decide: decision schemas in the prompt and output ceiling

## Goal

Make the real Go decide produce content instead of burning the budget on
reasoning: include the decision JSON schemas in the Orchestrator system prompt
(stable per run, cache-friendly) and raise the output ceiling.

## Context

- Real `harness run` (run `real-e2e-2`) failed with `provider returned empty
  content`.
- Raw response diagnostic: `finish_reason: "length"`, `content: ""`, and a long
  `reasoning_content` where the model tries to infer the decision fields. The
  `response_format` json_schema is not enough for this provider/model.
- The probe in task 0023 worked because its user message described the fields.
- The system prompt is only `harness/orchestrator-seed/v1\n<charter>`; the
  charter names the decisions but not their JSON shape.
- `GoChatClient` default `maxTokens` is 4096; the reasoning consumed it.

## Scope (allowed paths)

- `src/driver/wiring.ts`
- `src/cli.ts`
- `src/orchestrator/go-client.ts`
- `tests/wiring.test.ts`
- `tests/go-client.test.ts`
- `dev/probes/0022-driver-e2e.md` (addendum only)

Do not edit anything else.

## Changes

1. Add `buildOrchestratorCharter(coreDir: string): string` in
   `src/driver/wiring.ts`: read `charters/orchestrator.md` and
   `schemas/decisions.v1.json`; append a stable section:

   ```
   ## Decision contracts (JSON Schema)

   Return exactly one JSON object matching the schema for the requested kind.
   Do not wrap it in prose or markdown fences.

   ```json
   <JSON.stringify(decisions.$defs, null, 2)>
   ```
   ```

   The section must be deterministic (no timestamps), so the seed prefix stays
   stable across runs. The CLI uses this function instead of reading the
   charter alone.
2. Raise `GoChatClient` default `maxTokens` to `16384` (the ceiling, not the
   spend). Keep the option override.
3. Update tests: the charter builder includes the six `$defs` names and is
   byte-identical across calls; the Go client default body uses 16384; the CLI
   still passes the composed charter to `runDirect`.
4. Addendum in `dev/probes/0022-driver-e2e.md`: record the empty-content
   diagnosis, the fix, and the real re-probe.

## Real probe (required)

Via fish (the key is in fish universal variables; never print it):

1. Build the real system prompt with `buildOrchestratorCharter(coreDir)`, a
   seed user message and a triage event, exactly like the driver.
2. Call `GoChatClient({model:"deepseek-v4.1-flash", sessionId:"probe-0024"})`
   with the triage schema.
3. Report: status, whether `content` is non-empty and parses/validates as a
   TriageDecision, `finish_reason`, and usage. If it still returns empty
   content, report the new `finish_reason`/usage and raise `maxTokens` to 32768
   in the probe to determine the needed ceiling.

## Acceptance

- A1 `buildOrchestratorCharter` appends the decision `$defs` deterministically.
- A2 The CLI uses the composed charter.
- A3 `GoChatClient` defaults to 16384 max tokens.
- A4 The real probe returns non-empty valid decision content, or an exact new
  error with the observed finish_reason/usage.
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

Same format as task 0001; include the real probe result in `summary`.
