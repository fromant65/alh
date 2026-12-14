# Probe 0017 — OpenCode per-run agent config and `run --format json` shape

Date: 2026-12-14
Binary: `~/.opencode/bin/opencode` (`opencode v2.3.0`)
Live background service at probe time: `http://0.0.0.0:49374`
(`opencode service status` exited 0). The registered service process was
`~/.config/ai.opencode.desktop/cli/2.5.1-x64/opencode-cli serve --service`
(OpenCode Desktop 2.5.1); the CLI client under test is 2.3.0.

All probe scratch files live in `/tmp/opencode/probe-0017-tDLSkb`. The user's
global `~/.config/opencode/opencode.json` was not edited.

## 1. Service status and models

Commands:

```sh
opencode service status; echo "exit=$?"
opencode models 2>&1 | grep -i strata
curl -sS -m 3 http://127.0.0.1:8080/v1/models
```

Observed:

```text
http://0.0.0.0:49374
exit=0

strata/strata-qwen4
strata/strata-qwen4-1m
strata/strata-qwen4-256k
strata/strata-qwen4-256k-p4

{"object": "list", "data": [{"id": "qwen4-35b-a3b-ud-iq4_xs", ... "status": {"value": "loaded"}, ...}]}
```

Note: the brief's example `strata/qwen4-1m` is not an id in `opencode models`;
the configured local model id is `strata/strata-qwen4-1m`.

Isolated-HOME check for a stopped service (so the live service was untouched):

```sh
TMPHOME=$(mktemp -d /tmp/opencode/svc-home-XXXXXX)
HOME="$TMPHOME" XDG_CONFIG_HOME="$TMPHOME/.config" \
  XDG_DATA_HOME="$TMPHOME/.local/share" \
  XDG_STATE_HOME="$TMPHOME/.local/state" \
  XDG_CACHE_HOME="$TMPHOME/.cache" \
  opencode service status; echo "exit=$?"
```

Observed:

```text
stopped
exit=0
```

So "running" is a non-`stopped` stdout status (a URL), while "stopped" is the
literal text `stopped`, both with exit 0.

## 2. Config mechanism

Agent config fragment used (`/tmp/opencode/probe-0017-tDLSkb/config.json`):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "agent": {
    "harness-probe": {
      "description": "Harness probe",
      "mode": "primary",
      "model": "strata/strata-qwen4-1m",
      "steps": 3,
      "permission": { "edit": "allow", "write": "allow", "bash": "allow", "task": "deny" },
      "prompt": "You are a minimal probe agent. Reply concisely."
    }
  }
}
```

The binary accepts `OPENCODE_CONFIG_CONTENT` as a virtual config document
(`Config.load` names the source `OPENCODE_CONFIG_CONTENT`). Verified in the
CLI process's own server (`--standalone`):

```sh
cd /tmp/opencode/probe-0017-tDLSkb
export OPENCODE_CONFIG_CONTENT="$(cat config.json)"
opencode debug agents --standalone
```

Observed (filtered):

```json
[
  {
    "id": "harness-probe",
    "mode": "primary",
    "model": { "id": "strata-qwen4-1m", "providerID": "strata" }
  }
]
```

### 2a. Against the already-running background service: NOT visible

`OPENCODE_CONFIG_CONTENT` with `opencode run` attached to the existing service:

```sh
cd /tmp/opencode/probe-0017-tDLSkb
export OPENCODE_CONFIG_CONTENT="$(cat config.json)"
opencode run --format json --agent harness-probe \
  --model strata/strata-qwen4-1m --archived "Reply with exactly: ok"
```

Observed (stdout, exit code 1, stderr empty):

```json
{"type":"error","timestamp":1797262802665,"sessionID":"ses_d8aca044bffe2k1Qqc3M7E2qVT","error":{"type":"unknown","message":"Agent not found: \"harness-probe\""}}
```

Candidate 2 (`OPENCODE_CONFIG=<path>`, `opencode debug agents` with the live
service) also listed no harness agent (`[]`), and candidate 3 (project-local
`opencode.json` in the throwaway cwd) failed the same way:

```sh
cd /tmp/opencode/probe-0017-tDLSkb
cp config.json opencode.json
opencode run --format json --agent harness-probe \
  --model strata/strata-qwen4-1m --archived "Reply with exactly: ok"
