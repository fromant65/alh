# Developing the harness with `alh`

Dogfooding workflow for slices in this repo. Execution uses the native
OpenCode agents (D-30/D-31/D-33/D-34) and the deterministic `alh` CLI; there
is no external driver, FSM, replay, or transition table.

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

## Config CLI and TUI (shipped subset through dev-0063)

`alh config` includes the external-configuration CLI (dev-0047 and follow-ups
dev-0054..dev-0063), backups store/restore, and the interactive config TUI
(dev-0049, selectors dev-0052, hardening dev-0061):

- `config install-open-code [--config <path>] [--core <dir>] [--dry-run]
  [--no-backup]` parses JSONC (comments/trailing commas; rewrites normalize to
  pretty JSON), requires `core/roles.yaml` and projects each homonymous role
  `model_ref` into the agent `model` fail-closed, emits hardened V2
  permissions (secret `read`/`edit` denies with `.env.example` exceptions,
  `external_directory` ask+denies, git commit/push shell rules per role),
  merges idempotently preserving other keys/agents, removes legacy
  `harness-*`, never changes `default_agent` (`gentle-orchestrator`), backs up
  original bytes to the external store (`$XDG_STATE_HOME/alh/backups`, default
  `~/.local/state/alh/backups`), and writes atomically (temp+fsync+rename+dir
  fsync) preserving mode/symlink. The real global config was re-applied on
  2026-12-20 with projected models (orchestrator/architect deepseek;
  builder/verifier/researcher `strata/strata-qwen4-1m`) and hardened
  permissions; `default_agent` remains `gentle-orchestrator`. That install
  predates the 2026-12-28 prompt/workflow adjustments (dev-0065..dev-0068);
  re-run `alh config install-open-code` in a new session after merging to
  project the updated prompts.
- CLI keeps `roles|models|providers` read-only JSON, `validate`, and limited
  mutations `set-role`, `set-model` (`compaction`, ordered `fallbacks`,
  including empty via `--fallbacks ""` or `--clear-fallbacks`),
  `set-provider-enabled` for `core/{roles,models,providers}.yaml`.
  Validation checks YAML/shape/ids/refs, active bounds/`catalog.active_default`,
  `fallbacks` (empty valid), `compaction` against selectable
  `policies/profiles.yaml` values when present, `defaults.tier_provider`, and
  emits non-blocking warnings `model.cloud_fallback_egress` and
  `roles.disabled_provider`. No-op mutations validate and fail on a broken
  config.
- `alh config backups list [--core <dir>] [--all]` and `alh config backups
  restore <id> [--core <dir> | --config <path>] [--dry-run] [--no-backup]`
  manage backups outside the repo; restore validates candidates (semantic
  cross-validation for core, valid JSON object for OpenCode config), shows a
  unified diff for core (JSON contents/diff suppressed), creates a safety
  backup unless `--no-backup`, and preserves/recreates mode. Backups use
  collision-safe ids and `.json` sidecar metadata, preserving original
  bytes/mode; the legacy `*.bak-pre-alh-*` pattern stays in `.gitignore`.
- Both CLI and TUI use surgical YAML edits preserving untouched
  bytes/comments/ordering/newlines, candidate validation, unified diff
  preview, explicit confirmation before write (CLI `--dry-run`/`--no-backup`;
  TUI staged changed-field edits + Preview + `y`), sha256 hashes, external
  backups, and atomic durable writes preserving mode/symlink. CLI mutations
  reject duplicate flags and accept `--flag=value`/`--`-leading values via
  lookahead unless a known option/terminator. The TUI restores terminal state
  on signals (`SIGINT`/`SIGTERM`/`SIGHUP`), uses preview CAS
  (`expectedBeforeSha256`), a stateful ESC parser with 25ms lone-ESC timeout,
  small-screen windowing, control/ESC sanitization and wide/combining width
  measurement, always includes `unprofiled`, preserves an invalid stored role
  tier unless deliberately cycled, and handles Error→Validate→ESC. No
  free-text input fields exist in the config TUI.
- Editing `core/roles.yaml` does not rewrite already-installed agents; re-run
  `install-open-code` to project updated role models. Config commands never
  execute sessions or touch run state.
- The permission profile is policy, not a sandbox: `shell` runs with host
  authority and can bypass `read`/`edit` denies. The generated secret/
  external_directory/git-shell rules reduce risk but do not isolate the host.
