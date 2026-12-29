# Developing the harness with `alh`

Dogfooding workflow for slices in this repo. Execution uses the native
OpenCode agents (D-30/D-31/D-33/D-34/D-35/D-36/D-37/D-38/D-39/D-40) and the deterministic
`alh` CLI; there is no external driver, FSM, replay, or transition table.

## Flow

1. **Brief** — write `dev/tasks/<id>-<slug>.md` with goal, verified context,
   scope (allowed paths), non-goals, acceptance, and commands.
2. **Worker** — one clean-context worker (for example the `alh-builder`
   subagent) receives the brief and implements the slice test-first. Workers
   never commit or push.
3. **Handoff** — the worker returns a structured handoff: status, files
   changed, observed RED/GREEN evidence, commands run, docs (`updated` with
   paths or `not required` with reason), risks. `status=done` means ready for
   the gate, not verified.
4. **Start run** — from the repo:

   ```sh
   alh ledger start --run dev-NNNN --goal "..."
   ```

5. **Gate** — run and seal the slice checks:

   ```sh
   alh gate run --run dev-NNNN --command-id gate.dev -- \
     sh -c "python3 core/schemas/validate.py && bun test && bun run typecheck"
   ```

   The gate child environment is filtered to the safe base names, curated
   toolchain variables, and explicit `--allow-env <name[,name...]>` (or
   `ALH_GATE_ENV_ALLOW`). If a check needs another variable, allow only that
   name; never pass secrets. The orchestrator prompt requires asking the user
   via `question` before adding `--allow-env`.

6. **Verify seal against the commit** — after the gate passes, commit with a
   conventional message and compare the seal `tree_hash` with the git tree of
   the commit (`git rev-parse HEAD^{tree}`); the gated tree and the committed
   tree must match, otherwise re-run the gate. Optionally re-derive the sealed
   hashes with:

   ```sh
   alh gate verify --seal <path> --log <path>
   ```

   `gate verify` checks `tree`, `test_files`, `env`, `cache_key`, `log`, and
   `pinned`, and returns `valid: true` only when all integrity checks pass and
   `result === "pass"`. v1 seals are legacy read-only and verify as
   `valid: false`/`legacy: true`; `land`/`publish` reject them.

7. **Finish run** —

   ```sh
   alh ledger finish --run dev-NNNN --outcome done
   ```

8. **Land/publish (only when explicitly requested)** — `alh land --run <id>
   --task <task-id> --base <commit> --seal <path> --message <msg>` verifies
   the v2 seal chain (pinned tree, hashes, ArtifactStore, matching passing
   `gate_sealed` event), enforces a safe `taskId`, lands into
   `alh/integration` (post-gate required if the merge changes the tree),
   stores unique post-gate logs/seals in ArtifactStore and updates
   `refs/alh/landing/<task>` only after success. `alh publish --run <id> --to
   <branch> --commit <landedCommit>` requires the commit to be landed in that
   run with matching pinned tree/evidence and reachable from
   `alh/integration`; `land`/`publish` accept paired
   `--post-gate-command`/`--post-gate-command-id` and optional
   `--post-gate-timeout-ms`. The run lock is held across side effect + append.
   Never publish without an explicit user request.

## CLI and ledger behavior

- Native commands print pretty JSON to stdout and exit 0 when the command
  completes; the domain outcome (for example a gate `pass`/`fail`/`invalid`)
  is inside the JSON. Usage/runtime errors go to stderr with exit 1; unknown
  commands or subcommands (including `config`/`config backups`) exit 2 with
  usage. Duplicate flags are rejected; `--flag=value` and values starting with
  `--` (when not another known option or the terminator) are accepted via
  lookahead. `USAGE` documents all real flags. `alh log --run <id>` fails on a
  missing/corrupt run and validates the ledger before printing.
- `gate run`, `land`, and `publish` require an active run: `run_started`
  first and no `run_finished`. The per-run lock is held across their side
  effect and event append.
