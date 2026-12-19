# Task 0046 — Update docs for D-30/D-31 native `alh` migration and record native smoke probe

## Goal

Bring the documentation in line with the completed D-30 migration and the
user's naming/split decisions (D-31): agents/CLI/project are `alh`
(`alh-orchestrator` primary + hidden `alh-builder`/`alh-verifier`/
`alh-researcher`/`alh-architect` subagents), the external driver + Go
Orchestrator/FSM/adapter/brief are retired, the deterministic execution CLI
(`alh ledger/gate/artifact/land/publish/runs/log/status`) is the execution
tool surface, and the OpenCode V2 provisioning lives in `alh config
install-open-code` (external configuration/management CLI branch). Update
README/NEXT-SESSION/OPEN-DECISIONS/tui-spec and legacy-doc banners, refresh
`dev/README.md`, add a short native-prompt note to `core/README.md`, and record
the real native smoke in `dev/probes/0046-native-alh-smoke.md`.

Do NOT change code/tests; docs-only slice. Do not invent product decisions.
Preserve `TODO`/`ASSUMPTION` markers in `docs/tui-spec.md` (update stale facts,
do not resolve open items). Keep existing document languages: Spanish for
`docs/OPEN-DECISIONS.md`, `docs/NEXT-SESSION.md` and existing Spanish docs;
English for `README.md`, `dev/README.md`, probe and `docs/tui-spec.md` (which
is in English). Keep docs concise and consistent with the actual repo.

## Scope (allowed paths)

- `README.md`
- `docs/OPEN-DECISIONS.md`
- `docs/NEXT-SESSION.md`
- `docs/tui-spec.md`
- `docs/driver-design.md` (status banner only)
- `docs/fsm-spec.md` (status banner only)
- `docs/runtime-spec.md` (status banner only)
- `dev/README.md`
- `core/README.md`
- new `dev/probes/0046-native-alh-smoke.md`

Nothing else.

## Verified current facts (use these; do not invent others)

- Repo `~/dev/local_harness`, git clean before this slice; commits:
  - `843d707` `refactor: retire legacy driver and adopt native ledger v2`
  - `9fe42c8` `refactor(alh): rename to alh and move OpenCode installer into config CLI`
  - `30c4f4c` `feat(cli): add native execution tools for gate, ledger, artifacts, and landing`
  - Last slice test gate: 145 tests pass (`bun test`), typecheck clean,
    `python3 core/schemas/validate.py` passes (builtin-subset fallback because
    Python `jsonschema` module is not installed).
- Execution side:
  - prompts in `core/opencode/{orchestrator,builder,verifier,researcher,architect}.md`;
  - installer in `src/config/opencode-install.ts` (`buildAlhAgents`,
    `installAlhOpenCodeConfig`), invoked by `alh config install-open-code`
    (`--config`/`--core`/`--dry-run`/`--no-backup`; default target
    `~/.config/opencode/opencode.json`, default core repo `core`);
  - agent config V2 `agents`: `alh-orchestrator` primary visible; four hidden
    subagents (`alh-builder`, `alh-verifier`, `alh-researcher`, `alh-architect`);
    no `model`/`steps`/`variant` (inherit session model);
  - permissions exact:
    - orchestrator: `question * allow`, `edit * deny`, `subagent * deny`, then
      allow subagent `alh-builder`, `alh-verifier`, `alh-researcher`,
      `alh-architect`;
    - builder: `question * deny`, `subagent * deny`;
    - verifier/researcher: `question * deny`, `edit * deny`, `subagent * deny`;
    - architect: `question * deny`, `edit * deny`, `shell * deny`,
      `subagent * deny`.
  - installer merges idempotently, preserves all other top-level config keys
    and existing agents, removes the legacy managed `harness-*` agent entries
    when present, never changes `default_agent`, backs up original bytes to
    `opencode.json.bak-pre-alh-<timestamp>` by default, writes atomically.
  - execution CLI (`bun src/cli.ts ...`, package/bin name `alh`):
    `ledger start/finish`, `gate run/verify`, `artifact put/stat/get`,
    `land`, `publish`, `runs`, `log`, `status`; `config install-open-code`.
    Native commands print pretty JSON and exit 0 when the command completes
    (domain outcome inside JSON); usage/runtime errors stderr exit 1; unknown
    command exit 2. `gate run`/`land`/`publish` require an active run
    (`run_started` first, no `run_finished`). `gate run` seals, stores log
    (kind `log`) and seal (kind `evidence`) artifacts with producer
    `alh-gate`, appends `gate_sealed`. `gate verify` re-derives tree,
    test_files, env, cache_key and log hashes from seal+log+worktree.
    `land`/`publish` record `landed`/`published` events; publish flags
    `--to <branch> --commit <landedCommit>`.
  - native ledger v2 events (`v: 2`): `run_started`, `gate_sealed`, `landed`,
    `published`, `run_finished`; `src/ledger/log.ts` validates strictly; no
    FSM/replay/driver.
  - store path `<git-common-dir>/alh`; gate refs `refs/alh/gates/<tree>`;
    integration branch `alh/integration`; landing refs `refs/alh/landing/<task>`;
    worktree root `ALH_WORKTREE_ROOT` override or
    `$XDG_STATE_HOME/alh/worktrees` (default `~/.local/state/alh/worktrees`).
  - prompts: orchestrator uses `question` for genuine decisions, `subagent`
    allowlist, no edits; documents optional `alh ledger/gate/artifact/land/
    publish` evidence tools, no commit/push unless user asks and no land/publish
    unless user explicitly asks; verifier uses `alh gate verify` to re-derive
    sealed evidence and is read-only.
