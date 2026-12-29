# alh — native OpenCode orchestrator with deterministic execution evidence

`alh` is a native OpenCode coding harness (D-30/D-31; audit remediation D-33;
native workflow adjustments D-34; harness profiles D-35, renamed `deep`/`batch`
plus per-role `prompt_addenda` and batch methodology D-38; read-only roles info
and model discovery D-36; final audit remediation D-37; re-audit lock/validation
fixes D-39; third `multi-session` profile D-40, dev-0099 `f2d304b`/dev-0100
`154ac6e`, docs closure dev-0101): agents coordinate and implement work inside
OpenCode, while a deterministic CLI records run evidence (ledger, sealed
gates, artifacts, landing).

## Architecture

Two separate branches plus the benchmark:

- **Execution branch (native agents + execution CLI):**
  - Native prompts in `core/opencode/*.md` plus optional per-role addenda in
    `core/opencode/profiles/batch-{orchestrator,builder,verifier,researcher}.md`
    and `core/opencode/profiles/multi-session-orchestrator.md`
    (each addendum is appended only to its matching `alh-*` agent when the
    active profile sets `prompt_addenda`: `deep` none, `batch` four,
    `multi-session` orchestrator only).
    `alh config install-open-code` installs OpenCode V2
    `agents`: visible primary `alh-orchestrator` and hidden subagents
    `alh-builder`, `alh-verifier`, `alh-researcher`, `alh-architect`. Each
    agent's `model` is projected fail-closed from the active harness profile in
    `core/profiles.yaml` (`deep` default; per-profile `models` map for all
    10 catalog roles, falling back to the homonymous role `model_ref` in
    `core/roles.yaml`; the installer requires valid `roles.yaml` and
    `profiles.yaml` with required `deep`/`batch`/`multi-session`; legacy
    profile IDs, missing/invalid/duplicate roles or profiles, empty refs,
    legacy `orchestrator_prompt_addendum`, invalid `prompt_addenda` role keys
    or paths/files fail). Agents have no
    `steps`/`variant`; re-run `install-open-code` after changing
    `core/roles.yaml` or `core/profiles.yaml` to project new models or per-role
    addenda. The profile is chosen at load, not dynamically per task.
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
    state/resources, otherwise serialize; one writer per file/path), the batch
    profile addenda (research once and surgical briefs with minimal builder
    context; right-sized tasks fitting 256k with change+tests together and tiny
    same-file fixes grouped; disjoint-path batches with serial fallback for
    small/overlapping/stateful/dependent work; builders run focused area tests
    only and no full suite; one full `alh gate run` per batch at close after
    combined-diff review; integrated `alh-verifier` receives the task→files map
    plus gate seal/log; gate failure dispatches one targeted fix, not a batch
    redo), base orchestrator/builder prompts deferring check cadence/scope to
    the active profile/addendum, post-builder git inspection, and gate-env
    approval flow. `deep` has no addenda and runs the base prompts;
    `multi-session` uses the `batch` model mapping and a single orchestrator
    addendum (`multi-session-orchestrator.md`): precedence over base delegation
    rules, strictly sequential intra-session work (at most one active
    subagent/local agent, never parallel builders/local agents within a
    session), other sessions/projects share the same 4 `p4-256k` slots (no
    exclusive engine capacity assumed; bounded tasks and finish verification/gate
    before the next task), distinct projects/worktrees per session (never two
    sessions on the same working tree), and base check cadence (no
    single-gate-per-batch rule). There is no new FSM/state machinery. The
    `multi-session` profile is global to the OpenCode config: no per-session/
    per-project profile selection and no mixing `deep` 1M with `p4-256k` on the
    same GPU; the harness does not enforce/count 4 sessions or validate project
    isolation (operator convention; 2–3 active sessions recommended, the 4th
    slot is headroom); no cross-session locks/scheduler. Local Qwen4/Strata
    experiment findings (2026-12-29): the original `p4-256k` config is optimal
    (4 slots, 256k, spec 3, `--mtp on`, `--batch-mtp off`, `--kv-resident
    32768`, expert cache auto, prefill 4096, vram reserve 512, vision on,
    effort high); ~180 t/s weighted, solo MTP median ~197–223 t/s, 2 concurrent
    ~148–150 t/s aggregate (~74–75/session), 3 concurrent ~189–190 t/s
    aggregate (~63/session), 4-slot synthetic peak ~222 t/s but ~55–70/session;
    `--batch-mtp` costs 10–20% at K≥2; `--kv-resident 32768` is the right
    default (48k/64k within noise, 128k clearly worse; does not free pinned
    RAM); 3@324k is a valid ~3–5% throughput tradeoff for +26% context but not
    adopted; 2@512k is discarded (conversation-cache thrashing at K=3).
    `multi-session` is for developer concurrency (reviewing/deciding while other
    sessions progress), not token throughput; engine flags unchanged. C+ is policy, not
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
    known lockfiles; `env_hash` includes detected toolchain versions. `gate
    run` executes the command in a detached process group and kills the whole
    group with `SIGKILL` on timeout/best-effort cleanup; timeout, signal, or
    spawn failure seals `invalid`. `gate verify` wraps repository/hash
    computations so missing trees return structured `valid: false` JSON.
    `land` rejects option-like `baseCommit` values, resolves them to a full
    commit OID via `--end-of-options` before lock/worktree side effects, and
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
  installer (`alh config install-open-code`), the external-config CLI, the
  interactive config TUI for `core/{roles,models,providers,profiles}.yaml`,
  and the generated model-discovery cache (`<coreDir>/models.lock`, JSON v1,
  ignored in the repo via `core/models.lock`). The TUI and CLI coexist:
  `alh config tui` is interactive, while the CLI commands remain for scripts
  and agents. The TUI Roles screen is strictly read-only informational (D-36);
  model discovery is explicit (`alh config refresh-models`) and cache-only on
  TUI open/navigation.
  - Installer: `alh config install-open-code [--config <path>] [--core <dir>]
    [--dry-run] [--no-backup]`; target default
    `~/.config/opencode/opencode.json`, core default repo `core`. It parses
    existing JSONC (comments/trailing commas; rewrites normalize to pretty
    JSON), requires `core/roles.yaml` and `core/profiles.yaml`, resolves each
    agent `model` from the active profile's `models.<role>` (fallback role
    `model_ref`), appends each `prompt_addenda` entry only to its matching
    installed `alh-*` agent's `system` (`deep` has no addenda; `batch` declares
    four; `multi-session` declares only the orchestrator addendum), emits the
    hardened V2 permission rules above, merges idempotently
    preserving other top-level keys and existing agents, removes legacy managed
    `harness-*` entries, never changes `default_agent` (still
    `gentle-orchestrator`), backs up original bytes in the external backup
    store by default, and writes atomically (temp + fsync + rename + dir fsync)
    preserving mode and symlink target. `core/profiles.yaml` defines three fixed
    profiles (`deep`, `batch`, `multi-session`) with `active: deep` by default
    and configurable models for all 10 roles per profile (`batch` and
    `multi-session` use the same role mapping: workers `builder`, `verifier`,
    `researcher`, `builder-cleanup`, `builder-test-author` →
    `strata/strata-qwen4-256k-p4`; `orchestrator`, `architect`,
    `verifier-structural`, `verifier-security`, `verifier-plan-review` →
    `opencode-go/deepseek-v4.1-flash`); `prompt_addenda` is an optional
    per-profile map restricted to the five installed agent roles (`orchestrator`,
    `builder`, `verifier`, `researcher`, `architect`), with paths relative under
    `opencode/` (absolute/`..`/NUL/backslash/trailing slash/`opencode/` itself/
    directories rejected; files must exist, be readable regular files, and be
    non-empty). Legacy `orchestrator_prompt_addendum` is explicitly rejected in
    validation and the installer with a migrate-to-`prompt_addenda` error;
    validation lists `expected deep, batch, multi-session` and
    installer/management/CLI list `deep, batch, or multi-session`.
    The real `~/.config/opencode/opencode.json` was re-applied on
    2026-12-20 and again on 2026-12-28 to project the dev-0065..dev-0068
    prompt/workflow adjustments (backup in the external store); the read-only
    dry-run after dev-0075..dev-0078 (2026-12-29) reported `changed:false`
    against the old `sequential` seed before the audit and D-38 changes. No
    real install/re-apply has been performed after D-35..D-40;
    changing the active profile, models, roles, prompts, or addenda still
    requires `install-open-code` in a new session with explicit confirmation
    (after D-38/D-40 profiles/prompts require an explicit reinstall, not
    performed). The local checkout `core/profiles.yaml` was migrated adding
    `multi-session` while preserving `active: batch` and its models; local
    `core/models.yaml` remains untouched (sha256
    `a34b770407892a2d3ff440cc9f8dd48532181c3167561a81baef6a5b404d17d4`).
    Agents carry projected models
    (`alh-orchestrator`/`alh-architect` → `opencode-go/deepseek-v4.1-flash`;
    builder/verifier/researcher → `strata/strata-qwen4-1m` in `deep` or
    `strata/strata-qwen4-256k-p4` in `batch`/`multi-session`) and
    hardened permissions; `default_agent` remains `gentle-orchestrator`.
  - Interactive TUI: `alh config tui [--core <dir>]` requires a TTY. It uses
    raw mode + alternate screen with a pure ANSI renderer (no new deps). Open
    and navigation are cache-only: they never touch the network, provider CLIs,
    or local models; only the explicit confirmed refresh actions do. Keys ↑/↓
    or `j`/`k` move, Enter selects, Esc goes back, `y`/`n` confirm/cancel
    Preview or refresh confirmation, and `q`/Ctrl-C quits. There are no
    free-text input fields anywhere in the TUI. Screens: Home (core dir,
    validation summary, menu Roles/Models/Profiles/Providers/Validate), Roles
    (strictly read-only informational, D-36: active profile from
    `core/profiles.yaml`, all 10 catalog roles with tier/active markers
    (missing/empty tier renders `(none)`, never a fabricated `lead`; invalid
    stored tiers stay raw), effective model `profile models[role] ?? roles.yaml
    model_ref`, and purpose description; missing/invalid active profiles show
    raw/`unknown` without crashing and validation findings stay in Validate;
    no role edit screen/model picker/tier cycle/active toggle/staged edits),
    Models (lock status line `models.lock: <status> — <info>`; merged model
    list: configured entries in file order (including configured entries from
    disabled providers) then discovered-only entries from enabled providers in
    a valid lock sorted by canonical id, with `[override]`/`[discovered]`/
    `[override+discovered]` markers; configured models keep Model edit with
    Compaction single-choice picker and Fallbacks ordered checklist,
    discovered-only models open a read-only detail with origin, provider,
    locality/data class, unset compaction/fallbacks,
    facts/provenance/unknown/runtime and refresh hint; selectable
    `Refresh models from providers` confirmation action), Profiles list + edit
    (`Profiles (3)`: lists `deep`/`batch`/`multi-session` with the active
    marker, derived local inference profile, Set active, and a model picker
    per each of the 10 catalog roles
    using the merged model list with `[discovered]` markers; edits
    `core/profiles.yaml` active/models only, with no addenda editing and no
    addendum field in the TUI; reminder to run `alh config install-open-code`
    and open a new session and that local model reloads are manual), Providers list + edit (per-provider discovery
    status/source/timestamps/errors/observations, `enabled` toggle, cloud
    egress warning, and selectable `Check providers` confirmation action;
    enabled cloud providers `opencode-go`/`deepseek` in error/partial/auth
    failure show an error-styled `CLOUD PROVIDER ERROR <id>: ...` notice and
    refresh status echo, while skipped/disabled cloud is not an error and
    local errors stay distinct; pending refresh ignores keys other than
    `q`/Ctrl-C, both quit), shared Preview (unified diff, scrolling,
    warnings), Validate (findings), and an Error screen (Error → Validate →
    Esc returns to Error). Roles remain manageable through the CLI (`config
    roles`, `set-role`); `core/roles.yaml` remains the role catalog/metadata
    and fallback.
    The Compaction picker derives its options from config data: `unprofiled`
    is always included first; if `policies/profiles.yaml` exists and parses,
    selectable profile keys follow in file order (current core:
    `unprofiled`, `1m`, `p4-256k`; `seq-256k` excluded), merged with distinct
    non-empty model `compaction` values and the current staged value and marked
    `(current)`. The Fallbacks checklist lists all merged models (configured
    entries in file order, including configured entries from disabled
    providers, then discovered-only entries from enabled providers in a valid
    lock) except the model itself, marking discovered-only entries
    `[discovered]`, with `[ ] <id>` for
    unselected and `[<n>] <id>` (1-based staged position) for selected; Space
    toggles/renumbers, Enter accepts the staged list, Esc cancels without
    changing. Empty fallbacks are valid and settable (an empty checklist
    applies cleanly). Edits are staged; only changed fields are sent on
    preview/apply; Preview + explicit `y` confirmation writes, then reloads and
    shows status with the backup path. Preview apply uses compare-and-swap
    (`expectedBeforeSha256`): if the target changed since preview, the apply is
    rejected without write/backup and the preview is pruned.
    SIGINT/SIGTERM/SIGHUP restore the terminal and clean listeners; the stateful
    ESC parser buffers split escape sequences with a 25ms lone-ESC timeout,
    bounds pending input, and aborts unterminated OSC on C0 controls other
    than BEL/ESC (so Ctrl-C is delivered); Home/Roles/Edit screens window
    small terminals; missing/empty role tier renders `(none)` (not a
    fabricated `lead`) and invalid stored tiers are shown raw in the read-only
    Roles list; the renderer sanitizes control/ESC
    bytes and accounts for wide/combining character widths. Terminal
    state/cursor/raw mode is restored on all paths; non-TTY errors with exit 1
    and no escape output;
  - Model discovery (D-36; dev-0081..dev-0084): generated
    `<coreDir>/models.lock` JSON v1 cache (repo `core/models.lock` ignored in
    `.gitignore`, not versioned; `core/models.yaml` remains the source of
    overrides/facts/curation). Lock states `missing`/`ok`/`stale` (7-day
    threshold based on provider `fetched_at`, fallback `generated_at`,
    informational)/`corrupt`/`unreadable` are informational only and never
    validation findings or TUI errors. A valid lock's enabled-provider
    discovered entries are merged after configured entries in file order
    (configured entries are kept even when their provider is disabled/unknown;
    discovered-only entries from disabled/unknown providers are excluded),
    sorted by canonical id; discovered-only models are selectable in Profiles
    and are valid refs without auto-writing `models.yaml` overrides. Per-field fact
    precedence: configured `override` > lock `provider_catalog`/`snapshot` >
    legacy configured group > `unknown`; discovered-only models inherit
    locality/data_class from provider policy, take display name from lock else
    `provider_model_id`, and invent no tier/compaction/fallbacks/facts. Read-only
    `alh config resolved-models [--core <dir>]` prints lock state/freshness,
    merged models with origin (`configured`/`discovered`/`merged`) and
    provenance, and lock provider status when valid; `config models` stays raw
    YAML. `alh config refresh-models [--core <dir>] [--dry-run]` is explicit
    only: probes enabled providers (no model load/unload or inference, GETs only
    for HTTP), atomically writes the lock without backup (no write on
    `--dry-run`), skips disabled providers with no requests/env reads, preserves
    prior lock models/`fetched_at`/observations on provider error, sanitizes and
    bounds errors (no secrets, raw bodies, or absolute paths), and exits 0 with
    `ok:false` on provider errors (usage/IO/parse errors exit 1). Adapters:
    `opencode-go` runs configured CLI `opencode models` (argv without shell,
    ~10 s timeout, kills timed-out children, `opencode-go/` prefix filter,
    dedupe/sort) plus public catalog `discovery.catalog.url` (validated as
    HTTP(S) without embedded credentials) with pinned snapshot fallback
    (`discovery.catalog.snapshot`, confined inside core — no absolute/NUL/
    traversal/symlink escape; `catalog/go.catalog.json`, `source: snapshot`;
    partial catalog info on live failure, still-listed CLI models without
    facts if both fail); `strata` uses `discovery.direct_only: true` to query only
    `direct_urls` (`:8080`), never `base_url`/origin proxy `:8090`, `/props`,
    `/metrics`, or model load, storing `/v1/models` IDs as physical engine
    `observations` in the lock (never selectable `models` or synthesized
    aliases; runtime observations attach only to matching configured
    `provider_model_id`s); `llama` GETs `/v1/models` even while sleeping and
    maps only observed IDs, `status.value` into lock `runtime.status`, positive
    `meta.n_ctx` into `limits.context`, and image input modalities into
    `capabilities.vision` (never `/props`); `deepseek` is skipped when disabled
    (no env reads/requests), and when enabled reads `auth.key_env` in memory
    only, reports sanitized `auth_missing`/`auth_failed` for missing env or
    401/403, and lists IDs with unknown facts. The pinned snapshot
    `core/catalog/go.catalog.json` is refreshed separately by atomic UTF-8
    `scripts/refresh-catalog.py` (`--check` rejects corrupt/non-object
    snapshots with exit 1); `refresh-models` does not rewrite it.
  - read-only JSON: `alh config roles|models|providers|profiles|resolved-models
    [--core <dir>]` (`models` stays raw YAML; `resolved-models` prints the
    merged configured + valid-lock view with lock state and provenance);
  - explicit discovery: `alh config refresh-models [--core <dir>] [--dry-run]`
    is the only provider-discovery command; it is never invoked by validation,
    `resolved-models`, or TUI open/navigation;
  - validate: `alh config validate [--core <dir>]` returns
    `{ok, coreDir, files, findings}`, exit 0 when validation completes even if
    `ok:false`. It checks structural YAML/shape/ids/references/active-role
    bounds, `fallbacks` (including empty `[]`) and `compaction` against
    selectable `policies/profiles.yaml` values when present,
    `catalog.active_default`, `defaults.tier_provider`; `profiles.yaml`
    requires `deep`, `batch` and `multi-session` (invalid/legacy `active`
    reports `expected deep, batch, multi-session`), valid `active`, known
    role/model refs for all
    10 roles, and (when present) a `prompt_addenda` map whose keys are only the
    five installed agent roles (`orchestrator`, `builder`, `verifier`,
    `researcher`, `architect`) and whose paths are relative under `opencode/`
    (no absolute/`..`/NUL/backslash/trailing slash/`opencode/` itself/
    directories) resolving to existing readable non-empty regular files; legacy
    `orchestrator_prompt_addendum` is rejected with a migration error.
    Discovered-only IDs from a valid lock for enabled providers
    are valid refs alongside configured models in validate, mutation candidate
    validation, and restore candidate validation; stale lock facts remain
    usable and missing/corrupt/unreadable locks are ignored (discovered-only
    refs then fail as unknown). Lock/provider state is never a finding and
    combination warnings were removed (`roles.disabled_provider`,
    `model.cloud_fallback_egress`, `profiles.incompatible_local_profiles`,
    `profiles.unknown_inference_profile`); no lock/provider warnings were
    added. Not covered: full facts/limits/capabilities/cost validation,
    charters/schemas/policies/permissions, or health probes;
  - limited edits: `set-role` (`model_ref`, `tier`, `active`; CLI only, the
    TUI Roles screen is read-only), `set-model` (`compaction`, ordered
    `fallbacks`; `fallbacks: []` is settable via `--fallbacks ""` or
    `--clear-fallbacks`; CSV list otherwise), `set-provider-enabled`
    (`enabled`; enabling a cloud provider returns a non-blocking
    `provider.cloud_egress` mutation warning), `set-profile
    <deep|batch|multi-session>` (active profile), and `set-profile-model
    <deep|batch|multi-session> <role-id> --model <ref>` (per-profile role model;
    model refs may be configured or discovered-only from a valid lock).
    The TUI uses the same management/validation/diff layer for model/provider/
    profile declared fields; Roles is informational only;
  - mutations edit only declared fields through surgical YAML edits that
    preserve untouched bytes/comments/ordering/newlines, re-validate the
    candidate (including no-op mutations, which still fail on a broken config)
    before writing, print a unified line diff with sha256 before/after hashes,
    support `--dry-run` (no write/backup), reject duplicate flags, accept
    `--flag=value` and `--`-leading values via lookahead unless the token is a
    known option/terminator, and write atomically (temp + fsync + rename + dir
    fsync) preserving file mode and symlink targets; temp files open at a
    restrictive `mode & 0o600` before the exact final mode is applied. Backups live outside the
    repo in `$XDG_STATE_HOME/alh/backups` (default
    `~/.local/state/alh/backups`), keyed by canonical target path, with
    collision-safe ids, JSON sidecar metadata, and original bytes/mode;
    `--no-backup` skips them. `.gitignore` keeps the legacy
    `*.bak-pre-alh-*` pattern. Config commands never execute sessions or touch
    run state; editing `core/roles.yaml` or `core/profiles.yaml` does not
    rewrite already-installed agents or the OpenCode config, but re-running
    `install-open-code` projects the updated roles/models/addenda. Selecting
    the `deep`, `batch` or `multi-session` profile or a different local model
    does not load/unload models; the operator must load the matching local
    inference profile (switching 1M ↔ p4-256k observed ~60–80 s reload) and
    start a new session;
  - backups: `alh config backups list [--core <dir>] [--all]` lists core
    targets by default or all backups with `--all`; `alh config backups restore
    <id> [--core <dir> | --config <path>] [--dry-run] [--no-backup]` validates
    the restored candidate (semantic cross-validation for core files; valid
    JSON/JSONC object via `Bun.JSONC.parse` for the OpenCode config, restored
    byte-for-byte), shows a unified diff for core files
    (JSON config contents/diff are suppressed), creates a safety backup unless
    `--no-backup`, preserves/restores mode, and rejects corrupt, traversing, or
    scope-mismatched backups;
  - model registry includes `llama/muse-glimmer-1.5` (provider `llama`):
    local GPU-only `exec` model configured from observed `/v1/models` facts
    (tools/vision true, context 262144 configured, local zero cost);
    unknown `limits.output`/`json`/`reasoning` remain absent per D-07, and
    provider health/preflight is open `PV-3`. It is selectable via the CLI or
    the TUI Profiles model picker (and via a valid lock when discovered); no
    role default was changed and no local model was loaded during
    configuration.
  - still pending (open `TODO`/`ASSUMPTION` in `docs/tui-spec.md`): full config
    schemas/validator and dated override format/provenance, doctor and provider
    health/preflight, multi-file diff/apply with transactions/locks/GC/crash
    recovery, active-session coordination, credentials UX, compaction/profile
    policy editing, charter/skill/permission edit boundaries, per-project test
    glob override, local inference profile launcher/restart TODOs, and a
    separate `alh-tui` app. `models.lock` format/location/source semantics and
    the explicit catalog-refresh flow shipped (D-36); the repo lock is ignored,
    so a fresh clone needs `alh config refresh-models` or `models.yaml`
    overrides for discovered-only models, and real provider/model probes were
    not run (discovery verification uses injected/fake dependencies).
