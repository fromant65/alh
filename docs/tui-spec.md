# Management TUI specification — `harness-tui` v0.1

Status: draft for implementation planning.  
Date: 2026-12-19.  
Authoritative inputs: `docs/NEXT-SESSION.md` and `docs/fsm-spec.md` win over older documents. Decisions D-01..D-29 live in `docs/OPEN-DECISIONS.md`; this document does not resolve new product decisions. Policies in `core/policies/` and facts in `core/*.yaml`, `core/catalog/go.catalog.json`, `core/schemas/` and `core/charters/` are normative configuration inputs where they record an existing decision.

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

`harness-tui` is a **separate management/configuration application** for `local_harness` **`[D]`** (`NEXT-SESSION.md` §1; `D-11`; `runtime-spec.md` §0.1, §1.3). It lets a user inspect, edit, validate, preview, diff, and explicitly apply harness configuration and provisioning outputs:

- providers and model registry data;
- roles, tiers, and per-role model references;
- OpenCode V2 agent/config provisioning;
- inference profiles and local memory facts;
- compaction policy;
- doctor/preflight diagnostics;
- explicit configuration diff/apply with backups.

It does **not** execute runs or sessions. The runtime `harness` remains a headless CLI + local API; OpenCode's TUI is the execution UI for the first slice (`NEXT-SESSION.md` §1; `D-01`).

### 1.2 In scope `[D]` (`NEXT-SESSION.md` §1; `D-11`)

| Capability | Scope |
|---|---|
| Providers | Inspect providers, locality/data class, discovery/auth mode, enable/disable where schema allows, validate references, run configured health/preflight probes. |
| Models | Inspect model facts/overrides, refresh the pinned cloud catalog when requested, resolve models to `models.lock` (format pending TODO-16), show provenance and `unknown` values. |
| Roles and tiers | Inspect the role catalog and tier/model references, edit declared role configuration explicitly, validate references. |
| Agent provisioning | Generate and preview OpenCode V2 agent config fragments in the shape decided by D-27; apply managed output only after validation, diff, and explicit confirmation. |
| Profiles and memory | Display local inference profiles and memory-model facts from provider `/props` and `/metrics`; classify load feasibility using policy/D-08; never hardcode provider values. |
| Compaction | Display and edit compaction/auto-compact policy values that are defined; surface TODOs, forbidden settings, and provisional values. |
| Doctor/preflight | Validate YAML syntax, schemas, cross-references, provider health/endpoints, generated config shape, and secret/log hygiene. Read-only unless the user starts an explicit apply flow. |
| Diff/apply | Compute a candidate change, validate it, show a per-file diff, require explicit confirmation, back up affected files, and write safely. |
| Backups | Preserve previous file contents before overwriting; restore through the same validate/diff/confirm path. |

### 1.3 Non-goals `[D]` (`D-11`; `runtime-spec.md` §1.2, §1.3)

- **No session or run execution.** `harness-tui` never starts, pauses, resumes, attaches to, or aborts a run; never runs a worker/agent session; never drivers the FSM.
- **No ownership of run state.** It does not own or mutate the ledger, FSM state, counters, constraint epoch, task scheduling, sessions, worktrees, gate/seal, landing lock/queue, or integration flow (`D-02`, `D-04`, `D-05`; runtime-spec §1.3).
- **No clarify or approval UI.** It does not answer Clarify questions, emit `ClarifyDecision`, approve/reject escalations, or act as a human-approval channel. Those channels remain open (`TODO-31`, `TODO-72`, `TODO-82`).
- **Not the execution UI.** OpenCode TUI remains the first-slice execution UI (`NEXT-SESSION.md` §1). How runtime run status appears in OpenCode TUI is undecided (`TODO-03`).
- **Not part of the benchmark.** `harness-bench` owns tasks, hidden tests, evaluator A, baselines, and metrics (`benchmark-protocol.md` §12). `harness-tui` is not used for scoring or benchmark control; benchmark pinning remains in the benchmark/run manifest (`benchmark-protocol.md` §8.3; open benchmark TODO `T37` there is not a TUI decision).
- **No sandbox claim.** C+ is policy, not enforcement; secrets/config are denied by policy but the shell is free (`NEXT-SESSION.md` §2.4). The TUI must not present configuration or permissions as a security boundary.
- **No visual/dashboard polish commitment.** UI polish and dashboards are deferred P2 (`OPEN-DECISIONS.md` P2). This spec covers behavior and data contracts, not a final visual layout.

> **ASSUMPTION A-TUI-02:** the TUI is a local single-user application running as the same OS user on the same host. Whether deployment is strictly local or can be remote/multi-user is undecided (`TODO-107`). No remote auth or multi-user authorization model is designed here.

