# Probe 0046 — Native `alh` OpenCode smoke

Date: 2026-12-19

Environment:

- Repo: `~/dev/local_harness` (docs/code state after dev-0045,
  commits `843d707`, `9fe42c8`, `30c4f4c`).
- OpenCode CLI 2.3.0; model `llama/muse-glimmer-1.5` (GPU-only provider
  `llama`); one worker at a time.
- `alh` on `PATH` as a wrapper pointing to
  `bun ~/dev/local_harness/src/cli.ts`.
- Global OpenCode config: `~/.config/opencode/opencode.json` (only this
  installer was run; no other global config was edited).

## Config install and verification

`bun src/cli.ts config install-open-code`:

- dry-run reported `changed: true`;
- real run backed up the original config to
  `~/.config/opencode/opencode.json.bak-pre-alh-20261219T175401Z`;
- v2 `agents` now contains exactly the five `alh-*` agents
  (`alh-orchestrator` primary visible; hidden subagents `alh-builder`,
  `alh-verifier`, `alh-researcher`, `alh-architect`);
- legacy `agent` map still has 14 entries; `default_agent` is still
  `gentle-orchestrator` (user decision to leave it for now); old `harness-*`
  agents were removed;
- `opencode debug agents --standalone` verified all five `alh-*` agents are
  present with the expected modes/hidden flags, and existing agents (`build`,
  `plan`, `gentleman`, `gentle-orchestrator`, `gentle-ai-worker`) are still
  present;
- idempotent dry-run after the install reported `changed: false`.

## Smoke setup

Temporary git repository `/tmp/opencode/alh-native-smoke-k6f1TV/repo`, base
commit `584c02c` (`initial`, `README.md` only).

Command:

```sh
opencode run --standalone --format json --archived --agent alh-orchestrator \
  --model llama/muse-glimmer-1.5 \
  "Create hello.txt in this repository containing exactly the word hello followed by a newline. Use the alh-builder subagent to implement it, then inspect the result. Do not commit or push. Report what changed and the checks you observed."
```

## Observed result

- Exit code 0, stderr empty.
- 16 JSONL events: 4 `step_start`, 4 `text`, 3 `tool_use`, 4 `step_finish`,
  1 `background_wait`.
- Parent session: `ses_d708f0d24ffevHdMIyv8zvOUHX`.
- Tool calls in order:
  1. `subagent` — agent `alh-builder`, description `Create hello.txt file`,
     status completed;
  2. `read` — `hello.txt`;
  3. `shell` — `wc -c hello.txt; od -An -tx1 hello.txt; cat hello.txt; git status --short`
     → output `6 hello.txt`, bytes `68 65 6c 6c 6f 0a`, `hello\n`,
     `?? hello.txt`.
- Builder child session: `ses_d708e4e23ffei77821yMQ0pqSg`.
- Parent final reply reported creation via `alh-builder`, independent
  inspection, and no commit/push.
- Repo result: `hello.txt` is 6 bytes containing `hello\n`; `HEAD` is still
  `584c02c` (no commit made).
- Telemetry: tokens input 14578, output 975, reasoning 0, cost 0; event
  timestamps span ~24.2 s.
- An untracked `.atl/` directory appeared in the temp repo (pre-existing
  global Gentle plugin skill-registry cache); it was untouched and unrelated
  to `alh`.

## Not exercised in this smoke

- Clarify/`question` flow.
- `land` and `publish`.
- The orchestrator did not itself call `alh` CLI tools; it used `read` and
  `shell` for inspection. The native CLI commands are covered by tests.
