# 0101 — Docs closure, D-40, and final verification for `multi-session`

## Goal

Close the third harness profile `multi-session` documentation and verification
after dev-0099 (`f2d304b` feat(config): add multi-session harness profile) and
dev-0100 (`154ac6e` feat(agents): add multi-session orchestrator addendum).

Note: history was rewritten on 2026-12-29 for privacy cleanup (local home paths
replaced with `~` and a fake historical test key placeholder), so all commit
hashes changed. This worktree already has the pre-applied old→new commit hash
reference replacement across tracked docs/tasks/probes; preserve those edits
and include them in this slice's diff. D-40 must cite the new hashes
(dev-0099 `f2d304b`, dev-0100 `154ac6e`).

## Scope (allowed paths)

- `docs/OPEN-DECISIONS.md`
- `docs/NEXT-SESSION.md` (already contains the approved plan text in the
  worktree — keep and transform it, do not drop the §10 plan content)
- `docs/tui-spec.md`
- `docs/benchmark-protocol.md`
- `README.md`
- `dev/README.md`
- `core/README.md`
- `core/policies/README.md` (only if needed to note `p4-256k` is the worker
  engine for `batch`/`multi-session` and/or record the experiment findings)
- `dev/tasks/0101-docs-multi-session.md`
- Pre-applied hash-reference edits to preserve: `README.md`, `dev/README.md`,
  `docs/driver-design.md`, `docs/fsm-spec.md`,
  `dev/probes/0046-native-alh-smoke.md`, and
  `dev/tasks/{0002,0046,0048,0051,0053,0064,0070}-*.md`

## Required content

### D-40 in `docs/OPEN-DECISIONS.md`

Verify D-39 is the latest decision and D-40 is free (it is). Add
`### D-40 — Tercer perfil multi-session: sesiones secuenciales sobre p4-256k compartido (dev-0099..dev-0101) — ✅ RESUELTO (2026-12-29)`
covering:

- Context: approved plan in `docs/NEXT-SESSION.md` §10 (2026-12-29), third fixed
  harness profile `multi-session` after `deep`/`batch`.
- Semantics: same role→model mapping as `batch` (workers `builder`/`verifier`/
  `researcher`/`builder-cleanup`/`builder-test-author` →
  `strata/strata-qwen4-256k-p4`; `orchestrator`/`architect`/
  `verifier-structural`/`verifier-security`/`verifier-plan-review` →
  `opencode-go/deepseek-v4.1-flash`); no batch addenda; only
  `prompt_addenda.orchestrator: opencode/profiles/multi-session-orchestrator.md`
  appended to the orchestrator. Addendum rules: precedence over base
  parallelism; strictly sequential within each session (at most one active
  subagent/local agent at a time, never parallel builders/local agents
  intra-session); other sessions/projects share the same 4 `p4-256k` slots
  (no exclusive engine capacity assumed; bounded tasks, finish
  verification/gate before next task); distinct projects/worktrees across
  sessions (never two sessions on the same working tree); follow base check
  cadence, no batch single-gate-per-batch.
- Limits (explicit): profile is global for OpenCode config (no per-session/
  per-project profile selection; cannot mix `deep` 1M and `p4-256k` on the same
  GPU); harness does NOT enforce/count 4 sessions or validate project isolation
  (operator convention); 2–3 active sessions recommended, 4th slot is headroom;
  no FSM/state/cross-session locks/scheduler; no changes to
  `core/models.yaml`, `core/roles.yaml`, `core/policies/profiles.yaml`, or
  `core/models.lock`.
- Experiment findings (2026-12-29 local Qwen4/Strata report): original
  `p4-256k` config is optimal (4 slots, 256k, spec 3, `--mtp on`,
  `--batch-mtp off`, `--kv-resident 32768`, expert cache auto, prefill 4096,
  vram reserve 512, vision on, effort high); ~180 t/s weighted, solo MTP median
  ~197–223 t/s, 2 concurrent ~148–150 t/s aggregate (~74–75/session), 3
  concurrent ~189–190 t/s aggregate (~63/session); 4-slot synthetic peak ~222
  t/s but per-session ~55–70; `--batch-mtp` costs 10–20% at K≥2; `--kv-resident`
  32768 is the right default (48k/64k within noise, 128k clearly worse; it does
  not free pinned RAM); 3@324k is a valid ~3–5% throughput tradeoff for +26%
  context but NOT adopted; 2@512k is discarded (conversation-cache thrashing
  at K=3). Therefore `multi-session` is for developer concurrency (reviewing/
  deciding while other sessions progress), not token throughput; engine flags
  unchanged.
- Commit map: dev-0099 `f2d304b`; dev-0100 `154ac6e`; dev-0101 docs closure
  (this slice, pending at write time).
- Final verification results (602 tests / 0 fail / 9323 expect calls / 23
  files; typecheck clean; schema validate 7 valid / 5 invalid / 0 unexpected /
  12 total; `config validate --core core` ok 0 findings; temp-target
  install/dry-run for `active: multi-session` verified).
