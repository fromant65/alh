# alh — native OpenCode orchestrator with deterministic execution evidence

`alh` is a native OpenCode coding harness (D-30/D-31; audit remediation D-33;
native workflow adjustments D-34; harness profiles D-35): agents coordinate and
implement work inside OpenCode, while a deterministic CLI records run evidence
(ledger, sealed gates, artifacts, landing).

## Architecture

Two separate branches plus the benchmark:

- **Execution branch (native agents + execution CLI):**
  - Native prompts in `core/opencode/*.md` (plus the parallel-profile addendum
    `core/opencode/profiles/parallel-orchestrator.md`, appended only when the
    active profile sets it). `alh config install-open-code` installs OpenCode V2
    `agents`: visible primary `alh-orchestrator` and hidden subagents
    `alh-builder`, `alh-verifier`, `alh-researcher`, `alh-architect`. Each
    agent's `model` is projected fail-closed from the active harness profile in
    `core/profiles.yaml` (`sequential` default; per-profile `models` map for all
    10 catalog roles, falling back to the homonymous role `model_ref` in
    `core/roles.yaml`; the installer requires valid `roles.yaml` and
    `profiles.yaml`; missing/invalid/duplicate roles or profiles, empty refs, or
    invalid addendum paths/files fail). Agents have no `steps`/`variant`; re-run
    `install-open-code` after changing `core/roles.yaml` or `core/profiles.yaml`
    to project new models or the parallel orchestrator addendum. The profile is
    chosen at load, not dynamically per task.
  - Generated agents carry ordered OpenCode V2 permission rules: secret
    `read`/`edit` denies (`.env*`, keys, ssh/aws/gnupg, credentials dotfiles)
    with `.env.example` exceptions (read for all agents; edit for builder
    only), `external_directory` ask plus denies for sensitive roots
    (`~/.ssh`, `~/.config/opencode`, `~/.aws`, `~/.gnupg`,
    `~/.local/state/alh/backups`), shell `git commit`/`git push` rules per role
    (orchestrator: commit allow, push deny; other agents: deny both), edit
    denies for orchestrator/verifier/researcher/architect, and architect
    `shell * deny`. Prompts include untrusted-input/prompt-injection guidance,
    quality-oriented tool selection (choose available tools/evidence by task
    category, optimize quality over token cost, request approval for extra
    tools/MCPs when materially useful), context discipline for bounded shell
    output in the orchestrator, an explicit documentation-closure stage with a
    builder handoff `docs` field, safe parallel delegation (read-only
    subagents concurrently when independent; multiple builders only for
    independent tasks with disjoint allowed paths and no shared mutable
    state/resources, otherwise serialize; one writer per file/path), the
    parallel-profile orchestrator addendum pushing smaller atomic tasks with
    bounded context and clean handoffs (sequential has no addendum),
    post-builder git inspection, and gate-env approval flow. C+ is policy, not
    a sandbox: `shell` runs with host authority and can bypass `read`/`edit`
    rules; permissions must not be presented as a security boundary.
  - Deterministic execution CLI (`src/cli.ts`, package/bin `alh`):
    `alh ledger start|finish`, `alh gate run|verify`,
    `alh artifact put|stat|get`, `alh land`, `alh publish`,
    `alh runs|log|status`. `gate run` accepts `--task`, `--timeout-ms`, and
    `--allow-env`; `land`/`publish` accept paired
    `--post-gate-command`/`--post-gate-command-id` and optional
    `--post-gate-timeout-ms`.
  - Store: `<git-common-dir>/alh`. Ledger v2 with per-run lock, re-read +
    fsync + lifecycle enforcement (`run_started` first, no events after
    `run_finished`), and strict `run_id`/timestamp validation. `GateSeal`
    version 2 records `command`, `exit_code`, `signal`, `started_at`,
    `ended_at`, sorted `env_allow`, and strict hash formats; v1 is read-only
    legacy and rejected by `land`/`publish`. `gate verify` returns
    `valid: true` only when integrity checks (including `pinned`) pass and
    `result: pass`; output exposes `version`, `integrity_ok`, `passed`,
    `result`, and `checks`. `gate run` filters the child environment to safe
    base names (`PATH`, `HOME`, `TMPDIR`, `LANG`, `LC_ALL`, `TZ`, `CI`,
    `NODE_ENV`, `BUN_ENV`) + curated toolchain vars + explicit
    `--allow-env`/`ALH_GATE_ENV_ALLOW`; every passed value is hashed and no
    secrets are inherited by default. `testFilesHash` covers common
    multi-language test dirs/patterns; `lockfilesHash` covers all root/nested
    known lockfiles; `env_hash` includes detected toolchain versions. `land`
    verifies the v2 seal chain against the pinned tree, hashes, ArtifactStore
    and run `gate_sealed` event, enforces strict `taskId`, updates
    `refs/alh/landing/<task>` only after success, stores unique post-gate
    logs/seals in ArtifactStore and records optional `post_gate_*_ref` in
    `landed`/`published`. `publish` requires the commit to be landed in the
    run with matching pinned tree/evidence and reachability from
    `alh/integration` (the library `publish()` also checks integration
    ancestry); the run lock is held across side effect + append.
  - Gate refs `refs/alh/gates/<tree>`, integration branch `alh/integration`,
    landing refs `refs/alh/landing/<task>`, worktree root
    `ALH_WORKTREE_ROOT` override or `$XDG_STATE_HOME/alh/worktrees` (default
    `~/.local/state/alh/worktrees`).
