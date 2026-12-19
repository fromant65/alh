# Task 0047 — External config CLI for roles/models/providers (inspect, validate, edit with diff+backup)

## Goal

Implement the first real slice of the external configuration/management CLI
branch (`alh config ...`, per `docs/tui-spec.md` and D-31) to inspect, validate,
and safely edit the declared role/model/provider configuration files:

- read-only inspection: `config roles`, `config models`, `config providers`
- read-only validation: `config validate` (YAML + key cross-references)
- safe mutations with unified diff preview, backup, and atomic write:
  - `config set-role <role-id> [--model <model_ref>] [--tier lead|review|exec] [--active true|false]`
  - `config set-model <model-id> [--compaction <value>] [--fallbacks <id,id,...>]`
  - `config set-provider-enabled <provider-id> --enabled true|false`
- keep `config install-open-code` behavior unchanged.

This is a bounded CLI slice, NOT the full TUI/doctor/models.lock. Do not invent
schema conventions, override provenance formats, models.lock, or product
decisions for open `TODO` items (`TODO-15`, `TODO-16`, `TODO-TUI-*` stay open).
Use the existing `yaml` dependency (`parseDocument`/Document API) so comments
and formatting are preserved; no new dependencies. Never touch the real
`core/*.yaml` files during tests or implementation verification (tests use
temp fixture directories passed via `--core`).

## Scope (allowed paths)

- new modules under `src/config/**` (e.g. management/validation/diff/args
  helpers; keep `src/config/opencode-install.ts` behavior intact)
- `src/cli/config.ts` (config command dispatch/arg parsing)
- `src/cli/usage.ts` (help text for new config commands)
- `src/cli/args.ts` only if a shared helper is genuinely needed (do not change
  existing exported behavior; native execution tests must stay green)
- `src/cli.ts` only if config dispatch needs adjustment
- new `tests/config-cli.test.ts`

Do NOT edit `core/*.yaml`, `docs/`, `README.md`, `package.json`, `bun.lock`,
`src/gate`, `src/landing`, `src/ledger`, existing tests, or any user config.
No new dependencies; Bun + `node:` builtins + existing `yaml` only.

## Common CLI behavior

- File paths: core dir defaults to repo `core` (`path.resolve(import.meta.dir,
  "..", "..", "core")` from `src/cli/config.ts`); every config command accepts
  `--core <dir>` or `--core=<dir>`, expanding leading `~`/`~/`.
- Read/mutation commands: pretty JSON to stdout, exit 0 when the command
  completes; usage/runtime/missing-id/invalid-candidate errors print
  `error: <message>` to stderr, no stdout, exit 1. Unknown config subcommand
  keeps existing error behavior (`unknown config command: ...`, exit 1).
- `config validate` always exits 0 when validation completes (even when
  `ok: false`); only CLI/usage/IO errors (e.g. unknown option) exit 1.
- Mutating commands accept `--dry-run` (compute candidate/diff, never write or
  backup) and `--no-backup` (write without backup; default is backup).

## Read-only commands

All three print:

```json
{ "coreDir": "<abs core dir>", "path": "<abs yaml path>", "document": { "...parsed YAML..." } }
```

- `alh config roles [--core <dir>]` → parses `<core>/roles.yaml`
- `alh config models [--core <dir>]` → parses `<core>/models.yaml`
- `alh config providers [--core <dir>]` → parses `<core>/providers.yaml`
- Parse with the `yaml` document/API; missing/unreadable file or invalid YAML
  or non-mapping root → clear error exit 1. `document` is the parsed YAML
  data as-is (no normalization/defaults).

## `alh config validate [--core <dir>]`

Read-only validation across `roles.yaml`, `models.yaml`, `providers.yaml`.
Output:

```json
{
  "ok": true,
  "coreDir": "<abs>",
  "files": { "roles": "<abs>", "models": "<abs>", "providers": "<abs>" },
  "findings": []
}
```

- `ok` is `findings.every(f => f.severity !== "error")` (warnings allowed).
- Each finding:
  `{ "severity": "error" | "warning", "code": "<stable code>", "file": "roles.yaml" | "models.yaml" | "providers.yaml", "message": "<clear text>", "path": "<optional location>" }`.
