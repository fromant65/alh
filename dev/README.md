# Developing the harness with `alh`

Dogfooding workflow for slices in this repo. Execution uses the native
OpenCode agents (D-30/D-31) and the deterministic `alh` CLI; there is no
external driver, FSM, replay, or transition table.

## Flow

1. **Brief** — write `dev/tasks/<id>-<slug>.md` with goal, verified context,
   scope (allowed paths), non-goals, acceptance, and commands.
2. **Worker** — one clean-context worker (for example the `alh-builder`
   subagent) receives the brief and implements the slice test-first. Workers
   never commit or push.
3. **Handoff** — the worker returns a structured handoff: status, files
   changed, observed RED/GREEN evidence, commands run, risks. `status=done`
   means ready for the gate, not verified.
4. **Start run** — from the repo:

   ```sh
   alh ledger start --run dev-NNNN --goal "..."
   ```

5. **Gate** — run and seal the slice checks:

   ```sh
   alh gate run --run dev-NNNN --command-id gate.dev -- \
     sh -c "python3 core/schemas/validate.py && bun test && bun run typecheck"
   ```

6. **Verify seal against the commit** — after the gate passes, commit with a
   conventional message and compare the seal `tree_hash` with the git tree of
   the commit (`git rev-parse HEAD^{tree}`); the gated tree and the committed
   tree must match, otherwise re-run the gate. Optionally re-derive the sealed
   hashes with:

   ```sh
   alh gate verify --seal <path> --log <path>
   ```

7. **Finish run** —

   ```sh
   alh ledger finish --run dev-NNNN --outcome done
   ```

## CLI and ledger behavior

- Native commands print pretty JSON to stdout and exit 0 when the command
  completes; the domain outcome (for example a gate `pass`/`fail`/`invalid`)
  is inside the JSON. Usage/runtime errors go to stderr with exit 1; unknown
  commands exit 2.
- `gate run`, `land`, and `publish` require an active run: `run_started`
  first and no `run_finished`.
- `gate run` seals the worktree tree, log, test-file set, environment, and
  cache key. It stores the log (kind `log`) and the seal (kind `evidence`) as
  artifacts with producer `alh-gate`, and appends `gate_sealed` to the ledger.
- `gate verify` re-derives tree, test_files, env, cache_key, and log hashes
  from the seal, log, and worktree.
- `land` and `publish` record `landed` and `published` events; `publish`
  takes `--to <branch> --commit <landedCommit>`.
- Ledger v2 (`v: 2`) events are `run_started`, `gate_sealed`, `landed`,
  `published`, and `run_finished`, validated strictly (`src/ledger/log.ts`).
  There are no FSM states, counters, or replay.
- Store: `<git-common-dir>/alh` (runs under `runs/<id>/events.jsonl`,
  content-addressed artifacts under the same store). Gate refs live at
  `refs/alh/gates/<tree>`; integration branch is `alh/integration`; landing
  refs are `refs/alh/landing/<task>`; worktrees use `ALH_WORKTREE_ROOT` or
  `$XDG_STATE_HOME/alh/worktrees` (default `~/.local/state/alh/worktrees`).

## Config CLI and TUI (shipped subset)

`alh config` now includes the first external-configuration slice (dev-0047)
and the interactive config TUI (dev-0049): the CLI keeps
`roles|models|providers` read-only JSON, `validate`, and limited mutations
`set-role`, `set-model`, `set-provider-enabled` for
`core/{roles,models,providers}.yaml`, while `alh config tui [--core <dir>]`
(TTY only) provides Home/Roles/Models/Providers/Validate screens over the same
management/validation/diff layer. Both use surgical YAML edits preserving
untouched bytes/comments, candidate validation, unified diff preview, explicit
confirmation before write (TUI staged edits + Preview + `y`), sha256 hashes,
default timestamped backup, `--dry-run`/`--no-backup` in CLI, and atomic write
preserving mode; the TUI restores terminal state on all paths. Covered by
`tests/config-cli.test.ts` and `tests/config-tui.test.ts`; doctor,
`models.lock`/override provenance, catalog refresh, multi-file apply/locks/CAS,
and provider health/preflight remain pending per `docs/tui-spec.md`. Config
commands never execute sessions or touch run state; editing `roles.yaml` does
not change installed native `alh-*` agent models.

## Roles

- **Orchestrator** (`alh-orchestrator`): clarifies genuine user decisions
  with `question`, writes the brief, delegates through the `subagent`
  allowlist, inspects evidence, and owns conventional commits when the user
  asks. It does not edit files.
- **Worker** (`alh-builder`, plus read-only `alh-researcher`/`alh-architect`
  as needed): clean context per slice, scoped to allowed paths, test-first.
  The worker never commits or pushes.
- **Verifier** (`alh-verifier`): optional read-only second clean-context
  review for high-risk slices; can re-derive gate evidence with
  `alh gate verify`. Its verdict is binding for that evidence.

## What we do not skip

- Self-contained briefs with explicit allowed paths.
- Test-first with observed RED.
- Gate evidence sealed in the ledger, never self-certified by the worker.
- Orchestrator owns git; workers never commit.

## Known limitations (accepted for now)

- A timed-out gate uses `spawnSync` and may kill only the direct child
  process, not descendants; timeout seals `invalid`, so no false proof is
  kept. Timeout is opt-in via `--timeout-ms`.
- Seal JSON is written with a plain write, not temp+rename+fsync. A crash
  mid-write leaves an unreadable artifact, which readers/verifiers reject.
- Gate refs accumulate one per distinct tree and are never evicted; a future
  `alh gc` will be needed once the store grows.
- The real native smoke has not yet exercised clarify/`question`, `land`/
  `publish`, or the orchestrator calling `alh` CLI tools directly
  (`dev/probes/0046-native-alh-smoke.md`); those CLI commands are covered by
  tests.