- Config CLI/management side: `docs/tui-spec.md` remains the draft spec for
  the separate management configuration branch (providers/models/roles/
  compaction/doctor/diff/apply/TUI; TODO registry intact). The execution branch
  owns agents + deterministic execution evidence; the config branch owns
  provisioning into OpenCode config and future validation/doctor/diff/apply.
  Benchmark/evaluator stays separate on the benchmark side (Evaluator A draft
  in `benchmark/evaluator/`; no real Docker build/run yet; T08/T09/T10/T11/T30
  still draft).
- Real global config applied on 2026-12-19:
  - `alh config install-open-code` dry-run `changed: true`, real run backup
    `~/.config/opencode/opencode.json.bak-pre-alh-20261219T175401Z`;
  - v2 `agents` now exactly the five `alh-*` agents; legacy `agent` map still
    14 entries; `default_agent` still `gentle-orchestrator` (user decision:
    leave Gentle as default for now); old `harness-*` agents removed;
  - `opencode debug agents --standalone` verified all five present with expected
    modes/hidden flags and existing agents (`build`, `plan`, `gentleman`,
    `gentle-orchestrator`, `gentle-ai-worker`) still present;
  - idempotent dry-run after install reports `changed: false`.
- Real native smoke (2026-12-19):
  - temp git repo `/tmp/opencode/alh-native-smoke-k6f1TV/repo`, base commit
    `584c02c` (`initial`, `README.md` only); `alh` wrapper on PATH pointing to
    `bun ~/dev/local_harness/src/cli.ts`;
  - command `opencode run --standalone --format json --archived --agent
    alh-orchestrator --model llama/muse-glimmer-1.5 "Create hello.txt in this
    repository containing exactly the word hello followed by a newline. Use the
    alh-builder subagent to implement it, then inspect the result. Do not
    commit or push. Report what changed and the checks you observed."` in repo;
  - observed: exit 0, stderr empty, 16 JSONL events (4 step_start, 4 text,
    3 tool_use, 4 step_finish, 1 background_wait); parent session
    `ses_d708f0d24ffevHdMIyv8zvOUHX`; tool calls in order `subagent` (agent
    `alh-builder`, description `Create hello.txt file`, status completed),
    `read` (`hello.txt`), `shell` (`wc -c hello.txt; od -An -tx1 hello.txt; cat
    hello.txt; git status --short` → output `6 hello.txt`, bytes
    `68 65 6c 6c 6f 0a`, `hello\n`, `?? hello.txt`);
  - builder child session `ses_d708e4e23ffei77821yMQ0pqSg`; parent final reply
    reported creation via `alh-builder`, independently inspected, no commit/push;
  - repo result: `hello.txt` 6 bytes containing `hello\n`; HEAD still `584c02c`
    (no commit made);
  - telemetry: tokens input 14578, output 975, reasoning 0, cost 0; event
    timestamps span ~24.2 s; GPU-only model, one worker at a time;
  - not exercised in this smoke: clarify question flow, `land`/`publish`, and
    the orchestrator did not itself call `alh` CLI tools (it used `read`/`shell`;
    CLI tools are covered by tests). Note this honestly in the probe.
  - an untracked `.atl/` directory appeared in the temp repo (pre-existing
    global Gentle plugin skill-registry cache); untouched and unrelated to alh.