- Required checks (do not add speculative schema restrictions beyond these):
  - file/parse: missing/unreadable (`config.file`), YAML syntax or non-map
    root (`config.yaml`), root `version` present and equals `1`
    (`config.version`); do not crash on parse errors — report findings.
  - roles: `roles` is a non-empty array of objects (`roles.shape`); each role
    has non-empty string unique `id` (`roles.id`, `roles.duplicate_id`);
    `tier` in `lead|review|exec` when present/required (`roles.invalid_tier`);
    `active` boolean (`roles.invalid_active`); `model_ref` non-empty string
    referring to an id in `models` (`roles.missing_model_ref`,
    `roles.unknown_model_ref`); if `catalog.active_min`/`active_max` are
    numbers, count entries with `active === true` must be within inclusive
    bounds (`roles.active_count`). Entries without `active` already flagged;
    count only true.
  - models: `models` is a non-empty array of objects (`models.shape`); each
    model has non-empty string unique `id` (`models.id`, `models.duplicate_id`);
    `provider` non-empty string present in `providers` map
    (`models.unknown_provider`); `fallbacks` when present must be an array of
    non-empty strings (`models.invalid_fallbacks`), each existing in models
    (`models.unknown_fallback`), not self (`models.self_fallback`), and unique
    within that model (`models.duplicate_fallback`); `compaction` when present
    must be a non-empty string (`models.invalid_compaction`).
  - providers: `providers` is an object map of objects (`providers.shape`);
    each provider `enabled` boolean (`providers.invalid_enabled`).
  - Do NOT require facts/limits/capabilities/cost (D-07 missing fields stay
    unknown/fail-closed at runtime), do not validate schemes or write files,
    and do not check charts/schemas/permissions/policies yet (open TODO-15).
- Current repo `core/` files must validate `ok: true` with zero findings.

## Mutations (shared mechanics)

Each mutation:

1. Validate arguments (required positional id, at least one mutation flag,
   allowed flag values; unknown/missing options → error exit 1).
2. Load the target YAML via `parseDocument` (errors → exit 1). Locate the
   entry by `id` in the `roles`/`models` array or provider key in `providers`;
   not found → error exit 1. Duplicate ids in the doc → error exit 1.
3. Compute the candidate document with only the requested changes.
   - If every requested field already equals the current value → return
     `changed: false`, no write/backup, `diff: ""`.
4. Validate the candidate document with the same validation rules (roles +
   models + providers together, in memory). Any error finding → error exit 1
   with the finding message(s), NO write and NO backup. (E.g. set-role to an
   unknown model, set fallback to unknown/self, too few active roles.)
5. Serialize candidate with `doc.toString({ lineWidth: 0 })` (preserve
   comments; do not reformat unrelated lines); ensure exactly one trailing
   newline. Compute a line-based unified diff:
   `--- a/<basename>\n+++ b/<basename>\n` with `@@ -start,count +start,count @@`
   hunks and 3 context lines (pure TS LCS; deterministic; empty diff when
   unchanged).
6. `beforeSha256` = sha256 of original file bytes; `afterSha256` = sha256 of
   candidate UTF-8 bytes. If `--dry-run`: do not write or back up; return
   output with `changed: true`, `dryRun: true`, diff, hashes.
7. Otherwise (changed): if backup enabled (default), copy original bytes to
   `<target>.bak-pre-alh-<timestamp>` (same compact UTC suffix style as
   `opencode-install`, e.g. `20261219T175401Z`; timestamp may be deterministic
   injectable in unit helpers, CLI uses now). Write atomically via temp file in
   the same directory + `renameSync` (preserve original file mode if feasible),
   then verify the written bytes hash equals `afterSha256`. Return output.
   `--no-backup` skips backup and `backupPath`.
8. Output JSON:
   ```json
   {
     "changed": true,
     "file": "<abs target yaml path>",
     "dryRun": false,
     "diff": "--- a/roles.yaml\n+++ b/roles.yaml\n...",
     "beforeSha256": "<hex>",
     "afterSha256": "<hex>",
     "backupPath": "<abs backup path>"   // only when a backup was created
   }
   ```
   Optional `warnings`: `Array<{ code: string; message: string }>` only when
   non-empty. For unchanged: `changed: false`, `file`, `dryRun`, `diff: ""`,
   identical before/after hashes, no backupPath; no file write/backup.

### `alh config set-role <role-id> [--model <model_ref>] [--tier lead|review|exec] [--active true|false] [--dry-run] [--no-backup] [--core <dir>]`

- `<role-id>` required positional (first arg after flags may be mixed? accept
  exactly one positional role id; reject extras).
- At least one of `--model`, `--tier`, `--active`; options may be given in any
  order; support `--flag value` and `--flag=value`.
- `--model`: non-empty string; update role's `model_ref` only (do NOT change
  `model_ref_source`; no other fields). Candidate validation requires target
  model exists.
- `--tier`: one of `lead|review|exec`; update `tier`.
- `--active`: exact `true` or `false`; update boolean `active`.
- Preserve all other roles/fields/comments/order.

