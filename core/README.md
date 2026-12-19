# Core contracts and charters

This directory is the harness-neutral core. It has no imports from OpenCode or any other runtime.

> **Native execution note (D-30/D-31):** native OpenCode execution prompts
> live in `core/opencode/*.md`. `core/charters/*.md` plus the older
> brief/handoff/decisions schemas are legacy reference from the retired
> external driver, pending cleanup/adaptation.

## Layout

```text
core/
  opencode/
    orchestrator.md
    builder.md
    verifier.md
    researcher.md
    architect.md
  schemas/
    common.v1.json
    task-brief.v1.1.json
    handoff.v1.1.json
    decisions.v1.json
  charters/
    orchestrator.md
    builder.md
    verifier.md
    researcher.md
    architect.md
  roles.yaml        # role catalog + tier/model_ref (next)
  models.yaml       # model facts/overrides (next)
  policies/         # compaction, clarify, risk, permissions (next)
```

## Versioning

- Schemas use JSON Schema Draft 2020-12 and a stable `$id`.
- `brief_version` and `handoff_version` are explicit strings. A breaking change bumps the minor version (`1.1` -> `1.2`); remove/rename fields only with a migration.
- Charters are versioned by the core release; they do not embed model tiers, triggers, or metrics.

## Validation flow

1. The driver validates the **task brief** before dispatch.
2. The worker returns a **handoff**; the driver validates it before any transition.
3. Invalid brief/handoff goes to `SCHEMA_REPAIR`, not to the next state.
4. A handoff is accepted only if artifacts and hashes referenced by the decision exist and match.

## Artifact and evidence rules

- Artifacts are referenced by path + SHA-256; never paste full files or transcripts.
- The harness captures raw command output and seals it with:
  - `tree_hash` (tracked + untracked content)
  - `test_files_hash` (existing test files)
  - `log_sha256` (raw output)
  - `command`, `exit_code`, `started_at`, `ended_at`
- The worker references sealed artifacts; it does not author the log.
- `summary` is at most 2000 characters. No chain-of-thought, no secrets, no raw logs.

## Task brief v1.1

Common fields: `brief_version`, `task_id`, `run_id`, `role`, `phase`, `goal`, `context`, `scope`, `non_goals`, `constraints`, `worktree`, `base_commit`, `permission_profile`, `model_resolution`, `expected_output`. Builder and Verifier briefs also require `spec_ref` and `known_base_failures`; they are optional for other roles.

Role-specific fields are enforced by `allOf/if-then`:

- Builder: acceptance criteria, allowed paths, temp dir, commands, risk, profile, constraint epoch, attempt, spec ref, known base failures.
- Verifier: acceptance criteria, commands, risk, constraint epoch, changed files, diff ref, baseline test ref, builder assumptions/risks, gate ref, gate command id, spec ref, known base failures.
- Researcher/Architect: goal, context, scope, constraints.

`context` stays a bounded summary. `spec_ref` is the artifact URI of the verbatim spec or request document. `acceptance_criteria[].text` and `constraints[]` are copied verbatim from that spec or user request; never paraphrase them. `known_base_failures` lists exact commands/tests already failing on the base commit; an empty array is valid.

`constraint_epoch` increments on every accepted constraint/acceptance change. Work with an old epoch is stale and cannot pass.

## Handoff v1.1

Common fields: `handoff_version`, `task_id`, `run_id`, `role`, `status`, `summary`, `artifacts`, `assumptions`, `open_questions`, `risks`, `next`, `constraint_epoch`, `model_resolution`, `permission_profile`, `attempt`.

Optional coordination fields: `review_focus` lists paths or behaviors the Verifier should scrutinize; `known_failures` lists failures observed but not caused by the change (`{ command, reason, evidence_ref? }`).

Role-specific fields:

- Builder: `changes`, `tests`, `acceptance`, `tdd`.
- Verifier: `verdict`, `criteria`, `findings`, `gates`, `residual_risk`, `recommendation`.
- Researcher: `research`.
- Architect: `design`.

`status=blocked|failed` requires `blocked_reason`. `blocked_reason=human_decision` requires `interaction_required` with at least one closed option (`{ id, label }`); when `interaction_required` is present, `status` must be `blocked` and `blocked_reason` must be `human_decision`.

`finding.severity=critical|blocker` blocks integration; `major`, `minor` and `nit` are advisory. Builder `acceptance.status` maps to Verifier `criteria.status`: `met` ↔ `pass`, `not_met` ↔ `fail`, `untested` ↔ `untested`.

## Decision contracts

The Orchestrator emits one of:

- `TriageDecision`
- `PlanDecision`
- `RepairDecision`
- `ProfileDecision`
- `ClarifyDecision`
- `IntegrateDecision`

The driver validates the decision, checks guards, computes the transition, and writes the ledger. The Orchestrator never names FSM states or calls `fsm_transition`.

## Catalog vs charter

- **Catalog** (orchestrator-facing): role id, purpose, tier, writer/read-only, input/output schema refs, triggers. Kept compact.
- **Charter** (worker-facing): purpose, scope, task brief, tools, process, output, done, failure, anti-patterns. This directory contains charters only.
- **Brief** (dynamic): concrete values for one task, generated by the driver.
- **Handoff** (dynamic): structured result from the worker.

Do not put model tiers, triggers, or metrics in a charter; those belong to the catalog and policies.