- `gate run` pins the tree at `refs/alh/gates/<tree>`, seals modules with
  **GateSeal v2** (`command`, `exit_code`, `signal`, `started_at`, `ended_at`,
  sorted `env_allow`, strict hash formats), and records `tree_hash`,
  multi-language `test_files_hash`, `env_hash` (detected toolchains + all
  root/nested known lockfiles + allowlisted env values), and `cache_key`. It
  filters the child environment to base names + curated toolchain vars +
  explicit allow-by-name; all passed values are hashed and no secrets are
  inherited. It stores the log (kind `log`) and seal (kind `evidence`) in
  ArtifactStore with producer `alh-gate`, and appends `gate_sealed` with
  `seal_ref`/`log_ref`. Tree changes during execution, timeout, signal, spawn
  error, or pin failure seal `invalid` (no seal if the tree cannot be pinned).
- `gate verify` re-derives tree, test_files, env, cache_key, log, and pinned
  hashes from the seal, log, and worktree; `valid` requires integrity_ok and
  `result === "pass"`.
- `land` verifies the seal is v2, passing, recorded in the run ledger and
  artifact store, and matches pinned tree/hashes; strict `taskId`; integration
  merges use post-gate when the merged tree differs; unique post-gate
  logs/seals go to ArtifactStore and optional refs are recorded in
  `landed`/`published`. `publish` verifies the commit is landed in the run,
  tree/evidence are valid and reachable from `alh/integration` (library
  `publish()` also checks ancestry), and supports `update-ref` CAS, `ff-merge`
  on a clean checked-out target, or merge in a disposable worktree with
  post-gate.
- Ledger v2 (`v: 2`) events are `run_started`, `gate_sealed`, `landed`,
  `published`, and `run_finished`, validated strictly (`src/ledger/log.ts`).
  Each append takes the per-run lock, re-reads the ledger, enforces lifecycle
  (`run_started` first, no events after `run_finished`), validates
  `run_id`/timestamps, and writes O_APPEND + fsync. There are no FSM states,
  counters, or replay.
- ArtifactStore (`artifact://sha256/<hex>` + sidecar) verifies blob size and
  SHA-256 in `stat()`/`get()`, and `putBytes()` verifies an existing blob
  instead of accepting corruption. Store: `<git-common-dir>/alh` (runs under
  `runs/<id>/events.jsonl`, content-addressed artifacts under the same store).
  Gate refs live at `refs/alh/gates/<tree>`; integration branch is
  `alh/integration`; landing refs are `refs/alh/landing/<task>`; worktrees use
  `ALH_WORKTREE_ROOT` or `$XDG_STATE_HOME/alh/worktrees` (default
  `~/.local/state/alh/worktrees`).
- Tooling cleanup: `ajv` was removed from `package.json`/lock, `benchmark` is
  included in `tsconfig.json`, and `.gitignore` covers `__pycache__/`/`*.pyc`
  (tracked bytecode removed).

## Config CLI and TUI (shipped subset through dev-0101)

`alh config` includes the external-configuration CLI (dev-0047 and follow-ups
dev-0054..dev-0063), external backups store/restore, the interactive config
TUI (dev-0049, selectors dev-0052, hardening dev-0061), harness profiles
(dev-0075..dev-0078, D-35; renamed `deep`/`batch` + per-role `prompt_addenda`
and batch methodology dev-0094..dev-0097, D-38; third profile `multi-session`
dev-0099..dev-0101, D-40), read-only Roles info and
model discovery option A (dev-0080..dev-0084, D-36), and audit remediation
(dev-0086..dev-0092, D-37):