### 1.4 Relationship to runtime, OpenCode, and benchmark

| Artefact | Relationship | Boundary |
|---|---|---|
| `harness` runtime | Consumes the configuration this TUI manages. Runtime stays headless CLI + local API (`D-01`). | TUI never mutates runtime state or invokes FSM transitions. Any runtime health/status shown in doctor depends on the undecided management channel (`TODO-01`, `TODO-02`). |
| OpenCode | First execution adapter/backend and execution TUI (`NEXT-SESSION.md` §1). TUI provisions OpenCode V2 agent config compatible with D-27. | OpenCode owns agents, sessions, tools, permissions, worktrees, and execution UI. TUI never starts/attaches sessions. Config target and reload semantics are open (`TODO-23`, `TODO-26`, `TODO-28`, `TODO-TUI-03`, `TODO-TUI-05`). |
| `harness-bench` | Independent benchmark runner/evaluator. | Not part of the benchmark protocol (`benchmark-protocol.md` §12). TUI does not run tasks, see hidden tests, or define benchmark pinning. |

Diff/apply in this document means **configuration diff/apply only**. It is not the runtime's `INTEGRATE`/LandingController apply and must never touch the landing lock, integration worktree, `harness/integration`, or user branches.

---

## 2. Management channel and runtime boundary (open)

### 2.1 Decided boundary `[D]`

- `harness-tui` is separate from the runtime and performs management/configuration only (`D-11`; `NEXT-SESSION.md` §1).
- The CLI + local API surface is still a draft; transport, auth, endpoints, and public vs internal operations are undecided (`runtime-spec.md` §6, DRAFT; `TODO-79`, `TODO-80`, `TODO-81`).
- The exact runtime ↔ CLI ↔ TUI ↔ benchmark contract is undecided (`TODO-01`).
- Whether `harness-tui` consumes the same local API as the CLI or only files/CLI is undecided (`TODO-02`).

### 2.2 Channel options (no choice made)

The following are options for discussion, not decisions:

| Option | Description | Tradeoffs / open items |
|---|---|---|
| A — files + CLI | TUI reads/writes config files directly and invokes CLI commands for validation, doctor, resolution, and preflight. | Works without a running runtime; aligns with headless CLI. CLI command names, JSON formats, and exit codes are DRAFT/undecided (`TODO-84`, `TODO-85`); validation may be duplicated; concurrent file edits need coordination. |
| B — local API | TUI calls a local runtime/control API for reads, validation, doctor, and mutations. | Single implementation of validation could avoid drift. Transport, auth, versioning, idempotency, and public vs internal ops are undecided (`TODO-05`, `TODO-06`, `TODO-79`–`TODO-81`); runtime is foreground per run by default (`D-01`) and may not be running; exposing mutations that bypass FSM policy is a concern (`TODO-81`). |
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

### 2.4 Run status, Clarify, and approvals

- **Run status in OpenCode TUI:** undecided (`TODO-03`). `harness-tui` does not own run state, does not render a live run dashboard, and is not responsible for attaching to OpenCode execution (`TODO-83`).
- **Clarify and interactive questions:** undecided channel (`TODO-31`). Out of scope for `harness-tui`.
- **Approvals/escalations:** undecided channel and human identity (`TODO-72`, `TODO-82`). Out of scope; the TUI must not offer approve/reject controls or write approval decisions.
- If a future management channel exposes runtime health to `harness-tui` (e.g., doctor checks), it is read-only diagnostic information and must not be used by the TUI to mutate run state (`TODO-01`, `TODO-02`).

---

## 3. Configuration model and data contracts

### 3.1 Sources, generated files, and precedence (open roots)

Documented configuration inputs (`NEXT-SESSION.md` §2.2, §4; `runtime-spec.md` §3.1):

| Path | Role | Editing rule |
|---|---|---|
| `core/providers.yaml` | Provider discovery/auth/locality/data class/health. | Source configuration. Schema is draft (`TODO-15`). |
| `core/models.yaml` | Model facts/overrides and fact-source precedence. | Source configuration. |
| `core/catalog/go.catalog.json` | Pinned snapshot of public Go model catalog (`_meta.source`, `_meta.provider`, `_meta.fetched_at`). | Snapshot data; updated explicitly via refresh flow (`scripts/refresh-catalog.py` exists). |
| `core/models.lock` | Generated resolved model facts with provenance. | Generated; TUI must not hand-edit. Format/location/source semantics are `TODO-16`; never treat lock as source facts. |
| `core/roles.yaml` | Role catalog, tiers, `model_ref`, triggers/modes/permissions/max steps references. | Source configuration. |
| `core/policies/*.yaml` | Risk, permissions, profiles, compaction, auto-compact, clarify, landing, tool-output policies. | Source configuration; policy values marked `TODO`/`ASSUMPTION` in those files remain open. |
| `core/charters/*.md` | Worker-facing system charters. | Versioned by core release; must not embed tiers, triggers, or metrics (`core/README.md`). |
| `core/schemas/*.json` | JSON Schema Draft 2020-12 contracts. | Schemas are authoritative contracts; breaking changes bump minor version. |
| OpenCode target config | Managed/project/global target is open (`TODO-TUI-03`). | Generated/provisioned; must conform to D-27 shape and be applied explicitly. |