rm opencode.json
```

Observed (stdout, exit code 1, stderr empty):

```json
{"type":"error","timestamp":1797262871452,"sessionID":"ses_d8ac8f47dffe2yopMTNufXHg3I","error":{"type":"unknown","message":"Agent not found: \"harness-probe\""}}
```

Exact message observed: `Agent not found: "harness-probe"`.

Reason: config is loaded by the server process, not by the CLI client. The
already-running service (desktop 2.5.1) never saw the client's env or file.
`opencode run --standalone` starts a private server inside the CLI process, so
that process does see `OPENCODE_CONFIG_CONTENT`.

### 2b. With `--standalone`: WORKS

```sh
cd /tmp/opencode/probe-0017-tDLSkb
export OPENCODE_CONFIG_CONTENT="$(cat config.json)"
timeout 90 opencode run --standalone --format json \
  --agent harness-probe --model strata/strata-qwen4-1m \
  --archived "Reply with exactly: ok" \
  > stdout-standalone.txt 2> stderr-standalone.txt
echo "exit=$?"
```

Observed: exit code `0`, stderr empty, stdout is 3 JSONL lines (entire stdout,
~40-line limit not reached):

```json
{"type":"step_start","timestamp":1797262878688,"sessionID":"ses_d8ac8f3d6ffeSoEbd0PnwiPkj2","part":{"id":"prt_2753727df001LuUm4E4CHirjgD","sessionID":"ses_d8ac8f3d6ffeSoEbd0PnwiPkj2","messageID":"msg_2753714cc001FvDO9bzGKFhL9L","type":"step-start"}}
{"type":"text","timestamp":1797262878698,"sessionID":"ses_d8ac8f3d6ffeSoEbd0PnwiPkj2","part":{"id":"prt_2753727e7002HmYw4OGqPZBmgP","sessionID":"ses_d8ac8f3d6ffeSoEbd0PnwiPkj2","messageID":"msg_2753714cc001FvDO9bzGKFhL9L","type":"text","text":"ok","time":{"start":1797262878695,"end":1797262878698}}}
{"type":"step_finish","timestamp":1797262878700,"sessionID":"ses_d8ac8f3d6ffeSoEbd0PnwiPkj2","part":{"id":"prt_2753727ec001X3hS67wXPNJAn3","sessionID":"ses_d8ac8f3d6ffeSoEbd0PnwiPkj2","messageID":"msg_2753714cc001FvDO9bzGKFhL9L","type":"step-finish","reason":"stop","cost":0,"tokens":{"input":13310,"output":2,"reasoning":27,"cache":{"read":0,"write":0}}}}
```

Observed output shape:
- `--format json` emits one JSON object per line (JSONL), not one JSON document.
- Every event has top-level `type`, `timestamp`, `sessionID`, `part`.
- Event types observed in this run: `step_start`, `text`, `step_finish`
  (a built-in agent run against the live service also emitted `tool_use`).
- Session id: `ses_d8ac8f3d6ffeSoEbd0PnwiPkj2`.
- **No event contains a model / effective-model field.** The client renderer
  drops the server's `session.step.started` model/agent data when formatting
  JSONL. Therefore the effective model cannot be confirmed from stdout of
  `opencode run --format json` v2.3.0; the adapter must fail closed when the
  model is absent.

Blocker for the adapter's exact command: `buildRunCommand` (task 0016) builds
`opencode run --format json --agent ... --archived [--session] [--model] <msg>`
with no `--standalone` (design decision D-20 defers `--standalone` per run).
Against the live background service that command cannot see per-run
`OPENCODE_CONFIG_CONTENT` and fails with `Agent not found`. The env mechanism
was verified only with `--standalone` (or a server started with the env).

## 3. Second probe — handoff file write

Agent config with `steps: 6` written to `config-handoff.json` (same as above
except `steps: 6` and prompt `You are a minimal probe agent. Follow the user's
instructions and use the available file tools.`).

```sh
cd /tmp/opencode/probe-0017-tDLSkb
rm -f handoff.json
export OPENCODE_CONFIG_CONTENT="$(cat config-handoff.json)"
timeout 150 opencode run --standalone --format json \
  --agent harness-probe --model strata/strata-qwen4-1m \
  --archived "Write a valid builder handoff JSON for task T-PROBE to /tmp/opencode/probe-0017-tDLSkb/handoff.json. It must validate against ~/dev/local_harness/core/schemas/handoff.v1.1.json. You can base it on ~/dev/local_harness/core/examples/builder-handoff.valid.json. After writing the file, reply with exactly: done" \
  > stdout-handoff.txt 2> stderr-handoff.txt
