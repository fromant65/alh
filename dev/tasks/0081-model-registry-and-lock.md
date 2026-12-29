# 0081 — Model registry resolution and `models.lock` cache

## Goal

Make discovered provider models (via a generated, gitignored `core/models.lock`
JSON cache) selectable and valid configuration references without requiring
manual overrides in `core/models.yaml`, while keeping `models.lock` a generated
environment cache with informational freshness state only.

## Scope (option A)

- `core/models.lock` stays at `<coreDir>/models.lock`, JSON schema/version `1`,
  and is listed in `.gitignore`.
- `src/config/models-lock.ts`:
  - `modelsLockPath(coreDir)`, schema version/serialization helper.
  - Read-only lock state reader (`readModelsLock`): `missing`, `ok`, `stale`
    (7-day threshold based on provider `fetched_at`, informational), `corrupt`
    (safely ignored with sanitized error), `unreadable`. Never writes/creates.
  - Lock v1 shape: `{ version: 1, generated_at?, providers: { <provider>: {
    status?, source?, fetched_at?, error?, models?: [{ id?,
    provider_model_id?, display_name?, status?, source?, capabilities?,
    limits?, cost? }] } } }`. Only provider `models` entries are discoverable;
    arbitrary runtime/observation fields are ignored.
  - Pure resolver merging configured `models.yaml` entries with valid lock
    provider models. Configured entries come first in file order; discovered-only
    models follow sorted by canonical ID. Discovered entries from disabled (or
    unknown) providers are excluded; configured entries remain.
  - Discovered-only models inherit `locality`/`data_class` from provider policy,
    take `display_name` from lock else `provider_model_id`, and invent no
    `tier_hint`/`compaction`/`fallbacks`/facts. Absent facts stay unknown.
  - Per-field fact precedence: configured `override` groups > lock provider
    catalog/snapshot facts > legacy non-override configured groups > unknown.
    Models report `origin` (`configured` / `discovered` / `merged`), `inConfig`,
    `inLock`, and fact-level provenance.
- Validation:
  - Configured model IDs are merged with valid lock discovered IDs from enabled
    providers for roles, profiles, and fallback references in
    `validateCoreDir`, mutation candidate validation, and restore candidate
    validation. `validateConfigDocuments` accepts an optional lock document or
    extra known model IDs.
  - Missing/corrupt/stale/unreadable lock status is never a validation finding.
    A corrupt/missing lock is ignored; config-only validation is unaffected and
    references to discovered-only models fail as unknown refs.
  - Removed model/model-profile combination findings: `roles.disabled_provider`,
    `model.cloud_fallback_egress`, `profiles.incompatible_local_profiles`, and
    `profiles.unknown_inference_profile`. Structural validations remain.
- CLI:
  - Added read-only `alh config resolved-models [--core <dir>]` JSON output with
    `coreDir`, `lock` (`path`, `status`, `info`, freshness fields/error),
    merged `models` (origin/provenance), and lock `providers` status when a
    valid lock is present. No network, no writes.
  - `alh config models` remains the raw parsed `models.yaml` output.
- TUI/source discovery refresh is out of scope for this slice; existing
  Profiles/Roles behavior remains, with removed combination errors updated in
  tests.