Open questions affecting roots and validation:

- **`TODO-14`:** config roots and precedence (core vs user vs env vs CLI; whether a target repo contributes config). The TUI must show exactly which root/file it is editing and must not merge roots silently.
- **`TODO-15`:** exact config schemas and validator (Ajv/Python, YAML→JSON rules, cross-reference validation).
- **`TODO-57`:** profile file/schema location is documented in `core/policies/profiles.yaml` as draft; treat final location/schema as open.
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
| Auth | `mode` (`managed`, `none`, `env`), note that harness does not store the key; `key_env` name only (e.g., `DEEPSEEK_API_KEY`). Secret values are never displayed or logged. |
| Discovery | `method` (`cli`/`http`), command or origin/paths (`models_path`, `props_path`, `metrics_path`), exposed fields, and `does_not_expose` list. |
| Health/preflight | `method` (`adapter_auth_status`, `preflight`), probe and preflight fields (`n_ctx`, `slots`). |
| Notes/status | Free notes; `status: unverified` or `TODO` where recorded. |

Current entries (`core/providers.yaml`, draft configuration):

- **`opencode-go`** — `type: opencode`, enabled, cloud/external. Auth managed by OpenCode runtime; harness does not store the key. Discovery via CLI `opencode models` filtered by `opencode-go/`; exposes `model_id` only, with limits/capabilities/cost resolved through `limits_fallback`. Health method `adapter_auth_status` has **status TODO** (PV-1). Note: any listed model is selectable if the adapter resolves it.
- **`strata`** — `type: openai_compatible`, enabled, local/internal. Proxy `http://127.0.0.1:8090/v1`; direct URLs `http://127.0.0.1:8080/v1`. Auth `none` (local placeholder). Discovery HTTP at `http://127.0.0.1:8090`: `/v1/models`, `/props`, `/metrics`; preflight probes `/props` then `/metrics`; checks `n_ctx`, `slots`. Health via `/props`. Note: 8090 is autoload proxy, 8080 is direct engine.
- **`deepseek`** — optional, disabled, cloud/external, `base_url: https://api.deepseek.com/v1`, auth via env `DEEPSEEK_API_KEY`, discovery `/models`, `status: unverified`. Remains disabled/unverified until explicitly configured and validated; no invented model endpoints or defaults (PV-2).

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

Documented entries currently include `opencode-go/deepseek-v4.1-flash`, `opencode-go/hy4-flash`, `opencode-go/deepseek-v4-pro`, `strata/strata-qwen4-1m`, and `strata/strata-qwen4-256k-p4`. Model facts must always be read from configuration/catalog/overrides, never duplicated as TUI constants.

TUI behavior:

- Show per-field value and source; `unknown` stays visibly `unknown`. Do not fill gaps.
- Live catalog URL is public and unauthenticated (`https://opencode.ai/inference/go/v1/models`); snapshot fallback carries `_meta.fetched_at` and triggers `warn_on_snapshot`. Refresh is explicit; TTL/offline/caching behavior is **`TODO-TUI-07`** (D-07 fixes precedence and fail-closed, not a numeric TTL).
- Overrides are explicit, dated, and recorded (`D-07`); edit/validation format follows `TODO-15`/`TODO-16`.
- `models.lock` is generated. Its format, location, and exact `source` semantics (`provider|override|default` in `common.v1.json#/$defs/model_resolution` vs fact-level `provider_catalog|override|snapshot`) are **`TODO-16`**. Until resolved, the TUI must preserve and display the fields as recorded without inventing a normalization.
- Model IDs for OpenCode Go: registry `opencode-go/<id>` maps to Go API model `<id>` (`D-07`; `goApiModelId`). An execution 403/404 is a fail-closed runtime error; the TUI must not silently fall back to another model.

### 3.4 Roles, tiers, and OpenCode V2 agent provisioning

Role catalog (`core/roles.yaml`, status draft):