## Required edits

### `README.md`
Concise current overview: `alh` native OpenCode orchestrator + hidden
subagents; two branches (execution agents+execution CLI; external config CLI
`alh config ...` / future TUI management per `docs/tui-spec.md`); benchmark
separate. Quick commands: `export PATH="$HOME/.bun/bin:$HOME/.opencode/bin:$PATH"`,
`bun test`, `bun run typecheck`, `bun src/cli.ts --help`,
`bun src/cli.ts config install-open-code [--dry-run]`, execution CLI examples
(`ledger start`, `gate run`, `gate verify`, `land`), store path
`<git-common-dir>/alh`. Point to `docs/NEXT-SESSION.md`,
`docs/OPEN-DECISIONS.md` (D-30/D-31), `docs/tui-spec.md`,
`benchmark/evaluator/README.md`, `dev/README.md`. Remove stale "phase 0 /
driver next / harness run" text.

### `docs/OPEN-DECISIONS.md`
- Update D-30: migration completed (no longer "en curso"); record implemented
  slices dev-0043/0044/0045, commits, 145 tests, config global applied + backup,
  native smoke passed; retired legacy driver/FSM/Go/adapter/brief.
- Add **D-31 — Nombre `alh` y split ejecución / CLI de configuración —
  ✅ RESUELTO**: user decisions (agents `alh-*`; CLI/binario/proyecto `alh`;
  `default_agent` stays `gentle-orchestrator` for now), the two-branch boundary
  (execution = `core/opencode/*.md` + gate/ledger/artifacts/landing/store tools
  and `alh` execution commands; config/management = `src/config/opencode-install.ts`
  behind `alh config install-open-code`, future doctor/diff/apply/providers/
  models/roles/compaction per `docs/tui-spec.md`, never executes sessions/touches
  run state), benchmark/evaluator outside both; legacy docs
  (`driver-design.md`, `fsm-spec.md`, `runtime-spec.md`) retained historical.
- Add brief superseded notes where D-03/D-20/D-22..D-29 architecture is
  superseded by D-30/D-31 only if concise and non-destructive (e.g. one line at
  the affected entries/headers or covered by D-31; do not rewrite the history
  of resolved decisions).

### `docs/NEXT-SESSION.md`
Refresh the authoritative handoff (keep Spanish). Rewrite/patch stale sections
so a new session starts correctly: current architecture (D-30/D-31, two
branches, benchmark separate), current agents/CLI/ledger v2/store/refs, config
installer state (backup, default_agent decision), decisions summary (active
ones + legacy historical pointer), completed status through dev-0045 (145
tests, commits, real smoke), environment (OpenCode 2.3.0, GPU-only
`llama/muse-glimmer-1.5`, memory caution, one worker at a time, key in fish
never printed), pending work:
- configuration/management CLI/TUI implementation per `docs/tui-spec.md`
  (providers/models/roles/compaction/doctor/diff/apply; TODO registry; current
  installer is the first config capability; catalog refresh/doctor unresolved),
- Evaluator A real Docker build/calibration (TODO T08/T09/T10/T11/T30),
- benchmark pilot product decisions D-09 still open,
- milestone 1.5 auto-compact/D-10,
- native smoke follow-ups (question/clarify flow, orchestrator invoking alh
  CLI tools, land/publish end-to-end),
- optional rename of local repo directory remains user's call (working path is
  still `~/dev/local_harness`).
Update file list and risks; remove/mark obsolete legacy-driver instructions.

### `docs/tui-spec.md`
Targeted updates so it no longer contradicts D-30/D-31/current installer
(preserve all TODO/ASSUMPTION IDs and unresolved questions):
- Header/status: decisions D-01..D-31; note D-30/D-31 native execution branch vs
  this management configuration branch; working name `alh-tui` / `alh config`
  management CLI (avoid claiming a new product decision where TODO exists).
- §1.4/§2.4/§3.4: replace stale statements that the Orchestrator is a Go HTTP
  decision service or "must not provision orchestrator worker agent"; reflect
  `alh-orchestrator` primary agent + four hidden subagents from D-30 and
  `src/config/opencode-install.ts`.
