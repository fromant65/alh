# Task 0044 — Rename to `alh` and move OpenCode config installer into `alh config`

## Goal

Apply the product naming decision: agents are now `alh-orchestrator`,
`alh-builder`, `alh-verifier`, `alh-researcher`, `alh-architect`; CLI/binary and
package are `alh`. Move the OpenCode V2 config installer from the standalone
temporary script into the external configuration CLI branch as
`alh config install-open-code`. Installing must remove the previously managed
`harness-*` agent entries from the target OpenCode config (migration) while
preserving all other top-level keys, existing `agent` legacy entries, existing
non-harness V2 `agents`, providers/plugins/mcp, and `default_agent` (do NOT
change `default_agent`). Also rename internal refs/store paths from `harness`
to `alh`.

Do NOT touch the real user config `~/.config/opencode/opencode.json`; tests use
temporary config paths only. Do NOT edit `docs/`, `dev/`, `benchmark/`, or
`core/` files other than the five prompt files in Scope.

## Scope (allowed paths)

- `package.json`, `bun.lock` (rename package/workspace name only)
- `scripts/refresh-catalog.py` (user-agent name only)
- delete `scripts/install-opencode.ts`
- delete `src/opencode/install.ts` (and remove empty `src/opencode/` dir)
- new `src/config/opencode-install.ts`
- `src/cli.ts`
- `core/opencode/orchestrator.md`, `builder.md`, `verifier.md`,
  `researcher.md`, `architect.md` (titles and agent IDs only; keep role
  content/principles and English)
- `src/store/paths.ts`
- `src/gate/tree.ts`
- `src/landing/land.ts`
- `src/landing/publish.ts`
- `tests/opencode-install.test.ts`
- `tests/gate.test.ts`
- `tests/landing-land.test.ts`
- `tests/landing-publish.test.ts`
- `tests/ledger.test.ts`
- `tests/artifacts.test.ts`, `tests/evaluator.test.ts` only if needed for
  literal temp-prefix/misc naming (no behavior changes)

No other files. If another file needs a rename, report it instead of editing.

## Rename details

### Prompts (`core/opencode/*.md`)
- Titles: `# Alh Orchestrator`, `# Alh Builder`, `# Alh Verifier`,
  `# Alh Researcher`, `# Alh Architect`.
- Every agent ID reference `harness-*` → `alh-*` (e.g. orchestrator delegates
  to `alh-builder`, `alh-verifier`, `alh-researcher`, `alh-architect`;
  allowlist wording stays). No mentions of `harness-` IDs may remain in these
  files. Keep everything else intact.

### Package / CLI naming
- `package.json`: `"name": "alh"`, `"bin": { "alh": "./src/cli.ts" }`, build
  script `bun build --compile ./src/cli.ts --outfile dist/alh`.
- `bun.lock`: workspace package name `"alh"` (do not change dependency graph).
- `src/cli.ts`: usage header `usage: alh <command> [options]`; keep existing
  `runs` and `log` behavior; add config command below.
- `scripts/refresh-catalog.py`: USER_AGENT `"alh/0.1 (+refresh-catalog)"`.

### Internal path/ref rename
- `src/store/paths.ts`: store root becomes `<git-common-dir>/alh` (update
  doc comment).
- `src/gate/tree.ts`: pin refs under `refs/alh/gates/<treeHash>` (update
  comment; temp dir prefix may become `alh-gate-index-`).
- `src/landing/land.ts`: integration branch `alh/integration`, integration ref
  `refs/heads/alh/integration`, landing refs `refs/alh/landing/<taskId>`;
  update comments mentioning the old names.
- `src/landing/publish.ts`: integration branch `alh/integration`; disposable
  temp branch prefix `alh/publish-<suffix>`; error messages/tests align.
- Update all literal expectations in the retained tests accordingly.

## Config installer (`src/config/opencode-install.ts`)

Move the implementation from `src/opencode/install.ts` with these changes:

- Exported types stay `OpenCodePermissionRule`, `OpenCodeAgentConfig`,
  `InstallResult` (unchanged shapes). Rename `HarnessAgentSet` → `AlhAgentSet`;
  rename `buildHarnessAgents` → `buildAlhAgents`; rename
  `installHarnessOpenCodeConfig` → `installAlhOpenCodeConfig`.
- Agent IDs and prompt mapping:
  - `alh-orchestrator` → `orchestrator.md` (mode `primary`, not hidden)
  - `alh-builder` → `builder.md`
  - `alh-verifier` → `verifier.md`
  - `alh-researcher` → `researcher.md`
  - `alh-architect` → `architect.md`
  - four workers mode `subagent`, `hidden: true`.
- Permissions exact ordered rules (same intent as before, IDs updated):
  - `alh-orchestrator`: `{question,*,allow}`, `{edit,*,deny}`,
    `{subagent,*,deny}`, then allow `subagent` for `alh-builder`,
    `alh-verifier`, `alh-researcher`, `alh-architect` in that order.
  - `alh-builder`: `{question,*,deny}`, `{subagent,*,deny}` only.
  - `alh-verifier` / `alh-researcher`: `{question,*,deny}`, `{edit,*,deny}`,
    `{subagent,*,deny}`.
  - `alh-architect`: `{question,*,deny}`, `{edit,*,deny}`, `{shell,*,deny}`,
    `{subagent,*,deny}`.
- Descriptions updated to say "alh" (keep meaning); no `model`/`steps`/`variant`.
- Prompt errors say `Missing alh prompt file: ...` / `Empty alh prompt file: ...`
  (tests may match `/missing.*orchestrator\.md/i` etc.).
