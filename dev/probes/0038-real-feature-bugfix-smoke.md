# Probe 0038 — Real Feature and Bugfix smoke with GPU-only worker (`llama/muse-glimmer-1.5`)

Date: 2026-12-19

Environment:

- Orchestrator: real Go API, `opencode-go/deepseek-v4.1-flash` (API id
  `deepseek-v4.1-flash`) via `GoChatClient`; API key inherited from fish
  universal vars and never printed.
- Worker: `llama/muse-glimmer-1.5` (provider `llama`, GPU-only), passed with
  `--model llama/muse-glimmer-1.5`.
- CLI: `bun src/cli.ts run ... --answers <rounds.json>` with a scripted
  clarify rounds file (`[{"answers":{}}, ...]`, defaults used if questions
  existed).
- `HARNESS_WORKTREE_ROOT` pointed at a scratch directory per run; never
  touched the main worktree.

## Attempt 1 (aborted): `strata/strata-qwen4-1m` hit the invented 5-minute timeout

Run `real-feature-1` used the local Strata Qwen4 1M worker. The Go
Orchestrator returned `ambiguity_target: "low"`, the Clarify decision
converged with assumptions, and the plan produced one builder task `T-1`.
The builder created `hello.txt` and was preparing its handoff when
`adapter/run.ts` killed `opencode run` with `spawnSync opencode ETIMEDOUT`
after the hardcoded 5-minute `DEFAULT_RUN_TIMEOUT_MS`. The first OpenCode
event appeared ~3 minutes after dispatch (cold local-model start), so the
worker had ~2 minutes of wall time. This is a harness-invented time budget
(NG-09 says time is telemetry; safety ceiling separate). Task 0037 removed
the default timeout and added optional `--role-timeout-ms <ms>` (forwarded
only when explicitly set). The user also reported OpenCode ran out of memory
during the run; subsequent smokes use the GPU-only Muse Glimmer model and run
one worker at a time.

## Attempt 2 (passed): Feature run `real-feature-2`

Repo base `c36f5c4541926b4bdb0a7a8e487d71fd18b2c244` (`README.md` only).
Goal: `Create hello.txt containing the word hello`.
Gate: `test -f hello.txt && grep -qx hello hello.txt`.

```sh
fish -c 'cd ~/dev/local_harness; set -x PATH $HOME/.bun/bin $PATH; set -x HARNESS_WORKTREE_ROOT /tmp/opencode/real-e2e-feature-2/worktrees; bun src/cli.ts run --cwd /tmp/opencode/real-e2e-feature-2/repo --mode feature --run real-feature-2 --goal "Create hello.txt containing the word hello" --model llama/muse-glimmer-1.5 --gate-command "test -f hello.txt && grep -qx hello hello.txt" --answers /tmp/opencode/real-e2e-feature-2/answers.json'
```

Observed stdout (exit 0):

```json
{
  "runId": "real-feature-2",
  "outcome": "done",
  "finalState": "DONE",
  "landedCommit": "29e857c2195010f360fd4797cce797b41058ae4f",
  "integrationRef": "refs/heads/harness/integration",
  "gateTree": "f56b272d1c9d3f4af9e086fe4d0e9718e464d5ff",
  "tasks": [
    {
      "taskId": "T-1",
      "landedCommit": "29e857c2195010f360fd4797cce797b41058ae4f",
      "gateTree": "f56b272d1c9d3f4af9e086fe4d0e9718e464d5ff"
    }
  ],
  "advisories": []
}
```

Verified from the ledger/store:

- `run_started.mode = "feature"`; triage `ambiguity_target: "low"` ->
  `PROFILE -> CLARIFY` (T-05a) -> real Go `ClarifyDecision` converged with
  assumptions (no questions, so the scripted channel was not prompted) ->
  `C-02` `clarify_converged` -> `PLAN`.
- Plan: one builder task `T-1` (no verifier task).
- Transitions: `DISPATCH -> BUILD` (D-01) -> `GATE` (D-09) ->
  `VERIFY` (G-01a) -> `INTEGRATE` (G-05) -> `DONE` (I-01b).
- Builder handoff valid (`role: builder`, status done); gate sealed pass with
  tree `f56b272d1c9d3f4af9e086fe4d0e9718e464d5ff`; verifier (read-only, bash
  allowed) produced a valid `verdict: pass` handoff and `verify_verdict` pass;
  handoff artifact `artifact://sha256/4cd9772a...`.
- `harness/integration`: `c36f5c4` -> `29e857c` (`land real-feature-2 T-1`),
  `hello.txt` contains `hello`; main worktree still clean at `c36f5c4`.