- §3.4 provisioning contract: replace old D-27 adapter fragment (`mode:
  primary`, `steps`, `model`, charters, architect temp_dir) with the current
  installer shape (agent IDs, modes/hidden, `system` from
  `core/opencode/*.md`, no model/steps/variant, ordered permissions table
  above, `alh config install-open-code` command/flags/default target/backup
  suffix/atomic merge/legacy managed `harness-*` removal/preserves
  `default_agent`); update stale references to `src/adapter/agents.ts`,
  `harness-*`, `harness-tui`, `.git/harness`, `refs/harness`,
  `harness/integration`, `local-harness` state paths where they appear as
  current facts (`alh`, `.git/alh`, `refs/alh`, `alh/integration`,
  `~/.local/state/alh/worktrees`). Keep TODO items open (target/ownership,
  doctor schema, diff/apply mechanics, active-session coordination, compaction
  projection, catalog refresh, credentials, edit boundaries).
- §4.1/§6.1/§6.4: align generated-output validation and config apply flow with
  the current installer behavior/CLI; note `steps`/model projection TODOs as
  superseded/deferred for native agents (inherit session model) without
  inventing decisions; mention `default_agent` is preserved/not modified.
- §7 registries: keep IDs; adjust references to stale topics if needed
  (e.g., TODO-19/28 projection note for native agents; Go health note replaced
  by current adapter/provider facts only if factual). Do not remove IDs.

### Legacy banners (banner only, keep historical content)
Add a clear status line near the top of:
- `docs/driver-design.md`: superseded by D-30/D-31; driver/FSM/Go evidence
  retired in dev-0043; current architecture in `docs/NEXT-SESSION.md`.
- `docs/fsm-spec.md`: superseded by D-30/D-31; FSM/driver no longer runs; kept
  as historical reference.
- `docs/runtime-spec.md`: legacy pre-D-30 spec; current status/architecture in
  `docs/NEXT-SESSION.md`, D-30/D-31 and `docs/tui-spec.md` for the management
  branch.

### `dev/README.md`
Update dogfooding flow to native v2 ledger + alh CLI tools: brief, clean
worker, test-first, start run (`alh ledger start --run dev-NNNN --goal "..."`),
gate (`alh gate run --run dev-NNNN --command-id gate.dev -- sh -c "python3
core/schemas/validate.py && bun test && bun run typecheck"`), verify seal
`tree_hash` equals git tree of commit (`git rev-parse HEAD^{tree}` before/after
conventional commit; optionally `alh gate verify`), finish run (`alh ledger
finish --run dev-NNNN --outcome done`); mention JSON outputs, exit codes, no
FSM states/counters, store `<git-common-dir>/alh`, artifacts stored by CLI.
Keep known limitations/roles of worker/orchestrator, adjust wording.

### `core/README.md`
Add a short note that native OpenCode execution prompts live in
`core/opencode/*.md` (D-30/D-31) and that `core/charters/*.md` plus older
brief/handoff/decisions schemas are legacy reference from the retired external
driver pending cleanup/adaptation; leave existing schema/versioning notes.

### New `dev/probes/0046-native-alh-smoke.md`
Record the verified facts above: date, environment, config install/verification
with backup path and idempotent dry-run, temp repo base commit, exact smoke
command/prompt, session ids, event counts, subagent tool call, read/shell
evidence, file result (6 bytes `hello\n`), no commit, telemetry (tokens
14578/975/0, cost 0, ~24.2 s), and an honest "not exercised" list (clarify
question flow, land/publish, orchestrator invoking alh CLI tools; CLI covered by
tests). Keep it concise and factual.

## Constraints

- Docs-only slice: do not modify any code, tests, package files, configs, or
  the real `~/.config/opencode/opencode.json`.
- Do not invent decisions, thresholds, defaults, or resolutions for TODO items.
- Keep Markdown coherent, no secrets/keys, no AI attribution.
- Gate commands: `export PATH="$HOME/.bun/bin:$PATH"`;
  `python3 core/schemas/validate.py && bun test && bun run typecheck`.

## Acceptance

- A1 All docs are consistent with D-30/D-31 and the verified facts; no stale
  claims that driver/FSM/Go Orchestrator/adapter/brief are current or that
  `harness-*` agents/config are current in active docs.
- A2 `docs/tui-spec.md` keeps its TODO/ASSUMPTION registry intact and its
  provisioning contract matches `src/config/opencode-install.ts`.
- A3 Probe records the real smoke with exact observed evidence and honest gaps.
- A4 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass;
  only allowed doc files changed.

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