- `config install-open-code [--config <path>] [--core <dir>] [--dry-run]
  [--no-backup]` requires `core/roles.yaml` and `core/profiles.yaml`
  (fail-closed) and projects the active profile's `models.<role>` (fallback to
  the homonymous role `model_ref`) into each agent `model`, plus each
  `prompt_addenda` entry only to its matching installed `alh-*` agent (`deep`
  has none; `batch` declares orchestrator/builder/verifier/researcher = 4;
  `multi-session` declares only the orchestrator addendum; legacy profile IDs
  and legacy `orchestrator_prompt_addendum` are rejected; validation messages
  list `expected deep, batch, multi-session`, CLI/management/installer list
  `deep, batch, or multi-session`).
  It parses JSONC
  (comments/trailing commas; rewrites normalize to pretty JSON), emits
  hardened V2 permissions (secret `read`/`edit` denies with `.env.example`
  exceptions, `external_directory` ask+denies, git commit/push shell rules
  per role), merges idempotently preserving other keys/agents, removes legacy
  `harness-*`, never changes `default_agent` (`gentle-orchestrator`), backs up
  original bytes to the external store (`$XDG_STATE_HOME/alh/backups`,
  default `~/.local/state/alh/backups`; `--no-backup` skips), and writes
  atomically (temp+fsync+rename+dir fsync, preserving mode/symlink). The real
  global config was re-applied on 2026-12-20 with projected models/permissions
  and on 2026-12-28 for dev-0065..dev-0068 prompts (external backup; dry-run
  afterward `changed:false`). The 2026-12-29 dry-run after dev-0075..dev-0078
  reported `changed:false` against the old `sequential` seed, before the audit
  and D-38 changes. No real install was performed after D-35..D-40;
  after D-38/D-40's `deep`/`batch`/`multi-session` profiles and prompts/addenda
  the real config needs an explicit reinstall (not performed), with
  confirmation, a new session, and manual local model reload. `default_agent`
  remains `gentle-orchestrator`.
- Read-only CLI: `alh config roles|models|providers|profiles [--core <dir>]`
  prints `{coreDir, path, document}` (raw parsed YAML; `models` stays raw
  `models.yaml`); `config resolved-models` prints lock state/freshness, merged
  model view with origin/provenance, and lock provider status when valid. Roles
  are managed via CLI (`config roles`, `set-role`); the TUI Roles screen is
  strictly read-only informational (active profile from `core/profiles.yaml`,
  all 10 roles with tier/active markers, effective model
  `profile models[role] ?? roles.yaml model_ref`, and `purpose`; missing/empty
  tier renders `(none)`, invalid stored tiers stay raw, no role editing/model
  picker/tier cycle/active toggle/staged edits/previews).
- Harness profiles: `core/profiles.yaml` defines `deep` (versioned default),
  `batch` and `multi-session` with `active` and per-role models for all 10
  catalog roles (fallback `core/roles.yaml`); legacy IDs
  `sequential`/`parallel` are rejected without aliases. `multi-session` uses
  the same role mapping as `batch` (workers `builder`/`verifier`/`researcher`/
  `builder-cleanup`/`builder-test-author` → `strata/strata-qwen4-256k-p4`;
  `orchestrator`/`architect`/`verifier-structural`/`verifier-security`/
  `verifier-plan-review` → `opencode-go/deepseek-v4.1-flash`). Optional
  per-profile `prompt_addenda` is a map
  role→path relative to core under `opencode/`, restricted to the 5 installed
  agent roles (`orchestrator`, `builder`, `verifier`, `researcher`,
  `architect`); catalog roles without an installed agent are rejected, legacy
  `orchestrator_prompt_addendum` is rejected with a migration hint, and paths
  reject absolute/`..`/NUL/backslash/trailing slash/`opencode/` itself/
  directories while requiring existing readable non-empty regular files.
  `deep` declares no addenda; `batch` declares four
  (`batch-{orchestrator,builder,verifier,researcher}.md`); `multi-session`
  declares only `multi-session-orchestrator.md` on the orchestrator (strictly
  sequential intra-session, shared `p4-256k` slots across sessions/projects,
  distinct projects/worktrees, base check cadence; no batch addenda). CLI
  `config profiles`, `set-profile <deep|batch|multi-session>`,
  `set-profile-model <deep|batch|multi-session>`, and TUI Profiles
  (`Profiles (3)`) list/edit active and role models using single-file CAS,
  backup, and atomic writes only to `core/profiles.yaml`; the TUI has no
  addenda editing (unused `addendum` field removed) and lists all three
  profiles. Selecting a profile or model does not load/unload models and needs
  `install-open-code` + a new session (local reload manual). Local checkout
  state: `core/profiles.yaml` migrated adding `multi-session` while preserving
  `active: batch` and its models (`active: batch` differs from the versioned
  default `active: deep`); local `core/models.yaml` remains dirty/untouched
  (Muse changes; sha256 `a34b770407892a2d3ff440cc9f8dd48532181c3167561a81baef6a5b404d17d4`).
  No real install after D-35..D-40. `multi-session` limits: global profile (no
  per-session/project selection; no mixing `deep` 1M and `p4-256k` on the same
  GPU), no enforcement/count of 4 sessions or project isolation (operator
  convention; 2–3 active sessions recommended, 4th slot headroom), no
  FSM/state/cross-session locks/scheduler; it is for developer concurrency, not
  throughput. Engine findings (2026-12-29): original `p4-256k` config optimal
  (4 slots, 256k, spec 3, `--mtp on`, `--batch-mtp off`, `--kv-resident 32768`,
  expert cache auto, prefill 4096, vram reserve 512, vision on, effort high);
  ~180 t/s weighted; solo MTP median ~197–223 t/s; 2 concurrent ~148–150 t/s
  aggregate (~74–75/session); 3 concurrent ~189–190 t/s aggregate (~63/session);
  4-slot synthetic peak ~222 t/s but ~55–70/session; `--batch-mtp` costs
  10–20% at K≥2; 3@324k tradeoff not adopted; 2@512k discarded; engine flags
  unchanged.