- **Configuration/management branch (`alh config ...`):** ships the shared
  installer (`alh config install-open-code`), the external-config CLI, and
  the interactive config TUI for `core/{roles,models,providers,profiles}.yaml`.
  The TUI and CLI coexist: `alh config tui` is interactive, while the CLI
  commands remain for scripts and agents.
  - Installer: `alh config install-open-code [--config <path>] [--core <dir>]
    [--dry-run] [--no-backup]`; target default
    `~/.config/opencode/opencode.json`, core default repo `core`. It parses
    existing JSONC (comments/trailing commas; rewrites normalize to pretty
    JSON), requires `core/roles.yaml` and `core/profiles.yaml`, resolves each
    agent `model` from the active profile's `models.<role>` (fallback role
    `model_ref`), appends `orchestrator_prompt_addendum` to the orchestrator
    `system` only when the active profile sets it (parallel), emits the
    hardened V2 permission rules above, merges idempotently preserving other
    top-level keys and existing agents, removes legacy managed `harness-*`
    entries, never changes `default_agent` (still `gentle-orchestrator`), backs
    up original bytes in the external backup store by default, and writes
    atomically (temp + fsync + rename + dir fsync) preserving mode and symlink
    target. `core/profiles.yaml` defines two fixed profiles (`sequential`,
    `parallel`), `active: sequential` by default, and configurable models for
    all 10 roles per profile; the sequential seed reproduces the current real
    config. The real `~/.config/opencode/opencode.json` was re-applied on
    2026-12-20 and again on 2026-12-28 to project the dev-0065..dev-0068
    prompt/workflow adjustments (backup in the external store); the read-only
    dry-run after dev-0075..dev-0078 (2026-12-29) reports `changed:false`, so no
    real config write was needed. Agents carry projected models
    (`alh-orchestrator`/`alh-architect` → `opencode-go/deepseek-v4.1-flash`;
    builder/verifier/researcher → `strata/strata-qwen4-1m` in sequential) and
    hardened permissions; `default_agent` remains `gentle-orchestrator`.
  - Interactive TUI: `alh config tui [--core <dir>]` requires a TTY. It uses
    raw mode + alternate screen with a pure ANSI renderer (no new deps, no
    network/local models); keys ↑/↓ or `j`/`k` move, Enter selects, Esc goes
    back, `y`/`n` confirm/cancel Preview, and `q`/Ctrl-C quits. There are no
    free-text input fields anywhere in the TUI. Screens: Home (core dir,
    validation summary, menu Roles/Models/Profiles/Providers/Validate), Roles
    list + edit (model picker, tier cycle `lead`/`review`/`exec`, active
    toggle), Models list + edit (Compaction single-choice picker and Fallbacks
    ordered checklist), Profiles list + edit (active marker, derived local
    inference profile, Set active, and a model picker per each of the 10
    catalog roles; edits `core/profiles.yaml` only, with a reminder to run
    `alh config install-open-code` and open a new session and that local model
    reloads are manual), Providers list + edit (`enabled` toggle, cloud egress
    warning), shared Preview (unified diff, scrolling, warnings), Validate
    (findings), and an Error screen (Error → Validate → Esc returns to Error).
    The Compaction picker derives its options from config data: `unprofiled`
    is always included first; if `policies/profiles.yaml` exists and parses,
    selectable profile keys follow in file order (current core:
    `unprofiled`, `1m`, `p4-256k`; `seq-256k` excluded), merged with distinct
    non-empty model `compaction` values and the current staged value and marked
    `(current)`. The Fallbacks checklist lists all models in configured order
    except the model itself, with `[ ] <id>` for unselected and `[<n>] <id>`
    (1-based staged position) for selected; Space toggles/renumbers, Enter
    accepts the staged list, Esc cancels without changing. Empty fallbacks are
    valid and settable (an empty checklist applies cleanly). Edits are staged;
    only changed fields are sent on preview/apply; Preview + explicit `y`
    confirmation writes, then reloads and shows status with the backup path.
    Preview apply uses compare-and-swap (`expectedBeforeSha256`): if the target
    changed since preview, the apply is rejected without write/backup and the
    preview is pruned. SIGINT/SIGTERM/SIGHUP restore the terminal and clean
    listeners; the stateful ESC parser buffers split escape sequences with a
    25ms lone-ESC timeout; Home/Edit screens window small terminals; an invalid
    stored role tier is preserved raw unless deliberately cycled; the renderer
    sanitizes control/ESC bytes and accounts for wide/combining character
    widths. Terminal state/cursor/raw mode is restored on all paths; non-TTY
    errors with exit 1 and no escape output;
  - read-only JSON: `alh config roles|models|providers|profiles [--core <dir>]`;
  - validate: `alh config validate [--core <dir>]` returns
    `{ok, coreDir, files, findings}`, exit 0 when validation completes even if
    `ok:false`. It checks YAML/shape/ids/references/active-role bounds,
    `fallbacks` (including empty `[]`) and `compaction` against selectable
    `policies/profiles.yaml` values when present, `catalog.active_default`,
    `defaults.tier_provider`, and emits non-blocking warnings
    `model.cloud_fallback_egress` (local/internal model with cloud/external
    fallback) and `roles.disabled_provider` (active role using a disabled
    provider). It validates `profiles.yaml` too: required `sequential` and
    `parallel`, valid `active`, known role/model refs for all 10 roles,
    safe/non-empty `orchestrator_prompt_addendum` under `opencode/`, derived
    local inference profile compatibility (rejects mixing `1m`/`p4-256k` in one
    harness profile and unselectable/unknown profiles from `models.yaml`
    `profile` fields). Not covered: full facts/limits/capabilities/cost validation,
    charters/schemas/policies/permissions, health probes, or `models.lock`;
  - limited edits: `set-role` (`model_ref`, `tier`, `active`), `set-model`
    (`compaction`, ordered `fallbacks`; `fallbacks: []` is settable via
    `--fallbacks ""` or `--clear-fallbacks`; CSV list otherwise),
    `set-provider-enabled` (`enabled`; enabling a cloud provider returns a
    non-blocking `provider.cloud_egress` warning), `set-profile
    <sequential|parallel>` (active profile), and `set-profile-model
    <sequential|parallel> <role-id> --model <ref>` (per-profile role model).
    The TUI uses the same management/validation/diff layer for the same
    declared fields;
  - mutations edit only declared fields through surgical YAML edits that
    preserve untouched bytes/comments/ordering/newlines, re-validate the
    candidate (including no-op mutations, which still fail on a broken config)
    before writing, print a unified line diff with sha256 before/after hashes,
    support `--dry-run` (no write/backup), reject duplicate flags, accept
    `--flag=value` and `--`-leading values via lookahead unless the token is a
    known option/terminator, and write atomically (temp + fsync + rename + dir
    fsync) preserving file mode and symlink targets. Backups live outside the
    repo in `$XDG_STATE_HOME/alh/backups` (default
    `~/.local/state/alh/backups`), keyed by canonical target path, with
    collision-safe ids, JSON sidecar metadata, and original bytes/mode;
    `--no-backup` skips them. `.gitignore` keeps the legacy
    `*.bak-pre-alh-*` pattern. Config commands never execute sessions or touch
    run state; editing `core/roles.yaml` or `core/profiles.yaml` does not
    rewrite already-installed agents or the OpenCode config, but re-running
    `install-open-code` projects the updated roles/models/addendum. Selecting
    the parallel profile or a different local model does not load/unload
    models; the operator must load the matching local inference profile
    (switching 1M ↔ p4-256k observed ~60–80 s reload) and start a new session;
  - backups: `alh config backups list [--core <dir>] [--all]` lists core
    targets by default or all backups with `--all`; `alh config backups restore
    <id> [--core <dir> | --config <path>] [--dry-run] [--no-backup]` validates
    the restored candidate (semantic cross-validation for core files; valid
    JSON object for the OpenCode config), shows a unified diff for core files
    (JSON config contents/diff are suppressed), creates a safety backup unless
    `--no-backup`, preserves/restores mode, and rejects corrupt, traversing, or
    scope-mismatched backups;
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
    transactions/locks/GC/crash recovery, active-session coordination,
    credentials UX, compaction/profile policy editing, charter/skill/permission
    edit boundaries, per-project test glob override, and a separate `alh-tui`
    app.