- Tiers: `lead` (T1), `review` (T2), `exec` (T3/local) (`NEXT-SESSION.md` §2.1).
- Catalog size: 10 entries; active default 4 (`orchestrator`, `builder`, `verifier`, `researcher`), active min 3 / max 5; conditional `architect`; optional mode entries `builder-cleanup`, `verifier-structural`, `verifier-security`, `builder-test-author`, `verifier-plan-review`. Lenses `db`, `ux`, `systems` are rubric overlays with `status: TODO` and `rubric_ref: null`.
- Role fields: `id`, `kind` (`role`/`mode_entry`), `role`, `purpose`, `tier`, `model_ref`, `model_ref_source`, `mode`/`modes`, `brief_phase`, `writer`, `write_scope`, `context_lifecycle`, `max_steps` (worker roles), `skills`, `triggers`, `brief_schema`, `handoff_schema`, `charter`, `permissions`, `active`, `version`, optional `open_issue`.
- Role policy assumptions remain open: exact model per role is selectable in runtime and refs are defaults (RL-1); T2 cloud vs local promotion (RL-2); skills catalog (RL-3); phases for `test_author`/`plan_review` (RL-4); tiers for those modes (RL-7); `max_steps` initial ceilings to tune (RL-8).

TUI capabilities for roles:

- Inspect roles, active/optional state, tier, model reference, permissions profile, charter/schema refs, and `max_steps`.
- Validate that configured `model_ref` exists in the registry/provider, that referenced charters and schemas exist, that permission profiles exist in policy, and that tiers are valid (`TODO-15`).
- Edit declared role configuration (`model_ref`, active/optional flags where allowed, etc.) only via schema-backed edits and explicit diff/apply. Runtime resolution precedence still applies; how runtime treats role refs vs per-run selections is open (`TODO-17`, `TODO-28`).
- **`TODO-19`:** how `max_steps` projects to the OpenCode agent field `steps` is documented as pending even though the adapter currently reads `max_steps` and passes it to `steps`. The TUI must treat that projection as subject to that decision.
- **`TODO-TUI-09`:** whether the TUI may edit charters, skills, or role permission rules, or only preview generated agent output, is undecided. Charters remain worker-facing and must not gain tier/trigger/metric fields (`core/README.md`).

**OpenCode V2 agent config contract `[D]` (`D-27`; `src/adapter/agents.ts`):**

The generated config fragment uses OpenCode V2 shape:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "agents": {
    "harness-builder": {
      "description": "Harness builder (local)",
      "mode": "primary",
      "model": "<registry model id>[#<variant>]",
      "steps": 60,
      "system": "<verbatim contents of core/charters/builder.md>",
      "permissions": [
        { "action": "edit", "resource": "*", "effect": "allow" },
        { "action": "shell", "resource": "*", "effect": "allow" },
        { "action": "subagent", "resource": "*", "effect": "deny" }
      ]
    }
  }
}
```

Rules:

- Agent ids are `harness-<role>` for worker roles currently supported by the adapter (`builder`, `verifier`, `researcher`, `architect`). The Orchestrator is **not** an OpenCode worker agent: it is a decision service called over the Go HTTP API (`D-03`; `docs/driver-design.md` §5). The TUI must not provision `harness-orchestrator` as a worker agent.
- `mode` is `primary`, `system` is the charter content, `steps` is a positive integer from role `max_steps` (projection open `TODO-19`), and `model` includes `#variant` only when a variant is resolved. **`TODO-23`** still leaves exact role→agent mapping details open beyond the current adapter shape.
- Permissions are ordered rules `{action, resource, effect}` per D-27:

| Agent | Ordered permission intent recorded in D-27 |
|---|---|
| `harness-builder` | `edit * allow`; `shell * allow`; `subagent * deny`. |
| `harness-verifier`, `harness-researcher` | `edit * deny`; `shell * allow`; `subagent * deny`. |
| `harness-architect` | `edit * deny`; `edit <resolved temp_dir>/* allow`; `shell * deny`; `subagent * deny`. `temp_dir` must be non-empty and must not contain `*` or `?`; failure is fail-closed. |

- The TUI must validate these structural rules before showing/applying generated config. Permission policy is policy, not a sandbox (`core/policies/permissions.yaml`; `NEXT-SESSION.md` §2.4); secrets are denied by policy (`TODO-20`/`TODO-93`).
- The adapter currently injects a per-run agent fragment through `OPENCODE_CONFIG_CONTENT` with `opencode run --standalone --format json --agent harness-<role> --model <model>` and verifies effective model/agent from `session_v2` in `opencode.db`, stripping `#variant` for comparison. TUI-provisioned config must remain compatible with that shape, but whether the TUI writes a managed/global/project file or another target is **`TODO-TUI-03`** (`TODO-23`, `TODO-95`); it must never interfere with the adapter's per-run injection silently.
- **`TODO-26`:** OpenCode version pin and feature detection are open. Doctor may report the detected version as information, but must not invent a required minimum version.

### 3.5 Inference profiles and local memory facts

