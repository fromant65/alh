# Management TUI specification — `alh-tui` (working name) v0.1

Status: draft for implementation planning. Current shipped subsets (dev-0047..dev-0063 plus harness profiles dev-0075..dev-0078): the config CLI `alh config roles|models|providers|profiles` (read-only JSON), `validate` (subset plus cross-checks/warnings), `set-role`, `set-model` (including empty `fallbacks: []` via `--fallbacks ""`/`--clear-fallbacks`), `set-provider-enabled`, `set-profile`, `set-profile-model`, and external backups `config backups list|restore`; installer `alh config install-open-code` (JSONC parse, `core/roles.yaml` and `core/profiles.yaml` required, active-profile per-role models with role `model_ref` fallback, optional orchestrator addendum, hardened V2 permission rules); config TUI MVP (dev-0049, `dd22b93`) with selectable Models controls only (dev-0052, `0e414e0`), dev-0061 hardening (`73caedc`: preview CAS, signal restore, stateful ESC parser, small-screen windowing, sanitization/widths, invalid tier preservation, `unprofiled` always present, Error→Validate→ESC), and Profiles screen (dev-0078: active selection, derived local inference profile, role model pickers for all 10 roles, edits `core/profiles.yaml` only); backups live outside the repo in `$XDG_STATE_HOME/alh/backups`; atomic writes are temp+fsync+rename+dir fsync preserving mode/symlink. Current config entries include provider `llama` and model `llama/muse-glimmer-1.5` (dev-0050, `60b58c8`; observed facts, unknown fields absent). Transport/API, full schemas, doctor, multi-file diff/apply with locks/GC/CAS/crash recovery, `models.lock`/overrides, catalog refresh, credentials, compaction/profile policy editing, charter/skill/permission edit boundaries, a separate `alh-tui` app, and TUI polish remain open under the TODO/ASSUMPTION registry below.
Date: 2026-12-29.  
Decisions D-01..D-35 live in `docs/OPEN-DECISIONS.md`; this document does not resolve new product decisions. D-30/D-31 split the native OpenCode execution branch (`core/opencode/*.md` agents + `alh` execution CLI) from this external management/configuration branch (`alh config ...`); D-32 records that the shipped config TUI (`alh config tui`) coexists with the config CLI and registers Muse Glimmer; D-33 records the audit remediation decisions (role model projection, fallbacks/cloud warning, backups outside repo/list-restore, GateSeal v2/evidence chain, filtered gate env/hashing, hardened permissions/docs honesty, native benchmark arms); D-34 records the native workflow prompt adjustments (quality-oriented tool selection, documentation closure, orchestrator context discipline, safe parallel delegation); D-35 records the harness profiles `sequential`/`parallel` chosen at load/provisioning, `core/profiles.yaml` (per-role models for all 10 roles, derived local inference compatibility, optional orchestrator addendum), TUI/CLI selection, and installer projection (sequential default matches prior config; parallel appends atomic-task guidance). `alh-tui` is still a working name, not a decision for a separate app. Authoritative inputs: `docs/NEXT-SESSION.md` and `docs/OPEN-DECISIONS.md` win over older documents; `docs/driver-design.md`, `docs/fsm-spec.md`, and `docs/runtime-spec.md` are retained as historical pre-D-30 references (driver/FSM/Go/adapter are retired). Policies in `core/policies/` and facts in `core/*.yaml`, `core/catalog/go.catalog.json`, `core/schemas/`, `core/charters/` (legacy reference), and `core/opencode/*.md` are normative configuration inputs where they record an existing decision.

## Legend

| Marker | Meaning |
|---|---|
| **`[D]`** | Decided in an authoritative source (cited). Normative. |
| **`TODO` / `TODO-TUI-nn`** | Missing product/design decision. The text states the question or boundary; it does not answer it. `TODO-nn` IDs are inherited from `docs/runtime-spec.md`; `TODO-TUI-nn` IDs are local to this spec. |
| **`ASSUMPTION` / `A-TUI-nn`** | Working interpretation used only to keep the document coherent. Not a decision; confirm or replace. |
| **`[DRAFT]`** | Proposed shape or example, non-binding. |

No `TODO` or `ASSUMPTION` in this document may be implemented as an approved decision. If this document's working assumption conflicts with a future decision, that decision wins.

---

## 1. Purpose, scope, and non-goals

### 1.1 Purpose

`alh-tui` is a **separate management/configuration application** for `alh` **`[D]`** (`NEXT-SESSION.md` §1; `D-11`, `D-31`). It lets a user inspect, edit, validate, preview, diff, and explicitly apply `alh` configuration and provisioning outputs:

- providers and model registry data;
- roles, tiers, and per-role model references;
- OpenCode V2 agent/config provisioning;
- inference profiles and local memory facts;
- compaction policy;
- doctor/preflight diagnostics;
- explicit configuration diff/apply with backups.

It does **not** execute runs or sessions. Execution lives in the native OpenCode agents (`core/opencode/*.md`: `alh-orchestrator` + hidden subagents) and the deterministic `alh` execution CLI (`ledger`, `gate`, `artifact`, `land`, `publish`, `runs`, `log`, `status`); OpenCode's TUI is the execution UI (`NEXT-SESSION.md` §1; `D-30`, `D-31`).

### 1.2 In scope `[D]` (`NEXT-SESSION.md` §1; `D-11`)

| Capability | Scope |
|---|---|
| Providers | Inspect providers, locality/data class, discovery/auth mode, enable/disable where schema allows, validate references, run configured health/preflight probes. |
| Models | Inspect model facts/overrides, refresh the pinned cloud catalog when requested, resolve models to `models.lock` (format pending TODO-16), show provenance and `unknown` values. |
| Roles and tiers | Inspect the role catalog and tier/model references, edit declared role configuration explicitly, validate references. |
| Agent provisioning | Generate and preview OpenCode V2 agent config fragments in the D-30/D-31 shape produced by `src/config/opencode-install.ts` (`alh-orchestrator` + hidden subagents); apply managed output only after validation, diff, and explicit confirmation. |
| Profiles and memory | Display local inference profiles and memory-model facts from provider `/props` and `/metrics`; classify load feasibility using policy/D-08; never hardcode provider values. |
| Compaction | Display and edit compaction/auto-compact policy values that are defined; surface TODOs, forbidden settings, and provisional values. |
| Doctor/preflight | Validate YAML syntax, schemas, cross-references, provider health/endpoints, generated config shape, and secret/log hygiene. Read-only unless the user starts an explicit apply flow. |
| Diff/apply | Compute a candidate change, validate it, show a per-file diff, require explicit confirmation, back up affected files, and write safely. |
| Backups | Preserve previous file contents before overwriting; restore through the same validate/diff/confirm path. |

**Shipped subset (dev-0047..dev-0063 plus profiles dev-0075..dev-0078):** the management CLI plus an interactive TUI subset exists: `alh config tui [--core <dir>]` requires a TTY and ships Home/Roles/Models/Profiles/Providers/Validate/Error screens with staged changed-field edits, a shared preview (unified diff, scrolling, warnings, stale-file CAS), explicit `y` confirmation, and external-store backup/atomic durable write through the same `src/config/{management,validation,diff,backups,restore,atomic}.ts` layer as the CLI; CLI commands (`roles|models|providers|profiles`, `validate`, `set-role`, `set-model`, `set-provider-enabled`, `set-profile`, `set-profile-model`, `backups list|restore`) remain for scripts/agents. The TUI Models edit uses selectable controls only (dev-0052, `0e414e0`): a Compaction single-choice picker and an ordered Fallbacks multi-select checklist, with no free-text input fields anywhere in the config TUI; empty fallbacks are valid and settable. The installer now parses JSONC, requires `core/roles.yaml` and `core/profiles.yaml`, projects the active profile's per-role models (fallback role `model_ref`) and optional orchestrator addendum into agents, and emits hardened V2 permission rules (with C+ still policy, not a sandbox). Transport/API (`TODO-TUI-01`, `TODO-79`–`TODO-81`), doctor/schema (`TODO-TUI-02`, `TODO-15`), `models.lock` (`TODO-16`), multi-file mechanics/locks/GC/CAS/crash recovery (`TODO-TUI-04`), active-session coordination (`TODO-TUI-05`), catalog refresh (`TODO-TUI-07`), credentials (`TODO-TUI-08`), compaction/profile policy editing, charter/skill/permission boundaries (`TODO-TUI-09`), and TUI polish/a separate `alh-tui` app remain open TODOs (see §7). Operation 8 (backup list/restore) shipped as a single-target flow; its multi-file/GC/crash aspects remain under `TODO-TUI-04`.

### 1.3 Non-goals `[D]` (`D-11`, `D-31`; historical `runtime-spec.md` §1.2, §1.3)

- **No session or run execution.** `alh-tui` never starts, pauses, resumes, attaches to, or aborts a run; never runs a worker/agent session; never drives a state machine or run lifecycle.
- **No ownership of run state.** It does not own or mutate the ledger, run events, gate/seal, artifacts, landing lock/queue, integration refs, sessions, worktrees, or execution flow (`D-02`, `D-04`, `D-05`; `D-31`).
- **No clarify or approval UI.** It does not answer Clarify questions, approve/reject escalations, or act as a human-approval channel. Those channels remain open (`TODO-31`, `TODO-72`, `TODO-82`).
- **Not the execution UI.** OpenCode TUI remains the execution UI (`NEXT-SESSION.md` §1; `D-30`). How run/gate status appears in OpenCode is undecided (`TODO-03`).
- **Not part of the benchmark.** The benchmark/evaluator (`benchmark/evaluator/`) owns tasks, hidden tests, Evaluator A, baselines, and metrics (`benchmark-protocol.md` §12). `alh-tui` is not used for scoring or benchmark control; benchmark pinning remains in the benchmark/run manifest (`benchmark-protocol.md` §8.3; open benchmark TODO `T37` there is not a TUI decision).
- **No sandbox claim.** C+ is policy, not enforcement. Generated OpenCode agents include policy rules denying secret `read`/`edit` (with `.env.example` exceptions), `external_directory` ask+denies, and per-role shell `git commit`/`git push` rules, but `shell` runs with host authority and can bypass `read`/`edit` rules (`NEXT-SESSION.md` §2.4; `D-33`). The TUI must not present configuration or permissions as a security boundary.
- **No visual/dashboard polish commitment.** UI polish and dashboards are deferred P2 (`OPEN-DECISIONS.md` P2). This spec covers behavior and data contracts, not a final visual layout.

> **ASSUMPTION A-TUI-02:** the TUI is a local single-user application running as the same OS user on the same host. Whether deployment is strictly local or can be remote/multi-user is undecided (`TODO-107`). No remote auth or multi-user authorization model is designed here.

### 1.4 Relationship to execution branch, OpenCode, and benchmark

