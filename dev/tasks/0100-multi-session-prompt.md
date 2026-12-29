# 0100 — `multi-session` orchestrator prompt addendum and projection

## Goal

Add the short orchestrator-only addendum for the `multi-session` harness
profile so each OpenCode session works strictly sequentially while independent
sessions/projects may share the local `p4-256k` engine's 4 slots.

Create `core/opencode/profiles/multi-session-orchestrator.md` (~60–120 words,
bullet style, matching the existing `core/opencode/profiles/batch-*.md` tone)
covering:

- Precedence: these multi-session rules override the base delegation/parallelism
  rules in this session.
- Strictly sequential work inside the session: at most one subagent/local agent
  active at a time; never run builders or any local agents in parallel within
  this session (no intra-session batches).
- Other sessions/projects may share the same 4 `p4-256k` slots: do not assume
  exclusive engine capacity; keep tasks bounded and finish verification/gate
  before moving to the next task in this session.
- Only distinct projects or worktrees across sessions; never run two sessions
  on the same working tree.
- Follow the base check cadence (no batch single-gate-per-batch rules).

Then declare in `core/profiles.yaml` under `multi-session` only:

```yaml
    prompt_addenda:
      orchestrator: opencode/profiles/multi-session-orchestrator.md
```

`deep` stays without addenda; `batch` keeps its four addenda and model mapping
unchanged. Keep `active: deep` in the tracked config (local main `active: batch`
is handled at merge by the orchestrator).

Minimal base-prompt compatibility: only if the base
`core/opencode/orchestrator.md` directly contradicts the addendum in a way
precedence cannot resolve, make the smallest wording adjustment so a profile
addendum may restrict concurrency; preserve all existing tested phrases and
security/untrusted-input/tool-selection/context/docs/evidence sections. Prefer
no base change if the addendum's precedence clause is sufficient.

## Scope (allowed paths)

- `core/opencode/profiles/multi-session-orchestrator.md` (new)
- `core/profiles.yaml`
- `core/opencode/orchestrator.md` (only if strictly needed, minimal)
- `tests/opencode-install.test.ts`
- `tests/config-validation.test.ts`
- `tests/fixtures/core/profiles.yaml` (only if needed; do not add a broken
  addendum path unless the addendum file exists there)
- `dev/tasks/0100-multi-session-prompt.md`

## Required tests

- Install/projection with `active: multi-session`: the `orchestrator` agent's
  prompt includes the multi-session addendum; `builder`, `verifier`,
  `researcher`, `architect` prompts remain the base prompts (no addendum).
- Content assertions for the addendum: sequential/one active subagent at a
  time; no parallel builders/local agents intra-session; shared 4 `p4-256k`
  slots with other sessions/projects; distinct projects/worktrees; base check
  cadence / no batch gate.
- Addendum is short (guard against accidental essay growth, e.g. word count).
- `deep` project remains prompt-base only; `batch` project still has its four
  addenda (no regressions).
- Validation accepts `multi-session`'s addendum path; existing path/legacy
  rejection tests keep passing.
- Update any tests/fixtures that need the new addendum path in temp cores
  (remember `writeCustomProfiles` helper generates profiles; add
  `multiSession` prompt-addenda support if it is the pattern used).

## Non-goals

- No new profile name/ID changes, no CLI/TUI changes unless a test helper
  requires it.
- No docs closure / D-40 (dev-0101), no changes to `README.md`, `docs/*`,
  `dev/README.md`, `core/README.md`.
- Do not touch `core/models.yaml`, `core/roles.yaml`,
  `core/policies/profiles.yaml`, `core/models.lock`, existing `batch-*.md`
  addenda content, or the real `~/.config/opencode` config.
- No real provider/model/network probes, no Docker; no commits and no `alh
  gate` runs in this slice.

## Verification

- `bun test` (record pass/fail/expect-call/file counts)
- `bun run typecheck`
- `python3 core/schemas/validate.py`
- `bun run src/cli.ts config validate --core core` → ok, 0 findings
- `git diff --check`
- `git status --short` and `git diff --stat`
