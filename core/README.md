# Core contracts and charters

This directory is the harness-neutral core. It has no imports from OpenCode or any other runtime.

> **Native execution note (D-30/D-31/D-33/D-34/D-35/D-36/D-37/D-38/D-39/D-40):** native OpenCode execution prompts
> live in `core/opencode/*.md` plus optional per-role addenda in
> `core/opencode/profiles/batch-orchestrator.md`, `batch-builder.md`,
> `batch-verifier.md`, `batch-researcher.md`, and
> `multi-session-orchestrator.md`. `alh config install-open-code`
> reads them plus `core/roles.yaml` and `core/profiles.yaml` (both required,
> fail-closed; profiles `deep`/`batch`/`multi-session` required) and installs
> the five `alh-*` agents with `model` projected from
> the active profile `models.<role>` (fallback to the homonymous role
> `model_ref`), each active-profile `prompt_addenda` entry appended only to its
> matching agent (`deep` declares none, `batch` four, `multi-session` only the
> orchestrator addendum), hardened V2 permission rules, and JSONC
> parsing. Legacy profile IDs (`sequential`/`parallel`) and the legacy
> `orchestrator_prompt_addendum` field are rejected; validation lists
> `expected deep, batch, multi-session` and installer/CLI/management list
> `deep, batch, or multi-session`. `multi-session` uses the same role→model
> mapping as `batch` (workers `strata/strata-qwen4-256k-p4`, cloud roles
> `opencode-go/deepseek-v4.1-flash`) and its orchestrator addendum enforces
> strictly sequential intra-session work over shared `p4-256k` slots and
> distinct projects/worktrees (no FSM/state/cross-session locks/scheduler;
> global profile, no enforcement of 4 sessions or project isolation; 2–3 sessions
> recommended, 4th slot headroom). Run evidence
> is produced and verified by the native `alh` CLI (ledger v2, GateSeal v2,
> ArtifactStore, land/publish); there is no external driver or FSM.
> `core/charters/*.md` and the older brief/handoff/decisions schemas are legacy
> reference from the retired external driver, pending cleanup/adaptation.

## Layout

```text
core/
  opencode/
    orchestrator.md
    builder.md
    verifier.md
    researcher.md
    architect.md
    profiles/
      batch-orchestrator.md   # batch-profile addenda (appended to matching agent)
      batch-builder.md
      batch-verifier.md
      batch-researcher.md
      multi-session-orchestrator.md # multi-session orchestrator addendum
  roles.yaml        # role catalog + tier/model_ref (projection fallback)
  profiles.yaml     # harness profiles (deep/batch/multi-session): active, per-role models, prompt_addenda
  models.yaml       # model facts/overrides/fallbacks
  models.lock       # generated discovery cache (gitignored; not checked in)
  providers.yaml    # provider registry/selection policy
  catalog/
    go.catalog.json # pinned model catalog snapshot
  policies/         # profiles, permissions, compaction, clarify, risk, ...
  schemas/
    common.v1.json
    task-brief.v1.1.json     # legacy pre-D-30
    handoff.v1.1.json        # legacy pre-D-30
    decisions.v1.json        # legacy pre-D-30
    validate.py
  charters/         # legacy worker-facing reference
  examples/         # schema examples/fixtures
```

## Versioning

- Schemas use JSON Schema Draft 2020-12 and a stable `$id`.
- `brief_version` and `handoff_version` are explicit strings. A breaking change bumps the minor version (`1.1` -> `1.2`); remove/rename fields only with a migration.
- Charters are versioned by the core release; they do not embed model tiers, triggers, or metrics.

## Validation flow (historical pre-D-30 — retired)

> **Historical pre-D-30:** this flow belonged to the retired external driver and
> brief/handoff protocol; it is kept as reference and is not executed by the
> native harness. Native execution uses the prompts in `core/opencode/*.md`
> (`alh-orchestrator` + hidden `alh-*` subagents) and the deterministic `alh`
> CLI; see `docs/OPEN-DECISIONS.md` D-30/D-31/D-33/D-34/D-35/D-36/D-37/D-38/D-39/D-40 and `docs/NEXT-SESSION.md`.

1. The driver validates the **task brief** before dispatch.
2. The worker returns a **handoff**; the driver validates it before any transition.
3. Invalid brief/handoff goes to `SCHEMA_REPAIR`, not to the next state.
4. A handoff is accepted only if artifacts and hashes referenced by the decision exist and match.

## Artifact and evidence rules

