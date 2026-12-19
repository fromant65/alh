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
- **Configuration/management branch (`alh config ...`):** ships the shared
  installer (`alh config install-open-code`), the external-config CLI, and
  the interactive config TUI for `core/{roles,models,providers}.yaml`. The TUI
  and CLI coexist: `alh config tui` is interactive, while the CLI commands
  remain for scripts and agents.
  - interactive TUI: `alh config tui [--core <dir>]` requires a TTY. It uses
    raw mode + alternate screen with a pure ANSI renderer (no new deps, no
    network/local models); keys ↑/↓ or `j`/`k` move, Enter selects, Esc goes
    back, `y`/`n` confirm/cancel Preview, and `q`/Ctrl-C quits. There are no
    free-text input fields anywhere in the TUI. Screens: Home (core dir,
    validation summary, menu Roles/Models/Providers/Validate), Roles list +
    edit (model picker, tier cycle `lead`/`review`/`exec`, active toggle),
    Models list + edit (Compaction single-choice picker and Fallbacks ordered
    checklist, no inline text editors), Providers list + edit (`enabled`
    toggle, cloud egress warning), shared Preview (unified diff, scrolling,
    warnings), Validate (findings). The Compaction picker derives its options
    from the config data: if `policies/profiles.yaml` exists and parses,
    `unprofiled` first then selectable profile keys in file order (current
    core: `unprofiled`, `1m`, `p4-256k`; `seq-256k` is excluded), merged with
    distinct non-empty model `compaction` values and the current staged value
    and marked `(current)`; if the file is missing it falls back to model
    compaction values plus `unprofiled`. The Fallbacks checklist lists all
    models in configured order except the model itself, with `[ ] <id>` for
    unselected and `[<n>] <id>` (1-based staged position) for selected; Space
    toggles/renumbers, Enter accepts the staged list, Esc cancels without
    changing. An empty fallback selection can be staged but Preview & apply
    surfaces the existing `setModel` validation error (`--fallbacks requires
    at least one model id`) with no write/backup. Edits are staged; nothing is
    written until Preview + explicit `y` confirmation, then it reloads and
    shows status with the backup path. Terminal state/cursor/raw mode is
    restored on all paths; non-TTY errors with exit 1 and no escape output;
  - read-only JSON: `alh config roles|models|providers [--core <dir>]`;
  - validate: `alh config validate [--core <dir>]` returns
    `{ok, coreDir, files, findings}`, exit 0 when validation completes even if
    `ok:false` (covers YAML/shape/ids/references and active-role bounds; not
    charters/schemas/policies/permissions, health probes, or `models.lock`);
  - limited edits: `set-role` (`model_ref`, `tier`, `active`), `set-model`
    (`compaction`, ordered `fallbacks`), `set-provider-enabled` (`enabled`;
    enabling a cloud provider returns a non-blocking `provider.cloud_egress`
    warning). The TUI uses the same management/validation/diff layer for the
    same declared fields;
  - mutations edit only declared fields through surgical YAML edits that
    preserve untouched bytes/comments/ordering, re-validate the candidate
    before writing, print a unified line diff with sha256 before/after hashes,
    support `--dry-run` (no write/backup), back up original bytes to
    `<file>.bak-pre-alh-<timestamp>` by default (`--no-backup` skips), and
    write atomically preserving file mode. Unchanged values are a no-op.
    Config commands never execute sessions or touch run state; editing
    `roles.yaml` does not change installed native `alh-*` agents' model
    (they omit `model`/`steps`/`variant` and inherit the session model).
  - model registry includes `llama/muse-glimmer-1.5` (provider `llama`):
    local GPU-only `exec` model configured from observed `/v1/models` facts
    (tools/vision true, context 262144 configured, local zero cost);
    unknown `limits.output`/`json`/`reasoning` remain absent per D-07, and
    provider health/preflight is open `PV-3`. It is selectable via the CLI or
    the TUI model picker; no role default was changed and no local model was
    loaded during configuration.
  - still pending (open `TODO`/`ASSUMPTION` in `docs/tui-spec.md`): full
    config schemas/validator, `models.lock`/override provenance, doctor and
    provider health/preflight, catalog refresh, multi-file diff/apply with
    transactions/locks/CAS, active-session coordination, credentials UX,
    compaction/profile policy editing, charter/skill/permission edit
    boundaries, and a separate `alh-tui` app.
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
bun src/cli.ts config validate
bun src/cli.ts config roles
bun src/cli.ts config tui   # requires an interactive terminal (TTY)
bun src/cli.ts config set-provider-enabled <provider-id> --enabled true --dry-run
```

Config CLI commands accept `--core <dir>`/`--core=<dir>` (default repo `core`,
leading `~` expanded). Read-only commands print the parsed YAML document or
validation result without normalization. Mutations return JSON
`{changed, file, dryRun, diff, beforeSha256, afterSha256, backupPath?, warnings?}`
with a unified diff; usage/runtime errors go to stderr with exit 1 and do not
write or back up. The suite has 229 tests across 11 files, including
`tests/config-cli.test.ts` and `tests/config-tui.test.ts`.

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
- `docs/OPEN-DECISIONS.md` — decision log (D-30/D-31/D-32 current architecture).
- `docs/tui-spec.md` — management/configuration TUI spec (draft; config TUI MVP shipped).
- `benchmark/evaluator/README.md` — Evaluator A draft.
- `dev/README.md` — dogfooding workflow.
- `dev/probes/0046-native-alh-smoke.md` — native smoke evidence.
- `core/README.md` — contracts and native prompt location note.