echo "exit=$?"
```

Observed:
- Exit code `0`, stderr empty, 25 JSONL events, session id
  `ses_d8ac5c227ffemkzQeuj3YUhL2A`.
- The model read `core/schemas/handoff.v1.1.json`, then wrote
  `/tmp/opencode/probe-0017-tDLSkb/handoff.json` (2610 bytes).
- The final `text` event says `Maximum steps for this agent have been reached.`
  (steps=6 exhausted; no event contains a model field).
- Validating the written file with the repo's `readHandoff`:

```sh
bun -e '
import { readHandoff } from "~/dev/local_harness/src/adapter/handoff.ts";
try { const h = readHandoff("/tmp/opencode/probe-0017-tDLSkb/handoff.json"); console.log("VALID", h); }
catch (e) { console.log("INVALID", e.name, e.message); }'
```

Observed:

```text
INVALID HandoffInvalidError invalid handoff: /artifacts/0/sha256: must match pattern "^[a-f0-9]{64}$"
```

The model produced a builder handoff (`task_id: T-PROBE`, `role: builder`,
`status: done`) in one shot, but its first artifact sha256 was 65 hex chars, so
the handoff is invalid and the adapter correctly rejects it. No handoff was
faked or edited after the probe.

## Conclusion

- Verified mechanism: `OPENCODE_CONFIG_CONTENT=<JSON>` works for a process
  that loads config itself (`--standalone` proven, `opencode debug agents
  --standalone` lists the generated agent). It does not reach an already-running
  shared background service started without it.
- Verified CLI shape: JSONL events with `sessionID` on every event; no model
  field anywhere; session extraction works, effective model is missing and must
  fail closed.
- Verified handoff behavior: model can write `handoff.json`; invalid handoff is
  rejected by `readHandoff` with `HandoffInvalidError`.
- Model comparison normalization: the adapter strips a trailing `#variant`
  suffix from both the requested and DB model strings before comparing, while
  still requiring the base `provider/model` to match exactly. (The probe-time
  JSONL had no model field; the addendum below covers verification from the
  `session_v2` DB, with fail-closed behavior on missing/unreadable row or
  mismatch.)

## Addendum — repair batch (design changes approved)

- The bundled desktop CLI 2.5.1
  (`~/.config/ai.opencode.desktop/cli/2.5.1-x64/opencode-cli --version` →
  `opencode v2.5.1`) also does not forward config to the live shared service:
  `OPENCODE_CONFIG_CONTENT=... opencode-cli debug agents` reported
  `harness agents: []`. Therefore role execution adopts `--standalone` always:
  each role run starts its private server inside the CLI, which loads the
  per-run `OPENCODE_CONFIG_CONTENT`; there is no shared-service dependency for
  role execution.
- Effective model and usage are verified from the OpenCode session DB
  (`~/.local/share/opencode/opencode.db`, table `session_v2`), not from JSONL.
  Observed rows store `model` as JSON (`{"id":"strata-qwen4-1m","providerID":"strata"}`)
  plus cost/token columns; `runRole` fails closed on a missing/unreadable row,
  model mismatch or agent mismatch.
- Real local model ids: `strata/strata-qwen4-1m` and
  `strata/strata-qwen4-256k-p4`.