- **Benchmark/evaluator (separate):** `benchmark/evaluator/README.md`
  (Evaluator A draft with integrity baseline, hidden-source protection,
  non-root gate commands, stdout results without `/output`, timeout cleanup,
  bounded tmpfs, symlink-preserving copy and snapshot exclusions; tests are
  direct/fake only, no real Docker build/run yet) and
  `docs/benchmark-protocol.md` (native H/B1/B0/B2/B3 arms post-D-30).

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
bun src/cli.ts config set-model <model-id> --clear-fallbacks --dry-run
bun src/cli.ts config profiles
bun src/cli.ts config set-profile parallel --dry-run
bun src/cli.ts config set-profile-model parallel builder --model strata/strata-qwen4-256k-p4 --dry-run
bun src/cli.ts config backups list
```

Config CLI commands accept `--core <dir>`/`--core=<dir>` (default repo `core`,
leading `~` expanded). Read-only commands print the parsed YAML document or
validation result without normalization. Mutations return JSON
`{changed, file, dryRun, diff, beforeSha256, afterSha256, backupPath?, warnings?}`
with a unified diff; usage/runtime errors go to stderr with exit 1 and do not
write or back up; unknown `config`/`backups` subcommands exit 2 with usage;
duplicate flags are rejected. The suite has 466 tests across 19 files
(6934 expect calls), including `tests/config-cli.test.ts`,
`tests/config-tui.test.ts`, `tests/config-backups.test.ts`,
`tests/config-validation.test.ts`, `tests/tui-robustness.test.ts`, and
`tests/opencode-install.test.ts`.

`python3 core/schemas/validate.py` passes with its builtin-subset fallback
when the Python `jsonschema` module is not installed.

Execution CLI examples:

```sh
bun src/cli.ts ledger start --run dev-0001 --goal "Describe the slice"
bun src/cli.ts gate run --run dev-0001 --command-id gate.dev \
  --allow-env SOME_TOOLCHAIN_VAR -- \
  sh -c "python3 core/schemas/validate.py && bun test && bun run typecheck"
