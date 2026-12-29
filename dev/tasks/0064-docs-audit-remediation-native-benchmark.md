# Task 0064 — Documentation update for audit remediation, config/TUI/evidence and native benchmark

## Goal

Update all active documentation to match the shipped audit remediation
(dev-0054..dev-0063) and the 8 user decisions from the audit review, including
the native post-D-30 benchmark arm definitions and Evaluator A hardening.
Docs-only slice: do not change code, tests, `core/**` YAML/prompts, package
files, or run the real installer.

Work ONLY in the linked worktree `/tmp/opencode/alh-audit-fixes`
(branch `fix/audit-20261219`). The main worktree's dirty `core/models.yaml` is
user-owned; never touch it or the main worktree.

## Verified current state (HEAD before docs: `99528c6`)

- Tests: **441 pass, 0 fail** (`bun test`, 19 files, 6255 expect calls);
  `bun run typecheck` clean (`src`, `tests`, `benchmark` included);
  `python3 core/schemas/validate.py` passes with builtin-subset fallback
  (`jsonschema` Python module unavailable). Do not claim otherwise.
- Remediation slices/commits all gated+verified+kicked dev ledgers done:
  - dev-0054 `d5231df` fix(config): harden surgical YAML edits and decouple test fixtures
  - dev-0055 `743c8da` fix(gate): harden seals, verification, and env hashing
  - dev-0056 `40f3fa5` fix(ledger): serialize run writes and harden locks
  - dev-0057 `922e04c` fix(landing): verify gate evidence chain and landing artifacts
  - dev-0058 `baf20d8` fix(config): allow empty fallbacks and complete validation
  - dev-0059 `4785069` fix(config): move backups to state store and add restore
  - dev-0060 `0b16b4c` feat(config): project role models and harden agent permissions
  - dev-0061 `bbdb909` fix(tui): harden preview apply, input parsing, signals and rendering
  - dev-0062 `179e3ad` fix(evaluator): enforce test integrity, isolate hidden tests, clean up timeouts
  - dev-0063 `99528c6` fix(cli): polish argument parsing, artifact integrity and cleanup
