# Probe 0022 — Wire driver e2e with local model (`strata/strata-qwen4-1m`)

Date: 2026-12-14

Environment:

- Bun: `1.4.5`
- OpenCode CLI: `~/.opencode/bin/opencode` (`opencode v2.3.0`)
- Worker model: `strata/strata-qwen4-1m`
- `OPENCODE_API_KEY`: **unset** at probe time (`printenv` check), so no real Go
  Orchestrator call was made.
- Scratch root: `/tmp/opencode/probe-0022-vhKOBu`. The global
  `~/.config/opencode/opencode.json` was not edited; no `--auto`; no handoff was
  faked or edited after the worker wrote it.

## 1. Temp repo and scripted Orchestrator decisions

Setup commands:

```sh
PROBE=$(mktemp -d /tmp/opencode/probe-0022-XXXXXX)
# observed: PROBE=/tmp/opencode/probe-0022-vhKOBu
REPO="$PROBE/repo"
mkdir -p "$REPO"
git -C "$REPO" init -q -b main
git -C "$REPO" config user.name "probe-0022"
git -C "$REPO" config user.email "probe-0022@test.invalid"
git -C "$REPO" config commit.gpgsign false
printf '# probe repo\n' > "$REPO/README.md"
git -C "$REPO" add -A
git -C "$REPO" commit -qm "initial"
```

Initial commit: `7f3e85de9428b1166cf2a388b205496c702611a6` on `main`.

The probe driver script (`/tmp/opencode/probe-0022-vhKOBu/run-probe.ts`) imported
`runDirect`, `createRunRoleFn` and `storeRoot` from the harness repo and called
`runDirect` with:

- `runId`: `run-probe-0022`
- `goal` / `requestText`: `Create hello.txt containing the word hello`
- Scripted triage decision (valid `TriageDecision`):
  `{mode:"solo", task_class:"feature", risk:"low", required_roles:["builder"], profile:"1m", ambiguity_target:"high", constraint_epoch:0}`
- Scripted plan decision: one builder task `T-1`, `deps: []`, acceptance
  `["hello.txt exists and contains hello"]`, `paths: ["."]`
- `requires`: `{min_context_tokens: 131072, slots: 1, tool_calling: true}`
- `commands`: `[{id:"gate.dev", cmd:"test -f hello.txt", cwd:".", timeout_s:300}]`
- Gate: `["sh","-c","test -f hello.txt"]`, `gateCommandId: "gate.dev"`
- Real `createRunRoleFn` with `workerModel: "strata/strata-qwen4-1m"` and
  `coreDir: "~/dev/local_harness/core"`; real git worktree, gate and
  landing; `coreDir` passed to `runDirect` so the dispatch message carries the
  handoff contract paths.

Run command:

```sh
export PATH="$HOME/.bun/bin:$PATH"
bun /tmp/opencode/probe-0022-vhKOBu/run-probe.ts
```

Observed stdout (stderr empty), exit code `0`:

```text
PROBE_RESULT={"runId":"run-probe-0022","outcome":"done","finalState":"DONE","landedCommit":"3ba85a3dd744c6c73d146bf9ae63a439331d8d62","integrationRef":"refs/heads/harness/integration","gateTree":"3d7c14a8b400e62ade23c793919b6cdfc33cd6f2"}
```

## 2. Real worker result

The wiring built the agent config (`opencode.config.json` in the task temp dir):

- agent `harness-builder`
- model `strata/strata-qwen4-1m`
- steps `60` (from `core/roles.yaml`)
- permission `{edit:"allow", write:"allow", bash:"allow", task:"deny"}`
- prompt: the full `core/charters/builder.md`

The adapter invoked (`src/adapter/run.ts` / `src/adapter/command.ts`):

```sh
opencode run --standalone --format json --agent harness-builder --archived \
  --model strata/strata-qwen4-1m "<dispatch message>"
```

with `OPENCODE_CONFIG_CONTENT` set to the fragment above, cwd = the task
worktree, and the dispatch message:

```text
Read the task brief at /tmp/opencode/probe-0022-vhKOBu/repo/.git/harness/runs/run-probe-0022/tasks/T-1/tmp/brief.json and follow it. Write your Builder handoff JSON to /tmp/opencode/probe-0022-vhKOBu/repo/.git/harness/runs/run-probe-0022/tasks/T-1/tmp/handoff.json. It must validate against ~/dev/local_harness/core/schemas/handoff.v1.1.json (with ~/dev/local_harness/core/schemas/common.v1.json); an example is at ~/dev/local_harness/core/examples/builder-handoff.valid.json. Do not commit.
```

Observed worker run:

- Session id: `ses_d8a88b2b9ffeeco7yNCM6LaKkH`
- Output: exit `0`, stderr empty, 72 JSONL events (`17 step_start`,
  `26 tool_use`, `17 step_finish`, `12 text`).