- Explicit model discovery (D-36, option A): generated `<coreDir>/models.lock`
  is JSON v1, gitignored (`core/models.lock` in `.gitignore`, not versioned),
  and only written by `alh config refresh-models [--core <dir>] [--dry-run]`
  or the TUI's confirmed actions; `core/models.yaml` remains the
  overrides/facts/curation source. Lock states `missing`/`ok`/`stale` (7-day
  threshold from provider `fetched_at`, fallback `generated_at`,
  informational)/`corrupt`/`unreadable` are informational only, never
  validation findings or TUI errors; missing/corrupt locks are ignored
  (discovered-only refs then fail as unknown) and stale facts stay usable.
  A valid lock's enabled-provider discovered models are merged after
  configured entries in file order (configured entries from disabled/unknown
  providers are still included; discovered-only from disabled/unknown
  providers are excluded), sorted by canonical id, marked `[discovered]`,
  selectable in Profiles, and valid refs without writing overrides; per-field
  precedence is configured `override` > lock `provider_catalog`/`snapshot` >
  legacy configured group > `unknown`.
  `refresh-models` is explicit only (no load/unload/inference; GETs/configured
  CLI only; disabled providers skipped with no requests/env reads; atomic lock
  write without backup; errors sanitized/bounded; prior lock preserved on
  provider error; exit 0 with `ok:false` on provider errors, usage/IO/parse
  exit 1). Catalog discovery validates `discovery.catalog.url` as HTTP(S)
  without embedded credentials and `discovery.catalog.snapshot` as a path
  confined inside core (no absolute/NUL/traversal/symlink escape). Adapters:
  `opencode-go` CLI `opencode models` + public catalog/snapshot fallback;
  `strata` direct-only (`:8080` `/v1/models` physical observations, never proxy
  `:8090`/`/props`/`/metrics`); `llama` `/v1/models` while sleeping (observed
  IDs/status/positive `n_ctx`/image vision only); `deepseek` disabled skip or
  env auth in memory (`auth_missing`/`auth_failed` sanitized). The pinned
  snapshot `core/catalog/go.catalog.json` is updated separately by atomic
  UTF-8 `scripts/refresh-catalog.py` (`--check` rejects corrupt/non-object
  snapshots with exit 1), not by `refresh-models`.
- TUI is cache-only on open/navigation (reads `roles/models/providers/
  profiles.yaml` + `models.lock`, no network/CLI/models); only explicit
  confirmed `Refresh models from providers` (Models) and `Check providers`
  (Providers) call injected `refreshModels` (pending shows `Refreshing
  models...` and ignores keys other than `q`/Ctrl-C, both quit; completion
  reloads/summarizes; enabled cloud error/partial/auth failures show
  `CLOUD PROVIDER ERROR <id>: ...`; skipped/disabled cloud not an error, local
  errors distinct). Models edit uses selector-only Compaction picker and
  ordered Fallbacks checklist; Fallbacks and Profiles picker use the merged
  model list above (configured entries including disabled providers, then
  discovered-only from enabled providers in a valid lock, marked
  `[discovered]`); empty fallbacks apply cleanly. Profiles (`Profiles (3)`)
  lists `deep`/`batch`/`multi-session` and edits active/models only; it has no
  addenda editing and no addendum field.