- Covered by `tests/config-cli.test.ts`, `tests/config-tui.test.ts`,
  `tests/config-backups.test.ts`, `tests/config-validation.test.ts`,
  `tests/config-yaml-edge.test.ts`, `tests/tui-robustness.test.ts`, and
  `tests/opencode-install.test.ts`; the full suite is **445 tests across 19
  files**. Doctor, `models.lock`/override provenance, catalog refresh,
  provider health/preflight, multi-file apply/locks/GC/CAS/crash recovery,
  active-session coordination, credentials UX, compaction/profile policy
  editing, charter/skill/permission edit boundaries, a separate `alh-tui`
  app, and a per-project test glob override for the gate remain pending per
  `docs/tui-spec.md` / D-33.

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
  projected from the role `model_ref` (`core/roles.yaml`). Builders return a
  `docs` handoff field and choose the strongest applicable evidence for the
  task category.
- **Verifier** (`alh-verifier`): optional read-only second clean-context
  review for high-risk slices; can re-derive gate evidence with
  `alh gate verify` and checks affected docs for accuracy when behavior,
  workflow, configuration, or decisions changed. Its verdict is binding for
  that evidence.

## Native prompt/workflow adjustments (dev-0065..dev-0068)

- **dev-0065 (`b889c37`)** documentation closure in `orchestrator.md`,
  `docs` handoff field in `builder.md`, affected-docs check in `verifier.md`.
- **dev-0066 (`5f0b285`)** quality-oriented tool-selection process guidance in
  all five prompts (task-category reasoning, quality over token cost, request
  permission for extra tools/MCPs when materially useful; no fixed recipe).
- **dev-0067 (`7b72418`)** orchestrator context discipline for bounded shell
  output/scoped diffs + measurement protocol in
  `dev/probes/0067-orchestrator-shell-context.md`.
- **dev-0068 (`5be2acb`)** safe parallel delegation (one writer per file/path;
  read-only subagents concurrently when independent; concurrent builders only
  for independent tasks with disjoint allowed paths and no shared mutable
  state/resources; otherwise serialize).
- Gates: `python3 core/schemas/validate.py`, `bun test` (**445 tests pass** /
  0 fail, 19 files, 6360 expect calls), and `bun run typecheck` passed; all
  slices committed and ledgers finished `done`.

## What we do not skip

- Self-contained briefs with explicit allowed paths.
- Test-first with observed RED.
- Documentation closure before finishing: affected docs updated/verified or
  `docs: not required` with a reason; no invented decisions.
- Gate evidence sealed in the ledger, never self-certified by the worker.
- Orchestrator owns git; workers never commit.

## Known limitations (accepted for now)

- A timed-out gate uses `spawnSync` and may kill only the direct child
  process, not descendants; timeout seals `invalid`, so no false proof is
  kept. Timeout is opt-in via `--timeout-ms`.
- Seal JSON is still written with a plain write (not temp+rename+fsync) in
  `sealGate`; a crash mid-write leaves an unreadable artifact, which
  readers/verifiers reject. Backups/config writes/gate logs/artifacts are
  durable, but the seal file itself is not yet atomic.
- Gate refs accumulate one per distinct tree and are never evicted; a future
  `alh gc` will be needed once the store grows. Backup retention/GC is also
  open (`TODO-TUI-04`).
- **Real installer was re-applied on 2026-12-20:** `~/.config/opencode/opencode.json`
  now contains projected role models (`alh-orchestrator`/`alh-architect`
  → `opencode-go/deepseek-v4.1-flash`; builder/verifier/researcher →
  `strata/strata-qwen4-1m`) and hardened rules, with an external backup.
  Remember that those role defaults pin local Strata models for
  builder/verifier/researcher; edit `core/roles.yaml` and re-run
  `alh config install-open-code` to switch them (e.g. to Muse). That install
  predates the 2026-12-28 prompt/workflow adjustments (dev-0065..dev-0068):
  re-run `alh config install-open-code` in a new session after merging to
  project the updated prompts.
- The shell-context measurement protocol is prepared in
  `dev/probes/0067-orchestrator-shell-context.md`; before/after real-session
  measurement awaits the prompt reinstall/new sessions.
- The real native smoke (`dev/probes/0046-native-alh-smoke.md`) predates the
  audit remediation and has not yet exercised clarify/`question`, `land`/
  `publish`, or the orchestrator calling `alh` CLI tools directly; those CLI
  commands are covered by tests. A re-smoke is pending.
- Evaluator A tests are direct/fake only; no real Docker build/run has
  exercised the root entrypoint + non-root child command identity + hidden
  source permissions path (T08/T09/T10/T11/T30 draft).
- Per-project test glob override for the gate is a future decision; current
  test-file hashing uses broad built-in multi-language patterns.
- `python3 core/schemas/validate.py` uses its builtin-subset fallback while
  the Python `jsonschema` module is absent (format/unsupported keywords are
  not enforced).
- TUI interactive flows are covered by app/fake-stream tests and limited
  manual PTY smokes, not an exhaustive automated PTY suite.
