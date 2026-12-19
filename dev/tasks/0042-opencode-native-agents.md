# Task 0042 — OpenCode-native harness agents (V2 config) + installer

## Goal

Integrate the harness into OpenCode the Gentle-AI way: a global OpenCode V2
`agents` block with a visible primary **`harness-orchestrator`** agent and four
hidden subagent modes (`harness-builder`, `harness-verifier`,
`harness-researcher`, `harness-architect`), plus a safe, idempotent installer
script that merges the V2 `agents` entries into the user's
`~/.config/opencode/opencode.json` without disturbing existing legacy `agent`
entries/providers/plugins.

This slice creates the agent prompts/config/installer and tests only. The
native OpenCode workflow replaces the external driver + Go Orchestrator in
follow-up slices (the current runtime stays untouched here). Do not modify
`src/driver`, `src/orchestrator`, `src/cli.ts` or existing tests.

## Context

- Verified local OpenCode 2.3.0 (`opencode debug agents --standalone`):
  - V2 top-level `agents.<id>` merges with the existing legacy `agent` map.
  - Agent fields: `description`, `mode` (`primary`/`subagent`), optional
    `hidden: true`, `system` (prompt text), `permissions` ordered rules
    `{action, resource, effect}` (later match wins; agent rules appended after
    global rules). `model` omitted means the agent inherits the session model
    (same as Gentle AI's agents).
  - V2 permission actions: `question`, `subagent` (resource = agent ID),
    `edit` (edit/write/patch), `shell`, `read`, `glob`, `grep`, etc.
  - The user's current global config is `~/.config/opencode/opencode.json`
    (legacy `agent` map with 14 entries incl. `gentleman`,
    `gentle-orchestrator`, previews; `providers`: strata/llama/ollama;
    `default_agent: gentle-orchestrator`; plugins/mcp/etc.). Do NOT edit the
    real user config during this task/tests; the orchestrator applies the
    installer after integration.
- Gentle AI pattern (local `gentle-orchestrator`/`gentleman`): visible primary
  orchestrator agent + hidden subagents, native `question` tool for user
  choices, native `subagent` tool with allowlisted subagent IDs, CLI used for
  deterministic checks. Harness follows the same shape (D-30).
- Harness role principles to preserve in prompts: Orchestrator coordinates,
  does not edit files, uses native `question` (batched ≤3, options + recommended
  default/impact), delegates to clean subagents via `subagent`, never runs
  parallel writers on the same paths; Builder is the single writer (implements
  + tests, no commit/push, respects allowed paths/constraints); Verifier is
  read-only and independent (binding verdict pass/fail/blocked, findings
  severity, evidence, residual risk, recommendation; targeted probes; never
  rubber-stamp); Researcher read-only evidence with refs; Architect read-only
  design/options/tradeoffs (no shell/edits). Hard constraints/security/data
  loss/repeated failure -> escalate to the user; soft quality issues are
  advisory. Subagents return concise structured handoffs in their final
  response (OpenCode forwards the final message to the parent); they do not
  ask the user directly (question denied) — they return questions/blockers to
  the parent.
- OpenCode V2 `subagent` tool runs children in the background and returns a
  `sessionID`; the parent gets a result message when the child goes idle and
  can continue with other independent work instead of polling.

## Scope (allowed paths)

- `core/opencode/orchestrator.md` (new prompt source)
- `core/opencode/builder.md` (new)
- `core/opencode/verifier.md` (new)
- `core/opencode/researcher.md` (new)
- `core/opencode/architect.md` (new)
- `src/opencode/install.ts` (new)
- `scripts/install-opencode.ts` (new CLI wrapper)
- `tests/opencode-install.test.ts` (new)

Do not edit anything else (no `docs/`, no `profile`/`core/schemas/`, no
existing `src/**` or tests).

## Prompt files (`core/opencode/*.md`)

Write concise, self-contained English prompts (they are embedded into global
OpenCode config and must work in any target repository, not only this repo —
do not reference local_harness repo paths). They replace the old
brief/handoff-file protocol for OpenCode-native subagents (native subagent
tool forwards final reply; no `handoff.json` requirement).

- `orchestrator.md` (for primary `harness-orchestrator`):
  - You coordinate the user's coding request in OpenCode; you do not edit
    files yourself. Single writer: one `harness-builder` at a time per
    workspace.
  - Clarify with the native `question` tool when choices affect scope,
    acceptance, constraints or risk: batched small questions (≤3), options,
    recommended default and impact; don't ask for facts discoverable from the
    repo; record assumptions when proceeding. Use question only for genuine
    user decisions, not for every step.
  - Delegate via the native `subagent` tool with the exact agent IDs:
    `harness-builder` (implementation + tests; include goal, allowed paths,
    constraints, acceptance criteria, relevant context, and ask for a concise
    structured handoff in the final reply: status/files/tests/risks),
    `harness-verifier` (independent read-only verification of the change,
    acceptance criteria, tests and evidence; binding verdict),
    `harness-researcher` (read-only evidence with file/line refs),
    `harness-architect` (read-only design options/tradeoffs/recommendation).
    Subagents run in the background: don't poll or duplicate their work; on
    completion inspect the result and continue or send a scoped follow-up to
    the same sessionID. Never grant a subagent a broader task than the user
    asked; don't launch multiple builders editing overlapping files.
  - Workflow: understand request -> clarify if needed -> plan bounded tasks
    with acceptance/deps if multi-step -> dispatch builder -> inspect handoff
    and run/verify required checks (tests/typecheck/build; the orchestrator may
    use shell/read tools to verify) -> delegate verifier for non-trivial or
    risky changes and after repairs -> if failed/blocked, repair with the
    exact blocker batch in one message and re-verify only blockers/direct
    regressions (max 2 repair cycles; new findings advisory/follow-up) -> if
    still blocked/repeated failure/irreversible/security/conflicting
    constraints, escalate to the user with evidence and options. Do not
    commit or push unless the user explicitly asks; never force-push or
    rewrite user work; never claim tests passed without observed evidence.
    Respect hard constraints (secrets, allowed paths, API/deps approval, test
    integrity, provenance); prefer blocking/escalation over violating them;
    soft style issues are advisory. Report concise final summary: outcome,
    files, verification/tests, risks/open questions.
- `builder.md`: single writer for the assigned task in the current OpenCode
  workspace; read the repo, implement the smallest correct change within
  allowed paths/constraints, write/update tests (test-first when applicable),
  run focused and full checks, do not commit/push, do not spawn subagents,
  don't touch secrets/unrelated files; if blocked or a user decision is
  needed, stop and return `blocked` with reason and evidence instead of
  guessing; final reply is a concise structured handoff (status
  done|blocked|failed, summary, files changed, tests/commands with observed
  results, assumptions, open questions, risks, next).
- `verifier.md`: independent clean-context read-only verification; never edit
  files or run subagents; inspect production diff/tests/evidence, run targeted
  probes/commands when needed (no full re-run by default if evidence is
  sufficient; for bugfix/high-risk derive independent probes), per criterion
  pass/fail/untested with evidence; findings with severity
  critical|blocker (blocking) vs major|minor|nit (advisory), file/line/issue/
  evidence/suggested fix; verdict `pass` only if every criterion passes, no
  blocking findings, evidence valid; `fail` for repairable blockers; `blocked`
  when verification cannot complete (environment/missing evidence/ambiguity);
  on repair recheck (parent supplies prior blockers) verify only those
  blockers and direct regressions and record genuinely new blockers as
  advisory/follow-up; final reply structured handoff with verdict, criteria,
  findings, commands/evidence, residual risk, recommendation
  integrate|repair|escalate. Never rubber-stamp; never edit.
- `researcher.md`: read-only investigation; answer parent question with
  verified findings citing file/line/URL evidence; separate facts from
  assumptions/unknowns; don't modify files, don't spawn subagents; concise
  final report (questions/findings/sources/risks).
- `architect.md`: read-only design; inspect repo via read tools only (no
  shell/edits/subagents); produce decision-ready options with tradeoffs,
  clear recommendation, affected modules, risks/open questions; concise final
  report with design/options/recommendation.

## Installer (`src/opencode/install.ts` + `scripts/install-opencode.ts`)

```ts
export interface OpenCodePermissionRule { action: string; resource: string; effect: "allow" | "deny" | "ask"; }
export interface OpenCodeAgentConfig {
  description: string;
  mode: "primary" | "subagent";
  hidden?: boolean;
  system: string;
  permissions: OpenCodePermissionRule[];
}
export interface HarnessAgentSet { agents: Record<string, OpenCodeAgentConfig>; }
export function buildHarnessAgents(coreDir: string): HarnessAgentSet;

export interface InstallResult {
  changed: boolean;
  configPath: string;
  backupPath?: string;
  agentIds: string[];
  createdConfig: boolean;
}
export function installHarnessOpenCodeConfig(options: {
  configPath: string;
  coreDir: string;
  backup?: boolean;   // default true; backup only when file exists and would change
  dryRun?: boolean;   // compute result/no write/no backup
  timestamp?: string; // backup suffix for deterministic tests; default compact ISO
}): InstallResult;
```

- `buildHarnessAgents(coreDir)` reads the five prompt files (throws clear
  error if missing/empty), builds V2 agents:
  - `harness-orchestrator`: `mode:"primary"`, no `hidden`, system = prompt,
    permissions ordered:
    `question * allow`;
    `edit * deny` (orchestrator must not edit code directly);
    `subagent * deny`, then `subagent harness-builder allow`,
    `subagent harness-verifier allow`, `subagent harness-researcher allow`,
    `subagent harness-architect allow`.
  - `harness-builder`: `mode:"subagent"`, `hidden:true`, system prompt,
    permissions: `question * deny`, `subagent * deny` (edits/shell remain
    available via base/global policy; do not add broad `shell * allow` or
    `edit * allow` rules that would override global deny rules).
  - `harness-verifier`, `harness-researcher`: `mode:"subagent"`, hidden,
    permissions: `question * deny`, `edit * deny`, `subagent * deny`.
  - `harness-architect`: `mode:"subagent"`, hidden, permissions:
    `question * deny`, `edit * deny`, `shell * deny`, `subagent * deny`.
  - No `model`, `steps` or `variant` fields (native OpenCode agents inherit the
    session model, like Gentle AI's agents). Do not add `harness-orchestrator`
    as a subagent; it is the primary entrypoint.
- `installHarnessOpenCodeConfig`:
  - Read existing config JSON from `configPath` if it exists; if missing treat
    as `{ "$schema": "https://opencode.ai/config.json" }` (`createdConfig: true`);
    invalid JSON/non-object throws a clear Error (do not overwrite).
  - Merge the five harness agents into top-level `agents` object, preserving
    every other top-level key and all existing `agents` entries (including
    legacy `agent` map, `default_agent`, providers, plugins, mcp, etc.).
    Do not change `default_agent` or add default-agent marker files in this
    slice.
  - Idempotent: if `agents` entries equal desired values (deep equality), no
    write/no backup, `changed:false`. `dryRun:true` never writes or backs up;
    still reports whether it would change.
  - Backup when `changed` and `backup !== false` and original file exists:
    copy original bytes to `${configPath}.bak-pre-harness-${timestamp}` (default
    timestamp compact ISO e.g. `20261219T170000Z`); return `backupPath`.
  - Atomic write: temp file in same directory + `renameSync`; preserve
    formatting as pretty JSON 2-space + trailing newline; `mkdirSync` parent dir
    if needed.
  - `agentIds` = sorted harness agent IDs merged.
- `scripts/install-opencode.ts` CLI:
  - Flags: `--config <path>` (default `~/.config/opencode/opencode.json`),
    `--core <dir>` (default repo `core`), `--dry-run`, `--no-backup`.
  - Calls installer, prints JSON result (never prints prompts/secrets), exit 0.
  - Update package? No; runnable with `bun scripts/install-opencode.ts`.

## Tests (test-first; `tests/opencode-install.test.ts`)

Add failing tests first and record the observed RED before implementing:

- `buildHarnessAgents`:
  - returns exactly the five expected IDs; orchestrator primary/visible; four
    workers `mode:"subagent"` + `hidden:true`; prompts equal the corresponding
    files non-empty; no `model`/`steps`/`variant` keys.
  - permissions exact ordered lists: orchestrator question allow, edit deny,
    subagent deny then four specific allows; builder question+subagent deny
    with no edit/shell deny/allow; verifier/researcher question+edit+subagent
    deny with no shell deny; architect question+edit+shell+subagent deny.
  - missing/empty prompt file throws clear error.
- `installHarnessOpenCodeConfig` (temp dir configs):
  - existing legacy config with `agent`, `default_agent`, `providers`,
    `plugins`, `mcp` -> after install all preserved byte-for-value and V2
    `agents` contains the five entries; existing V2 `agents` entries preserved.
  - missing config creates new file with `$schema` + agents
    (`createdConfig:true`); parent dirs created.
  - idempotent second install returns `changed:false`, no backup, bytes
    identical.
  - backup created on change with supplied `timestamp` and exact original
    bytes; `backup:false` skips; `dryRun:true` no write/no backup, reports
    would-change.
  - invalid JSON or non-object config throws without modifying file.
  - atomic output ends with newline and parses cleanly.
- `scripts/install-opencode.ts` CLI with temp `--config`: dry-run prints JSON
  and leaves file; real run updates file; exit 0. Use `spawnSync(process.execPath,
  [script, ...])` or `bun` path consistent with tests; no touching real user
  config.
- Existing 549 tests stay green; no out-of-scope files changed.

## Acceptance

- A1 Five prompt files exist with native OpenCode-agent instructions consistent
  with harness roles/principles (no brief/handoff file protocol requirements;
  native subagent final reply handoff; question tool for orchestrator;
  background subagents; single writer; read-only verifier/researcher;
  architect no shell/edits).
- A2 Installer builds V2 agents with exact permissions/modes/hidden flags and
  merges idempotently into a temp config preserving all existing data,
  backing up atomically.
- A3 CLI wrapper works with `--config/--core/--dry-run/--no-backup` and never
  touches the real user config in tests; prints JSON summary only.
- A4 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass;
  no new dependencies; only the allowed files changed.

## Constraints

- Test-first: add failing tests first and record the observed RED.
- Never commit, stage, or push. Never edit outside Scope. Never print secrets.
- Do not modify the real `~/.config/opencode/opencode.json` in this task.
- No new dependencies; use Bun APIs or `node:` builtins; English artifacts.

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