- Shipped behavior/contracts to document accurately:
  - **Execution/evidence**: ledger v2 with per-run lock, re-read+fsync+lifecycle
    (`run_started` first, no events after `run_finished`), run_id/timestamp
    validation; `GateSeal` **version 2** with `command`, `exit_code`, `signal`,
    `started_at`, `ended_at`, sorted `env_allow`, strict hash formats; v1 is
    read-only legacy and rejected by land/publish; `gate verify` returns
    `valid` only when integrity (incl. `pinned` check) and `result: pass`,
    plus `version`, `integrity_ok`, `passed`, `result`, `checks`; `gate run`
    child env filtered to base (`PATH`, `HOME`, `TMPDIR`, `LANG`, `LC_ALL`,
    `TZ`, `CI`, `NODE_ENV`, `BUN_ENV`) + curated toolchain vars + explicit
    `--allow-env`/`ALH_GATE_ENV_ALLOW`; all passed values hashed, no secrets
    inherited; `testFilesHash` covers multi-language dirs/patterns;
    `lockfilesHash` covers all root/nested known lockfiles; env hash includes
    detected toolchains; `land` verifies v2 seal against pinned tree, hashes,
    artifact store and run `gate_sealed` event, strict taskId, updates
    `refs/alh/landing/<task>` only after success, unique post-gate logs/seals
    stored in ArtifactStore and optional `post_gate_*_ref` recorded in
    `landed`/`published`; `publish` requires commit landed in run, matching
    pinned tree/evidence and reachability from `alh/integration` (library
    `publish()` also checks integration ancestry); run lock held across
    side-effect+append.
  - **Config/validation/backups**: `fallbacks: []` valid/settable (TUI empty
    checklist, CLI `--clear-fallbacks` and `--fallbacks ""`); TUI sends only
    changed fields; `model.cloud_fallback_egress` non-blocking warning for
    local/internal model with cloud/external fallback; validation checks
    compaction against selectable `policies/profiles.yaml` (when present),
    `catalog.active_default`, `defaults.tier_provider`, warning
    `roles.disabled_provider`; no-op mutations validate; backups outside repo
    in `$XDG_STATE_HOME/alh/backups` (default `~/.local/state/alh/backups`),
    collision-safe ids, sidecar metadata, preserve original bytes/mode,
    `.gitignore` `*.bak-pre-alh-*` legacy; `alh config backups list` (core
    default/`--all`), `restore <id>` (`--core`/`--config`, `--dry-run`,
    `--no-backup`, validation/diff, JSON restore suppresses content/diff);
    atomic writes temp+fsync+rename+dir fsync preserve mode/symlink in
    management/installer; installer parses JSONC (comments/trailing commas;
    rewrite normalizes to pretty JSON); installer requires `core/roles.yaml`,
    projects role `model_ref` into each agent `model` fail-closed, and emits
    V2 permission rules (secret read/edit denies, `.env.example` exceptions,
    `external_directory` ask+denies, git commit/push shell rules per role) and
    prompts include untrusted-input/git-inspection/`--allow-env` guidance.
    **Real `~/.config/opencode/opencode.json` has NOT been re-applied since
    project/m/permission changes; mention pending.**
  - **TUI/CLI**: preview CAS `expectedBeforeSha256` rejects stale files and
    prunes preview; SIGINT/SIGTERM/SIGHUP restore terminal and clean
    listeners; stateful ESC parser buffers split sequences with 25ms lone-ESC
    timeout; Error→Validate→ESC returns Error; Home/Edit small-screen
    windowing; `compactionOptions` always includes `unprofiled`; invalid role
    tier preserved (not coerced to lead); renderer sanitizes control/ESC and
    measures wide/combining widths; unknown `config`/`backups` subcommands exit
    2 with usage; duplicate flags rejected; `--`-leading values accepted via
    lookahead (and `--flag=value`); `log` fails on missing/corrupt run and
    validates; `USAGE` complete; ArtifactStore stat/put verify blob hash/size;
    `ajv` removed from package/lock; `benchmark` in tsconfig; `.gitignore`
    `__pycache__/`/`*.pyc`, tracked pyc removed.
  - **Evaluator A**: pre/post patch integrity baseline freeze for existing
    tests (broad patterns) and test-infra (`package.json`, `bunfig.toml`,
    `tsconfig.json`, lockfiles, configs/CI, etc.); violations return
    `gate: fail`, `apply: applied`, `commands: []`, `error`, optional
    `integrity_violations` (gate stays task fail); hidden source protection
    requires task images to `chown -R root:root /evaluator/hidden && chmod -R
    go-rwx /evaluator/hidden`; container entrypoint runs root with
    cap-drop ALL + SETUID/SETGID/CHOWN and runs gate commands as non-root
    `EVALUATOR_COMMAND_USER` (default 65534:65534; direct non-root tests chmod
    hidden source 0); no writable `/output` mount — container prints
    ContainerResult JSON to stdout (`writeResultFile:false` in container,
    direct tests can still write result file); host parses stdout and writes
    host `evaluator_result.json`; container `--name alh-eval-<uuid>` cleanup
    via `docker rm -f` on timeout/error/nonzero; tmpfs sizes 512m/128m;
    `verbatimSymlinks:true`; host temp cleanup non-fatal; snapshot excludes
    untracked secret/backup patterns (`.env*` except `.env.example`, keys,
    ssh/aws/gnupg/secrets/credentials dirs, credential dotfiles,
    `*.bak-pre-alh-*`), keeps tracked base files; open TODO T08/T09/T10/T11/T30
    remain draft; real Docker root/child-UID path not yet exercised.
  - **Benchmark arms resolved post-D-30**:
    - `H` = native alh harness: `alh-orchestrator` + hidden `alh-*` subagents
      with `core/opencode/*.md` prompts/permissions, role `model_ref`
      projection via `alh config install-open-code`, plus deterministic `alh`
      CLI evidence (`ledger`, `gate run/verify`, `artifact`, `land`, `publish`).
      No external driver/FSM/transition counters/replay; old fsm-spec details
      are historical.
    - `B1` = native OpenCode delegation tiered without `alh-*` agents, prompts,
      role projection, or `alh` CLI evidence; `B0` = stock single agent;
      `B2` = Gentle-AI native/product trial; `B3` optional single local;
      `H-adv` ablations remain TODO.
    - Fidelity `H` now checks observable native evidence (e.g. active run,
      `gate_sealed` pass event/seal, verifier/subagent use, `landed`/evidence
      when applicable) instead of FSM states/transitions/REPRODUCE.

