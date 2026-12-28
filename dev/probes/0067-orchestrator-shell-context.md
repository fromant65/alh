# Probe 0067 — Orchestrator shell-output context discipline

Date: 2026-12-28

Status: protocol prepared; before/after real-session measurement pending the
prompt reinstall and new sessions.

## Purpose

Measure whether the orchestrator context-discipline prompt (`dev-0067`)
reduces the share of orchestrator context consumed by raw shell tool output
without reducing task quality.

## Metrics

For each orchestrator session, aggregate tool output by tool name from
OpenCode's local session database (read-only, content not printed):

- session input/output tokens (`session_v2.tokens_input`,
  `tokens_output`, `tokens_cache_read`);
- tool-output payload bytes and share by tool name, especially `shell` vs
  `read`/`grep`/`bash`/MCP tools;
- number of shell calls and largest single shell output;
- quality guardrail: acceptance criteria met/untested, gate result, verifier
  verdict, repair cycles, and any missed scope/regression findings.

Use comparable tasks or the native benchmark arm `H`. Report medians/ratios
instead of treating tokens as a hard budget: a change that saves tokens but
misses scope or verification evidence is a regression.

## Collection method

Read `~/.local/share/opencode/opencode.db` in read-only mode and aggregate
payload lengths (`session_part.data`) by session and tool name; never print
message contents or secrets. For example, the measurement script should:

1. select recent orchestrator sessions for the same task family/directory;
2. group `session_part` rows of type `tool` by the decoded tool `name`;
3. sum JSON payload lengths per tool and compute `shell` share of tool output
   and of total input tokens;
4. pair the aggregate with ledger/gate/verifier quality evidence from the same
   task.

## Recording template

```text
date:
session/task:
prompt version: before | after
tokens_input:
tokens_output:
tool_output_bytes_total:
shell_output_bytes:
shell_share:
shell_calls:
largest_shell_output_bytes:
quality: gate pass/fail, verifier verdict, repair cycles, missed findings
notes:
```

## Current observation

The pre-change observation from real harness use (recorded in
`docs/NEXT-SESSION.md` §6.7) was that most orchestrator context was ending up
in `shell` outputs even with verbose models. The protocol above turns that
observation into a reproducible before/after comparison after the new prompts
are installed.
