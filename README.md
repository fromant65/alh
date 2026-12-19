# alh — native OpenCode orchestrator with deterministic execution evidence

`alh` is a native OpenCode coding harness (D-30/D-31): agents coordinate and
implement work inside OpenCode, while a deterministic CLI records run evidence
(ledger, sealed gates, artifacts, landing).

## Architecture

Two separate branches plus the benchmark:

- **Execution branch (native agents + execution CLI):**
  - Native prompts in `core/opencode/*.md`. `alh config install-open-code`
    installs OpenCode V2 `agents`: visible primary `alh-orchestrator` and
    hidden subagents `alh-builder`, `alh-verifier`, `alh-researcher`,
    `alh-architect`. Agents have no `model`/`steps`/`variant` and inherit the
    session model.
  - Deterministic execution CLI (`src/cli.ts`, package/bin `alh`):
    `alh ledger start|finish`, `alh gate run|verify`,
    `alh artifact put|stat|get`, `alh land`, `alh publish`,
    `alh runs|log|status`.
  - Store: `<git-common-dir>/alh`. Gate refs `refs/alh/gates/<tree>`,
    integration branch `alh/integration`, landing refs
    `refs/alh/landing/<task>`, worktree root `ALH_WORKTREE_ROOT` override or
    `$XDG_STATE_HOME/alh/worktrees` (default `~/.local/state/alh/worktrees`).
- **Configuration/management branch (`alh config ...`):** starts with the
  shared installer (`alh config install-open-code`); future
  providers/models/roles/compaction/doctor/diff/apply/TUI work is specified
  in `docs/tui-spec.md` with its TODO registry intact. It never executes
  sessions or mutates run state.
- **Benchmark/evaluator (separate):** `benchmark/evaluator/README.md`
  (Evaluator A draft; no real Docker build/run yet) and
  `docs/benchmark-protocol.md`.

The legacy external driver, FSM, Go Orchestrator, adapter, and brief are
retired (`843d707`); `docs/driver-design.md`, `docs/fsm-spec.md`, and
`docs/runtime-spec.md` are retained as historical references.

## Quick commands

```sh
export PATH="$HOME/.bun/bin:$HOME/.opencode/bin:$PATH"
bun test
bun run typecheck
python3 core/schemas/validate.py
bun src/cli.ts --help
bun src/cli.ts config install-open-code --dry-run
```

`python3 core/schemas/validate.py` passes with its builtin-subset fallback
when the Python `jsonschema` module is not installed.

Execution CLI examples:

```sh
bun src/cli.ts ledger start --run dev-0001 --goal "Describe the slice"
bun src/cli.ts gate run --run dev-0001 --command-id gate.dev \
  -- sh -c "python3 core/schemas/validate.py && bun test && bun run typecheck"
bun src/cli.ts gate verify --seal <path> --log <path>
bun src/cli.ts land --run dev-0001 --task T-1 --base <commit> \
  --seal <path> --message "feat: describe the change"
bun src/cli.ts ledger finish --run dev-0001 --outcome done
```

Native commands print pretty JSON and exit 0 when the command completes (the
domain outcome is inside the JSON); usage/runtime errors go to stderr with
exit 1, and unknown commands exit 2. `gate run`, `land`, and `publish`
require an active run; `publish` takes `--to <branch> --commit <landedCommit>`.

## Store

`<git-common-dir>/alh` holds the v2 run ledger
(`<store>/runs/<id>/events.jsonl`, strictly validated events `run_started`,
`gate_sealed`, `landed`, `published`, `run_finished`) and content-addressed
artifacts. There is no FSM, replay, driver, or counters.

## Docs

- `docs/NEXT-SESSION.md` — current handoff.
- `docs/OPEN-DECISIONS.md` — decision log (D-30/D-31 current architecture).
- `docs/tui-spec.md` — management/configuration TUI spec (draft).
- `benchmark/evaluator/README.md` — Evaluator A draft.
- `dev/README.md` — dogfooding workflow.
- `dev/probes/0046-native-alh-smoke.md` — native smoke evidence.
- `core/README.md` — contracts and native prompt location note.