bun src/cli.ts gate verify --seal <path> --log <path>
bun src/cli.ts land --run dev-0001 --task T-1 --base <commit> \
  --seal <path> --message "feat: describe the change"
bun src/cli.ts publish --run dev-0001 --to integration --commit <landedCommit>
bun src/cli.ts ledger finish --run dev-0001 --outcome done
```

Native commands print pretty JSON and exit 0 when the command completes (the
domain outcome is inside the JSON); usage/runtime errors go to stderr with
exit 1, and unknown commands/subcommands exit 2. Duplicate flags are rejected;
`--flag=value` and `--`-leading values (when not another known option or the
terminator) are accepted. `alh log --run <id>` fails on a missing or corrupt run
and validates the ledger before printing. `gate run`, `land`, and `publish`
require an active run; `publish` takes `--to <branch> --commit <landedCommit>`.
`ArtifactStore.stat`/`put` verify blob size and SHA-256 against the ref/sidecar
and reject corrupt existing blobs. `ajv` was removed from package/lock,
`benchmark` is included in tsconfig, and `.gitignore` covers
`__pycache__/`/`*.pyc` (tracked bytecode removed).

## Store

`<git-common-dir>/alh` holds the v2 run ledger
(`<store>/runs/<id>/events.jsonl`, strictly validated events `run_started`,
`gate_sealed`, `landed`, `published`, `run_finished`; per-run lock, re-read +
fsync, no events after finish) and content-addressed artifacts
(`artifact://sha256/<hex>` with verified sidecars). There is no FSM, replay,
driver, or counters.

## Docs

- `docs/NEXT-SESSION.md` — current handoff.
- `docs/OPEN-DECISIONS.md` — decision log (D-30/D-31/D-32/D-33 architecture,
  audit remediation, D-34 native workflow adjustments, and D-35 harness
  profiles).
- `docs/tui-spec.md` — management/configuration TUI spec (draft; config TUI MVP
  shipped, registry/TODO intact).
- `benchmark/evaluator/README.md` — Evaluator A draft.
- `dev/README.md` — dogfooding workflow.
- `dev/probes/0046-native-alh-smoke.md` — native smoke evidence.
- `dev/probes/0067-orchestrator-shell-context.md` — shell-context
  before/after measurement protocol.
- `core/README.md` — contracts and native prompt location note.