- CLI validation checks structural YAML/shape/ids/refs/active bounds,
  `fallbacks` (empty valid), `compaction` against selectable
  `policies/profiles.yaml` values when present, `catalog.active_default`,
  `defaults.tier_provider`, and `profiles.yaml` (required `deep`/`batch`/
  `multi-session`, legacy `sequential`/`parallel` rejected, invalid/legacy
  `active` reports `expected deep, batch, multi-session`, active, 10-role
  model refs,
  `prompt_addenda` map keys only the 5 installed agent roles, paths relative
  under `opencode/` with trailing slash/directories/absolute/`..`/NUL/
  backslash/`opencode/` itself rejected and files existing/readable regular/
  non-empty; legacy `orchestrator_prompt_addendum` rejected with migrate-to-
  `prompt_addenda` error); discovered-only refs from a valid enabled-provider lock are
  valid in validate, mutation candidates, and restore candidates. Combination
  warnings `model.cloud_fallback_egress`, `roles.disabled_provider`,
  `profiles.incompatible_local_profiles`, `profiles.unknown_inference_profile`
  were removed and no lock/provider warnings were added; lock state is never
  a finding. The `provider.cloud_egress` mutation warning for enabling a cloud
  provider remains.
- Backups: `alh config backups list [--core <dir>] [--all]`; `alh config
  backups restore <id> [--core <dir> | --config <path>] [--dry-run]
  [--no-backup]` validates candidates (semantic cross-validation for core;
  JSON/JSONC plain object via `Bun.JSONC.parse` for `--config`, restoring
  exact bytes), shows a unified diff for core (JSON config contents/diff
  suppressed), creates a safety backup unless `--no-backup`, preserves/
  recreates mode, and rejects corrupt/traversing/scope-mismatched backups.
  `config backups` with no subcommand prints usage to stderr and exits 2.
- Both CLI and TUI use surgical YAML edits preserving untouched bytes/
  comments/ordering/newlines, candidate validation (including no-op
  mutations), unified diff, explicit confirmation (`--dry-run`/`--no-backup`;
  TUI staged changed-field edits + Preview + `y`), sha256 hashes, external
  backups, and atomic durable writes preserving mode/symlink. Temp files open
  at a restrictive mode (`mode & 0o600`) before the exact final mode is
  applied. CLI rejects duplicate flags and accepts `--flag=value`/`--`-
  leading values via lookahead unless a known option/terminator. TUI preview
  CAS (`expectedBeforeSha256`), signal restore (`SIGINT`/`SIGTERM`/`SIGHUP`),
  bounded stateful ESC/CSI/SSO/OSC parsing (OSC aborts on C0 controls like
  Ctrl-C; oversized incomplete sequences discarded; 25ms lone-ESC timeout),
  small-screen windowing on Home/Roles/Edit, missing tier `(none)` / invalid
  tier raw, control/ESC sanitization, wide/combining widths, and
  Error→Validate→ESC. No free-text input fields exist in the config TUI.
- Editing `core/roles.yaml` or `core/profiles.yaml` does not rewrite
  already-installed agents; re-run `install-open-code` to project updated
  models/addenda. Config commands never execute sessions or touch run state.
- The permission profile is policy, not a sandbox: `shell` runs with host
  authority and can bypass `read`/`edit` denies. The generated secret/
  external_directory/git-shell rules reduce risk but do not isolate the host.