## Required edits by file

1. **`README.md`** — update architecture (model projection/permissions,
   installer/JSONC/backups location, TUI robustness/selectors/no free text,
   validation rules/warnings, empty fallbacks/CSV flags, backups list/restore,
   `gate` v2/env/hashing, land/publish verification/artifact refs, CLI flags,
   ArtifactStore integrity, test count 441/19 files); remove stale statements
   (inherit session model/no projection, `.bak` next to files, empty fallback
   error, secrets denied by policy alone without caveat, backups pending).
2. **`docs/OPEN-DECISIONS.md`** — append concise **D-33** (2026-12-19)
   recording the 8 resolved audit questions (projection, fallbacks/cloud
   warning, backups outside repo+restore, GateSeal v2/chain, env base+curated+
   opt-in+orchestrator flow, native benchmark redefinition, permission
   hardening+docs honesty, broad multi-language hashing+override docs) and
   remediation commit map/dev gates + residual open items (per-project test
   override remains future, real installer reapply, real Docker CI root path,
   doctor/models.lock/catalog/credentials/multi-file locks, D-09/D-10).
   Add brief update note to D-31/D-32 that model projection/permissions/
   backups/restore shipped per D-33 without rewriting old history.
3. **`docs/NEXT-SESSION.md`** — refresh current status/date: remediation
   slices dev-0054..dev-0063 commits, 441 tests/19 files, all gates verified;
   update §1/§2.1/§2.2/§2.3 summaries for model projection+permissions+JSONC,
   backups outside repo/list-restore, fallbacks empty/warnings/validation,
   gate v2/env/hashing/locks/land/publish chain, TUI hardening; replace stale
   pending/limitations with current residual gaps (doctor/health/models.lock/
   override provenance/catalog refresh/credentials/active-session/multi-file
   locks/CAS, `default_agent` still gentle-orchestrator, real installer
   reapply pending, projected role defaults may pin local strata, per-project
   test glob override future, `jsonschema` absent fallback, evaluator real
   Docker/root+hidden perms CI validation, benchmark D-09/D-10, native smoke
   clarify/direct CLI/land/publish); update files list/tests count 441.
4. **`docs/tui-spec.md`** — update header/shipped subsets (dev-0054..0063),
   backup location each place mentions `.bak-pre-alh-*` (backups external
   now + list/restore; legacy ignore), empty fallbacks now valid (remove old
   preview-error claims), validation cross-checks/warnings, changed-field
   previews/CAS/signals/parser/windowing/sanitization, installer JSONC +
   projected `model` + permissions rules, backups operation 8 shipped
   (multi-file/GC/crash remains open); preserve **all** TODO/ASSUMPTION IDs
   and open registry, update notes where a portion shipped without pretending
   unresolved product decisions are settled; keep C+ not sandbox honest
   (read/edit denies + external_directory/shell rules exist, shell can bypass).
5. **`docs/benchmark-protocol.md`** — add dated vigencia/update banner and
   replace stale FSM/driver/REPRODUCE/LandingController arm definitions with
   native H/B1/B0/B2/B3/H-adv definitions above; update causal contrast,
   B0/B1/H arm sections, fidelity table (`H_active`), clarify line
   (`question` native vs ClarifyDecision), rework/safety-ceiling references to
   historical note; preserve metric formulas, experiment design (pilot/confirm
   sizes/seeds), all TODO(Txx)/ASSUMPTION IDs, and mark old FSM-specific
   descriptions clearly historical.