- `session_v2` row (authoritative verification in `runRole`): agent
  `harness-builder`, model `{"id":"strata-qwen4-1m","providerID":"strata"}`,
  cost `0`, tokens input `39323`, output `8033`, reasoning `25936`,
  cache read `761900`, cache write `0`.
- Wall time: `task_dispatched` `16:51:22.296Z` → `handoff_received`
  `16:54:22.037Z` (~180 s).

Files created by the worker in the task worktree (no commit made by the worker):

- `hello.txt` — content `hello\n` (6 bytes)
- `tests/test_hello.sh` — POSIX sh acceptance test added by the worker

Handoff:

- Written to `/tmp/opencode/probe-0022-vhKOBu/repo/.git/harness/runs/run-probe-0022/tasks/T-1/tmp/handoff.json`.
- Re-validated independently with `readHandoff` from `src/adapter/handoff.ts`:

```text
VALID builder T-1 done files=["hello.txt","tests/test_hello.sh"]
```

- `status: "done"`, `changes.tree_hash`:
  `3d7c14a8b400e62ade23c793919b6cdfc33cd6f2`, matching the gate seal tree.
  Handoff evidence and `tdd` references point at the task temp dir logs; the
  worker noted it did not write into the harness-owned artifact store.

Gate and landing:

- Gate command `sh -c "test -f hello.txt"` on the task worktree produced seal
  `result: "pass"`, `command_id: "gate.dev"`, `tree_hash:
  3d7c14a8b400e62ade23c793919b6cdfc33cd6f2` (`gate.log` empty; log sha256
  `e3b0c44...`), recorded in `runs/run-probe-0022/gate/gate.seal.json`.
- Ledger (`runs/run-probe-0022/events.jsonl`) states:
  `INTAKE → TRIAGE → PROFILE → PLAN → DISPATCH → BUILD → GATE → INTEGRATE → DONE`,
  ending with `{"type":"run_finished","outcome":"done"}`.
- Final state: `DONE`, outcome `done`.
- Landed commit: `3ba85a3dd744c6c73d146bf9ae63a439331d8d62`
  (`land run-probe-0022 T-1`), parent `7f3e85de9428b1166cf2a388b205496c702611a6`,
  on `refs/heads/harness/integration` (resolved to `3ba85a3dd744c6c73d146bf9ae63a439331d8d62`).
- Integration tree contains `README.md`, `hello.txt`, `tests/test_hello.sh`;
  `git show harness/integration:hello.txt` prints `hello`.
- Main worktree untouched: HEAD still `7f3e85de9428b1166cf2a388b205496c702611a6`
  on `main`, `git status --porcelain` empty.

## 3. CLI with real Go decide

`OPENCODE_API_KEY` was unset:

```sh
if [ -n "${OPENCODE_API_KEY:-}" ]; then echo "OPENCODE_API_KEY=set"; else echo "OPENCODE_API_KEY=unset"; fi
# OPENCODE_API_KEY=unset
```

No real Go decisions could be requested. A fresh throwaway repo
`/tmp/opencode/probe-0022-vhKOBu/cli-repo` was initialised; then:

```sh
export PATH="$HOME/.bun/bin:$PATH"
bun ~/dev/local_harness/src/cli.ts run \
  --goal "Create hello.txt containing the word hello" \
  --cwd /tmp/opencode/probe-0022-vhKOBu/cli-repo
```

Observed:

```text
exit=1
stdout: (empty)
stderr: error: OPENCODE_API_KEY is not set; export a Go API key before running the Orchestrator
```

The CLI failed closed before the run and did not fake a key or a decision.
`bun ~/dev/local_harness/src/cli.ts --help` exits `0` and lists
`run --goal <text>       start a Direct run (requires OPENCODE_API_KEY)`.

## Conclusion

- Worker wiring is verified end to end with the real local model: the worker
  created `hello.txt` and a schema-valid Builder handoff; the real gate passed,
  the tree landed on `harness/integration`, and the run finished `DONE`.
- The Go Orchestrator path is asserted only at the wiring/unit level (fake
  fetch); the live Go decide remains blocked on exporting `OPENCODE_API_KEY`.
- CLI fail-closed behavior with the missing key was observed directly.

## Addendum — task 0023: Go session header and User-Agent

After the key was available, a real `harness run` reached the Go API but failed
at triage with `provider request failed with status 400`. A direct probe of the
Go endpoint showed the body:

```json
{"type":"error","error":{"type":"MissingSessionID","message":"Request is missing x-opencode-session and cannot be routed efficiently..."}}
```

Per the Go docs for coding-agent traffic, every request now carries:

- `x-opencode-session: <sessionId>` when `GoChatClientOptions.sessionId` is
  provided (sent on every request). `createDecideFn` passes `input.runId`, so
  each run's conversation has one stable session id.