Profile policy (`core/policies/profiles.yaml`, status draft):

| Profile | Model ref | Context | Parallel / slots | MTP | Notes |
|---|---|---:|---|---|---|
| `1m` (default) | `strata/strata-qwen4-1m` | 1,048,576 | 1 / 1 | true | Selectable; exclusive; `kv_pinned_ram_gib: 10.31`; `cold_prefill_s: 470`; constraint `parallel` must be 1; cannot coexist with 4 slots on the same weights. |
| `p4-256k` | `strata/strata-qwen4-256k-p4` | 262,144 | 4 / 4 | true | Selectable; `kv_pinned_ram_gib_per_slot: 2.58`; `slot_session_vram_gib: 0.77` (4 × 0.77 = 3.08 GiB total slot-session VRAM; RAM pinned is 4 × 2.58 = 10.32 GiB). |
| `seq-256k` | — | reference 262,144 | — | — | `kind: external_manual`, `selectable: false`, managed by operator; **not a harness profile**. |

Rules and facts `[D]` (`D-08`; `NEXT-SESSION.md` §2.3; `profiles.yaml`):

- Reject `1m` with `parallel > 1` (1M batch > 1 is problematic: 3 × 10.31 GiB pinned KV).
- Profile selection is owned by the Orchestrator (`ProfileDecision` at `TRIAGE`/`PLAN`); `ProfileController` performs restart/preflight and updates adapter `limit.context`. Restart only at task boundary, no active workers, estimated 25–30 s, never switch mid-turn.
- Fallback on switch failure: keep the currently loaded profile if it meets task minimums (context/slots/tools) and continue with `profile_degraded` (D-14 annotation + telemetry, not an event/state); otherwise `PAUSED`/`ESCALATE`. Task minimums/guard are `TODO-62`.
- Memory model components and classification come from `/props` + `/metrics`: `fits` / `degrades` / `wont_load`; `on_wont_load: fail_closed`; `on_degrades: policy_decision`; D-08 records `degrades` as acceptable latency risk, not a load failure. Tools/capabilities missing or `unknown` fail closed (`D-06`, `D-07`).
- Provider without documented/available `/props` and `/metrics`: fail closed; never apply qwen4 measured numbers to another provider.

TUI behavior:

- Display profiles, constraints, and memory facts derived from configured `/props` and `/metrics`; run read-only preflight for doctor/diagnostics. Never show measured qwen4 constants as universal values.
- TUI does **not** switch the live runtime profile, restart the provider, or update a live session's `limit.context`. Mechanism, launcher, health timeouts, and whether profile state is global vs per-run are open (`TODO-58`, `TODO-60`, `TODO-61`, `TODO-63`). `current` selector semantics (`keep_loaded_profile_if_meets_task_minimums`) is marked ASSUMPTION in policy (`TODO-63`).
- Policy/profile editing, if exposed, follows schema-backed diff/apply and must preserve all `TODO`/`ASSUMPTION` fields as unresolved rather than filling values.

### 3.6 Compaction policy

Compaction and auto-compact policy (`core/policies/compaction.yaml`, `core/policies/auto-compact.yaml`; status draft, milestone 1.5 — end of phase 1, before phase 2; not first-slice runtime behavior, `NG-08`):

- Scope: phase 1.5, children forbidden, one worker, external driver. Auto-compact is autonomous with safe checkpoint required; failure state `COMPACT_FAILED` falls back to native backstop; retry is **TODO** (AC-1).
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

`harness-tui` validates before previewing an apply and exposes the same checks through doctor. Exact config schema/validator and cross-reference rules are **`TODO-15`**; the TUI must at minimum cover:

1. **YAML syntax:** parse all selected config files with a YAML parser (`PyYAML`/`js-yaml` approach documented in `core/policies/README.md`, or the implementation chosen under `TODO-15`). Report file path and line/column when available.
2. **Schema validation:** JSON Schema Draft 2020-12 for `core/schemas/*.json`, examples/validator (`core/schemas/validate.py`), and whatever config schemas `TODO-15` finalizes. Existing policy checks are only syntactic per `policies/README.md`; cross-reference validation is still open (`TODO-15`), so doctor must present it as TUI validation pending upstream contract.
3. **Cross-references:** every role `model_ref` resolves to a known model/provider; provider references exist and are enabled where required; charter paths and brief/handoff schema refs exist; permission profile references exist in `permissions.yaml`; profile `model_ref`s exist; compaction profile/model refs align; policy `ref:` links resolve; schema `$id`s are unique/stable. Missing or unknown required fields fail closed (`D-07`).
4. **Semantic policy checks already recorded:** reject `1m` with `parallel > 1`; never select `seq-256k` as harness profile; forbidden compaction settings (`75%` buffer, prewarm, custom driver on unprofiled); role catalog bounds (3–5 active, max 10); architect V2 permission/temp-dir rule; no tier/trigger/metric fields added to charters; model unknown fields not replaced by defaults.
5. **Generated output validation:** OpenCode V2 fragment shape (`$schema`, `agents.<harness-role>`, `system`, `model[#variant]`, positive `steps`, ordered permissions); models.lock consistency when its format is fixed (`TODO-16`); no secrets or secret values in generated output.
6. **Secrets/log hygiene:** configuration/diagnostics must not contain displayed secret values; suspicious secret-like values are flagged without echoing the value (`TODO-20`, `TODO-93`, `TODO-TUI-08`).