6. **`benchmark/metrics-spec.md`** — remove/replace FSM `transitions` metric
   with native-compatible telemetry (keep `model_steps`, subagent_spawns,
   gate_runs, repair_cycles/human_interactions; add `ledger_events`/evidence
   or note stage counters derived from native events/tool calls; note no FSM
   transitions in native H); update “Dónde medir” to ledger v2 events
   (`run_started`, `gate_sealed`, `landed`, `published`, `run_finished`),
   `gate verify`, artifacts and OpenCode session usage; keep sample JSON valid.
7. **`benchmark/evaluator/README.md`** — update status/invariants/layout to
   match shipped evaluator C-02 fixes (stdout result no `/output` mount,
   entrypoint root + cap-drop + SETUID/SETGID/CHOWN + EVALUATOR_COMMAND_USER,
   task image hidden chown/chmod requirement, integrity baseline/violations
   contract, snapshot exclusions, timeout `--name`/`rm -f`, tmpfs sizes,
   verbatim symlinks, host cleanup non-fatal, direct `writeResultFile` option);
   keep TODO T08/T09/T10/T11/T30 and image base pinning open; note tests
   direct/fake only, no real Docker build/run yet.
8. **`core/README.md`** — update evidence rules for GateSeal v2 fields/verify
   semantics, broad test/lockfile/toolchain hashing, filtered env, land/publish
   chain and artifact refs; clarify C+ policy vs sandbox and read/edit denies
   vs shell authority; mark legacy brief/handoff/decision/driver validation
   sections as historical pre-D-30 replaced by native prompts/CLI.
9. **`dev/README.md`** — update workflow/gate verify/land/publish behavior,
   backups outside repo/list/restore, project model projection/permissions,
   tests 441, config flags; update known limitations (seal write still plain
   file write, timeout direct-child behavior, gate ref accumulation, no real
   native smoke of clarify/land/publish/direct CLI, real installer reapply
   pending; remove stale claims contradicted by current code).

## Scope (allowed paths)

- `README.md`
- `docs/OPEN-DECISIONS.md`
- `docs/NEXT-SESSION.md`
- `docs/tui-spec.md`
- `docs/benchmark-protocol.md`
- `benchmark/metrics-spec.md`
- `benchmark/evaluator/README.md`
- `core/README.md`
- `dev/README.md`

Nothing else. No code/tests/config changes; docs and README only. Preserve
existing TODO/ASSUMPTION registries and decision history; do not invent new
facts beyond verified current state above.

## Constraints

- Work ONLY in `/tmp/opencode/alh-audit-fixes`; never touch the main worktree or
  its dirty config/backup.
- No network, no local model calls, no secrets, no commit/stage/push. English/
  Spanish style consistent with each file (preserve language per document).
- Commands with `export PATH="$HOME/.bun/bin:$PATH"`.

## Acceptance

- A1 All 9 docs describe current behavior/decisions accurately, no stale
  contradictions on model projection, backups, empty fallbacks, seal v2, env
  filter, TUI robustness, evaluator isolation/stdout, benchmark arms.
- A2 TODO/ASSUMPTION IDs/registries preserved; open product gaps remain
  visibly open.
- A3 Only allowed docs changed; `python3 core/schemas/validate.py`, `bun test`
  (441 pass), `bun run typecheck` still pass.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
python3 core/schemas/validate.py
bun test
bun run typecheck
```

## Handoff (return exactly this)

```text
status: completed | partial | blocked
summary: <what changed and why>
files_changed:
  - <path>: <change>
tdd:
  - docs-only: not applicable
validation:
  - bun test: <result>
  - bun run typecheck: <result>
  - python3 core/schemas/validate.py: <result>
risks:
  - <remaining risk or none>
```
