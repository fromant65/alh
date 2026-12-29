# 0097 — Documentation closure and D-38 for `deep`/`batch` profiles

## Goal

Close the documentation for the `deep`/`batch` profile plan (dev-0094..dev-0096)
and add decision D-38 to `docs/OPEN-DECISIONS.md`: profile rename without
aliases, per-role `prompt_addenda` replacing legacy
`orchestrator_prompt_addendum` (5 installed agent keys only, strict path/file
validation, legacy rejection, installer projection), short batch methodology
addenda and minimal base-prompt alignment, no new FSM/state, final verification
counts, and local migration notes. Update current-state docs while preserving
historical references and the approved plan §9 in `docs/NEXT-SESSION.md` as a
completed record.

## Scope (allowed paths)

- `docs/OPEN-DECISIONS.md`
- `README.md`
- `core/README.md`
- `docs/tui-spec.md`
- `dev/README.md`
- `docs/NEXT-SESSION.md`
- `docs/benchmark-protocol.md`
- `dev/tasks/0097-docs-deep-batch.md`

## Non-goals

- Docs-only slice: do not change code, tests, schemas, scripts,
  `core/profiles.yaml`, `core/roles.yaml`, `core/models.yaml`,
  `core/opencode/*`, or policies (`core/policies/README.md` has no harness
  profile names and stays unchanged).
- Do not discard the uncommitted approved plan §9 content in
  `docs/NEXT-SESSION.md`; mark it executed/completed and keep user adjustments
  as record.
- Do not touch the main checkout (`~/dev/local_harness`); work only
  in the isolated worktree. Do not commit, push, or run `alh gate`; do not
  perform a real `install-open-code` against `~/.config/opencode/opencode.json`.
- No real provider/network/model probes or Docker builds/runs.

## Verification

- `bun test` (record pass/fail/expect-call/file counts)
- `bun run typecheck`
- `python3 core/schemas/validate.py`
- `bun src/cli.ts config validate --core core`
- `bun src/cli.ts config install-open-code --dry-run --no-backup --config /tmp/opencode/dev-0097-dryrun.json --core core`
  (must not write the temp target; check output)
- `git diff --check`
- `git status --short` and `git diff --stat`
- Grep audit for `sequential`, `parallel-orchestrator`, and
  `orchestrator_prompt_addendum` across updated docs: remaining matches must be
  clearly historical/decision-history, legacy-rejection, local-inference, or
  unrelated wording; list them in the handoff.