### 4.2 Provider health and preflight

- **Configured endpoints only.** Use `base_url`/direct URLs and probe paths from `providers.yaml`; do not scan arbitrary ports or substitute endpoints.
- **Strata (local):** HTTP probes against configured origin (`8090` autoload proxy; direct `8080` listed as fallback/direct URL): `/props` and `/metrics`; preflight validates `n_ctx` and `slots`; diagnostics read memory/VRAM/engine fields and classify per D-08/policy. Health display must show observed raw facts and source/time; missing endpoint/unparseable response = fail closed finding, never guessed values. No auth is configured (`auth.mode: none`).
- **OpenCode Go:** discovery `opencode models` filtered by `opencode-go/`; limits/capabilities/cost come from catalog/snapshot/override. Health method `adapter_auth_status` has **status TODO** (PV-1); until decided, doctor may verify that required env/auth presence is reported by the adapter/CLI, but must not claim a health mechanism that does not exist. Missing auth reports an error without displaying the key.
- **DeepSeek (optional):** disabled/unverified by default; probes only when explicitly enabled/configured; auth env name shown, value never shown.
- **Timeouts/retries/launcher:** probe timeouts, launcher/restart behavior, health-check retries, and `props_match` details are **`TODO-58`**. Doctor probes are read-only and must not start/restart the local provider.
- **Egress warning:** any cloud provider check/selection displays locality `cloud`, `data_class: external`, and no automatic redaction (`TODO-96`). TUI must not send local data or secret values during probes.

### 4.3 Doctor report (working contract)

> **ASSUMPTION A-TUI-03:** the following doctor report shape/severity is a proposed internal contract; no upstream doctor schema is decided (**`TODO-TUI-02`**, `TODO-15`).

Each finding has: stable `code` (e.g., `config.yaml_syntax`, `config.schema`, `ref.missing`, `provider.health`, `profile.wont_load`, `provision.architect_temp_dir`, `secret.exposure`), `severity` (`error` blocks apply; `warning`/`info` non-blocking), `category` (`syntax|schema|reference|policy|provider|health|profile|compaction|provisioning|secret`), `source` (file path or probe URL), `message` (no secrets), optional `location` (line/column/JSON pointer), optional `remediation` hint. Doctor returns observations and exit status/report; it never writes config or invokes runtime mutations.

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

Open mechanics — **`TODO-TUI-04`** (linked to `TODO-14`, `TODO-15`): lock file protocol, compare-and-swap/atomic replace implementation, whether multi-file applies are all-or-nothing or staged, backup directory/format/retention/GC, crash recovery if apply is interrupted mid-set, and interaction with concurrent editors/CLI/runtime config reads.

> **ASSUMPTION A-TUI-04:** working safety baseline for implementation planning is: capture path+content hash → full validation → explicit confirm → backup → write via safe replacement where the platform/target permits → verify on-disk content hash → report. Exact atomicity/rollback/locking remains pending `TODO-TUI-04`.

### 5.3 Secrets and logs

- **Never display or log secret values**, environment variable values used for auth, authorization headers, or key material. This applies to UI, diffs, error messages, doctor output, probe logs, and backups.
- Provider config may reference auth by mode/env variable name; showing the env var name is allowed, showing its value is not.
- Generated OpenCode config must not embed provider API keys; credentials remain managed by the environment/OpenCode/Go auth path (`D-03`; `NEXT-SESSION.md` §2.2/§2.4).
- Deny list and auth schema are open (`TODO-20`, `TODO-93`); credential input/rotation UX is open (`TODO-TUI-08`). Until decided, the TUI reports auth status and defers credential management to the provider/external mechanism; it must not add a secret-entry field that stores keys.
- Doctor should flag accidental secret-like values without printing them; redaction rules for diagnostics/logs are TUI-side requirement pending exact upstream deny list. Egress/redaction to cloud providers is undecided (`TODO-96`); cloud locality warnings must be explicit (`redaction: none` recorded in providers policy).

### 5.4 Idempotency and concurrency