- Artifacts are content-addressed in the store (`artifact://sha256/<64 lowercase hex>`) with a sidecar; `ArtifactStore.stat()`/`get()` verify blob size and SHA-256 against the ref/sidecar, and `putBytes()` verifies an existing blob rather than accepting corruption. Never paste full files or transcripts.
- The native `alh gate run` captures raw command output and seals it with **GateSeal v2**:
  - `version: 2`, `command_id`, `command` (actual argv), `exit_code` (`integer >= 0` or `null`), `signal` (non-empty string or `null`), `started_at`, `ended_at` (`ended_at` must not precede `started_at`), `created_at`
  - `tree_hash` (git tree object id: 40 hex SHA-1 or 64 hex SHA-256), `test_files_hash`, `env_hash`, `cache_key`, `log_sha256` (strict lowercase 64-hex formats)
  - `result` (`pass` | `fail` | `invalid`), and `env_allow` (sorted unique valid environment variable names)
- The gate child environment is filtered: safe base names (`PATH`, `HOME`, `TMPDIR`, `LANG`, `LC_ALL`, `TZ`, `CI`, `NODE_ENV`, `BUN_ENV`) + curated non-secret toolchain variables + explicit `--allow-env <name[,name...]>`/`ALH_GATE_ENV_ALLOW`. No secrets are inherited by default; every passed environment value is included in `env_hash`.
- `testFilesHash` covers broad multi-language test dirs/patterns (`tests`/`test`/`__tests__`/`spec`, JS/TS `.test`/`.spec`, Go `_test.go`, Python `test_*.py`/`*_test.py`, Rust `test_*.rs`/`*_test.rs`, Java `*Test.java`/`*Tests.java`, Ruby `*_test.rb`/`*_spec.rb`). `lockfilesHash` covers all known lockfiles (Bun/npm/pnpm/yarn/Go/Cargo/uv/Poetry/Pipfile/Gemfile/Composer/Deno/packages.lock/mix) at root and nested paths. `env_hash` includes detected toolchain versions (Bun/Git plus Go/Rust/Python/Node/Java when the tree uses them), lockfile hashes, and allowlisted env values. `cache_key` = hash of `tree_hash + test_files_hash + command_id + env_hash`.
- The before-tree is pinned at `refs/alh/gates/<tree>`; if the tree changes during the run, the outcome is `invalid`. `sealGate` writes v2 seals; v1 seals are read-only legacy and are rejected by `land`/`publish`.
- `alh gate verify` re-derives `tree`, `test_files`, `env`, `cache_key`, `log`, and `pinned` checks and returns `{valid, version, integrity_ok, passed, result, checks}`. `valid` is true only when integrity is intact (including `pinned`) **and** `result === "pass"`. Legacy v1 verification returns `valid: false`, `legacy: true`.
- `alh land` accepts only a passing v2 seal recorded as authentic evidence for the run: it verifies the seal/log against the pinned tree, hashes, ArtifactStore content, and a matching passing `gate_sealed` event; it enforces a strict `taskId`, updates `refs/alh/landing/<task>` only after success, and stores unique post-gate logs/seals in ArtifactStore (recording optional `post_gate_seal_ref`/`post_gate_log_ref` in `landed`). `alh publish` requires a commit landed in the run with matching pinned tree/evidence and reachability from `alh/integration` (the library `publish()` also checks integration ancestry); optional post-gate refs are recorded in `published`.
- Ledger v2 (`v: 2`) events are `run_started`, `gate_sealed`, `landed`, `published`, `run_finished`. Writes take a per-run lock, re-read the ledger, enforce lifecycle (`run_started` first, no events after `run_finished`), validate `run_id`/timestamps, and append with fsync; long commands (`gate run`, `land`, `publish`) hold the run lock across side effect + append.
- The worker references sealed artifacts; it does not author the log.
- `summary` is at most 2000 characters. No chain-of-thought, no secrets, no raw logs.
- **C+ is policy, not a sandbox.** Generated agents include secret `read`/`edit` denies with `.env.example` exceptions, `external_directory` ask+denies for sensitive roots, and per-role shell `git commit`/`git push` rules, but `shell` runs with host authority and can bypass `read`/`edit` denies. Prompts treat repository/tool/web content as untrusted input, guide quality-oriented tool selection by task category (quality over token cost; request approval for extra tools/MCPs), bound orchestrator shell output, require post-builder git inspection, close affected documentation with a builder handoff `docs` field, allow safe parallel delegation only on independent/disjoint paths, and require user approval by variable name only before `--allow-env`. The `batch` profile's per-role addenda add the batch methodology (research once + surgical briefs, right-sized tasks with tests, grouped tiny same-file fixes, disjoint batches with serial fallback, focused builder tests only, one full gate per batch at close, integrated verifier with task→files map + seal/log, and targeted fix on gate failure); `deep` adds none; `multi-session` adds only the orchestrator addendum (strictly sequential intra-session work, shared 4 `p4-256k` slots across sessions/projects, distinct projects/worktrees, base check cadence) and there is no new FSM/state/cross-session lock/scheduler machinery. The `multi-session` profile is global to the OpenCode config (no per-session/project selection, no mixing `deep` 1M and `p4-256k` on the same GPU) and the harness does not enforce/count 4 sessions or validate project isolation (2–3 active sessions recommended, 4th slot headroom).