- **Benchmark/evaluator (separate):** `benchmark/evaluator/README.md`
  (Evaluator A draft with integrity baseline, hidden-source protection,
  non-root gate commands, stdout results without `/output`, timeout cleanup,
  bounded tmpfs, symlink-preserving copy and snapshot exclusions; audit
  hardening dev-0086: post-order workspace ownership under dropped caps,
  structured `gate: fail` + `integrity_violations` for hidden-target
  collisions, bounded/truncated command output with marker, stricter
  `baseCommit`/image/`container_user` validation, and
  `pyproject.toml`/`setup.cfg` test-infra coverage; tests are direct/fake
  only, no real Docker build/run yet) and
  `docs/benchmark-protocol.md` (native H/B1/B0/B2/B3 arms post-D-30).

The legacy external driver, FSM, Go Orchestrator, adapter, and brief are
retired (`205de63`); `docs/driver-design.md`, `docs/fsm-spec.md`, and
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
bun src/cli.ts config resolved-models
bun src/cli.ts config refresh-models --dry-run   # explicit discovery; writes core/models.lock (ignored) without --dry-run
bun src/cli.ts config tui   # requires an interactive terminal (TTY)
bun src/cli.ts config set-provider-enabled <provider-id> --enabled true --dry-run
bun src/cli.ts config set-model <model-id> --clear-fallbacks --dry-run
bun src/cli.ts config profiles   # lists deep, batch, multi-session
bun src/cli.ts config set-profile batch --dry-run
bun src/cli.ts config set-profile-model batch builder --model strata/strata-qwen4-256k-p4 --dry-run
bun src/cli.ts config backups list
```

Config CLI commands accept `--core <dir>`/`--core=<dir>` (default repo `core`,
leading `~` expanded). Read-only commands print the parsed YAML document or
validation result without normalization. Mutations return JSON
`{changed, file, dryRun, diff, beforeSha256, afterSha256, backupPath?, warnings?}`
with a unified diff; usage/runtime errors go to stderr with exit 1 and do not
write or back up; unknown `config`/`backups` subcommands (and `config backups`
with no subcommand) exit 2 with usage; duplicate flags are rejected. The suite
has 602 tests across 23 files (9323 expect calls), including
`tests/config-cli.test.ts`,
`tests/config-tui.test.ts`, `tests/config-backups.test.ts`,
`tests/config-validation.test.ts`, `tests/models-lock.test.ts`,
`tests/model-discovery.test.ts`, `tests/model-discovery-http.test.ts`,
`tests/config-refresh-models.test.ts`, `tests/tui-robustness.test.ts`, and
`tests/opencode-install.test.ts`.

`python3 core/schemas/validate.py` passes with its builtin-subset fallback
when the Python `jsonschema` module is not installed (7 valid, 5 invalid,
0 unexpected, 12 total); both paths preflight every schema JSON file
(including `decisions.v1.json`), and the fallback translates ECMA-262 `$`
anchors to `\Z` so trailing newlines are rejected.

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
  audit remediation, D-34 native workflow adjustments, D-35 harness profiles,
  D-36 read-only Roles info + model discovery option A, D-37 final audit
  remediation closure, D-38 `deep`/`batch` rename, per-role `prompt_addenda`,
  and batch methodology, D-39 re-audit lock/validation fixes, and D-40 third
  `multi-session` profile/limits/experiment findings). Recent slices:
  dev-0099 `f2d304b` `feat(config): add multi-session harness profile`;
  dev-0100 `154ac6e` `feat(agents): add multi-session orchestrator addendum`;
  dev-0101 docs closure + D-40 (pending at writing).
- `docs/tui-spec.md` — management/configuration TUI spec (draft; config TUI MVP
  and model discovery shipped, registry/TODO updated).
- `benchmark/evaluator/README.md` — Evaluator A draft.
- `dev/README.md` — dogfooding workflow.
- `dev/probes/0046-native-alh-smoke.md` — native smoke evidence.
- `dev/probes/0067-orchestrator-shell-context.md` — shell-context
  before/after measurement protocol.
- `core/README.md` — contracts and native prompt location note.