| Artefact | Relationship | Boundary |
|---|---|---|
| `alh` execution branch | Native OpenCode agents (`core/opencode/*.md`) + deterministic execution CLI (`alh ledger/gate/artifact/land/publish/runs/log/status`; store `<git-common-dir>/alh`, gate refs `refs/alh/gates/<tree>`, branch `alh/integration`, landing refs `refs/alh/landing/<task>`; `D-30`, `D-31`). | This TUI is the external configuration/management branch (`alh config ...`); it never mutates ledger/run state, gate seals, artifacts, or landing refs. Any execution health/status shown in doctor depends on the undecided management channel (`TODO-01`, `TODO-02`). |
| OpenCode | Execution runtime/backend and execution TUI (`NEXT-SESSION.md` §1; `D-30`). TUI provisions OpenCode V2 agent config compatible with the current installer `src/config/opencode-install.ts`. | OpenCode owns agents, sessions, tools, permissions, worktrees, and execution UI. TUI never starts/attaches sessions. Config target and reload semantics are open (`TODO-23`, `TODO-26`, `TODO-TUI-03`, `TODO-TUI-05`). |
| Benchmark/evaluator | Independent benchmark runner/evaluator (`benchmark/evaluator/` draft; no real Docker build/run yet). | Not part of the benchmark protocol (`benchmark-protocol.md` §12). TUI does not run tasks, see hidden tests, or define benchmark pinning. |

Diff/apply in this document means **configuration diff/apply only**. It is not the execution branch's `land`/`publish` apply and must never touch the landing lock, integration worktree, `alh/integration`, or user branches.

---

## 2. Management channel and execution-branch boundary (open)

### 2.1 Decided boundary `[D]`

- `alh-tui` is separate from the execution branch and performs management/configuration only (`D-11`, `D-31`; `NEXT-SESSION.md` §1).
- The management CLI now ships the external-configuration slices through dev-0063 plus harness profiles dev-0075..dev-0078: `alh config install-open-code` (JSONC parse, `core/roles.yaml` and `core/profiles.yaml` required, active-profile per-role model projection with role fallback fail-closed, optional orchestrator addendum, hardened V2 permission rules, external-store backup, atomic durable write) plus `alh config roles|models|providers|profiles` (read-only JSON), `alh config validate` (subset checks plus cross-validation and warnings), limited mutations `set-role`, `set-model` (including empty `fallbacks: []`), `set-provider-enabled`, `set-profile`, `set-profile-model`, and `config backups list|restore` with `--dry-run`/`--no-backup` (surgical YAML edits preserving bytes/comments/newlines, candidate validation including no-op validation, unified diff, sha256 hashes, external backups in `$XDG_STATE_HOME/alh/backups`, atomic temp+fsync+rename+dir fsync preserving mode/symlink; §3.4, §4.1, §5.2). The interactive TUI MVP ships alongside it (dev-0049, `dd22b93`; hardening dev-0061, `73caedc`; Profiles dev-0078): `alh config tui [--core <dir>]` (Home/Roles/Models/Profiles/Providers/Validate/Error, TTY-only, staged changed-field edits, preview/confirm, preview CAS, signal-safe terminal restore, stateful ESC parser, small-screen windowing, sanitization/widths, external backup/atomic via the same layer) coexists with the CLI; CLI commands remain for scripts/agents. Dev-0052 (`0e414e0`) replaced the TUI Models edit free-text editors with a Compaction single-choice picker and an ordered Fallbacks checklist, leaving no free-text input fields in the config TUI; Profiles uses the existing model picker/selectors only. A broader CLI + local API surface is still a draft, and transport, auth, endpoints, and public vs internal operations are undecided (`TODO-79`, `TODO-80`, `TODO-81`).
- The exact execution branch ↔ config CLI ↔ TUI ↔ benchmark contract is undecided (`TODO-01`).
- Whether `alh-tui` consumes the same local API as the CLI or only files/CLI is undecided (`TODO-02`).

### 2.2 Channel options (no choice made)

The following are options for discussion, not decisions:

| Option | Description | Tradeoffs / open items |
|---|---|---|
| A — files + CLI | TUI reads/writes config files directly and invokes CLI commands for validation, doctor, resolution, and preflight. | Works without a running daemon/service; aligns with the headless CLI. CLI command names, JSON formats, and exit codes are DRAFT/undecided (`TODO-84`, `TODO-85`); validation may be duplicated; concurrent file edits need coordination. |
| B — local API | TUI calls a local execution/control API for reads, validation, doctor, and mutations. | Single implementation of validation could avoid drift. Transport, auth, versioning, idempotency, and public vs internal ops are undecided (`TODO-05`, `TODO-06`, `TODO-79`–`TODO-81`); the execution CLI is foreground per invocation (`D-01`) and no daemon may be running; exposing mutations that bypass execution-branch guards is a concern (`TODO-81`). |
| C — hybrid | Files remain the configuration source; TUI invokes CLI/API for validation, probing, generation, or apply where available, falling back to local validation. | More flexible but requires a precedence rule between local and service validation; both channel contracts are open (`TODO-01`, `TODO-02`). |

> **ASSUMPTION A-TUI-01:** to keep the capability requirements in this document coherent, configuration files under `core/` (and explicit managed/generated outputs) are treated as the configuration source of truth manipulated locally; validation/preflight/apply may run in-process or through the CLI without requiring a long-lived runtime daemon. This is a working reading only; `TODO-01` and `TODO-02` must decide it.

### 2.3 Logical management operations (transport-independent)

Regardless of channel, the TUI needs these behavioral operations. Their exact request/response schemas, names, error format, and transport are **`TODO-TUI-01`** (inherits `TODO-01`, `TODO-02`, `TODO-79`, `TODO-80`, `TODO-84`, `TODO-85`):

1. Load a snapshot of configuration sources and roots currently in effect.
2. List/inspect providers, models, roles/tiers, profiles, policies, charters, and schemas.
3. Resolve models and preview `models.lock` / OpenCode agent output without writing.
4. Validate configuration files and references; return structured findings.
5. Run read-only health/preflight probes against configured provider endpoints.
6. Compute a candidate edit and per-file diff against the baseline snapshot.
7. Apply a confirmed change set with backups; report written paths and resulting hashes.
8. List/inspect backups and restore one through the same validate/diff/confirm path.

Every mutating operation (7, 8) is explicit and user-confirmed. Read operations and doctor probes (1–5) have no configuration side effects. Catalog refresh is a separate explicit network read whose persistence policy is open (`TODO-TUI-07`).

**Shipped subset (dev-0047..dev-0063 plus profiles dev-0075..dev-0078):** operations 1, 2 (roles/models/providers/profiles YAML), 4 (subset validation plus cross-checks/warnings), and 6/7 single-file candidate edit/diff/apply with external-store backup for the declared fields (role `model_ref`/`tier`/`active`, model `compaction`/`fallbacks`, provider `enabled`, profile `active`/`models`, plus installer provisioning through `install-open-code`) exist through `alh config ...` and `alh config tui`; operation 8 (backup listing/restore for single targets via `config backups list|restore`, with JSON suppress semantics and validation/diff) ships through the CLI only. The TUI model fields use selector controls only (dev-0052, `0e414e0`: Compaction single-choice picker, ordered Fallbacks checklist; no free-text inputs) and empty fallbacks are valid/settable. Operation 3 (`models.lock`/agent-output preview) remains pending `TODO-16`; 5 (health/preflight probes) stays open (`TODO-TUI-02`, `TODO-TUI-07`, PV-1/PV-3); exact operation schemas/error formats remain `TODO-TUI-01`; multi-file TUI-wide apply mechanics, locks, backup GC/retention and crash recovery remain `TODO-TUI-04`; active-session coordination remains `TODO-TUI-05`; credentials UX, profiles/compaction policy, and charter/skill/permission boundaries remain open (`TODO-TUI-08`, `TODO-TUI-09`).

### 2.4 Run status, Clarify, and approvals

- **Run status in OpenCode TUI:** undecided (`TODO-03`). `alh-tui` does not own run state, does not render a live run dashboard, and is not responsible for attaching to OpenCode execution (`TODO-83`).
- **Clarify and interactive questions:** undecided channel (`TODO-31`). Out of scope for `alh-tui`.
- **Approvals/escalations:** undecided channel and human identity (`TODO-72`, `TODO-82`). Out of scope; the TUI must not offer approve/reject controls or write approval decisions.
- If a future management channel exposes execution health to `alh-tui` (e.g., doctor checks), it is read-only diagnostic information and must not be used by the TUI to mutate run state or the ledger (`TODO-01`, `TODO-02`).

---

## 3. Configuration model and data contracts

### 3.1 Sources, generated files, and precedence (open roots)

Documented configuration inputs (`docs/NEXT-SESSION.md`; `D-30`, `D-31`):

| Path | Role | Editing rule |
|---|---|---|
| `core/providers.yaml` | Provider discovery/auth/locality/data class/health. | Source configuration. Schema is draft (`TODO-15`). |
| `core/models.yaml` | Model facts/overrides and fact-source precedence. | Source configuration. |
| `core/catalog/go.catalog.json` | Pinned snapshot of public Go model catalog (`_meta.source`, `_meta.provider`, `_meta.fetched_at`). | Snapshot data; updated explicitly via refresh flow (`scripts/refresh-catalog.py` exists). |
| `core/models.lock` | Generated resolved model facts with provenance. | Generated; TUI must not hand-edit. Format/location/source semantics are `TODO-16`; never treat lock as source facts. |
| `core/roles.yaml` | Role catalog, tiers, `model_ref`, triggers/modes/permissions/max steps references. | Source configuration. |
| `core/profiles.yaml` | Harness profiles `sequential`/`parallel` chosen at load/provisioning: `active`, `models` role→`model_ref` for all 10 roles (fallback `core/roles.yaml`), optional `orchestrator_prompt_addendum` relative to core under `opencode/` (D-35). | Source configuration; editable via CLI (`set-profile`, `set-profile-model`) and TUI Profiles screen (single-file CAS/backup). |
| `core/policies/*.yaml` | Risk, permissions, profiles, compaction, auto-compact, clarify, landing, tool-output policies. | Source configuration; policy values marked `TODO`/`ASSUMPTION` in those files remain open. |
| `core/opencode/*.md` | Native OpenCode execution prompts (`alh-orchestrator`, `alh-builder`, `alh-verifier`, `alh-researcher`, `alh-architect`), installed as `system` (`D-30`, `D-31`); `core/opencode/profiles/parallel-orchestrator.md` is appended to the orchestrator in the parallel profile. | Source prompt files; not TUI-managed tunables (`TODO-TUI-09`), but the profile addendum path is selected in `core/profiles.yaml`. |
| `core/charters/*.md` | Legacy worker-facing charters (pending cleanup/adaptation; `core/README.md`). | Versioned by core release; must not embed tiers, triggers, or metrics. |
| `core/schemas/*.json` | JSON Schema Draft 2020-12 contracts. | Schemas are authoritative contracts; breaking changes bump minor version. |
| OpenCode target config | Current installer default `~/.config/opencode/opencode.json` (`alh config install-open-code`); managed/project/global target ownership is open (`TODO-TUI-03`). | Generated/provisioned; V2 `agents` per D-30/D-31/D-33/D-34 and §3.4 (JSONC parsed/rewritten pretty JSON); applied explicitly. |

Open questions affecting roots and validation:

- **`TODO-14`:** config roots and precedence (core vs user vs env vs CLI; whether a target repo contributes config). The TUI must show exactly which root/file it is editing and must not merge roots silently.
- **`TODO-15`:** exact config schemas and validator (Ajv/Python, YAML→JSON rules, cross-reference validation).
- **`TODO-57`:** local inference profile schema/launcher remains draft in `core/policies/profiles.yaml`; harness profiles now have `core/profiles.yaml` (D-35: sequential/parallel active selection, per-role models, derived local inference compatibility, optional addendum). Local inference profile schema/restart/per-run semantics remain open.
- **`TODO-21`:** enforcement that core does not import OpenCode is separate; TUI must respect that the core configuration model is neutral (no OpenCode-only fields added to `core/` schemas without a decision).