- Read-only operations (list/inspect/validate/doctor/diff) are side-effect-free and deterministic given the same inputs, except configured health probes and explicit catalog refresh (network read; persistence policy `TODO-TUI-07`).
- Applying an identical candidate (content hashes equal current target) is a no-op with explicit feedback; it must not create duplicate backups or rewrite files unnecessarily. Exact idempotency-key representation for management operations is `TODO-TUI-01`/`TODO-TUI-04`.
- No last-writer-wins: if baseline hash differs at apply time, refuse and refresh the diff (`A-TUI-04`, `TODO-TUI-04`).
- **Active-session coordination (`TODO-TUI-05`):** the TUI cannot see runtime runs or active workers through a decided channel (`TODO-01`, `TODO-02`, `TODO-03`), so it cannot prove “no active workers/run” before changing config. Under `A-TUI-05`, changes are treated as taking effect on future loads/processes, and TUI must warn that reload/restart implications are open (`TODO-28`, `TODO-58`, `TODO-60`, `TODO-61`). Whether apply must block while sessions run is undecided.

---

## 6. Typical flows

### 6.1 First-run setup

1. Resolve configuration roots/precedence (`TODO-14`) and show exactly which core/user files are in scope under the chosen management channel (`TODO-01`, `TODO-02`, `A-TUI-01`).
2. Run validation/doctor on providers, models, roles, policies, schemas, charters, and catalog snapshot (YAML syntax, schemas/references pending `TODO-15`).
3. Discover providers via configured methods (`opencode models` for `opencode-go`, `/props` + `/metrics` for `strata`). Report missing auth or unreachable endpoints as findings; never fabricate model facts or secrets.
4. Resolve models from overrides/catalog/snapshot; show per-field provenance and `unknown` fields; warn when snapshot fallback is used (`D-07`). Resolve/generate `models.lock` preview once format is decided (`TODO-16`).
5. Preview generated OpenCode V2 agent config for active roles using D-27 shape (`agents.harness-<role>`); validate architect temp_dir rule, charters/schema refs, model refs, and permissions.
6. Preview diff of generated/proposed files only (no writes yet); show cloud/external egress warnings and profile/memory facts from `/props` + `/metrics`.
7. User confirms; TUI backs up and applies (`TODO-TUI-03`, `TODO-TUI-04`). Report paths, hashes, backups, and any open warnings. No runtime session is started.

### 6.2 Add or change a provider/model

1. Select provider entry; edit schema-backed fields (`TODO-15`); entering credential values is outside current TUI scope (`TODO-TUI-08`). Enabling a cloud provider shows locality/data_class/egress warning (`redaction: none`, `TODO-96`).
2. Validate discovery/auth references and endpoints; test read-only health/preflight if configured (`§4.2`).
3. For a model, choose source: live catalog refresh (explicit, TTL/live policy `TODO-TUI-07`), pinned snapshot, or recorded override (date+rationale required by `D-07`/`models.yaml`). Do not create default limits/capabilities; missing fields remain `unknown` and fail closed where guards require them.
4. Show model resolution preview and provenance; validate role/profile fallback references.
5. Preview diff; confirm; backup and apply (`§5`). Cloud changes warn about data leaving host; no silent fallback or redaction is assumed.

### 6.3 Switch a role's model

1. Select role (`roles.yaml`) and inspect tier, current `model_ref`, permissions, charter, schemas, and max steps.
2. Choose an enabled provider/model from the registry (any provider selectable per policy; runtime precedence remains `constraints > role > tier > default`; final tier mapping `TODO-17`).
3. Validate model exists, required capabilities/limits are known for the role/task requirements (`D-06`/`D-07`; unknown required fields fail closed). Show capability/context/data-class differences and warnings; do not silently pick a fallback.
4. Update declared role `model_ref` and any generated OpenCode agent `model`/`#variant` projection in preview (projection semantics `TODO-28`; `TODO-23`; `TODO-19` for `steps`).
5. Preview diff; user confirms; backup/apply. The TUI does not change a live runtime selection; runtime may resolve differently or reject per `TODO-17`/`TODO-28`.

### 6.4 Generate/apply OpenCode V2 config

1. Generate candidate fragment from role catalog, charters, model resolution, permissions per D-27, and `steps` from role `max_steps` (`TODO-19`).
2. Validate shape and rules from §3.4 (agent ids `harness-<role>`, `mode: primary`, `system` charter text, ordered `permissions`, architect temp_dir path without wildcards, no orchestrator worker agent).
3. Choose managed target/ownership (`TODO-TUI-03`; global vs project/managed config, `OPENCODE_CONFIG_CONTENT` interplay, `TODO-23`, `TODO-95`). Show target paths explicitly; never edit user branches/worktrees or runtime ledger/gate.
4. Report OpenCode version/feature uncertainty (`TODO-26`) and active-session/reload warning (`TODO-TUI-05`, `A-TUI-05`).
5. Show diff; confirm; backup; apply; verify written content hash. TUI does not start/attach OpenCode sessions (`TODO-03`, `TODO-83`).