## Attempt 3 (passed): Bugfix run `real-bugfix-1`

Repo base `5e907a7feae4b26e3065f5afd8f8df09e270d0f8` (`src/status.txt` =
`broken\n`, `README.md`).
Goal: `Fix src/status.txt so it contains fixed instead of broken. The
reproduction test must be tests/repro.sh, which should check that
src/status.txt equals fixed and exit non-zero otherwise.`
Gate: `sh tests/repro.sh`.

```sh
fish -c 'cd ~/dev/local_harness; set -x PATH $HOME/.bun/bin $PATH; set -x HARNESS_WORKTREE_ROOT /tmp/opencode/real-e2e-bugfix-1/worktrees; bun src/cli.ts run --cwd /tmp/opencode/real-e2e-bugfix-1/repo --mode bugfix --run real-bugfix-1 --goal "Fix src/status.txt so it contains fixed instead of broken. The reproduction test must be tests/repro.sh, which should check that src/status.txt equals fixed and exit non-zero otherwise." --model llama/muse-glimmer-1.5 --gate-command "sh tests/repro.sh" --answers /tmp/opencode/real-e2e-bugfix-1/answers.json'
```

Observed stdout (exit 0):

```json
{
  "runId": "real-bugfix-1",
  "outcome": "done",
  "finalState": "DONE",
  "landedCommit": "074dec6e823bca7492958c221e02997c371a31a7",
  "integrationRef": "refs/heads/harness/integration",
  "gateTree": "9b100666c51889a89c5c56f2fd69e090d1cdfd20",
  "tasks": [
    {
      "taskId": "T-1",
      "landedCommit": "3896d59308c49d71d8b54e33eca116ef64b263b4",
      "gateTree": "f7853838f27776fc6b2f7163fb192a1a44924d27"
    },
    {
      "taskId": "T-2",
      "landedCommit": "074dec6e823bca7492958c221e02997c371a31a7",
      "gateTree": "9b100666c51889a89c5c56f2fd69e090d1cdfd20"
    }
  ],
  "advisories": []
}
```

Verified from the ledger/store:

- `run_started.mode = "bugfix"`; triage -> Clarify converged with assumptions
  -> Plan produced two builder tasks `T-1`, `T-2`; each task ran through
  `REPRODUCE` (`D-02`, `reproduce_sealed` result `fail` on its clean base
  worktree), `D-06` back to `DISPATCH`, `D-01` -> `BUILD` -> `GATE` ->
  `VERIFY` -> `INTEGRATE`.
- `T-1` gate failed on its first build (repro test demanded exact bytes),
  the driver requested a real Orchestrator `RepairDecision`, re-dispatched
  builder attempt 2 (`G-02`/`G-11`, repair counter 1), gate passed (`f7853838...`),
  verifier pass, landed `3896d59`.
- `T-2` reproduced on its base (including T-1's landed change), built, gate
  passed (`9b100666...`), verifier pass, landed `074dec6` (task 2; final
  result lists both tasks; top-level landedCommit/gateTree are T-2's).
- Raw git integration: `5e907a7` -> `3896d59` -> `074dec6`; `src/status.txt`
  is `fixed` (no newline) and `tests/repro.sh` is executable POSIX sh. Main
  worktree clean at `5e907a7`.

## Notes / remaining risks

- Both runs used the GPU-only worker; no Strata 1M process was needed.
- Verifier (read-only: edit/write deny, bash allow) successfully wrote its
  handoff via shell. Researcher has the same permissions; not yet smoke-run.
- **Architect risk (not yet smoke-run):** `harness-architect` currently has
  `edit: deny, write: deny, bash: deny`, so there is no tool to write
  `handoff.json` in `temp_dir`. The policy (`architect-readonly`) says
  `write: none, shell: none`, while the advisory brief we render says
  `write: temp_dir`. This needs a decision/fix (e.g., align architect with
  the other read-only roles or give path-scoped temp_dir write) before a real
  architect task can pass.
- `architect` also uses the CLI `--model` worker model rather than
  `roles.yaml` `model_ref` (`opencode-go/deepseek-v4.1-flash`).
- Clarify converged on the first decision in both runs (no questions asked);
  the interactive/scripted prompt path was covered by tests, not by a real
  run that asks questions.
- Medium-target clarify timeout still fails closed (policy TODO CL-2).
- `G-09` (verifier blocked ambiguity) and `D-08a` (reproduce ambiguity) still
  fail closed/pending replan.