- Covered by `tests/config-cli.test.ts`, `tests/config-tui.test.ts`,
  `tests/config-backups.test.ts`, `tests/config-validation.test.ts`,
  `tests/config-yaml-edge.test.ts`, `tests/models-lock.test.ts`,
  `tests/model-discovery.test.ts`, `tests/model-discovery-http.test.ts`,
  `tests/config-refresh-models.test.ts`, `tests/tui-robustness.test.ts`, and
  `tests/opencode-install.test.ts` with fixtures decoupled from mutable
  `core/` (dev-0090); the full suite is **602 tests across 23 files** (9323
  expect calls), typecheck clean, and `python3 core/schemas/validate.py` reports
  7 valid / 5 invalid / 0 unexpected / 12 total (builtin-subset fallback).
  Doctor, dated override provenance/formats, full config schemas/validator,
  provider health/preflight, multi-file apply/locks/GC/crash recovery,
  active-session coordination, credentials UX, compaction/profile policy
  editing, charter/skill/permission edit boundaries, a separate `alh-tui`
  app, and per-project gate test globs remain pending per `docs/tui-spec.md`
  / D-37/D-38/D-39/D-40.

### Deep/batch profile closure (dev-0094..dev-0097, D-38)

- **dev-0094 (`ab5e724`)** `refactor(config): rename harness profiles to deep and batch` — canonical IDs `deep`/`batch`, old `sequential`/`parallel` rejected with no aliases across validation, installer, CLI, management, TUI, fixtures, and docs-in-code (`batch-orchestrator.md` renamed).
- **dev-0095 (`2e7fb6b`)** `feat(config): support per-role prompt addenda` — `prompt_addenda` map replaces legacy `orchestrator_prompt_addendum` (explicit migration error), 5 installed-agent role keys only, strict relative path/file validation under `opencode/`, installer appends each addendum only to its matching `alh-*` agent; TUI drops the unused addendum field; `deep` none, `batch` four.
- **dev-0096 (`c2bdb3e`)** `feat(agents): add batch workflow prompt addenda` — short batch addenda for orchestrator/builder/verifier/researcher (research once + surgical briefs, right-sized change+tests tasks, grouped tiny same-file fixes, disjoint batches with serial fallback, focused builder tests only with cheap scoped typecheck, one full `alh gate run` per batch at close, integrated verifier with task→files map + seal/log, targeted fix on gate failure, TDD RED→GREEN, cross-worker review, brief-ready researcher package); minimal base orchestrator/builder alignment so check cadence/scope follow the active profile/addendum; security/tool-selection/context/docs sections preserved; no FSM/state.
- **dev-0097** documentation closure + D-38 (this slice; docs-only; commit pending at writing). Task brief: `dev/tasks/0097-docs-deep-batch.md`.
- Historical note: dev-0075..dev-0079 built the original D-35 `sequential`/`parallel` profiles and dev-0077 (`a0ebb52`) added the `orchestrator_prompt_addendum`/`parallel-orchestrator.md` projection; D-38 renamed those paths/IDs and superseded that single-addendum design with per-role `prompt_addenda` (history preserved in `docs/OPEN-DECISIONS.md` D-35/D-38).

### Re-audit fixes (dev-0098, D-39; historical)

- Fixed the `ProjectLock` mutual-exclusion race that failed the concurrent ledger test in re-audit: missing lock directories are no longer treated as expired, stale reclaim snapshots include directory identity (`dev`/`ino`/`mtimeMs`) + owner and re-verify before/after moving, the earliest live queue ticket owns create/reclaim, and `release` refuses to move a successor lock. Added concurrent stale-reclaim ledger coverage and repeated stress runs.
- Historical validation message at that time reported `(expected deep, batch)` for invalid/legacy `active` values; D-40 extends it to `(expected deep, batch, multi-session)`.
- `prompt_addenda` validation and installer reject symlink escapes outside canonical `coreDir/opencode/` while allowing internal symlinks.
- `scripts/refresh-catalog.py` preserves the existing target mode or applies umask on new atomic files.
- Historical verification (dev-0098, superseded by the 602/9323/23 suite after D-40): 592 tests / 0 fail / 9075 expect calls / 23 files; typecheck clean; schema validate 7/5/0/12; `config validate --core core` ok; no real install/probes/Docker.

### Multi-session profile closure (dev-0099..dev-0101, D-40)