**Policy record:** `core/policies/README.md` and `core/providers.yaml` record model resolution precedence as `constraints > role > tier > default`; final tier→model mapping remains **`TODO-17`**. Selection policy says any provider is selectable (`any_provider_selectable: true`, `any_provider: true`), with cloud egress `allowed_with_warning` and `redaction: none`. The TUI must display these policy facts rather than inventing a different selection or warning rule.

**Model facts `[D]` (`D-07`; `core/models.yaml` `facts_policy`):**

- Precedence per field: explicit override (dated and recorded) → live provider catalog (`GET https://opencode.ai/inference/go/v1/models`, TTL unspecified) → pinned snapshot `core/catalog/go.catalog.json` → `unknown`.
- Missing field: `missing_field: unknown`; `on_unknown: fail_closed`; `never_assume_context: 200000`; `warn_on_snapshot: true`.
- No invented defaults (e.g., no silent 32k/8k/200k). A guard that needs an `unknown` field fails closed at runtime.
- TUI must display the field-level source (`override`, `provider_catalog`, `snapshot`, or `unknown`) wherever it shows a fact.

**Local facts `[D]` (`D-08`; `core/policies/profiles.yaml`):**

- Memory/VRAM/profile facts come from the local provider's `/props` and `/metrics`, not from summing documentation numbers or hardcoding qwen4 values.
- Classification is `fits` / `degrades` / `wont_load`. `wont_load` fails closed; `degrades` is acceptable latency risk per D-08, while `profiles.yaml` records `on_degrades: policy_decision` (runtime policy, not a TUI switch).

### 3.2 Providers

Data contained in `core/providers.yaml` (schema draft, `TODO-15`):

| Field group | Content / contract |
|---|---|
| Identity | Provider id, `type`, `enabled`, `optional`, `locality` (`cloud`/`local`), `data_class` (`internal`/`external`). |
| Endpoints | `base_url`, optional `direct_urls` (Strata), notes on proxy vs direct. |
| Auth | `mode` (`managed`, `none`, `env`), note that `alh` does not store the key; `key_env` name only (e.g., `DEEPSEEK_API_KEY`). Secret values are never displayed or logged. |
| Discovery | `method` (`cli`/`http`), command or origin/paths (`models_path`, `props_path`, `metrics_path`), exposed fields, and `does_not_expose` list. |
| Health/preflight | `method` (`adapter_auth_status`, `preflight`), probe and preflight fields (`n_ctx`, `slots`). |
| Notes/status | Free notes; `status: unverified` or `TODO` where recorded. |

Current entries (`core/providers.yaml`, draft configuration):

- **`opencode-go`** — `type: opencode`, enabled, cloud/external. Auth managed by OpenCode; `alh` does not store the key. Discovery via CLI `opencode models` filtered by `opencode-go/`; exposes `model_id` only, with limits/capabilities/cost resolved through `limits_fallback`. `core/providers.yaml` records health method `adapter_auth_status` with **status TODO** (PV-1); the pre-D-30 adapter is retired, so no health mechanism is decided. Note: any listed model is selectable if OpenCode resolves it.
- **`strata`** — `type: openai_compatible`, enabled, local/internal. Proxy `http://127.0.0.1:8090/v1`; direct URLs `http://127.0.0.1:8080/v1`. Auth `none` (local placeholder). Discovery HTTP at `http://127.0.0.1:8090`: `/v1/models`, `/props`, `/metrics`; preflight probes `/props` then `/metrics`; checks `n_ctx`, `slots`. Health via `/props`. Note: 8090 is autoload proxy, 8080 is direct engine.
- **`deepseek`** — optional, disabled, cloud/external, `base_url: https://api.deepseek.com/v1`, auth via env `DEEPSEEK_API_KEY`, discovery `/models`, `status: unverified`. Remains disabled/unverified until explicitly configured and validated; no invented model endpoints or defaults (PV-2).
- **`llama`** (dev-0050, `60b58c8`) — `type: openai_compatible`, enabled, optional false, local/internal; `base_url: http://127.0.0.1:9930/v1`. Auth `mode: none` with a local placeholder; `alh` stores no credentials. Discovery HTTP at origin `http://127.0.0.1:9930`, `models_path: /v1/models`, exposes `model_id`, `status.value`, `meta.n_ctx`, `architecture.input_modalities`. Router llama.cpp with autoload: `muse-glimmer-1.5` stays sleeping until requested; GPU-only (`--n-gpu-layers 999`, `--parallel 1`), do not load alongside Strata Qwen4 when RAM is tight. Health/preflight of the `llama` provider is open `PV-3` (TODO): `/props` returned `n_ctx: 0` while sleeping; per-model facts come from `/v1/models`.

Provider capabilities in the TUI:

- Inspect and edit provider entries only through the schema defined by `TODO-15`; do not invent fields or default values.
- Validate provider references from models, profiles, and roles; show locality/data-class implications (`internal` stays on host; `external` leaves host; cloud egress has no automatic redaction — `TODO-96`).
- Run read-only discovery/health/preflight using the configured method and endpoints (`§4`). Failure is reported as a finding, not hidden or replaced with guessed facts.
- Auth state is displayed as configured/missing/error status only. Credential provisioning is open (`TODO-20`, `TODO-93`, `TODO-TUI-08`); the TUI never receives or persists secret values in this spec.

### 3.3 Models, catalog, overrides, and `models.lock`

Registry entry fields (`core/models.yaml`; schema draft `TODO-15`):

- identity: `id` (e.g., `provider/model`), `provider`, `provider_model_id`, `display_name`;
- classification: `tier_hint`, `locality`, `data_class`, optional `profile`, `compaction` (`1m`, `p4-256k`, `unprofiled`);
- capabilities: `tools`, `json`, `vision`, `reasoning`, with `source`;
- limits: `context`, `output`, with `source`;
- cost: `known`, `currency`, rates (`input_per_mtok`, `cached_read_per_mtok`, `output_per_mtok`), `source`, notes;
- `fallbacks` (ordered list) and `status`.

Documented entries currently include `opencode-go/deepseek-v4.1-flash`, `opencode-go/hy4-flash`, `opencode-go/deepseek-v4-pro`, `strata/strata-qwen4-1m`, `strata/strata-qwen4-256k-p4`, and `llama/muse-glimmer-1.5`. Model facts must always be read from configuration/catalog/overrides, never duplicated as TUI constants.

- **`llama/muse-glimmer-1.5`** (dev-0050, `60b58c8`): provider `llama`, `provider_model_id: muse-glimmer-1.5`, `display_name: Muse Glimmer 1.5`, `tier_hint: exec`, local/internal; capabilities `{tools: true, vision: true, source: override}`; limits `{context: 262144, source: override}`; cost local USD 0 input/output, source `local`; `compaction: unprofiled`; `fallbacks: []`; `status: available`. Observed facts (`MD-5` RESOLVED) from `GET http://127.0.0.1:9930/v1/models` while sleeping: `owned_by llamacpp`, source `preset`, input modalities `text/image/video`, output `text`, `context_length 1048576` (train), `meta.n_ctx 262144` (configured), `n_ctx_train 1048576`, `n_params 27854794240`, ftype `Q4_K - Small`, mmproj present; tool use observed in probe 0046. `limits.output`, `json`, and `reasoning` remain unknown/absent per `D-07` (not invented); `MD-1..MD-4` unchanged.

TUI behavior:

- Show per-field value and source; `unknown` stays visibly `unknown`. Do not fill gaps.
- Live catalog URL is public and unauthenticated (`https://opencode.ai/inference/go/v1/models`); snapshot fallback carries `_meta.fetched_at` and triggers `warn_on_snapshot`. Refresh is explicit; TTL/offline/caching behavior is **`TODO-TUI-07`** (D-07 fixes precedence and fail-closed, not a numeric TTL).
- Overrides are explicit, dated, and recorded (`D-07`); edit/validation format follows `TODO-15`/`TODO-16`.
- `models.lock` is generated. Its format, location, and exact `source` semantics (`provider|override|default` in `common.v1.json#/$defs/model_resolution` vs fact-level `provider_catalog|override|snapshot`) are **`TODO-16`**. Until resolved, the TUI must preserve and display the fields as recorded without inventing a normalization.
- Model IDs for OpenCode Go: registry `opencode-go/<id>` maps to Go API model `<id>` (`D-07`; `goApiModelId`). An execution 403/404 is a fail-closed error; the TUI must not silently fall back to another model.

### 3.4 Roles, tiers, and OpenCode V2 agent provisioning

Role catalog (`core/roles.yaml`, status draft):

- Tiers: `lead` (T1), `review` (T2), `exec` (T3/local) (`NEXT-SESSION.md` §2.1).
- Catalog size: 10 entries; active default 4 (`orchestrator`, `builder`, `verifier`, `researcher`), active min 3 / max 5; conditional `architect`; optional mode entries `builder-cleanup`, `verifier-structural`, `verifier-security`, `builder-test-author`, `verifier-plan-review`. Lenses `db`, `ux`, `systems` are rubric overlays with `status: TODO` and `rubric_ref: null`.
- Role fields: `id`, `kind` (`role`/`mode_entry`), `role`, `purpose`, `tier`, `model_ref`, `model_ref_source`, `mode`/`modes`, `brief_phase`, `writer`, `write_scope`, `context_lifecycle`, `max_steps` (worker roles), `skills`, `triggers`, `brief_schema`, `handoff_schema`, `charter`, `permissions`, `active`, `version`, optional `open_issue`.
- Role policy assumptions remain open: exact model per role is selectable at execution time and refs are defaults (RL-1); T2 cloud vs local promotion (RL-2); skills catalog (RL-3); phases for `test_author`/`plan_review` (RL-4); tiers for those modes (RL-7); `max_steps` initial ceilings to tune (RL-8).

TUI capabilities for roles:

- Inspect roles, active/optional state, tier, model reference, permissions profile, charter/schema refs, and `max_steps`.
- Validate that configured `model_ref` exists in the registry/provider, that referenced charters and schemas exist, that permission profiles exist in policy, and that tiers are valid (`TODO-15`).
- Edit declared role configuration (`model_ref`, active/optional flags where allowed, etc.) only via schema-backed edits and explicit diff/apply. Execution-branch resolution precedence still applies; how execution treats role refs vs per-run selections is open (`TODO-17`, `TODO-28`).
- **`TODO-19`:** how `max_steps` projects to an OpenCode agent `steps` field remains undecided; native `alh` agents omit `steps`/`variant` (`D-30`, `D-31`, `D-33`). Their `model` is now projected from the role `model_ref` (see §3.4/D-33); the TUI must not invent a `steps` value; `steps` projection stays deferred/open.
- **`TODO-TUI-09`:** whether the TUI may edit charters, skills, or role permission rules, or only preview generated agent output, is undecided. Charters remain worker-facing and must not gain tier/trigger/metric fields (`core/README.md`).

**Current shipped CLI editing subset (dev-0047..dev-0063):**