- `installAlhOpenCodeConfig` behavior (same signature/options as before:
  `configPath`, `coreDir`, `backup?`, `dryRun?`, `timestamp?`):
  - reads existing JSON config (missing → `{ "$schema": "https://opencode.ai/config.json" }`
    and `createdConfig: true`); invalid JSON/non-object/`agents` non-object throws
    without modifying file.
  - merges the five `alh-*` agents into top-level `agents`, preserving every
    other top-level key and every existing `agents` entry, EXCEPT it removes the
    previously managed legacy IDs `harness-orchestrator`, `harness-builder`,
    `harness-verifier`, `harness-researcher`, `harness-architect` from
    top-level `agents` when present (managed migration). Other `harness-*`
    entries are not expected; only remove that exact legacy set.
  - idempotent: `changed: false` / no write / no backup only when all five
    desired entries are deeply equal AND no legacy managed IDs remain in
    `agents`. `dryRun: true` never writes/backs up, still reports would-change
    (`changed: true/false`).
  - backup when changed and `backup !== false` and original file exists:
    original bytes copied to `${configPath}.bak-pre-alh-${timestamp}` (default
    compact ISO UTC e.g. `20261219T171639Z`); return `backupPath`.
  - atomic write: temp file in same dir + `renameSync`; pretty JSON 2 spaces +
    trailing newline; `mkdirSync` parent dirs.
  - `agentIds`: sorted five `alh-*` IDs.
  - Never change `default_agent`.

## CLI config command (`src/cli.ts`)

Add the configuration branch under `config`:

```text
alh config install-open-code [--config <path>] [--core <dir>] [--dry-run] [--no-backup]
```

- Defaults: `--config` → `~/.config/opencode/opencode.json` (expand leading
  `~`/`~/`), `--core` → repo `core` (`path.resolve(import.meta.dir, "..", "core")`).
- Accept both `--flag value` and `--flag=<value>` for `--config`/`--core`;
  `--dry-run` and `--no-backup` are boolean. Unknown options → error.
- Call `installAlhOpenCodeConfig`, print the JSON result (pretty, 2 spaces +
  newline) to stdout, exit 0. Never print prompts or secrets. Errors go to
  stderr as `error: <message>`, exit 1.
- Keep `--help/-h/help`, `runs`, `log` working; update usage text to list
  `config install-open-code [options]` and note the real default path without
  touching it.
- Delete `scripts/install-opencode.ts`; tests invoke the CLI command instead.

## Tests (test-first; record observed RED)

Update `tests/opencode-install.test.ts`:
- imports from `../src/config/opencode-install`; `buildAlhAgents` /
  `installAlhOpenCodeConfig`; AGENT_IDS/PROMPT_FILES renamed to `alh-*`.
- all existing build/permissions/prompt/missing/empty/idempotency/backup/
  dryRun/invalid-config/atomic tests updated to new names/IDs; backup suffix
  `.bak-pre-alh-`, error regex updated.
- add legacy migration tests:
  - config with `agents: { "harness-orchestrator": {...}, "harness-builder": {...}, "custom-agent": {...} }`
    plus `agent`, `default_agent`, `providers`, `plugins`, `mcp` → after install
    all old `harness-*` managed entries removed, `custom-agent` preserved,
    all other top-level keys byte-value preserved, `default_agent` unchanged,
    five `alh-*` present.
  - config already up to date with `alh-*` but still containing a legacy
    `harness-*` entry → reports `changed: true`, removes legacy; second run
    `changed: false` with no new backup.
- CLI tests spawn the CLI (`bun src/cli.ts config install-open-code ...` via
  `process.execPath` with `cwd: root`):
  - `--config <tmp> --dry-run` prints JSON (`changed: true`, `agentIds` sorted
    five `alh-*`, no `backupPath`), leaves file bytes unchanged, no backup file;
  - real run updates config, creates `.bak-pre-alh-<timestamp>` backup with
    exact original bytes, preserves `default_agent`, exit 0/stderr empty;
  - supports `--config=...`, `--core <custom>`, `--no-backup`, creating missing
    parent dirs/config (`createdConfig: true`), and rejects unknown options.
  - Never point tests at the real `~/.config/opencode/opencode.json`.

Update retained tests for renamed literals (`refs/alh/gates`,
`refs/heads/alh/integration`, `refs/alh/landing`, `.git/alh`,
`alh/publish-` temp branch, etc.). Do not weaken assertions.

## Constraints

- Test-first: update tests first and capture the observed RED before
  implementing; record RED/GREEN in handoff.
- Do not change behavior of gate/artifacts/landing/ledger beyond the exact
  rename strings above.
- Do not touch the real user OpenCode config, commit, stage, push, print
  secrets, or add dependencies.
- Use Bun and `node:` builtins; English artifacts.
- Commands: `export PATH="$HOME/.bun/bin:$PATH"`.

## Acceptance

- A1 Prompts/installer/CLI/package/refs/store use `alh-*`/`alh`; old
  `scripts/install-opencode.ts` and `src/opencode/` are gone; `harness-*`
  managed IDs remain only as the explicit legacy-removal list in the installer
  and in migration tests.
- A2 `alh config install-open-code` works with all flags, merges idempotently,
  removes legacy managed `harness-*` entries, preserves everything else,
  backs up atomically, never changes `default_agent`.
- A3 All retained/new tests pass; typecheck and schema validator pass.
- A4 No out-of-scope files changed.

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