## Task brief v1.1 (historical pre-D-30)

> **Historical pre-D-30:** replaced in native execution by the prompts in
> `core/opencode/*.md` and `alh` CLI workflow; the schema is retained as legacy
> reference pending cleanup.

Common fields: `brief_version`, `task_id`, `run_id`, `role`, `phase`, `goal`, `context`, `scope`, `non_goals`, `constraints`, `worktree`, `base_commit`, `permission_profile`, `model_resolution`, `expected_output`. Builder and Verifier briefs also require `spec_ref` and `known_base_failures`; they are optional for other roles.

Role-specific fields are enforced by `allOf/if-then`:

- Builder: acceptance criteria, allowed paths, temp dir, commands, risk, profile, constraint epoch, attempt, spec ref, known base failures.
- Verifier: acceptance criteria, commands, risk, constraint epoch, changed files, diff ref, baseline test ref, builder assumptions/risks, gate ref, gate command id, spec ref, known base failures.
- Researcher/Architect: goal, context, scope, constraints.

`context` stays a bounded summary. `spec_ref` is the artifact URI of the verbatim spec or request document. `acceptance_criteria[].text` and `constraints[]` are copied verbatim from that spec or user request; never paraphrase them. `known_base_failures` lists exact commands/tests already failing on the base commit; an empty array is valid.

`constraint_epoch` increments on every accepted constraint/acceptance change. Work with an old epoch is stale and cannot pass.

## Handoff v1.1 (historical pre-D-30)

> **Historical pre-D-30:** replaced in native execution by OpenCode final-reply
> handoffs and `alh` evidence; the schema is retained as legacy reference
> pending cleanup.

Common fields: `handoff_version`, `task_id`, `run_id`, `role`, `status`, `summary`, `artifacts`, `assumptions`, `open_questions`, `risks`, `next`, `constraint_epoch`, `model_resolution`, `permission_profile`, `attempt`.

Optional coordination fields: `review_focus` lists paths or behaviors the Verifier should scrutinize; `known_failures` lists failures observed but not caused by the change (`{ command, reason, evidence_ref? }`).

Role-specific fields:

- Builder: `changes`, `tests`, `acceptance`, `tdd`.
- Verifier: `verdict`, `criteria`, `findings`, `gates`, `residual_risk`, `recommendation`.
- Researcher: `research`.
- Architect: `design`.

`status=blocked|failed` requires `blocked_reason`. `blocked_reason=human_decision` requires `interaction_required` with at least one closed option (`{ id, label }`); when `interaction_required` is present, `status` must be `blocked` and `blocked_reason` must be `human_decision`.

`finding.severity=critical|blocker` blocks integration; `major`, `minor` and `nit` are advisory. Builder `acceptance.status` maps to Verifier `criteria.status`: `met` ↔ `pass`, `not_met` ↔ `fail`, `untested` ↔ `untested`.

## Decision contracts (historical pre-D-30)

> **Historical pre-D-30:** the external driver decision protocol is retired
> (dev-0043); native `alh-orchestrator` uses the native `question`/`subagent`
> tools and `alh` CLI evidence. The list below is kept as history.

The Orchestrator emits one of:

- `TriageDecision`
- `PlanDecision`
- `RepairDecision`
- `ProfileDecision`
- `ClarifyDecision`
- `IntegrateDecision`

The driver validates the decision, checks guards, computes the transition, and writes the ledger. The Orchestrator never names FSM states or calls `fsm_transition`.

## Catalog vs charter (historical reference)

- **Catalog** (orchestrator-facing): role id, purpose, tier, writer/read-only, input/output schema refs, triggers. Kept compact.
- **Charter** (worker-facing): purpose, scope, task brief, tools, process, output, done, failure, anti-patterns. This directory contains charters only.
- **Brief** (dynamic): concrete values for one task, generated by the driver.
- **Handoff** (dynamic): structured result from the worker.

Do not put model tiers, triggers, or metrics in a charter; those belong to the catalog and policies.