- `user-agent: local-harness/0.1` on every request.

All existing behavior (including API key redaction) is unchanged. Unit tests
assert both headers and the run-id binding with fake fetch; no real network call
is made in `bun test`.

### Real re-probe via fish

The Go API key lives in fish universal variables and was never printed. Probe
script (`/tmp/opencode/probe-0023-go-headers.ts`): constructs
`GoChatClient({apiKey: process.env.OPENCODE_API_KEY, model:
"deepseek-v4.1-flash", sessionId: "probe-0023"})`, compiles the `triage` schema
with `compileDecisionSchema`, and calls `complete` with a tiny message asking for
a TriageDecision for `"create hello.txt containing hello"`.

Command:

```sh
fish -c 'cd ~/dev/local_harness; set -x PATH $HOME/.bun/bin $PATH; bun /tmp/opencode/probe-0023-go-headers.ts'
```

Observed stdout (stderr empty), exit code `0`:

```text
STATUS=ok
CONTENT={"mode":"solo","task_class":"feature","risk":"low","required_roles":["builder"],"profile":"current","ambiguity_target":"low","reasons":[],
  "constraint_epoch":1}
USAGE={"input":78,"output":234,"reasoning":169,"cachedRead":0}
JSON_PARSE=ok
SCHEMA_VALID=true
```

The 400 `MissingSessionID` no longer occurs: the endpoint returned parseable JSON
content that validates against the compiled triage schema, with usage input 78,
output 234, reasoning 169 and cached read 0. The live Go Orchestrator path is now
unblocked with `OPENCODE_API_KEY` exported.

## Addendum — task 0024: decision schemas in the Orchestrator prompt and output ceiling

A real `harness run` (run `real-e2e-2`) then failed at triage with
`provider returned empty content`. The raw response had
`finish_reason: "length"`, `content: ""`, and a long `reasoning_content` in
which the model tried to infer the decision fields. The `response_format`
`json_schema` was not enough for this provider/model; the task 0023 probe had
worked because its user message described the fields, while the real system
prompt was only `harness/orchestrator-seed/v1\n<charter>` with no decision
shapes. The 4096 default `max_tokens` was consumed by reasoning.

Fix:

- `buildOrchestratorCharter(coreDir)` in `src/driver/wiring.ts` reads
  `charters/orchestrator.md` and `schemas/decisions.v1.json` and appends a
  stable `## Decision contracts (JSON Schema)` section containing the six
  `$defs` entries as formatted JSON (`triage_decision`, `plan_decision`,
  `repair_decision`, `profile_decision`, `clarify_decision`,
  `integrate_decision`). No timestamps are included, so the seed prefix stays
  byte-identical across runs. `src/cli.ts` now calls this function instead of
  reading the bare charter.
- `GoChatClient` default `maxTokens` is now `16384` (option override kept). The
  value is a ceiling; actual spend is reported by the provider usage.

### Real re-probe via fish

The Go API key was inherited from fish universal variables and never printed.
Probe script (`/tmp/opencode/probe-0024-go-decide.ts`) reproduced the driver's
prompt exactly: it built the system prompt with `buildOrchestratorCharter(coreDir)`,
persisted the spec with `persistSpec`, built the seed with `buildSeed`, appended
the two seed messages and the triage event (`{goal, spec_ref}`) to a
`ConversationLog` (3 messages: `system,user,user`; system prompt 9367 chars),
and called `GoChatClient({model: "deepseek-v4.1-flash", sessionId: "probe-0024"})`
with the compiled triage schema and the default output ceiling.

Command:

```sh
fish -c 'cd ~/dev/local_harness; set -x PATH $HOME/.bun/bin $PATH; bun /tmp/opencode/probe-0024-go-decide.ts'
```

Observed stdout (stderr empty), exit code `0`:

```text
--- attempt 1 (default maxTokens 16384) ---
STATUS=ok
CONTENT_LENGTH=371
CONTENT={"mode":"solo","task_class":"feature","risk":"low","required_roles":["builder","verifier"],"profile":"current","ambiguity_target":"low","reasons":["Goal is a single unambiguous file creation: hello.txt containing hello.","No constraints are specified and the change is low risk.","Verification should confirm exact file content before integration."],"constraint_epoch":0}
FINISH_REASON=stop
USAGE={"input":2397,"output":309,"reasoning":223,"cachedRead":0}
JSON_PARSE=ok
SCHEMA_VALID=true
```

Raw provider diagnostic: HTTP `200`, `finish_reason: "stop"`,
`content` 371 chars, `reasoning_content` 1071 chars, request `max_tokens`
16384, usage input 2397, output 309, reasoning 223, cached read 0. Content was
non-empty and valid on the first attempt with the new 16384 default, so no
32768 retry was needed. The empty-content failure is resolved for the deep
decide prompt.