- Note compatibility: `deep`/`batch` unchanged; IDs `sequential`/`parallel`
  still rejected; legacy addendum field still rejected; validation messages
  list `expected deep, batch, multi-session`; installer/management/CLI list
  `deep, batch, or multi-session`. Optionally add a short vigencia note to D-38
  that D-40 adds the third profile (without rewriting D-38 history).

### `docs/NEXT-SESSION.md`

- Transform the uncommitted plan in §10 from "Plan aprobado pendiente" to
  executed: update header block, pending item 13, current-state summary,
  profile lists, §10 title/estado/slice statuses and commit map
  (`dev-0099 f2d304b`, `dev-0100 154ac6e`, `dev-0101` docs-only pending at
  write time), and remove stale claims like "no hay código/config implementado"
  / "se implementa después de un `/compact`".
- Update current-state sections throughout (not historical closed-slice
  records) to reflect three profiles `deep`/`batch`/`multi-session`, addenda
  counts (`deep` none, `batch` 4, `multi-session` 1 orchestrator), validation
  required profiles/error messages, CLI/usage strings, TUI Profiles `(3)`,
  files list and current test counts (602 / 9323 expect / 23 files).
- Record the local experiment report findings and the limits of `multi-session`
  (global profile, no enforcement of 4 sessions or distinct projects, 2–3
  sessions recommended, 4th slot headroom, no FSM/locks/scheduler).
- Update local state note: main checkout `core/profiles.yaml` migrated adding
  `multi-session` while preserving `active: batch`; `core/models.yaml` local
  untouched (sha256 `a34b770407892a2d3ff440cc9f8dd48532181c3167561a81baef6a5b404d17d4`).
  No real OpenCode install after D-35..D-40; explicit operator confirmation +
  `install-open-code` + new session + manual local model reload still required.
- Ensure no unresolved contradictions: prior sections saying validation expects
  two profiles or `expected deep, batch` in *current* descriptions should be
  updated only where they describe the current behavior; keep historical
  records of dev-0094..dev-0098 accurate as history (optionally marked as
  superseded by D-40).

### Other current docs

- `README.md`: top decision summary, profile semantics/counts, addenda counts,
  validation required profiles/messages, CLI usage `<deep|batch|multi-session>`,
  current test counts (602 / 9323 / 23), commit log list including
  dev-0099..dev-0101/D-40, experiment findings/limits of `multi-session`.
- `docs/tui-spec.md`: current profile lists, `Profiles (3)`, validation required
  profiles/error `(expected deep, batch, multi-session)`, installer addenda
  counts (`deep` none, `batch` four, `multi-session` orchestrator only),
  limits; preserve historical shipped-scope notes accurately (may mark
  superseded).
- `dev/README.md`: current profiles/addenda/CLI/validation/test counts, commit
  log entries for dev-0099..dev-0101.
- `core/README.md`: current prompt addenda/profile description and addendum
  orchestrator mention, limits/no new FSM.
- `docs/benchmark-protocol.md`: profile lists, `multi-session` semantics/limits
  where profiles are described (D-35/D-38/D-40).
- `core/policies/README.md`: optional short note that `p4-256k` is the local
  engine used by `batch`/`multi-session`, with the verified optimal flags and
  experiment findings (no changes to `core/policies/profiles.yaml`).

## Non-goals

- No code, prompt, fixture, or `core/profiles.yaml` edits in this slice (docs
  only).
- Do not touch `core/models.yaml`, `core/roles.yaml`,
  `core/policies/profiles.yaml`, `core/models.lock`, `core/opencode/*`, or the
  real `~/.config/opencode/opencode.json`.
- No real provider/model/network probes, no Docker, no commits and no
  `alh gate` runs in this slice.

## Verification (record exact results)

- `bun test` (expect 602 pass / 0 fail / 9323 expect calls / 23 files)
- `bun run typecheck`
- `python3 core/schemas/validate.py` (7 valid / 5 invalid / 0 unexpected / 12)
- `bun src/cli.ts config validate --core core` (ok true, 0 findings)
- Temp-target installer verification WITHOUT touching `~/.config/opencode`:
  copy `core/` to a temp dir, set `active: multi-session` in the temp
  `profiles.yaml`, validate it, run `alh config install-open-code` to a temp
  `opencode.json` target (dry-run plus an actual temp-target write with
  `--no-backup` to inspect generated agents), confirm only
  `alh-orchestrator` has the `Multi-session orchestrator addendum` in its
  `system`, other four agents stay base-only, models match `batch` mapping, and
  `default_agent` is preserved (if present in temp config); delete temp files.
- `git diff --check`
- `git status --short` and `git diff --stat`
- Grep audit for stale *current-state* two-profile claims (`deep`/`batch` only,
  `expected deep, batch)`, `deep or batch`, `Profiles (2)`, `592 tests`, `9075`
  expect) in README/docs/dev/README/core/README; historical notes may remain
  only if clearly marked historical/superseded by D-40.
