# Task 0031 — Technical fixes from assumption review

## Goal

Apply three low-risk technical fixes found while reviewing the 0.8c assumptions:

1. Harden R3 verifier-recheck blocker matching so a paraphrased/case/whitespace
   variant of a prior blocker still counts as a blocking finding.
2. Reject a ledger `task_dispatched` re-dispatch whose `role` differs from the
   stored task role.
3. Sync stale annotations in `core/` with already-closed decisions (D-07, D-22,
   D-06). No new decisions, no schema/FSM changes.

## Context

- `src/driver/feature.ts` `normalizeVerifierVerdict` currently compares the
  trimmed raw `issue` string of each blocker on a recheck against
  `priorBatch` issues (exact match). A recheck finding like `"Missing footer."`
  vs prior `"missing   footer"` is demoted to advisory, which risks a false
  pass. The comparison must normalize issue text:
  `normalize("NFKC")`, lowercase, collapse internal whitespace runs to one
  space, trim, strip trailing sentence punctuation `[.!;:]+`, trim again.
  - Build the prior issue set from normalized non-empty prior issues; keep a
    raw blocker as blocking on a recheck only when its normalized issue is
    non-empty and in the set. All other raw blockers remain demoted advisories
    exactly as today (R3). First verification has no prior batch and keeps all
    raw blockers.
  - Do not change the verdict/blocker-count/criteria logic otherwise.
- `src/ledger/replay.ts` `task_dispatched` for an existing task allows a
  higher attempt and updates `attempt`/`status`, but ignores `event.role`. Add
  an invariant: if `event.role !== existing.role`, throw
  `LedgerInvariantError` with a clear message (before/with the attempt check;
  keep existing messages for same-role lower/equal attempts).
- Stale annotations (facts already decided, just wrong notes):
  - `core/roles.yaml` RL-2 note says Verifier/Researcher use cloud by default,
    but the role's `model_ref` is local `strata/strata-qwen4-1m` and D-22
    confirms T2 starts local. Update only the note (keep `status: TODO` for the
    calibration/promotion question; keep `model_ref`).
  - `core/policies/README.md` closed-decisions bullet still says conservative
    defaults `32k / 8k / tools unknown`, contradicting D-07 (live catalog +
    pinned snapshot; unknown fields stay `unknown` and guards fail closed; no
    invented defaults). Update that bullet; do not change other policy text.
  - `core/policies/profiles.yaml` `task_minimums.note` and PR-1 note say
    task-brief v1.1 has no minimum fields; D-06 added
    `requires {min_context_tokens, slots, tool_calling}`. Update the notes to
    say the brief now carries `requires` (D-06) while the driver's profile
    guard/controller (`profile_matches_task` against `/props`+`/metrics`)
    remains pending. Keep YAML valid and statuses unchanged.

## Scope (allowed paths)

- `src/driver/feature.ts`
- `src/ledger/replay.ts`
- `tests/driver-feature.test.ts`
- `tests/ledger.test.ts`
- `core/roles.yaml`
- `core/policies/README.md`
- `core/policies/profiles.yaml`

Do not edit anything else (no schemas, FSM, docs, other tests). If an
out-of-scope test needs a change, report it instead of editing it.

## Non-goals

- No spec/business decisions (verify counter semantics, plan roles, Direct
  repair, verbatim wiring, verifier blocked route, triage/profile wiring).
- No behavior changes to Feature/Bugfix paths other than the R3 normalization
  and the replay invariant.
- No new dependencies.

## Tests (test-first)

- `tests/driver-feature.test.ts`: add a recheck test where the prior blocker
  issue is e.g. `"Missing footer message."` and the recheck returns a
  severity-`blocker` finding with `"  missing   FOOTER message "` (plus all
  criteria pass): the finding must remain blocking (not be demoted), so the
  driver does NOT pass on that recheck. Also keep/verify the existing R3 test
  where a genuinely new blocker issue on recheck is demoted and the task
  passes.
- `tests/ledger.test.ts`: a same-role higher-attempt re-dispatch still
  succeeds; a re-dispatch with a different role and higher attempt throws
  `LedgerInvariantError` mentioning the role mismatch.
- Existing tests stay green.

## Acceptance

- A1 R3 recheck blocker matching normalizes issue text (NFKC, case,
  whitespace, trailing `.!;:`) and keeps matching prior blockers blocking;
  new findings remain advisory.
- A2 Replay rejects role-changing re-dispatch with `LedgerInvariantError`.
- A3 The three stale `core/` annotations are synced with D-07/D-22/D-06 and
  YAML/Markdown stay valid.
- A4 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass;
  no new dependencies.
- A5 Only the allowed files changed.

## Constraints

- Test-first: add failing tests first and record the observed RED.
- Never commit, stage, or push. Never edit outside Scope. Never print secrets.
- Use Bun APIs or `node:` builtins; no new dependencies.
- Keep style/error wrapping consistent.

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