- `alh config roles|models|providers [--core <dir>]` are read-only JSON (`{coreDir, path, document}`, parsed YAML as-is, no normalization).
- `alh config set-role <role-id> [--model <model_ref>] [--tier lead|review|exec] [--active true|false] [--dry-run] [--no-backup]` may edit only declared `model_ref`, `tier`, and boolean `active` (requires at least one mutation flag; target model must exist in `models.yaml`); it leaves `model_ref_source` and all other fields/comments untouched.
- `alh config set-model <model-id> [--compaction <value>] [--fallbacks <id,id,...>] [--clear-fallbacks] [--dry-run] [--no-backup]` may edit only non-empty string `compaction` and/or replace ordered `fallbacks` (existing model ids, no self, no duplicates; empty `fallbacks: []` is valid and settable via `--fallbacks ""` or `--clear-fallbacks`; `--fallbacks` accepts a CSV list and cannot combine with `--clear-fallbacks`); it leaves model facts/limits/capabilities/cost/override provenance untouched (`TODO-15`/`TODO-16` remain open).
- `alh config set-provider-enabled <provider-id> --enabled true|false [--dry-run] [--no-backup]` may edit only boolean `enabled`; enabling a provider with `locality: cloud` returns a non-blocking warning `provider.cloud_egress` (`allowed_with_warning`, no automatic redaction) and never stores/prints credentials.
- Validation (`config validate` and mutation candidates) additionally checks `compaction` against selectable `policies/profiles.yaml` values when present (`unprofiled`, `1m`, `p4-256k`; excludes `seq-256k`), `catalog.active_default` and `defaults.tier_provider` references, `profiles.yaml` (required `sequential`/`parallel`, valid `active`, per-role model refs for all 10 roles, safe/existing addendum path under `opencode/`, derived local inference profile compatibility rejecting mixed `1m`/`p4-256k` or unselectable profiles), and emits non-blocking warnings `model.cloud_fallback_egress` (local/internal model listing a cloud/external fallback) and `roles.disabled_provider` (active role using a model from a disabled provider); empty `fallbacks: []` is valid; no-op mutations also validate and fail on a broken config.
- Backups now live outside the repo (`$XDG_STATE_HOME/alh/backups`, default `~/.local/state/alh/backups`) as collision-safe ids with JSON sidecar metadata preserving original bytes/mode; `config backups list [--core <dir>] [--all]` and `config backups restore <id> [--core <dir> | --config <path>] [--dry-run] [--no-backup]` ship (restore validates candidates, diffs core files, suppresses JSON config contents/diff, creates a safety backup unless `--no-backup`, preserves/recreates mode). Mutations preserve untouched bytes/comments/ordering/newlines, reject duplicate flags, accept `--flag=value` and `--`-leading values via lookahead unless a known option/terminator, and write atomically temp+fsync+rename+dir fsync preserving mode and symlink targets (§5.2).
- Editing `core/roles.yaml` or `core/profiles.yaml` updates source configuration, and the installer projects active-profile per-role models + optional orchestrator addendum (fail-closed; both `roles.yaml` and `profiles.yaml` required) on the next `alh config install-open-code`; existing installed agents are not rewritten until reinstalled. `model_ref_source`, facts, limits, capabilities, cost, and override provenance are not edited; tier→model mapping (`TODO-17`), `steps`/variant (`TODO-19`), broader provisioning details (`TODO-23`), per-run selection semantics (`TODO-28`), and `TODO-TUI-09` remain open. Harness profiles are selected at load/provisioning and are not a live per-task switch; TUI profile edits do not load/unload local models or write OpenCode config.

**Current shipped TUI editing subset (dev-0049, `dd22b93`; Models selectors dev-0052, `0e414e0`; hardening dev-0061, `73caedc`):**