- **dev-0099 (`f2d304b`)** `feat(config): add multi-session harness profile` — `HARNESS_PROFILE_IDS` gains `multi-session`; validation/installer/management/CLI/usage accept the third ID and list `expected deep, batch, multi-session` / `deep, batch, or multi-session`; `core/profiles.yaml` and fixtures add `multi-session` with the same model mapping as `batch`; TUI lists three profiles (`Profiles (3)`); tests cover selection/models/rejection of legacy IDs.
- **dev-0100 (`154ac6e`)** `feat(agents): add multi-session orchestrator addendum` — adds short `core/opencode/profiles/multi-session-orchestrator.md` (precedence, strictly sequential intra-session, shared `p4-256k` slots, distinct projects/worktrees, base check cadence) and sets `prompt_addenda.orchestrator` only on `multi-session`; `core/opencode/orchestrator.md` base unchanged; projection/content/install/idempotency tests.
- **dev-0101** documentation closure + D-40 (docs-only; commit pending at writing). Task brief: `dev/tasks/0101-docs-multi-session.md`.
- **Final verification (dev-0101):** 602 tests / 0 fail / 9323 expect calls / 23 files; typecheck clean; schema validate 7 valid / 5 invalid / 0 unexpected / 12 total; `config validate --core core` `ok:true` with 0 findings; temp-target installer verification for `active: multi-session` (validation ok, dry-run `changed:true`/`createdConfig:false` without writing, temp write `--no-backup`: only `alh-orchestrator` has `Multi-session orchestrator addendum`, other four agents base-only, models match `batch`, `default_agent` preserved); `git diff --check` clean. No real install/probes/Docker; local checkout `core/profiles.yaml` migrated adding `multi-session` preserving `active: batch`, `core/models.yaml` untouched (sha256 `a34b770407892a2d3ff440cc9f8dd48532181c3167561a81baef6a5b404d17d4`). Limits and experiment findings recorded in D-40/README.

## Roles

- **Orchestrator** (`alh-orchestrator`): clarifies genuine user decisions
  with native `question`, writes the brief, delegates through the `subagent`
  allowlist, inspects the builder's git diff/status and verifies evidence,
  closes documentation after verification (verify affected docs or dispatch a
  bounded docs update; never invent decisions), chooses tools/evidence by task
  category with quality over token cost, keeps shell output bounded, allows
  safe parallel delegation on independent/disjoint paths while serializing on
  overlap/shared state/uncertainty, owns conventional commits when the user
  asks (push/land/publish only on explicit request), and asks before allowing
  a missing gate env var by name. It does not edit files.
- **Worker** (`alh-builder`, plus read-only `alh-researcher`/`alh-architect`
  as needed): clean context per slice, scoped to allowed paths, test-first.
  The worker never commits or pushes. Installed agents get their `model`
  projected from the active profile in `core/profiles.yaml` (fallback role
  `model_ref` in `core/roles.yaml`). Builders return a `docs` handoff field
  and choose the strongest applicable evidence for the task category.
- **Verifier** (`alh-verifier`): optional read-only second clean-context
  review for high-risk slices; can re-derive gate evidence with
  `alh gate verify` and checks affected docs for accuracy when behavior,
  workflow, configuration, or decisions changed. Its verdict is binding for
  that evidence.

## Native prompt/workflow adjustments (dev-0065..dev-0068)

- **dev-0065 (`c6a87fd`)** documentation closure in `orchestrator.md`,
  `docs` handoff field in `builder.md`, affected-docs check in `verifier.md`.
- **dev-0066 (`5acf106`)** quality-oriented tool-selection process guidance in
  all five prompts (task-category reasoning, quality over token cost, request
  permission for extra tools/MCPs when materially useful; no fixed recipe).
- **dev-0067 (`689ce8e`)** orchestrator context discipline for bounded shell
  output/scoped diffs + measurement protocol in
  `dev/probes/0067-orchestrator-shell-context.md`.
- **dev-0068 (`553ba96`)** safe parallel delegation (one writer per file/path;
  read-only subagents concurrently when independent; concurrent builders only
  for independent tasks with disjoint allowed paths and no shared mutable
  state/resources; otherwise serialize).