### `alh config set-model <model-id> [--compaction <value>] [--fallbacks <id,id,...>] [--dry-run] [--no-backup] [--core <dir>]`

- `<model-id>` required positional; at least one of `--compaction`,
  `--fallbacks`; same flag parsing.
- `--compaction`: non-empty string; update `compaction` field.
- `--fallbacks`: comma-separated ordered list of model ids (trim each item;
  empty item / empty list → error); replace model's `fallbacks` array in the
  given order. Candidate validation enforces existing ids, no self, no
  duplicates.
- Preserve all other models/fields/comments/order.

### `alh config set-provider-enabled <provider-id> --enabled true|false [--dry-run] [--no-backup] [--core <dir>]`

- `<provider-id>` required positional; `--enabled` required exact boolean.
- Update provider's `enabled` boolean only.
- When enclosing `--enabled true` for a provider whose `locality === "cloud"`,
  include a non-blocking warning (e.g. code `provider.cloud_egress`, message
  noting cloud/external data leaves the host and policy has no automatic
  redaction / `allowed_with_warning`). Keep it in `warnings`; exit 0.
- Candidate validation runs as shared; preserve other fields/comments.

## `config install-open-code` and usage

- Keep `alh config install-open-code` and all existing tests passing unchanged
  (flags `--config/--core/--dry-run/--no-backup`, same JSON/exit behavior and
  error messages).
- Update `src/cli/usage.ts` to list the new config subcommands/options concisely
  (do not remove existing help lines asserted by tests).
- `alh --help` still contains `usage: alh <command> [options]` and
  `config install-open-code`.

## Tests (test-first; record observed RED)

Create `tests/config-cli.test.ts` spawning the real CLI
(`process.execPath`, `src/cli.ts`, cwd repo root). Use ONLY temporary core
directories copied from repo `core/{roles,models,providers}.yaml` (never `--core`
pointing at real `core/` for mutations; read-only commands could use temp too).
Include tests for:

- `config roles/models/providers`: JSON shape `{coreDir,path,document}` with
  expected data; custom `--core` and `--core=`; missing file and invalid YAML
  errors exit 1.
- `config validate`: repo-copy fixture yields `ok:true, findings:[]`; invalid
  cases yielding `ok:false` with relevant codes: unknown role model_ref,
  duplicate role id, invalid tier, active count out of bounds, unknown model
  provider, unknown/self/duplicate fallback, invalid provider enabled, invalid
  YAML/missing file, wrong version; exit 0 for completed validation, no writes.
- `set-role`: dry-run diff (contains `--- a/roles.yaml`, `+++ b/roles.yaml`,
  `-` old `model_ref`, `+` new) leaves bytes unchanged and creates no backup;
  real apply creates `.bak-pre-alh-<ts>` with exact original bytes, updates
  only the requested field, preserves comments and other content; setting same
  value again is `changed:false`, `diff:""`, no additional backup; tier/active
  updates; validation rejection (unknown model, active_count violation) leaves
  file untouched and no backup; missing role/no mutation flags/invalid tier/
  invalid active errors.
- `set-model`: compaction + fallbacks replaced in order with diff/backup;
  validation rejects unknown/self/duplicate fallback and empty fallbacks;
  unchanged no-op; unknown model/no flags errors.
- `set-provider-enabled`: enabling `deepseek` returns changed true + cloud
  egress warning, updates field, backup/dry-run behavior; disabling works;
  same value no-op; invalid boolean/unknown provider errors; no secret values
  printed.
- `config install-open-code` existing tests stay green; help lists new config
  commands.

Tests may include unit tests for diff/validation helpers too, but CLI coverage
must exercise real temp files.

## Constraints

- Test-first: add tests and capture observed RED before implementing; record
  RED/GREEN in handoff.
- Do not modify real `core/*.yaml`, real user config, existing tests, or
  out-of-scope files.
- Use the existing `yaml` package and Bun/`node:` builtins; no new deps.
- Never commit, stage, push, or print secrets. English artifacts.
- Commands with `export PATH="$HOME/.bun/bin:$PATH"`.

## Acceptance

- A1 Read/list/validate commands and three mutation commands match all
  contracts above, preserving YAML comments/other fields, using diff preview,
  backup `.bak-pre-alh-<ts>` by default, `--dry-run`, `--no-backup`, atomic
  writes, and candidate validation before writes.
- A2 `config install-open-code` and all existing tests stay green.
- A3 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass;
  only allowed files changed.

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
  - RED: <observed failing test>
  - GREEN: <observed pass>
validation:
  - bun test: <result>
  - bun run typecheck: <result>
  - python3 core/schemas/validate.py: <result>
risks:
  - <remaining risk or none>
```