### 6.5 Doctor failures

1. Run doctor; group findings by severity/category (proposed contract `A-TUI-03`) and show source path/endpoint and evidence without secrets.
2. Blocking errors (e.g., syntax error, missing required reference, `wont_load` profile, invalid generated config) prevent apply until corrected. Warnings (snapshot fallback, cloud egress, unimplemented policy TODOs) require explicit acknowledgement but do not get auto-fixed.
3. Offer edit navigation to the relevant config field; fixes still go through validation → diff → explicit confirmation → backup/apply. Never auto-repair silently.
4. Provider probe failures report observed failure; retry when endpoints/auth/config change; never substitute guessed facts or defaults.

### 6.6 Compaction tuning

1. Select profile/model and view effective policy from `compaction.yaml`/`auto-compact.yaml`: trigger fraction `0.25`, per-profile trigger/min/keep tokens, guards, native backstop `0.85`/`15%`/`keep 24000`, forbidden values.
2. Edit only defined policy fields via schema-backed diff; preserve `TODO` values (`min_growth_tokens`, `cooldown_s`, unprofiled policy, `COMPACT_FAILED` retry) as unresolved — do not invent numbers.
3. For `unprofiled` models, show custom driver disabled and native backstop only. For `1m`, show exclusive/parallel=1 constraints; for `agents.compaction.model`, show alignment requirement and `D-10` pending projection (`TODO-TUI-06`).
4. Preview diff, confirm, backup/apply. Milestone 1.5 availability is marked draft; TUI never triggers compaction or edits live sessions.

---

## 7. Open TODO and ASSUMPTION registry

### 7.1 Inherited runtime TODO references (not resolved here)

| ID(s) | Topic in this spec |
|---|---|
| `TODO-01`, `TODO-02` | Runtime↔CLI↔TUI↔benchmark contract; `harness-tui` management channel (same API vs files/CLI). |
| `TODO-03` | How runtime run status appears in OpenCode TUI. |
| `TODO-14`, `TODO-15` | Config roots/precedence; config schemas/validator and cross-reference validation. |
| `TODO-16` | `models.lock` format/location/source semantics. |
| `TODO-17`, `TODO-19`, `TODO-28` | Tier→model mapping; `max_steps` projection to `steps`; model/tier/profile projection and runtime application. |
| `TODO-18` | Policy file contents still marked TODO (e.g., lens rubric refs). |
| `TODO-20`, `TODO-93` | Provider auth/secrets schema and secret/config deny list. |
| `TODO-23`, `TODO-26` | Role→OpenCode agent mapping/provisioning details; OpenCode version pin and feature detection. |
| `TODO-31`, `TODO-72`, `TODO-82` | Interactive questions/Clarify channel and approvals channel/human identity (out of scope for TUI). |
| `TODO-57`, `TODO-58`, `TODO-60`, `TODO-61`, `TODO-62`, `TODO-63` | Profile file/schema, launcher/health/preflight/timeouts, `limit.context` update, profile global vs per-run, task minimums, `current`/`seq-256k` semantics. |
| `TODO-79`, `TODO-80`, `TODO-81`, `TODO-84`, `TODO-85` | API transport/auth/versioning, names/payloads/idempotency, public vs internal ops, CLI↔runtime, exit codes/JSON. |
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
| `TODO-TUI-04` | Diff/apply file mechanics: locking/CAS, atomicity across files, backup location/format/retention/restore, crash recovery, rollback, concurrent editor handling. | §5.2, §5.4 | Safe apply implementation. |
| `TODO-TUI-05` | Coordination with active runtime/OpenCode sessions: whether apply must refuse while runs/workers are active, and how config reload/restart is signalled. | §3.4, §5.4, §6.4 | Apply preconditions/UX. |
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
| `A-TUI-04` | Safe apply baseline: base hash check → validate → confirm → backup → safe write → verify content hash; no silent partial/success. | §5.2, §5.4 | Exact mechanism/atomicity pending `TODO-TUI-04`. |
| `A-TUI-05` | TUI config changes affect future loads/processes; TUI does not attach to or mutate active sessions, and reload/restart consequences are warnings pending runtime contract. | §5.4, §6.4 | Depends on `TODO-TUI-05`; not decided. |
| `A-TUI-06` | Editing a role's declared `model_ref` updates source config/provisioned output, but runtime retains its own resolution guards/precedence and may reject or override. | §3.4, §6.3 | Depends on `TODO-17`/`TODO-28`; not decided. |