- Gates (historical, at that time): `python3 core/schemas/validate.py`,
  `bun test` (**445 tests pass** / 0 fail, 19 files, 6360 expect calls), and
  `bun run typecheck` passed; all slices committed, ledgers finished `done`,
  merged to `master`, and the updated prompts were re-applied to the real
  OpenCode config on 2026-12-28.

## What we do not skip

- Self-contained briefs with explicit allowed paths.
- Test-first with observed RED.
- Documentation closure before finishing: affected docs updated/verified or
  `docs: not required` with a reason; no invented decisions.
- Gate evidence sealed in the ledger, never self-certified by the worker.
- Orchestrator owns git; workers never commit.

## Known limitations (accepted for now)

- The project-lock acquisition race (lock without `owner.json`, formerly
  accepted residual n-3) was fixed in dev-0098/D-39 with identity/owner
  verification, earliest-live-ticket ownership, and successor-safe release;
  see `dev/tasks/0098-reaudit-fixes.md`.
- Seal JSON is still written with a plain write (not temp+rename+fsync) in
  `sealGate`; a crash mid-write leaves an unreadable artifact, which
  readers/verifiers reject. Backups/config writes/gate logs/artifacts are
  durable, but the seal file itself is not yet atomic.
- Gate refs accumulate one per distinct tree and are never evicted; a future
  `alh gc` will be needed once the store grows. Backup retention/GC is also
  open (`TODO-TUI-04`).
- **Real installer was re-applied on 2026-12-20 and 2026-12-28:**
  `~/.config/opencode/opencode.json` contains the projected role models from
  the then-active config (`alh-orchestrator`/`alh-architect` →
  `opencode-go/deepseek-v4.1-flash`; builder/verifier/researcher →
  `strata/strata-qwen4-1m`), hardened rules, and the dev-0065..dev-0068
  prompts (external backup on each apply; dry-run afterward `changed:false`).
  The dry-run after dev-0075..dev-0078 reported `changed:false` against the old
  `sequential` seed, but no real install was performed after D-35..D-40.
  After D-38/D-40's `deep`/`batch`/`multi-session` profiles and prompts/addenda,
  the real config needs an explicit reinstall (not performed). Changing
  `core/profiles.yaml` (active profile/models), `core/roles.yaml`, or
  prompts/addenda requires `alh config install-open-code` in a new session with
  explicit confirmation. The `deep` defaults pin local Strata 1M models for
  builder/verifier/researcher (`batch` and `multi-session` use the p4-256k local
  profile; `multi-session` shares the 4 p4 slots across projects/worktrees
  sequentially per session, global profile without enforcement of 4 sessions);
  remember local reloads are manual and GPU/RAM are constrained. The local
  checkout migrated `core/profiles.yaml` adding `multi-session` while preserving
  `active: batch` and its models (versioned default `deep`); local
  `core/models.yaml` remains untouched.
- The shell-context measurement protocol is prepared in
  `dev/probes/0067-orchestrator-shell-context.md`; before/after real-session
  measurement awaits new sessions running with the updated prompts.
- The real native smoke (`dev/probes/0046-native-alh-smoke.md`) predates the
  audit remediation and has not yet exercised clarify/`question`, `land`/
  `publish`, or the orchestrator calling `alh` CLI tools directly; those CLI
  commands are covered by tests. A re-smoke is pending.
- Evaluator A tests are direct/fake only; no real Docker build/run has
  exercised the root entrypoint + non-root child command identity + hidden
  source permissions or dropped-capabilities ownership path (T08/T09/T10/
  T11/T30 draft). Audit hardening dev-0086 is covered by direct/fake tests
  only.
- Per-project test glob override for the gate is a future decision; current
  test-file hashing uses broad built-in multi-language patterns.
- `python3 core/schemas/validate.py` uses its builtin-subset fallback while
  the Python `jsonschema` module is absent (format/unsupported keywords are
  not enforced); all schema files are preflight-parsed in both paths.
- TUI interactive flows are covered by app/fake-stream tests and limited
  manual PTY smokes, not an exhaustive automated PTY suite; OSC/incomplete
  escape hardening is covered by parser/app tests, not across all terminal
  and keyboard variations.