## Addendum — task 0025: plan task ids aligned with the brief contract

The earlier real run `real-e2e-3` failed at brief render: the Go plan produced
task ids `t1`/`t2`, the driver passed `t1` as the brief `task_id`, and
`renderBrief` rejected it with
`/task_id: must match pattern "^T-[A-Za-z0-9._-]+$"`.

Fix:

- `briefTaskId` in `src/driver/run.ts` deterministically maps plan ids into the
  brief namespace: valid `T-` ids (`^T-[A-Za-z0-9._-]+$`) are kept; otherwise
  the id gets a `T-` prefix with disallowed characters replaced by `-`; the
  degenerate `T-` case (empty id body) becomes `T-task`. `runDirect` uses the
  mapped id for the brief, ledger events, task temp dir, gate and landing; the
  raw plan artifact is unchanged.
- `core/schemas/decisions.v1.json` now sets
  `"pattern": "^T-[A-Za-z0-9._-]+$"` on `plan_decision.tasks[].id`, so the
  Orchestrator sees the namespace in its composed system prompt and `decide`
  repairs nonconforming plans.
- Driver tests cover `t1` → `T-t1`, `T-2` staying `T-2`, sanitization and the
  `T-task` fallback, and verify raw plan retention plus mapped brief/ledger/
  landing.

### Real retry via fish

Fresh temp repo `/tmp/opencode/probe-0025-7xBhIb/repo` (initial commit
`940de41e2ed00dc5dd37058139322e2f62a0d9bd`, `main`), new run id `real-e2e-5`.
The Go API key was inherited from fish universal variables and never printed.

Command:

```sh
fish -c 'cd ~/dev/local_harness; set -x PATH $HOME/.bun/bin $PATH; bun src/cli.ts run --cwd /tmp/opencode/probe-0025-7xBhIb/repo --run real-e2e-5 --goal "Create hello.txt containing the word hello" --gate-command "test -f hello.txt && grep -qx hello hello.txt"'
```

Observed stdout (stderr empty), exit code `0`:

```json
{
  "runId": "real-e2e-5",
  "outcome": "done",
  "finalState": "DONE",
  "landedCommit": "738779740bdb9e94796837634a724d0861c31e09",
  "integrationRef": "refs/heads/harness/integration",
  "gateTree": "de99cd754330240776dd9881df0e5fb10ffe6430"
}
```

Result details:

- The real Go plan already returned schema-conforming ids
  `T-create-hello` (builder) and `T-verify-hello` (verifier, dep
  `T-create-hello`).
- Brief `task_id` `T-create-hello`, acceptance ids `T-create-hello-AC1`/
  `T-create-hello-AC2`; the ledger records `T-create-hello` on dispatch,
  handoff, gate, integration and DONE transitions.
- Gate `gate.dev` sealed `pass` with tree
  `de99cd754330240776dd9881df0e5fb10ffe6430`.
- Ledger ended in `DONE` with `run_finished {outcome: "done"}`.
- Landed commit `738779740bdb9e94796837634a724d0861c31e09` on
  `refs/heads/harness/integration`, subject `land real-e2e-5 T-create-hello`;
  the integration tree contains `hello.txt` whose content is `hello`.
- Main worktree unchanged: HEAD `940de41e2ed00dc5dd37058139322e2f62a0d9bd` on
  `main`, `git status --porcelain` empty.

## Addendum — task 0026: no harness-invented completion cap

The 16384 default introduced in task 0024 was still a harness-invented cap. A
real API probe with the same composed charter + seed + triage event prompt
compared omitting `max_tokens` against an explicit ceiling:

| Request | HTTP | finish_reason | content | reasoning | usage |
| --- | --- | --- | --- | --- | --- |
| no `max_tokens` (provider applies model limit) | 200 | `stop` | 379 chars | 461 chars | completion 198 / reasoning 111 |
| `max_tokens: 131072` | 200 | `stop` | 395 chars | — | completion 165 / reasoning 73 |

Both return valid content with `finish_reason: "stop"`: the Go provider already
applies the model's own output limit when `max_tokens` is omitted. Context window
and output ceiling are different things: 1M is the total context window, while
the model's output limit is in the catalog (DeepSeek 384k, local Qwen 65k).

Rule: **no harness-invented completion cap**. `GoChatClient` omits `max_tokens`
from the request body unless a caller explicitly passes `maxTokens`. If a
completion cap is ever needed, derive it from the model's catalog
`limit.output`, never from the context window (e.g. never `context/8`).

Fix: removed `DEFAULT_MAX_TOKENS` and the `#maxTokens` default; the optional
`maxTokens` override is preserved and included only when provided. Fake-fetch
tests assert the default body has no `max_tokens` key and an explicit
`maxTokens: 131072` is sent.