- `alh config tui [--core <dir>]` coexists with the CLI (does not replace it; CLI commands remain for scripts/agents). It requires a TTY (`stdin.isTTY && stdout.isTTY`); non-TTY errors with `config tui requires an interactive terminal (TTY)` exit 1 and no escape output. It uses raw mode + alternate screen with a pure ANSI renderer, no new dependencies, and no local models/network.
- No free-text input exists anywhere in the config TUI (dev-0052, `0e414e0`): `TextEditorState` is removed and there is no `Type text`/`BACKSPACE` typing flow. Keys ↑/↓ or `j`/`k` move, Enter selects/accepts, Esc goes back/cancels, and `q`/Ctrl-C quits. Role Model picker, Tier cycle (`lead`/`review`/`exec`), Active toggle, and Provider Enabled toggle remain; Profiles uses the same model picker and selectors only.
- Screens: Home (core dir, validation summary, menu Roles/Models/Profiles/Providers/Validate), Roles list + Role edit (model picker from existing models, tier cycle `lead`/`review`/`exec`, active toggle), Models list + Model edit (rows `Compaction: <value>`, `Fallbacks: <joined or (none)>`, `Preview & apply`; footer `UP/DOWN move  ENTER choose/apply  ESC cancel  q quit  Ctrl-C exit`; Compaction and Fallbacks open the selector screens below, not text editors), Profiles list + Profile edit (active marker, derived `local_inference`, Set active, model picker per each of the 10 roles, `Preview & apply`; see Profiles bullet below), Providers list + Provider edit (`enabled` toggle; cloud egress warning surfaced when enabling a cloud provider), shared Preview (unified diff, scrolling, warnings), Validate (findings), and Error (load failures; Error → Validate → ESC returns to Error; Home → Validate → ESC returns to Home).
- **Compaction single-choice picker (dev-0052):** row `Compaction` opens `alh config > Models > Edit <model-id> > Compaction`. `compactionOptions` always includes `unprofiled` first (even if `policies/profiles.yaml` is missing or no model uses it); if `<coreDir>/policies/profiles.yaml` exists and parses, selectable profile keys follow in file order (entries that are objects, not `kind: external_manual`, not `selectable: false`; the current repo yields `unprofiled`, `1m`, `p4-256k` and excludes `seq-256k`); distinct non-empty `compaction` values from loaded models and the current staged value (if absent) are also merged in deduplicated order. The current value is marked `(current)`. If `policies/profiles.yaml` is missing, options fall back to `unprofiled` plus model `compaction` values. UP/DOWN or j/k move, Enter selects into the staged value, Esc cancels without changing, q/Ctrl-C quits; there is no typing.
- **Fallbacks ordered multi-select checklist (dev-0052):** row `Fallbacks` opens `alh config > Models > Edit <model-id> > Fallbacks` with all models in configured order except the current model itself (self never appears). Markers are `[ ] <id>` for unselected and `[<n>] <id>` for selected with the 1-based position in the staged order; the initial checked list is the current staged fallbacks order. UP/DOWN or j/k move; Space (`char: ` / `SPACE`) toggles (removes and renumbers preserving order when selected, appends to the end when unselected); Enter accepts the staged list; Esc discards checklist toggles and returns unchanged; q/Ctrl-C quits. An empty selection is valid, can be accepted into staged state, and applies cleanly (`fallbacks: []`).
- **Profiles (dev-0078, D-35):** Home → Profiles lists `sequential`/`parallel` with `(active)` marker, derived `local_inference` (from selected models' `profile` field) and role count. Profile edit rows: `Active: yes/no` (Enter sets this profile active), one row per all 10 catalog roles showing the effective model (`profile.models[role] ?? role.modelRef`) opening the existing model picker (`(current)` marked), and `Preview & apply`. `Local inference (derived): <1m|p4-256k|mixed|(none)>` and a note that edits apply only to `core/profiles.yaml`, provisioning requires `alh config install-open-code` + a new session, and local model reload may be required. Staged edits send only changed active/role values to `setProfile` through the same Preview/CAS/external backup/atomic write/reload path; validation errors stay on edit; no free text; no OpenCode config write, no model load/unload, no run state. Apply status includes the provisioning reminder and backup path. CLI parity: `config profiles`, `config set-profile`, `config set-profile-model`.
- **Hardening (dev-0061):** preview apply uses compare-and-swap via `expectedBeforeSha256`; if the target changed since preview, the apply is rejected with a clear error without write/backup and the pending preview is pruned. Only fields actually changed are sent in role/model preview/apply (so editing `compaction` on a model with `fallbacks: []` no longer forces a fallback). SIGINT/SIGTERM/SIGHUP restore the terminal (raw mode, cursor, alternate screen) and clean up listeners/timers; the stateful ESC parser buffers incomplete escape sequences across chunks with a 25ms lone-ESC timeout; Home/Edit screens window tiny terminals so the selected row stays reachable; an invalid stored role `tier` is shown raw and preserved on edits to other fields unless the user deliberately cycles it; the renderer sanitizes control/ESC bytes and measures wide/combining character cell widths so output stays within terminal columns/rows.
- Edits are staged; nothing is written until explicit Preview + `y` confirmation. `n`/Esc cancels; after apply it reloads and shows status with the backup path (now an external store path); `q`/Ctrl-C quits; Esc goes back; resize re-renders; terminal state/cursor/raw mode are restored in `finally` on all paths (including errors/Ctrl-C/signals). It reuses `src/config/{management,validation,diff,backups,restore,atomic}.ts` for the same declared fields (role `model_ref`/`tier`/`active`, model `compaction`/`fallbacks`, provider `enabled`, profile `active`/`models`), including surgical YAML preservation, diff, external backup, atomic durable write preserving mode/symlink, and reload; `model_ref_source`, facts, limits, capabilities, cost, and override provenance are not edited.
- Open TODOs remain for multi-file apply/locks/GC/CAS/crash recovery (`TODO-TUI-04`), doctor/health/preflight (`TODO-TUI-02`, `TODO-TUI-07`, PV-1/PV-3), `models.lock`/override provenance (`TODO-16`/`TODO-15`), catalog refresh, credentials UX (`TODO-TUI-08`), profile/compaction policy editing, charter/skill/permission boundaries (`TODO-TUI-09`), and a separate `alh-tui` app.

**OpenCode V2 agent config contract `[D]` (`D-30`, `D-31`; `src/config/opencode-install.ts`; `alh config install-open-code`):**

The current installer writes a V2 `agents` map merged into the target config (default `~/.config/opencode/opencode.json`):

| Agent ID | `mode` | `hidden` | `model` source | `system` source | Ordered `permissions` (`{action, resource, effect}`) |
|---|---|---|---|---|---|
| `alh-orchestrator` | `primary` | omitted (visible) | active profile `models.orchestrator` (fallback role `orchestrator` `model_ref`) | `core/opencode/orchestrator.md` (+ profile addendum when set) | `question * allow`, `subagent * deny`, subagent allows for the four `alh-*` subagents, secret `read`/`edit` denies + `read *.env.example allow`, `external_directory * ask` + sensitive-root denies, `shell git push * deny`, `shell git commit * allow`, `edit * deny` |
| `alh-builder` | `subagent` | `true` | active profile `models.builder` (fallback role `builder` `model_ref`) | `core/opencode/builder.md` | `question * deny`, `subagent * deny`, secret `read`/`edit` denies + `read`/`edit *.env.example allow`, `external_directory * ask` + sensitive-root denies, `shell git commit * deny`, `shell git push * deny` |
| `alh-verifier` | `subagent` | `true` | active profile `models.verifier` (fallback role `verifier` `model_ref`) | `core/opencode/verifier.md` | `question * deny`, `subagent * deny`, secret `read`/`edit` denies + `read *.env.example allow`, `external_directory * ask` + sensitive-root denies, `shell git commit/push` deny, `edit * deny` |
| `alh-researcher` | `subagent` | `true` | active profile `models.researcher` (fallback role `researcher` `model_ref`) | `core/opencode/researcher.md` | `question * deny`, `subagent * deny`, secret `read`/`edit` denies + `read *.env.example allow`, `external_directory * ask` + sensitive-root denies, `shell git commit/push` deny, `edit * deny` |
| `alh-architect` | `subagent` | `true` | active profile `models.architect` (fallback role `architect` `model_ref`) | `core/opencode/architect.md` | `question * deny`, `subagent * deny`, secret `read`/`edit` denies + `read *.env.example allow`, `external_directory * ask` + sensitive-root denies, `shell git commit/push` deny, `shell * deny`, `edit * deny` |

The secret deny globs cover `*.env`, `*.env.*` (except `.env.example`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*id_rsa*`, `*id_ed25519*`, `.ssh`, `.config/opencode`, `.aws`, `.gnupg`, `.git-credentials`, `.netrc`, `.npmrc`, and `.pypirc`. Sensitive `external_directory` denies cover `~/.ssh/*`, `~/.config/opencode/*`, `~/.aws/*`, `~/.gnupg/*`, and `~/.local/state/alh/backups/*`. Rules are ordered and OpenCode applies last-matching-rule-wins.

Rules:

- Agent IDs are exactly the five `alh-*` IDs above: `alh-orchestrator` is the single visible primary and the other four are hidden subagents (`D-30`, `D-31`). Do not provision legacy `harness-*` IDs; the installer removes legacy managed `harness-*` entries when present.
- Each agent carries `description`, `mode`, `hidden` on hidden subagents only, `model` projected fail-closed from the active harness profile `models.<role>` in `core/profiles.yaml` with fallback to the homonymous role `model_ref` in `core/roles.yaml` (`orchestrator`→`alh-orchestrator`, etc.; the installer requires readable valid `roles.yaml` and `profiles.yaml` with unique roles, valid `active` profile, non-empty model refs, and valid addendum path/file if set), `system` (`core/opencode/<role>.md` verbatim; orchestrator gets `orchestrator_prompt_addendum` appended only when configured by the active profile, e.g. parallel) and ordered `permissions` (`D-33`). There is no `steps` or `variant` (`TODO-19`/`TODO-28` projection remains open for those).
- Installer command and merge contract: `alh config install-open-code [--config <path>] [--core <dir>] [--dry-run] [--no-backup]`; default target `~/.config/opencode/opencode.json`, default core repo `core`. It parses existing JSONC (comments/trailing commas via `Bun.JSONC.parse`; rewrites normalize to pretty JSON and do not preserve comments), requires `core/roles.yaml` and `core/profiles.yaml`, projects active-profile per-role models (fallback role `model_ref`) and the parallel orchestrator addendum, merges idempotently into the V2 `agents` map, preserves all other top-level config keys and existing agents, removes legacy managed `harness-*` entries when present, never changes `default_agent` (still `gentle-orchestrator` per current user decision), backs up original bytes to the external backup store (`$XDG_STATE_HOME/alh/backups`, default `~/.local/state/alh/backups`; not next to the target), writes atomically (temp+fsync+rename+dir fsync) preserving mode and symlink targets, and prints JSON (`changed`, `configPath`, `backupPath?`, `agentIds`, `createdConfig`). `--dry-run` reports `changed` without writing or backing up. The real global `~/.config/opencode/opencode.json` was re-applied on 2026-12-20 (projected models + hardened permissions) and again on 2026-12-28 to project the dev-0065..dev-0068 prompt/workflow adjustments (D-34; external backup and dry-run afterward `changed:false`); the 2026-12-29 read-only dry-run after dev-0075..dev-0078 gives `changed:false` (sequential seed matches the installed agents; no real write/backup). `default_agent` remains `gentle-orchestrator`.
- Prompts include untrusted-input/prompt-injection guidance, quality-oriented tool selection, orchestrator context discipline for bounded shell output, documentation closure with the builder handoff `docs` field, safe parallel delegation on independent/disjoint paths, post-builder git inspection in the orchestrator, and gate env approval by name only (`--allow-env`, never secrets).
- The TUI must validate these structural rules before showing/applying generated config. Permission rules are policy, not a sandbox (`core/policies/permissions.yaml`; `NEXT-SESSION.md` §2.4; `D-33`): `shell` runs with host authority and can bypass `read`/`edit` denies. Full secret/auth schema remains open (`TODO-20`/`TODO-93`).
- The execution branch owns these agents and the deterministic execution CLI; the configuration/management branch owns provisioning into OpenCode config and future validation/doctor/diff/apply (`D-31`). Whether the TUI writes a managed/global/project file or another target is **`TODO-TUI-03`** (`TODO-23`, `TODO-95`); it must never interfere with execution-branch behavior silently.
- **`TODO-26`:** OpenCode version pin and feature detection are open. Doctor may report the detected version as information (current verification used OpenCode 2.3.0), but must not invent a required minimum version.

### 3.5 Inference profiles and local memory facts

Profile policy (`core/policies/profiles.yaml`, status draft):

| Profile | Model ref | Context | Parallel / slots | MTP | Notes |
|---|---|---:|---|---|---|
| `1m` (default) | `strata/strata-qwen4-1m` | 1,048,576 | 1 / 1 | true | Selectable; exclusive; `kv_pinned_ram_gib: 10.31`; `cold_prefill_s: 470`; constraint `parallel` must be 1; cannot coexist with 4 slots on the same weights. |
| `p4-256k` | `strata/strata-qwen4-256k-p4` | 262,144 | 4 / 4 | true | Selectable; `kv_pinned_ram_gib_per_slot: 2.58`; `slot_session_vram_gib: 0.77` (4 × 0.77 = 3.08 GiB total slot-session VRAM; RAM pinned is 4 × 2.58 = 10.32 GiB). |
| `seq-256k` | — | reference 262,144 | — | — | `kind: external_manual`, `selectable: false`, managed by operator; **not an `alh` profile**. |

**Harness profiles `[D]` (D-35; `core/profiles.yaml`):** `sequential` (default) and `parallel` are fixed profiles chosen at load/provisioning; each has `models` role→`model_ref` for all 10 catalog roles (fallback `core/roles.yaml`). Local inference compatibility is derived from the `profile` field of selected local models in `core/models.yaml` (for example `strata/strata-qwen4-1m` → `1m`, `strata/strata-qwen4-256k-p4` → `p4-256k`); validation rejects mixing incompatible local profiles within one harness profile and unknown/unselectable derived profiles, without duplicating memory facts. `orchestrator_prompt_addendum` optionally references `opencode/profiles/parallel-orchestrator.md` for atomic-task guidance; sequential omits it. The installer projects the active profile to the five `alh-*` agents; changing profile/models in config does not switch live sessions or load/unload models (local provider reload remains operator action; observed 1M↔p4-256k stop/restart reload ~60–80 s).

Rules and facts `[D]` (`D-08`; `NEXT-SESSION.md` §2.3; `profiles.yaml`):

- Reject `1m` with `parallel > 1` (1M batch > 1 is problematic: 3 × 10.31 GiB pinned KV).
- Profile selection/restart was designed pre-D-30 (`ProfileDecision`/`ProfileController`); it is not implemented in the current native execution branch or CLI. The recorded policy context remains: restart at task boundary only, no active workers, estimated 25–30 s, never switch mid-turn; ownership/mechanism is open (`TODO-58`, `TODO-60`, `TODO-61`, `TODO-63`).
- Fallback on switch failure: keep the currently loaded profile if it meets task minimums (context/slots/tools) and continue with `profile_degraded` (D-14 annotation + telemetry, not an event/state); otherwise `PAUSED`/`ESCALATE`. Task minimums/guard are `TODO-62`.
- Memory model components and classification come from `/props` + `/metrics`: `fits` / `degrades` / `wont_load`; `on_wont_load: fail_closed`; `on_degrades: policy_decision`; D-08 records `degrades` as acceptable latency risk, not a load failure. Tools/capabilities missing or `unknown` fail closed (`D-06`, `D-07`).
- Provider without documented/available `/props` and `/metrics`: fail closed; never apply qwen4 measured numbers to another provider.

TUI behavior:

- Display profiles, constraints, and memory facts derived from configured `/props` and `/metrics`; run read-only preflight for doctor/diagnostics. Never show measured qwen4 constants as universal values.
- TUI does **not** switch the live execution profile, restart the provider, or update a live session's `limit.context`. Mechanism, launcher, health timeouts, and whether profile state is global vs per-run are open (`TODO-58`, `TODO-60`, `TODO-61`, `TODO-63`). `current` selector semantics (`keep_loaded_profile_if_meets_task_minimums`) is marked ASSUMPTION in policy (`TODO-63`).
- Policy/profile editing, if exposed, follows schema-backed diff/apply and must preserve all `TODO`/`ASSUMPTION` fields as unresolved rather than filling values.

### 3.6 Compaction policy

Compaction and auto-compact policy (`core/policies/compaction.yaml`, `core/policies/auto-compact.yaml`; status draft, milestone 1.5 — end of phase 1, before phase 2; not first-slice execution behavior, `NG-08`):

- Scope: milestone 1.5, children forbidden, one worker; the auto-compact execution mechanism is not implemented yet (`D-10` open). Auto-compact is autonomous with safe checkpoint required; failure state `COMPACT_FAILED` falls back to native backstop; retry is **TODO** (AC-1).
- Trigger: fraction `0.25`; window `min(limit.input, limit.context)`; requires min tokens, growth (`min_growth_tokens` **TODO**), cooldown (`cooldown_s` **TODO**), task boundary, plus guards: no active children, no pending question, no critical section, no compact in flight.
- Profile values:

| Profile | Models | Context | Trigger tokens | Min tokens | Keep tokens |
|---|---|---:|---:|---:|---:|
| `1m` | `strata/strata-qwen4-1m` | 1,048,576 | 262,144 | 65,536 | 32,768 |
| `p4-256k` | `strata/strata-qwen4-256k-p4` | 262,144 | 65,536 | 32,768 | 24,000 |
| `unprofiled` | models with `compaction: unprofiled` (cloud 1M) | — | policy **TODO** | — | — |

- `unprofiled`: custom driver disabled until policy defined; only native backstop applies. Do not invent thresholds.
- Native backstop: enabled at `0.85` (`buffer: 15%`, `buffer_min_tokens: 16384`, `keep_tokens: 24000`); `buffer: "75%"` is forbidden.
- Summary model: source session, `model_ref: null`, variant `match_session` (**ASSUMPTION**, CP-1); align `agents.compaction.model` to the same model+variant before optimizing cache (`NEXT-SESSION.md` §2.10; `D-10` open). Cache metric `cache.read / (input + cache.read)` measured at 2.8% compaction vs 97.2% steps; fallback order align model/variant → generate + `session.compaction` hook → native compaction; prewarm forbidden.
- Sequence: persist artifacts + handoff → `compact` (steer) + `prompt` (queue) → end turn → `session.compaction.ended` → new turn. Idempotency key `compact:{run}:{task}:{attempt}`. Reconcile `session.compaction.started|ended|failed` on crash recovery.
- Forbidden: compact with active children, prewarm, buffer 75%, more than one worker, compact in critical section, compact with pending question, custom driver on unprofiled models.
- A/B compact on/off evaluation required at milestone 1.5 (`auto-compact.yaml` `evaluation`; `TODO-106` in runtime spec covers design).

TUI behavior:

- Show policy values, per-profile derived trigger/min/keep values, forbidden settings, and unresolved fields labeled `TODO`/`ASSUMPTION`.
- Permit schema-backed editing only where the policy schema defines fields; never coerce `unprofiled` into an invented policy.
- **`TODO-TUI-06`** (`TODO-28`, `D-10`, `TODO-26`): exact projection of compaction tuning into OpenCode config (`agents.compaction.model`, `compaction.auto`, `keep.tokens`) and which settings are effective in the installed OpenCode version are undecided. TUI must label such generated settings provisional and must not trigger, pause, or observe compaction on a live session.

---

## 4. Doctor, validation, and preflight

### 4.1 Validation layers

`alh-tui` validates before previewing an apply and exposes the same checks through doctor. Exact config schema/validator and cross-reference rules are **`TODO-15`**; the TUI must at minimum cover:

1. **YAML syntax:** parse all selected config files with a YAML parser (`PyYAML`/`js-yaml` approach documented in `core/policies/README.md`, or the implementation chosen under `TODO-15`). Report file path and line/column when available.
2. **Schema validation:** JSON Schema Draft 2020-12 for `core/schemas/*.json`, examples/validator (`core/schemas/validate.py`), and whatever config schemas `TODO-15` finalizes. Existing policy checks are only syntactic per `policies/README.md`; cross-reference validation is still open (`TODO-15`), so doctor must present it as TUI validation pending upstream contract.
3. **Cross-references:** every role `model_ref` resolves to a known model/provider; provider references exist and are enabled where required; charter paths and brief/handoff schema refs exist; permission profile references exist in `permissions.yaml`; profile `model_ref`s exist; compaction profile/model refs align; policy `ref:` links resolve; schema `$id`s are unique/stable. Missing or unknown required fields fail closed (`D-07`).
4. **Semantic policy checks already recorded:** reject `1m` with `parallel > 1`; never select `seq-256k` as an `alh` profile; forbidden compaction settings (`75%` buffer, prewarm, custom driver on unprofiled); role catalog bounds (3–5 active, max 10); current `alh` V2 permission rules from §3.4 (orchestrator allowlist, read-only subagents, architect shell deny); no tier/trigger/metric fields added to charters or native prompts; model unknown fields not replaced by defaults.
5. **Generated output validation:** OpenCode V2 config shape produced by `src/config/opencode-install.ts` (`agents.<alh-agent-id>` exactly the five `alh-*` IDs, `mode`, `hidden` on subagents, `model` projected from the homonymous `core/roles.yaml` role `model_ref` fail-closed, `system` from `core/opencode/*.md`, ordered hardened `permissions` per §3.4, no `steps`/`variant`, legacy managed `harness-*` entries removed, existing agents/top-level keys preserved, `default_agent` not modified, JSONC parsed/rewritten as pretty JSON); models.lock consistency when its format is fixed (`TODO-16`); no secret values in generated output. `steps`/variant projection remains deferred (`TODO-19`, `TODO-28`, `TODO-TUI-06`); role `model` projection shipped per `D-33`.
6. **Secrets/log hygiene:** configuration/diagnostics must not contain displayed secret values; suspicious secret-like values are flagged without echoing the value (`TODO-20`, `TODO-93`, `TODO-TUI-08`).

**Current shipped validation subset (dev-0047..dev-0063 plus profiles dev-0075..dev-0078):** `alh config validate [--core <dir>]` is read-only and returns JSON `{ok, coreDir, files:{roles,models,providers,profiles}, findings}` with findings `{severity:"error"|"warning", code, file, message, path?}`; exit is 0 when validation completes even if `ok:false`. It checks file readability/YAML parse/mapping root/`version: 1`; roles shape, unique `id`, tier `lead|review|exec`, boolean `active`, non-empty `model_ref` existing in models, active count within numeric `catalog.active_min..active_max`, `catalog.active_default` references existing roles, and warning `roles.disabled_provider` for active roles using a model from a disabled provider; models shape, unique `id`, provider existing in providers, `fallbacks` as an array (empty `[]` valid) of existing non-self unique model ids with warning `model.cloud_fallback_egress` when a local/internal model lists a cloud/external fallback, and non-empty string `compaction` validated against selectable `policies/profiles.yaml` values when present (today `unprofiled`, `1m`, `p4-256k`; `seq-256k` excluded); providers map/objects, boolean `enabled`, and `defaults.tier_provider` references existing providers; profiles shape (required `sequential` and `parallel`), `active`, per-role model refs for all 10 roles, addendum path under `opencode/` with non-empty file, derived local inference profile compatibility/selectability. No-op mutations also re-run validation. It does NOT require model facts/limits/capabilities/cost (D-07 missing/unknown stays fail-closed at runtime), does not check charters/schemas/policies/permissions yet, and performs no network probes or `models.lock` checks. Full schema validation/cross-reference validation and doctor remain open (`TODO-15`, `TODO-TUI-02`); catalog refresh and provider health/preflight remain open (`TODO-TUI-07`, PV-1).

### 4.2 Provider health and preflight

- **Configured endpoints only.** Use `base_url`/direct URLs and probe paths from `providers.yaml`; do not scan arbitrary ports or substitute endpoints.
- **Strata (local):** HTTP probes against configured origin (`8090` autoload proxy; direct `8080` listed as fallback/direct URL): `/props` and `/metrics`; preflight validates `n_ctx` and `slots`; diagnostics read memory/VRAM/engine fields and classify per D-08/policy. Health display must show observed raw facts and source/time; missing endpoint/unparseable response = fail closed finding, never guessed values. No auth is configured (`auth.mode: none`).
- **OpenCode Go:** discovery `opencode models` filtered by `opencode-go/`; limits/capabilities/cost come from catalog/snapshot/override. `core/providers.yaml` records health method `adapter_auth_status` with **status TODO** (PV-1); the pre-D-30 execution adapter is retired, so no health probe mechanism is decided. Until decided, doctor may verify that required auth presence is reported by the OpenCode CLI, but must not claim an unimplemented health mechanism. Missing auth reports an error without displaying the key.
- **DeepSeek (optional):** disabled/unverified by default; probes only when explicitly enabled/configured; auth env name shown, value never shown.
- **Timeouts/retries/launcher:** probe timeouts, launcher/restart behavior, health-check retries, and `props_match` details are **`TODO-58`**. Doctor probes are read-only and must not start/restart the local provider.
- **Egress warning:** any cloud provider check/selection displays locality `cloud`, `data_class: external`, and no automatic redaction (`TODO-96`). TUI must not send local data or secret values during probes.

### 4.3 Doctor report (working contract)

> **ASSUMPTION A-TUI-03:** the following doctor report shape/severity is a proposed internal contract; no upstream doctor schema is decided (**`TODO-TUI-02`**, `TODO-15`).

Each finding has: stable `code` (e.g., `config.yaml_syntax`, `config.schema`, `ref.missing`, `provider.health`, `profile.wont_load`, `provision.architect_temp_dir`, `secret.exposure`), `severity` (`error` blocks apply; `warning`/`info` non-blocking), `category` (`syntax|schema|reference|policy|provider|health|profile|compaction|provisioning|secret`), `source` (file path or probe URL), `message` (no secrets), optional `location` (line/column/JSON pointer), optional `remediation` hint. Doctor returns observations and exit status/report; it never writes config or invokes execution-branch mutations.

---

## 5. Diff, apply, backups, and secrets

### 5.1 Diff preview

For any candidate change, the TUI computes and displays:

- every target file path (source config, generated `models.lock`, or managed OpenCode config);
- a unified diff line-by-line against the captured baseline;
- validation/doctor findings for the candidate (blocking errors prevent apply; exact blocking policy pending `TODO-TUI-02`/`A-TUI-03`);
- provenance/impact warnings: model facts used and their source (`snapshot`/`override`/`remote catalog`), cloud/external data-class egress warning, permission/profile/compaction changes, and whether the change requires future process/session reload;
- backup plan.

Diff is read-only. Repeated preview of the same edit must be stable (no writes, no backups, no timestamps embedded in generated content unless required by schema).

### 5.2 Explicit apply, confirmation, and backups

Behavioral requirements (derived from the management scope and explicit diff/apply requirement):

1. No file is written before validation succeeds and the user confirms the exact diff (targets + content/diff shown).
2. Apply must re-check the baseline before writing; if the target changed outside the TUI since the diff was computed, abort, report the conflict, and require a fresh diff/preview.
3. Before overwriting an existing file, create a backup of its previous bytes. Backups must preserve file permissions and must never be written into logs or diffs containing secret values.
4. Apply reports each written path, old/new content hashes, backup references, and validation result. It must not silently overwrite, silently merge, or silently roll back.
5. Restoring a backup goes through the same validate → diff → confirm → backup → apply path.

Current shipped apply baseline: `alh config install-open-code` (`src/config/opencode-install.ts`) parses JSONC, requires `core/roles.yaml` and projects role `model_ref` into agents, emits hardened V2 permissions, merges V2 `agents` idempotently, preserves all other top-level keys and existing agents, removes legacy managed `harness-*` entries, backs up original bytes to the external backup store (`$XDG_STATE_HOME/alh/backups`, default `~/.local/state/alh/backups`) by default (`--no-backup` disables), writes atomically (temp+fsync+rename+dir fsync preserving mode/symlink), never changes `default_agent`, and prints JSON. Config mutations (`set-role`, `set-model`, `set-provider-enabled`; dev-0047 plus dev-0054..dev-0063) add surgical YAML edits over node ranges that preserve all untouched bytes, comments, spacing, ordering, and newline style; the candidate is re-parsed and cross-validated before any write (including no-op requests, which fail on a broken config); JSON is `{changed, file, dryRun, diff, beforeSha256, afterSha256, backupPath?, warnings?}` (optional fields omitted when absent) with a unified line diff (`--- a/<basename>` / `+++ b/<basename>`, 3 context lines, deterministic LCS, CRLF-safe); unchanged requested values return `changed:false`, empty diff, identical hashes, and no write/backup; invalid candidates fail on stderr with exit 1 before write/backup; writes are atomic temp+fsync+rename+dir fsync preserving original file mode and symlink target, verified by sha256; backups go to the external store keyed by canonical target path with collision-safe ids, `.bak` bytes + JSON sidecar metadata, preserving original bytes/mode; `--no-backup` skips; `--dry-run` reports without writing or backing up; commands never write outside `--core` (and the external backup store), never store or print credentials/secret values, never execute sessions, and never touch ledger/gate/artifacts/landing state. Each config mutation edits one target file only; TUI-wide diff/apply mechanics and backup GC/retention remain open (`TODO-TUI-04`).

**Shipped TUI apply behavior (dev-0049, `dd22b93`; Models selectors dev-0052, `0e414e0`; hardening dev-0061, `73caedc`; Profiles dev-0078):** `alh config tui` stages edits in memory, sends only changed fields for preview/apply, and only writes after the shared Preview screen (unified diff, scroll, warnings) plus explicit `y` confirmation; `n`/Esc cancels. Preview apply uses compare-and-swap (`expectedBeforeSha256`); if the target changed since preview, apply fails with a clear error without write/backup and the pending preview is pruned. Model edits use the Compaction single-choice picker (always starting with `unprofiled`) and Fallbacks ordered checklist only (no free-text inputs); empty fallbacks are valid and apply cleanly. Profile edits use selectable active/model pickers only, apply solely to `core/profiles.yaml`, and remind that provisioning (`install-open-code` + new session) and local model reload are operator actions; the TUI never writes OpenCode config or loads/unloads models. On apply it reuses the same candidate validation, surgical YAML preservation, external-store backup, and atomic durable mode/symlink-preserving write as the CLI, then reloads and reports status with the external backup path. SIGINT/SIGTERM/SIGHUP restore terminal state/cursor/raw mode and clean listeners; the stateful ESC parser buffers split sequences with a 25ms lone-ESC timeout; small screens window Home/Edit rows; invalid stored role tiers are preserved raw unless deliberately cycled; renderer sanitizes control/ESC and measures wide/combining widths; Error → Validate → ESC returns to Error. Terminal state/cursor/raw mode is restored in `finally` on all paths (including errors/Ctrl-C/signals); non-TTY invocation fails with `config tui requires an interactive terminal (TTY)` exit 1 and no escape output. Each TUI mutation still edits one target file only; multi-file apply/locks/GC/crash recovery (`TODO-TUI-04`), active-session coordination (`TODO-TUI-05`), and exact reload/restart semantics remain open.

Open mechanics — **`TODO-TUI-04`** (linked to `TODO-14`, `TODO-15`): lock file protocol, whether multi-file applies are all-or-nothing or staged, backup retention/GC policy across the external store, crash recovery if apply is interrupted mid-set, and interaction with concurrent editors/CLI/execution config reads. Single-file compare-and-swap (`expectedBeforeSha256`), external backup location/format (`.bak` + sidecar), validation/diff, and atomic temp+fsync+rename+dir fsync writes shipped for the declared fields/config targets; multi-file and GC/crash mechanics remain open.

> **ASSUMPTION A-TUI-04:** working safety baseline for implementation planning is: capture path+content hash → full validation → explicit confirm → backup → write via safe replacement where the platform/target permits → verify on-disk content hash → report. Single-file CAS/atomic replace is now shipped; multi-file atomicity/rollback/locking remains pending `TODO-TUI-04`.

### 5.3 Secrets and logs

- **Never display or log secret values**, environment variable values used for auth, authorization headers, or key material. This applies to UI, diffs, error messages, doctor output, probe logs, and backups.
- Provider config may reference auth by mode/env variable name; showing the env var name is allowed, showing its value is not.
- Generated OpenCode config must not embed provider API keys; credentials remain managed by the environment/OpenCode auth path (OpenCode Go auth is stored in OpenCode; `NEXT-SESSION.md` §2.2/§2.4; `D-31`).
- The installer now emits conservative secret `read`/`edit` denies (with `.env.example` exceptions), `external_directory` ask+denies and shell git rules in generated agents (`D-33`); the full deny list/auth schema remains open (`TODO-20`, `TODO-93`), and `shell` can bypass `read`/`edit` rules (policy, not sandbox). Credential input/rotation UX is open (`TODO-TUI-08`). Until decided, the TUI reports auth status and defers credential management to the provider/external mechanism; it must not add a secret-entry field that stores keys.
- Doctor should flag accidental secret-like values without printing them; redaction rules for diagnostics/logs are TUI-side requirement pending exact upstream deny list. Egress/redaction to cloud providers is undecided (`TODO-96`); cloud locality warnings must be explicit (`redaction: none` recorded in providers policy).

### 5.4 Idempotency and concurrency

- Read-only operations (list/inspect/validate/doctor/diff) are side-effect-free and deterministic given the same inputs, except configured health probes and explicit catalog refresh (network read; persistence policy `TODO-TUI-07`).
- Applying an identical candidate (content hashes equal current target) is a no-op with explicit feedback; it must not create duplicate backups or rewrite files unnecessarily. Exact idempotency-key representation for management operations is `TODO-TUI-01`/`TODO-TUI-04`.
- No last-writer-wins: for single-file config targets, preview apply uses CAS via `expectedBeforeSha256`; if the baseline hash differs at apply time, it refuses without write/backup and prunes the preview (shipped in dev-0061). Multi-file locking/CAS remains `TODO-TUI-04`.
- **Active-session coordination (`TODO-TUI-05`):** the TUI cannot see execution-branch runs or active OpenCode workers through a decided channel (`TODO-01`, `TODO-02`, `TODO-03`), so it cannot prove “no active workers/run” before changing config. Under `A-TUI-05`, changes are treated as taking effect on future loads/processes, and TUI must warn that reload/restart implications are open (`TODO-28`, `TODO-58`, `TODO-60`, `TODO-61`). Whether apply must block while sessions run is undecided.

---

## 6. Typical flows

### 6.1 First-run setup

> **Shipped subset (dev-0047..dev-0063):** `alh config validate` and the TUI Home/Validate screens cover the current subset checks (including cross-validation/warnings); `alh config tui` Roles/Models/Providers screens allow limited staged changed-field edits with preview/CAS/confirm/external backup, and `config backups list|restore` ships for single targets. The full first-run flow below (doctor, health/preflight probes, catalog refresh, `models.lock`, TUI agent-provisioning preview) remains draft/open.

1. Resolve configuration roots/precedence (`TODO-14`) and show exactly which core/user files are in scope under the chosen management channel (`TODO-01`, `TODO-02`, `A-TUI-01`; currently `--core <dir>`, default `core`).
2. Run validation/doctor on providers, models, roles, policies, schemas, charters, and catalog snapshot (YAML syntax, schemas/references pending `TODO-15`). Current subset: `alh config validate` / TUI Validate screen (§4.1).
3. Discover providers via configured methods (`opencode models` for `opencode-go`, `/props` + `/metrics` for `strata`, `/v1/models` for `llama`; `llama` health/preflight remains `PV-3` TODO). Report missing auth or unreachable endpoints as findings; never fabricate model facts or secrets.
4. Resolve models from overrides/catalog/snapshot; show per-field provenance and `unknown` fields; warn when snapshot fallback is used (`D-07`). Resolve/generate `models.lock` preview once format is decided (`TODO-16`).
5. Preview generated OpenCode V2 agent config from `core/opencode/*.md` and `core/roles.yaml` using the current installer shape (`agents.alh-orchestrator`, `agents.alh-builder`, `agents.alh-verifier`, `agents.alh-researcher`, `agents.alh-architect`; hidden subagents; `model` projected from homonymous role `model_ref` fail-closed; ordered hardened permissions per §3.4; no `steps`/`variant`; `TODO-23`). Validate §3.4 rules, that legacy managed `harness-*` entries would be removed, and that `default_agent` is preserved/not modified.
6. Preview diff of generated/proposed files only (no writes yet); show cloud/external egress warnings and profile/memory facts from `/props` + `/metrics`.
7. User confirms; TUI backs up and applies (`TODO-TUI-03`, `TODO-TUI-04`; current `alh config install-open-code` baseline does JSONC parse, JSON pretty normalization, idempotent merge, projected models/permissions, external backup, atomic durable write preserving mode/symlink, and `--dry-run`). Report paths, hashes, backups, and any open warnings. No OpenCode session is started.

### 6.2 Add or change a provider/model

1. Inspect providers/models with `alh config providers` / `alh config models` (read-only JSON; `[--core <dir>]`) or the TUI Home → Providers/Models lists. Current CLI may toggle only `enabled` via `alh config set-provider-enabled <provider-id> --enabled true|false [--dry-run] [--no-backup]`; the TUI Providers list/edit surfaces the same `enabled` toggle and the cloud egress warning. Other provider/model field edits remain schema-backed work (`TODO-15`), and entering credential values is outside current TUI scope (`TODO-TUI-08`). Enabling a cloud provider returns the non-blocking warning `provider.cloud_egress` (cloud/external data leaves host, `allowed_with_warning`, `redaction: none`, `TODO-96`) and never stores/prints credentials.
2. Run `alh config validate` (or TUI Validate) for the shipped subset (§4.1) and validate discovery/auth references and endpoints; test read-only health/preflight if configured (`§4.2`; doctor/health remain open `TODO-TUI-02`, `TODO-TUI-07`, PV-3 for `llama`).
3. For a model, choose source: live catalog refresh (explicit, TTL/live policy `TODO-TUI-07`), pinned snapshot, or recorded override (date+rationale required by `D-07`/`models.yaml`). Do not create default limits/capabilities; missing fields remain `unknown` and fail closed where guards require them. Current CLI may edit only non-empty `compaction` and/or ordered `fallbacks` via `alh config set-model <model-id> [--compaction <value>] [--fallbacks <id,id,...>] [--clear-fallbacks] [--dry-run] [--no-backup]` (empty fallbacks settable via `--fallbacks ""` or `--clear-fallbacks`); the TUI Models list/edit exposes selector controls only for the same fields, with no free-text editors (dev-0052, `0e414e0`): Compaction opens a single-choice picker whose options always start with `unprofiled` and derive from selectable `policies/profiles.yaml` profile keys (current repo `unprofiled`/`1m`/`p4-256k`, `seq-256k` excluded) plus distinct loaded-model/current `compaction` values, current marked `(current)`, falling back to `unprofiled` + model values if `profiles.yaml` is missing (UP/DOWN or j/k move, Enter selects, Esc cancels without change, q/Ctrl-C quits); Fallbacks opens an ordered multi-select checklist of all non-self models in configured order with `[ ] <id>` / `[<n>] <id>` markers (1-based staged position), initial list = staged fallbacks, Space toggles/renumbers/removes or appends, Enter accepts the staged list, Esc discards toggles, q/Ctrl-C quits, self never appears. Empty fallbacks are valid and apply cleanly. Facts/limits/capabilities/cost and override provenance are not edited (`TODO-15`/`TODO-16` open).
4. Show model resolution preview and provenance; validate role/profile fallback references and warnings (`alh config validate` covers existing fallback ids/provider references, compaction profiles, active_default/tier_provider, and `model.cloud_fallback_egress`/`roles.disabled_provider` warnings in the shipped subset).
5. Preview diff (`--dry-run` prints the unified diff and hashes without write/backup; TUI staged changed-field edits show the shared Preview screen with CAS and require explicit `y` confirmation), confirm, backup (external store), and apply (`§5.2`); the TUI restores terminal state on all paths/signals. Cloud changes warn about data leaving host; no silent fallback or redaction is assumed. Catalog refresh, override editing, TUI target (`TODO-TUI-03`), and multi-file/TUI-wide apply mechanics (`TODO-TUI-04`) remain open.

### 6.3 Switch a role's model

1. Inspect role with `alh config roles` (read-only JSON) or the TUI Home → Roles list → Role edit screen, and inspect tier, current `model_ref`, `model_ref_source`, permissions, charter, schemas, and max steps; run `alh config validate` (or TUI Validate) for the shipped subset (§4.1).
2. Choose an enabled provider/model from the registry (any provider selectable per policy; execution resolution precedence remains `constraints > role > tier > default`; final tier mapping `TODO-17`).
3. Validate model exists, required capabilities/limits are known for the role/task requirements (`D-06`/`D-07`; unknown required fields fail closed). Show capability/context/data-class differences and warnings; do not silently pick a fallback. Current `alh config set-role --model` validates that the candidate `model_ref` exists in `models.yaml`; the TUI model picker offers existing models (e.g. `llama/muse-glimmer-1.5` is selectable).
4. Update declared role `model_ref` in candidate with `alh config set-role <role-id> --model <ref> [--tier lead|review|exec] [--active true|false] --dry-run` then apply; the TUI Role edit uses the same declared fields via a model picker, tier cycle `lead`/`review`/`exec`, and active toggle. Only declared `model_ref`/`tier`/`active` change, `model_ref_source` and all other fields/comments stay untouched. Native OpenCode agents omit `steps`/`variant`; their `model` is projected from the active profile `models.<role>` or fallback role `model_ref` when `alh config install-open-code` runs (fail-closed, `core/roles.yaml` and `core/profiles.yaml` required; `D-33`/`D-35`), so editing `core/roles.yaml`/`core/profiles.yaml` does not rewrite already-installed agents until they are reinstalled; profile selection takes effect at provisioning/new session, not per task. Tier→model mapping (`TODO-17`), `steps`/variant (`TODO-19`), broader provisioning (`TODO-23`), per-run selection semantics (`TODO-28`) remain open.
5. Preview diff (`--dry-run` shows only the intended field hunk; in the TUI staged changed-field edits require explicit Preview + `y` confirmation with CAS); user confirms; external backup/apply (`§5.2`; backups in `$XDG_STATE_HOME/alh/backups`, `--no-backup` skips in CLI; TUI reloads and shows status with the external backup path, restoring terminal state). The TUI does not change a live execution selection; execution may resolve differently or reject per `TODO-17`/`TODO-28`; TUI target/ownership and multi-file apply remain open (`TODO-TUI-03`, `TODO-TUI-04`).

### 6.4 Generate/apply OpenCode V2 config

1. Generate candidate `agents` map from `core/opencode/*.md`, `core/roles.yaml` and installer rules (`src/config/opencode-install.ts`; `D-30`, `D-31`, `D-33`): `alh-orchestrator` primary visible + four hidden subagents, `model` projected from each homonymous role `model_ref` fail-closed, hardened ordered permissions per §3.4. No `steps`/`variant` (`TODO-19`/`TODO-28` projection remains open for those).
2. Validate shape and rules from §3.4 (exact `alh-*` IDs, `mode`, `hidden` on subagents, projected `model`, `system` prompt text, ordered `permissions`, no legacy managed `harness-*` entries, JSONC parsing).
3. Choose managed target/ownership (`TODO-TUI-03`; current CLI default `~/.config/opencode/opencode.json` with `--config`, `--core`, `--dry-run`, `--no-backup`; global vs project/managed config, `OPENCODE_CONFIG_CONTENT` interplay, `TODO-23`, `TODO-95`). Show target paths explicitly; never edit user branches/worktrees or execution ledger/gate/landing state.
4. Report OpenCode version/feature uncertainty (`TODO-26`) and active-session/reload warning (`TODO-TUI-05`, `A-TUI-05`). `default_agent` is preserved and not modified (currently `gentle-orchestrator` per user decision). The real global config was re-applied on 2026-12-20 after the projection/permission changes and on 2026-12-28 for the dev-0065..dev-0068 prompt/workflow adjustments (D-34).
5. Show diff; confirm; backup (external store); apply; verify written content hash. Current installer baseline: JSONC parse + pretty JSON rewrite, idempotent merge preserving other top-level keys and existing agents, projected models and hardened permissions, legacy managed `harness-*` removal, external backup (not next to target), atomic durable write preserving mode/symlink. TUI-wide mechanics remain `TODO-TUI-04`. TUI does not start/attach OpenCode sessions (`TODO-03`, `TODO-83`).

### 6.5 Doctor failures

1. Run doctor; group findings by severity/category (proposed contract `A-TUI-03`) and show source path/endpoint and evidence without secrets.
2. Blocking errors (e.g., syntax error, missing required reference, `wont_load` profile, invalid generated config) prevent apply until corrected. Warnings (snapshot fallback, cloud egress, unimplemented policy TODOs) require explicit acknowledgement but do not get auto-fixed.
3. Offer edit navigation to the relevant config field; fixes still go through validation → diff → explicit confirmation → backup/apply. Never auto-repair silently.
4. Provider probe failures report observed failure; retry when endpoints/auth/config change; never substitute guessed facts or defaults.

### 6.6 Compaction tuning

1. Select profile/model and view effective policy from `compaction.yaml`/`auto-compact.yaml`: trigger fraction `0.25`, per-profile trigger/min/keep tokens, guards, native backstop `0.85`/`15%`/`keep 24000`, forbidden values.
2. Edit only defined policy fields via schema-backed diff; preserve `TODO` values (`min_growth_tokens`, `cooldown_s`, unprofiled policy, `COMPACT_FAILED` retry) as unresolved — do not invent numbers.
3. For `unprofiled` models, show custom driver disabled and native backstop only. For `1m`, show exclusive/parallel=1 constraints; for `agents.compaction.model`, show alignment requirement and `D-10` pending projection (`TODO-TUI-06`); native `alh` agents now carry a projected role `model` (`D-33`) but omit `steps`/`variant`.
4. Preview diff, confirm, backup/apply. Milestone 1.5 availability is marked draft; TUI never triggers compaction or edits live sessions.

---

## 7. Open TODO and ASSUMPTION registry

The shipped config CLI subset (dev-0047..dev-0063), TUI MVP (dev-0049), Models selector controls (dev-0052), and hardening (dev-0061) do not resolve the open TODO/ASSUMPTION decisions below; references to the shipped subset are factual scope notes only. `TODO-TUI-02`/`TODO-TUI-04`/`TODO-TUI-05`/`TODO-TUI-07`/`TODO-TUI-08`/`TODO-TUI-09` remain open for doctor, multi-file apply/locks/GC/crash mechanics, active-session coordination, catalog refresh, credentials UX, and edit boundaries respectively. Single-target backup list/restore and single-file CAS/atomic writes shipped as portions of operation 8/A-TUI-04 without settling those open decisions.

### 7.1 Inherited TODO references from `docs/runtime-spec.md` (not resolved here)

| ID(s) | Topic in this spec |
|---|---|
| `TODO-01`, `TODO-02` | Execution branch↔config CLI↔TUI↔benchmark contract; `alh-tui` working-name management channel (same API vs files/CLI). |
| `TODO-03` | How execution/run status appears in OpenCode TUI. |
| `TODO-14`, `TODO-15` | Config roots/precedence; config schemas/validator and cross-reference validation. |
| `TODO-16` | `models.lock` format/location/source semantics. |
| `TODO-17`, `TODO-19`, `TODO-28` | Tier→model mapping; `max_steps` projection to `steps` and per-run model/tier/profile projection. Role/profile model projection to agent `model` shipped via `install-open-code` per `D-33`/`D-35`; `steps`/variant, per-run selection, and tier/override semantics remain open/deferred. |
| `TODO-18` | Policy file contents still marked TODO (e.g., lens rubric refs). |
| `TODO-20`, `TODO-93` | Provider auth/secrets schema and secret/config deny list. |
| `TODO-23`, `TODO-26` | Role→OpenCode agent mapping/provisioning details beyond the current D-30/D-31 installer shape; OpenCode version pin and feature detection (smoke verified OpenCode 2.3.0). |
| `TODO-31`, `TODO-72`, `TODO-82` | Interactive questions/Clarify channel and approvals channel/human identity (out of scope for TUI). |
| `TODO-57`, `TODO-58`, `TODO-60`, `TODO-61`, `TODO-62`, `TODO-63` | Local inference profile file/schema, launcher/health/preflight/timeouts, `limit.context` update, profile global vs per-run, task minimums, `current`/`seq-256k` semantics. Harness profiles now ship as `core/profiles.yaml` (D-35); local inference policy schema, launcher, and live-switch/per-run semantics remain open. |
| `TODO-79`, `TODO-80`, `TODO-81`, `TODO-84`, `TODO-85` | API transport/auth/versioning, names/payloads/idempotency, public vs internal ops, CLI↔execution branch, exit codes/JSON. |
| `TODO-83` | How to attach to OpenCode TUI (execution channel, not TUI management). |
| `TODO-95`, `TODO-96` | Control-plane/managed-config hardening; egress/data-class/redaction and proxy policy. |
| `TODO-107` | Deployment scope (single local machine vs remote/multi-user). |
| `D-10` (OPEN-DECISIONS pending) | Auto-compact cache alignment/fix, including `agents.compaction.model` before optimizing. |

### 7.2 TUI-local TODO (decisions missing; not answered here)

| ID | Missing decision | Where used | Blocks |
|---|---|---|---|
| `TODO-TUI-01` | Internal management port contract: operation schemas, error format, idempotency keys for validation/doctor/apply under whichever channel `TODO-01`/`TODO-02` chooses. | §2.3, §5.4 | Implementation of channel adapter/API. |
| `TODO-TUI-02` | Doctor report schema, stable finding codes, severity taxonomy, and exact blocking policy for warnings/errors. | §4.3, §6.5 | Doctor contract/tests. |
| `TODO-TUI-03` | Managed OpenCode config target and ownership: core vs user/global/project file, `OPENCODE_CONFIG_CONTENT` interplay, `OPENCODE_DISABLE_PROJECT_CONFIG=1`/managed config interaction. | §3.4, §6.4 | Provisioning apply path. |
| `TODO-TUI-04` | Diff/apply file mechanics: locking, atomicity across files, backup retention/GC/crash recovery, rollback, concurrent editor handling. Single-file preview CAS (`expectedBeforeSha256`), external backup store location/format (`$XDG_STATE_HOME/alh/backups`, `.bak`+sidecar), `backups list|restore`, and atomic temp+fsync+rename+dir fsync writes shipped for single targets; multi-file/GC/crash mechanics remain open. | §5.2, §5.4 | Safe apply implementation. |
| `TODO-TUI-05` | Coordination with active execution/OpenCode sessions: whether apply must refuse while runs/workers are active, and how config reload/restart is signalled. | §3.4, §5.4, §6.4 | Apply preconditions/UX. |
| `TODO-TUI-06` | Exact OpenCode compaction config projection and supported settings for installed OpenCode version; milestone availability of tuning UI. | §3.6, §6.6 | Compaction provisioning. |
| `TODO-TUI-07` | Catalog refresh policy for TUI: live catalog TTL, offline behavior, when/how snapshot file is updated and recorded. | §3.3, §6.2 | Refresh behavior. |
| `TODO-TUI-08` | Credential provisioning/rotation UX and TUI-side redaction/diagnostics rules beyond “never display/store/log secrets”. | §3.2, §5.3 | Auth handling UX. |
| `TODO-TUI-09` | Whether TUI may edit charters, skills, permission rules, or policy values, or only preview generated role config; scope of editable role fields. | §3.4, §3.6 | Edit capability boundaries. |

### 7.3 ASSUMPTION (working interpretations; confirm or replace)

| ID | Assumption | Where | Note |
|---|---|---|---|
| `A-TUI-01` | Config files are the configuration source of truth manipulated locally; validation/preflight/apply may run in-process or via CLI without requiring a long-lived runtime daemon. | §2.2, §6.1 | Depends on `TODO-01`/`TODO-02`; not decided. |
| `A-TUI-02` | TUI is single-user, local, same OS user/host; no remote/multi-user auth UI design here. | §1.3 | Depends on `TODO-107`; not decided. |
| `A-TUI-03` | Doctor findings use proposed code/category/severity shape; `error` blocks apply, `warning`/`info` do not. | §4.3, §5.1, §6.5 | Internal working contract; final schema `TODO-TUI-02`. |
| `A-TUI-04` | Safe apply baseline: base hash check → validate → confirm → backup → safe write → verify content hash; no silent partial/success. | §5.2, §5.4 | Single-file CAS/atomic/external backup shipped; multi-file atomicity/rollback/GC pending `TODO-TUI-04`. |
| `A-TUI-05` | TUI config changes affect future loads/processes; TUI does not attach to or mutate active sessions, and reload/restart consequences are warnings pending the execution-branch contract. | §5.4, §6.4 | Depends on `TODO-TUI-05`; not decided. |
| `A-TUI-06` | Editing a role's declared `model_ref` updates source config/provisioned output, but the execution branch retains its own resolution guards/precedence and may reject or override. | §3.4, §6.3 | Depends on `TODO-17`/`TODO-28`; not decided. |
