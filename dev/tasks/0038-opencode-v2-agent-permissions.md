# Task 0038 — OpenCode V2 agent config + architect write only to temp_dir

## Goal

OpenCode V2 supports ordered permission rules (`agents.<id>.permissions` array
with `{action, resource, effect}`; `edit` covers edit/write/patch and matches
the canonical absolute path for external files). Use that to give
`harness-architect` write access **only** to its `temp_dir` (where it writes
`handoff.json`) while keeping the rest of the repository read-only and shell
denied, and migrate our generated per-role config fragment from deprecated V1
fields to the V2 agent shape.

## Context / verified facts

- Checked official V2 docs (https://opencode.ai/docs/agents/ and
  https://opencode.ai/docs/permissions/) and probed the installed OpenCode
  v2.3.0 with `opencode debug agents --standalone`:
  - V2 config uses `agents.<id>` with fields `description`, `mode`, `model`
    (string `provider/model` with optional `#variant`), `steps`, `system`
    (prompt), and `permissions: [{action, resource, effect}]` (effect
    `allow|deny|ask`); later matching rules win, agent rules are appended
    after global/default rules.
  - V2 actions: `edit` = target path for `edit`, `write`, and `patch` (path
    rules for external paths use the canonical absolute path); `shell` =
    shell commands; `subagent` = child agents.
  - With `agents.<id>.permissions`, `opencode debug agents --standalone`
    emitted the ordered rules verbatim (including an `edit` allow for a
    temp-dir pattern after `edit` deny `*`). Legacy `agent.<id>.permission`
    maps old `{edit, write, bash, task}` to rules but has no path-scoped
    form.
- Current code: `src/adapter/agents.ts` emits V1 fields (`agent`,
  `permission`, `prompt`, separate `variant` field); permissions:
  - builder: edit/write/bash allow, task deny
  - verifier/researcher: edit/write deny, bash allow, task deny
  - architect: edit/write/bash/task all deny (cannot write `handoff.json`)
- `src/driver/wiring.ts` calls `buildAgent(request.role, {role, charter,
  model: workerModel, steps: workerSteps(...)})`; `request.tempDir` is
  available and is where the role writes its handoff.
- Existing tests that inspect the agent config shape:
  `tests/adapter.test.ts` (`buildAgent`, `buildConfigFragment`) and
  `tests/wiring.test.ts` (`createRunRoleFn` builder/verifier agent config).
  `tests/adapter-run.test.ts` builds `AUDIT_CONFIG` via the functions, so it
  follows automatically unless it asserts old field names (check it).

## Scope (allowed paths)

- `src/adapter/agents.ts`
- `src/driver/wiring.ts`
- `tests/adapter.test.ts`
- `tests/wiring.test.ts`

Do not edit anything else (no other tests, docs, policies, driver files). If
an out-of-scope test needs a change, report it instead.

## Changes

1. `src/adapter/agents.ts`:
   - Export a V2 permission rule type:
     ```ts
     export interface PermissionRule {
       action: string;
       resource: string;
       effect: "allow" | "deny" | "ask";
     }
     ```
   - `AgentConfig` becomes the V2 agent shape:
     ```ts
     export interface AgentConfig {
       description: string;
       mode: "primary";
       model: string;          // if variant given, `${model}#${variant}` (V2 model syntax)
       steps: number;
       system: string;          // charter text (was `prompt`)
       permissions: PermissionRule[];
     }
     ```
     Remove the legacy `permission` object, `prompt` and separate `variant`
     fields. `AgentInput` keeps optional `variant`, `description`, and adds
     optional `tempDir?: string`.
   - Rules (ordered, later matches win):
     - builder:
       `edit * allow`, `shell * allow`, `subagent * deny`
     - verifier / researcher:
       `edit * deny`, `shell * allow`, `subagent * deny`
     - architect:
       `edit * deny`, `edit "<tempDir>/*" allow`, `shell * deny`,
       `subagent * deny`.
       For the allow rule, canonicalize with `path.resolve(input.tempDir)`
       (fail closed with a clear error if `tempDir` is missing for architect
       or if the resolved path contains `*` or `?`, since those are wildcards
       in OpenCode rules). Normalize separators to `/`; pattern is
       `<resolvedTempDir>/*` (covers `handoff.json` and files under it).
       `write`/`edit` repo operations therefore stay denied; only edits under
       tempDir are allowed.
   - `buildConfigFragment(agents)` returns
     `{ $schema: "https://opencode.ai/config.json", agents }`.
2. `src/driver/wiring.ts`:
   - Pass `tempDir: request.tempDir` into `buildAgent(...)` so the architect
     gets its temp-dir allow rule. Keep everything else unchanged (charter,
     model, steps, timeout forwarding).
3. Tests (test-first; capture RED before implementation):
   - `tests/adapter.test.ts`:
     - update `buildAgent` tests for V2 shape (`system`, `permissions`, no
       `prompt`/`permission`/`variant` fields), variant becomes model suffix
       `...#high` only when provided, custom description honored;
     - assert role rule lists exactly: builder allow edit/shell + deny
       subagent; verifier & researcher deny edit, allow shell, deny subagent;
       architect deny edit `*`, allow edit `<tempDir>/*`, deny shell, deny
       subagent; architect uses the resolved absolute tempDir pattern;
     - architect without `tempDir` throws; tempDir containing `*`/`?` throws;
     - `buildConfigFragment` wraps under `agents` (not `agent`).
   - `tests/wiring.test.ts`: update fragment inspection to `agents` +
     `system`/`permissions`; add a test that a verifier/researcher or
     architect role request passes its `tempDir` so the architect config
     contains the `edit` allow rule for `${request.tempDir}/*` (with deny `edit *`
     before it) and deny shell.
   - Run full suite; existing tests outside scope should stay green (report
     if any out-of-scope test asserts the old shape).

## Acceptance

- A1 Generated per-role config uses the V2 `agents` shape with `system` and
  ordered `permissions` rules; variant is encoded as `model#variant` when
  given.
- A2 `harness-architect` has `edit * deny`, then `edit <resolved tempDir>/*`
  allow, `shell * deny`, `subagent * deny`; rejects missing tempDir or
  wildcarded tempDir.
- A3 Builder/verifier/researcher rules preserve their previous intent
  (builder edit+shell, verifier/researcher shell only, no subagents).
- A4 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass;
  no new dependencies; only the allowed files changed.
- A5 Verified on installed OpenCode v2.3.0 via
  `OPENCODE_CONFIG_CONTENT=<fragment> opencode debug agents --standalone`
  (no model call needed): `harness-architect` shows the V2 permissions list
  including the temp-dir edit allow after the edit deny, and `system`/model/
  steps. Record the observed excerpt in the handoff summary/risks if useful.

## Constraints

- Test-first: add failing tests first and record the observed RED.
- Never commit, stage, or push. Never edit outside Scope. Never print secrets.
- Use Bun APIs or `node:` builtins; no new dependencies.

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
