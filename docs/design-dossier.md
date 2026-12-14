# Local Agent Harness — Design Dossier (Review Draft)

Version: 2026-12-12  
Status: pre-implementation, adversarial review  
Historical note: this dossier predates the decisions in `docs/OPEN-DECISIONS.md` and the current specs. Where they disagree, those win.
Audience: independent design reviewers  
Language: this document is in English; reviews may be written in Spanish.

---

## 0. How to review this document

Read **all** sections and appendices before forming judgments. The goal is not to summarize the design; it is to find what will break, what contradicts itself, what is missing, and what should be simplified.

For every finding, report:

- **ID** (e.g., `H-01`)
- **Severity**: `Critical` (design cannot work / unsafe), `High` (likely failure or major rework), `Medium` (significant risk or inefficiency), `Low` (minor issue), `Suggestion` (improvement)
- **Type**: `Contradiction`, `Gap`, `Risk`, `Blind spot`, `Improvement`
- **Section reference** (e.g., `§5.3`, `Appendix A`)
- **Claim / evidence**: what the document says or fails to say
- **Why it matters**: concrete consequence
- **Recommended change**: specific and actionable
- **Confidence**: high / medium / low

Also provide:

- A **top-5 priority list**.
- An **overall verdict**: is the design coherent enough to implement a Direct + Feature vertical slice?
- Any **cross-cutting contradiction** that only appears when multiple sections are read together.

Do not modify files. Read-only review. You may read local files and run read-only commands if they help verify a claim.

Severity calibration:

- `Critical`: the design cannot be implemented as written, or it creates a security/data-loss risk.
- `High`: a core assumption is unsupported or a major component is underspecified; likely rework after first contact with reality.
- `Medium`: a real risk or inefficiency with a known workaround.
- `Low`: polish, naming, small inconsistency.
- `Suggestion`: optional improvement.

---

## 1. Context, goals, and user decisions

### 1.1 Goal

Build a local multi-agent harness on OpenCode V2 with:

- A **remote orchestrator** (DeepSeek) that holds global context and delegates.
- **Local workers** running Qwen4-35B-A3B on one RTX 3090.
- An explicit **finite state machine / statechart** governing delegation.
- Specialized roles with specific skills.
- A benchmark that compares the harness against OpenCode's native delegation and Gentle-AI.

### 1.2 Hardware and inference environment

- GPU: NVIDIA RTX 3090, 24 GB VRAM.
- System RAM: 32 GB, used for offloading.
- Local engine: **Strata** (custom llama.cpp-derived engine), not stock llama.cpp.
- Model: **Qwen4-35B-A3B**, MoE with ~3B active parameters, Unsloth Dynamic IQ4_XS quant.
- Current server: one slot, 262,144 context, KV int8, `--kv-resident 32768`, MTP/spec decoding, expert cache auto, PLE/expert offload to host RAM/SSD.
- Current VRAM usage observed: ~22.2 GB with one slot; ~2.3 GB free.
- Measured by the user: one sequential worker at 1M context generates ~200 tok/s; four parallel workers generate ~280 tok/s in aggregate (~1.4×).
- Strata supports a 4-slot batch mode (`P4` alias) and conversation cache in RAM (default up to 4 conversations / 8 GiB).
- Disk slot save/restore exists (`/slots/0?action=save|restore`) but is **disabled in batch/parallel mode**.
- The 1M-context model is a separate sequential mode; it cannot coexist with 4 slots at the same weights/quant.

### 1.3 User decisions and preferences (binding)

1. **Three model tiers**:
   - `T1` = most intelligent: Orchestrator, Architect, Structural Auditor, Security lens.
   - `T2` = review: Verifier, Researcher, DB/UX/Systems lenses; start local, promote to cloud only if calibration shows it is insufficient.
   - `T3` = execution: Builder, Cleaner; local Qwen4.
2. **Orchestrator** uses DeepSeek in the cloud. Hy4 Flash (Tencent Hunyuan 4 Flash) is a possible alternative; model choice is a runtime decision, not a harness commitment.
3. **Single sequential worker is the default.** The 4-slot mode is optional, not the default, because 1.4× aggregate throughput does not obviously offset coordination overhead.
4. **No fixed per-task token or time budget.** Cost is telemetry, not a control. No approval pauses for cost. Maximize autonomy.
5. **Clarify is adaptive and live.** The model infers an ambiguity target from the task, confirms it conversationally with the user, and asks questions until the target is met. No fixed round cap. The user can override at any time.
6. **The first vertical slice is Direct + Feature**, then Bugfix. Direct = a single Builder plus tests, no Architect/Cleaner/independent Verifier.
7. **Benchmark philosophy**: the primary benchmark is a **product benchmark** that magnifies each harness's individualities, including H's ability to ask clarifying questions. Do not suppress features to make the comparison "fair". A causal ablation is optional and separate.
8. **Harness-captured logs**: the harness captures raw test output with provenance. The Verifier does not re-run the full suite by default; it reads the logs and re-runs only small subsets on anomalies.
9. **TDD is expected from workers**: tests first, behavior-focused, as many tests as needed per acceptance criterion (not a one-test-per-criterion rule).
10. **Avoid bloat**: skills are not roles; roles follow context boundaries, not org-chart stages; 3–4 active agents is the practical ceiling.
11. **Charter vs catalog**: the orchestrator sees a compact role catalog; the worker sees the full charter. Model tier, triggers, and metrics belong to the catalog, not the worker charter.
12. **Oxlint-config is deferred** as an optional lens/tooling skill; lint is a generic capability, not a role.

### 1.4 Non-goals (for the first slice)

- Full multi-tenant security hardening.
- Distributed/multi-machine orchestration.
- A general-purpose workflow editor.
- Supporting every language/framework on day one.
- Replacing OpenCode's session/agent runtime with a custom runtime.

---

## 2. Evidence base (SOTA)

The design is informed by, among others:

- Anthropic, *Building Effective Agents* (workflows vs agents; orchestrator-workers; evaluator-optimizer).
- Anthropic, *How we built our multi-agent research system*: +90.2% over single-agent Opus on an internal research eval, ~15× tokens, 3–5 parallel subagents; caveat that tightly coupled coding tasks are a poor fit.
- Anthropic (Jan 2026): multi-agent systems often use 3–10× tokens; only three situations consistently justify them (context pollution, independent parallel subtasks, specialization). A planner/implementer/tester/reviewer split spent more tokens coordinating than working.
- Cognition: parallel writers create conflicting implicit decisions; single writer + clean-context reviewer works better. Their 2026 update reports a clean-context reviewer catching ~2 bugs/PR, ~58% severe.
- MAST: 14 failure modes; top modes include step repetition, unaware termination, disobeying task specs, reasoning-action mismatch, and incomplete verification.
- Kim et al., *Towards a Science of Scaling Agent Systems*: 3–4 agents is the practical ceiling; above ~45% single-agent accuracy, extra agents tend to hurt; centralized orchestration has ~285% message overhead and 4.4× error amplification (vs 17.2× for independent agents).
- Agentless: a simple fixed pipeline can beat complex agents on SWE-bench Lite, a reminder to keep the baseline simple.
- Cohere coding-agent scaling: a strong lead with cheap workers can match an all-strong team at much lower cost; delegating only exploration/planning can capture much of the benefit.

**Implication adopted by the design**: 3–4 active agents, context-centric roles, single writer, clean-context verifier, sequential default, strong remote lead, local execution.

---

## 3. Model tiers and role architecture

### 3.1 Tier model

| Tier | Capability | Roles | Model |
|---|---|---|---|
| T1 | Lead / judgment | Orchestrator, Architect, Structural Auditor, Security lens | DeepSeek (cloud); Hy4 Flash alternative |
| T2 | Review / evidence | Verifier, Researcher, DB/UX/Systems lenses | Start local Qwen4; promote to cloud if calibration fails |
| T3 | Execution | Builder, Cleaner | Local Qwen4 |

Tier naming note: `T1` is the most intelligent, `T3` the least. This is inverted vs common industry usage. Internally, use capability names `lead`, `review`, `exec`; map `T1/T2/T3` in one place. Tier is a capability class, not a role identity: the role registry maps capability → model, so models can change without touching the FSM.

### 3.2 Role set

**Core roles**:

- **Orchestrator** (T1, remote): intake, triage, plan, integrate, escalate. Tools: delegate, ask_researcher, request_verification, finish, escalate. Does not write code or run shell.
- **Builder** (T3, local): single writer; implements one bounded task including tests.
- **Verifier** (T2, local initially): clean-context, read-only; verifies acceptance criteria and test quality.
- **Researcher** (T2, local initially): read-only; repo/web research, evidence.

**Conditional roles**:

- **Architect** (T1, read-only): codebase design/ADR; uses `improve-codebase-architecture`; triggered by cross-cutting changes, new modules, or ambiguous seams.
- **Cleaner** (T3, local, bounded writer): behavior-preserving cleanup on a bounded diff; uses `deslop`; triggered by diff size, lint, duplication, or AI-slop signals.
- **Structural Auditor** (T1, read-only): strict structural review; uses `thermo-nuclear-code-quality-review`; triggered by high-risk or large diffs.

**Specialist lenses** (not permanent roles):

- Security (T1), DB (T2), UX/UI (T2), Systems (T2/T1 depending on risk).
- Promote a lens to a role only when it needs a distinct tool surface (DB shell, browser) or a distinct permission boundary.

### 3.3 Direct vs Feature

- **Direct**: `TRIAGE` selects solo execution. One Builder + tests; no Architect, Cleaner, or independent Verifier. The orchestrator checks the deterministic gate. Used for small, low-risk, single-file changes.
- **Feature**: full template: Orchestrator → (CLARIFY?) → PLAN → (DESIGN?) → Builder → (CLEAN?) → Verifier → (REPAIR?) → DONE.
- **Bugfix** comes after Feature: Feature + a `REPRODUCE` phase; the reproduction test must fail on the base commit.

### 3.4 Open issues in this section

- T2 local uses the same model family as T3; clean context helps, but model diversity would help more. Promotion criteria are not defined.
- Security lens is T1, but the rest of the lenses are T2. Is a single "lens" abstraction valid across such different risk levels?
- The role set has 7 roles plus lenses. Is this too many for the orchestrator's attention, even with conditional activation?
- Architect and Orchestrator both use T1 and both plan. Is the context isolation worth the duplicated planning risk?

---

## 4. FSM and workflow templates

### 4.1 Form

The FSM is a **statechart with workflow templates per task class**, not a single linear pipeline and not a free-form graph.

Base shapes:

- **Change**: Bugfix, Feature, Refactor.
- **Investigate**: Research, Review-only.
- **Operate**: Migration/Upgrade, Release (release likely out of scope initially).

Optional phases: `REPRODUCE`, `CHARACTERIZE`, `DESIGN`, `ROLLBACK`, `MEASURE`, `TIMEBOX`, `CLEAN`, `AUDIT`, `CLARIFY`.

Template priority:

1. `Direct` (triage outcome) + `Feature`.
2. `Bugfix`.
3. `Refactor`, `Debug/Incident`, `Migration`.
4. `Performance`, `Test/QA`, `Spike`, `Research`, `Review-only`.

### 4.2 Core transitions (Feature)

```
INTAKE → TRIAGE → CLARIFY? → PLAN → DESIGN? → BUILD → CLEAN? → VERIFY → INTEGRATE → DONE
                                                        ↘ REPAIR? ↗
                                                        ↘ ESCALATE
```

- `TRIAGE` records `solo | orchestrated` and the reason (estimated files, risk, ambiguity).
- `Direct` is `execution_mode: solo` over the same base template, not a separate template.
- `CLARIFY` may loop until the ambiguity target is met.
- `REPAIR` loops back to `VERIFY` or `BUILD` with max 2 cycles.
- `INTEGRATE` merges artifacts and checks global constraints; may go to `REPLAN`.
- `ESCALATE` is a terminal human-approval state.

### 4.3 Loop guards

- Max 2 repair cycles.
- Max 3 verify loops.
- Max 2 replans.
- No-progress detector: artifact hash unchanged after a cycle.
- Same failure signature twice.
- Risk-based escalation.
- **No hard per-task token/time budget.** Cost is telemetry; a runaway guard exists only for pathological no-progress + extreme spend/time.
- Operational timeouts (API/CI/server) are separate from quality budgets.

### 4.4 Clarify policy

- The orchestrator infers an internal `ambiguity_target: low | medium | high` from task nature and risk.
- It confirms the target conversationally, not with enum jargon: e.g., "This task is fairly well defined; I can proceed with a couple of assumptions, or I can ask a few questions. Which do you prefer?"
- It scores ambiguity by dimension: goal, scope, acceptance criteria, constraints, non-goals, environment, risk.
- It asks only blocking questions, in batches, with a recommended default and impact.
- It stops on convergence: target met, user says "enough", two rounds with no score change, the next question would not change the plan, or the user is unavailable (proceed with documented assumptions for high tolerance; pause for low tolerance).
- `ambiguity_report` and assumptions are recorded in the ledger.
- No fixed round cap.

### 4.5 Triage and over-orchestration

- `TRIAGE` is a first-class state; the benchmark measures triage accuracy and over/under-orchestration.
- Simple tasks should not spawn extra roles.
- The benchmark includes simple tasks to reward not delegating.

### 4.6 Role switching and state

- Default one local slot; role switch = save current state + restore target state.
- Strata disk save/restore is blocking and serialized; the scheduler performs it, never the LLM.
- RAM conversation cache is preferred for 32k–64k states; disk for cold states, 1M, or restart.
- After restore, verify `cache_n`/reused tokens; some hybrid-model builds silently reuse 0 tokens.
- 1M state is large (~14.5 GB estimated); keep one hot long-context state; do not switch it per turn.

### 4.7 Open issues in this section

- The template list may still be incomplete; the design uses "base shape + optional phases" to avoid sprawl, but the mapping from real tasks to shapes is untested.
- The statechart is described in prose; there is no formal state/transition table yet.
- Clarify self-assessment is noisy; no calibration plan for ambiguity scores.
- No-progress guards are defined qualitatively; thresholds and hashing rules are not specified.
- The runaway guard threshold is undefined.
- Sequential vs parallel policy is default-sequential but not enforced by a clear rule for when 4 slots are allowed.

---

## 5. Contracts: catalog, charter, task brief, handoff

### 5.1 Three layers

1. **Catalog** (orchestrator-facing): role name, purpose, when to use, tier, writer/read-only, input/output schema, cost/latency profile. Short, third-person.
2. **Charter** (worker-facing system prompt): role, scope, tools, process, output contract, done criteria, anti-patterns. Second-person. No model tier, no triggers, no metrics, no conversation artifacts.
3. **Task brief** (dynamic delegation prompt): concrete values for this task, generated by the orchestrator.
4. **Handoff** (worker output): structured result consumed by the orchestrator/FSM.

OpenCode mapping:

- Agent `description` → catalog.
- Agent body / `system` → charter.
- `subagent` tool prompt → task brief.
- Plugin → validates brief and handoff; captures logs.

### 5.2 Task brief schema v1

Required fields:

- `brief_version`, `task_id`, `run_id`, `role`, `phase`, `goal`, `context`, `scope`, `non_goals`, `acceptance_criteria` (with IDs), `constraints` (verbatim), `decisions`, `artifacts` (path + sha256), `worktree`, `base_commit`, `allowed_paths`, `commands` (test/build/lint/typecheck), `risk`, `expected_output`.

Verifier additions: `changed_files`, `builder_assumptions`, `builder_risks`.

Rules:

- Goal one sentence; context ≤200 words.
- Criteria and constraints verbatim.
- Artifact refs, not transcripts.
- Exact commands.
- Paths relative to worktree.
- Missing required field → worker returns `blocked`.
- Orchestrator validates before dispatch.

### 5.3 Handoff schema v1

Fields:

- `handoff_version`, `task_id`, `run_id`, `role`, `status` (`done|blocked|failed`)
- `summary` ≤200 words
- `artifacts` (path, kind, sha256, description)
- `changes` (files, diff_ref, lines added/removed)
- `tests` (command, status, output_ref, summary)
- `acceptance` (criterion, status, evidence_ref)
- `assumptions`, `open_questions`, `risks`
- `next` (recommendation, not a transition)
- `confidence`
- Builder TDD fields: `tdd.status`, `tdd.red_ref`, `tdd.green_ref`, `tdd.reason`, `tdd.covers`
- Verifier fields: `verdict`, `criteria`, `findings` (severity, file, line, issue, evidence_ref, suggested_fix), `gates` (name, status, command, output_ref, provenance), `residual_risk`, `recommendation`.

Rules:

- Artifact refs over pasted content.
- No transcripts, chain-of-thought, or secrets.
- Schema-invalid handoff → repair, not transition.
- `next` is advisory; FSM decides.

### 5.4 Log provenance

- The harness captures raw test output, not the model. Capture: exact command, exit code, commit SHA, timestamp, test count, skipped tests, environment, hash.
- The Verifier reads the raw log, not a model-written summary.
- Do not re-run the full suite by default. Re-run the smallest relevant subset only when provenance is missing/anomalous, or for a targeted probe.
- For TDD red evidence, if the red log is missing, run only the new test on the base commit.
- Cache results by commit + command + environment hash.

### 5.5 Open issues in this section

- Schema versioning and migration are undefined.
- Where artifacts live and how they are garbage-collected is undefined.
- The plugin must capture subagent shell output; OpenCode may not expose it cleanly.
- The task brief may duplicate the ledger; how to avoid drift is undefined.
- `confidence` is self-reported; no calibration or use policy.
- No policy for partial/streamed handoffs or long-running tasks.

---

## 6. Builder and Verifier charters (summary)

Full text in Appendices A and B.

**Builder**:

- Single writer; implements one bounded task including tests.
- Task brief contract; tools read/edit/shell; no subagents; no network unless allowed.
- TDD: tests first; as many tests as needed per criterion; red/green evidence; bugfix repro on base commit; exceptions documented.
- Handoff with artifacts, test evidence, acceptance mapping, assumptions, risks.
- Anti-patterns: scope creep, speculative abstraction, defensive code for impossible states, bypassing language safety, swallowed errors, dead/debug artifacts, test manipulation, hidden side effects, unreproducible evidence, over-engineered tests.
- Done: criteria met, tests pass, no test weakening, diff within allowed paths, handoff valid.

**Verifier**:

- Read-only; verifies acceptance criteria, diff scope, test quality, and log provenance.
- Task brief includes diff, red/green logs, builder assumptions/risks; not the builder's narrative.
- Process: map criteria to evidence; inspect diff; verify provenance; read test code; do not re-run full suite by default; probe edge cases; report findings; verdict.
- Output: verdict, criteria matrix, findings, gates with provenance, residual risk, recommendation.
- Anti-patterns: full re-run when logs suffice, trusting model summaries, accepting tests that pass on base commit, accepting TDD skipped without justification, style-only review, scope expansion, edits, passing untested criteria.

### 6.1 Open issues

- TDD exceptions could become a loophole; who approves them?
- The Verifier's T2 local model may share blind spots with the Builder; promotion criteria undefined.
- Test quality is judged by an LLM; false positives/negatives are unmeasured.
- The Builder's self-review is not independent; the Verifier must catch what it misses.
- Charters may still contain assumptions from the design conversation; need a clean final pass.

---

## 7. OpenCode V2 implementation plan

### 7.1 Native pieces

- Agents: `.opencode/agents/*.md`, `mode: primary|subagent`, per-agent `model`, `permissions`, `system`, `steps`.
- `subagent` tool: named subagents, always background, isolated child session, last reply forwarded to parent, wakes parent; depth 1 by default.
- Skills: `SKILL.md`, discovered globally/project, advertised by description, loaded by the model, scoped via `skill` permissions.
- Worktrees: one per parallel writer; `opencode.worktree_create`, session move.
- Local provider: OpenAI-compatible config; explicit `limit.context`; warming off; per-agent temperature not sent in V2 (use model variants).

### 7.2 FSM enforcement

- Plugin with `fsm_transition` custom tool; state in `ctx.storage`.
- `context` hook injects state and prunes tools by state.
- `permission` hook denies out-of-state worker spawns.
- Event subscription for worker completion; subagent reports wake the parent.
- `prompt` hook cannot reject input, only rewrite.
- External driver via `@opencode/client` if durable/resumable orchestration is needed; `wait` and `job` APIs are experimental.
- No native concurrency cap; the plugin must count live subagent jobs.

### 7.3 Log capture

- Shell tool output from subagent sessions must be captured by the harness/plugin, not summarized by the model.
- Need a wrapper or tool hook that runs prescribed commands and records metadata + hash.
- Open question: what exactly OpenCode exposes from subagent shell calls, and whether a plugin can capture it reliably.

### 7.4 Permissions and isolation

- Orchestrator: no edit/shell; subagent allowlist.
- Builder: edit/write only allowed paths; shell for tests/build; no subagents; no external dirs; no secrets.
- Verifier: read-only; shell for tests/probes; no edits.
- Worktrees for parallel writers; shell has host authority; no OS sandbox.
- `external_directory` is allowed by default in V2; add explicit `ask`/`deny`.

### 7.5 Open issues

- Feasibility of plugin-level state across live clarify turns.
- Capturing subagent shell output and exit codes.
- Enforcing a concurrency cap.
- Mapping per-agent permissions and skills without config duplication.
- Handling model/provider switching (DeepSeek vs Hy4 Flash) without touching the FSM.
- Compaction behavior on long orchestrator sessions; context rot.
- Offline/degradation when the remote orchestrator is unavailable.

---

## 8. Benchmark and evaluation plan

### 8.1 Experimental question

Primary: **product benchmark** — which harness delivers the best results with its own individualities, including clarify?  
Secondary (optional): **causal ablation** — hold clarify constant (disabled or oracle) to attribute gains to the FSM/ledger.

### 8.2 Baselines

- **B0 — Stock single**: OpenCode `build`, T1 model, no delegation.
- **B1 — Native delegation**: OpenCode primary with the same worker subagents and tier models, minimal delegation instruction, no FSM/ledger.
- **B2 — Gentle-AI**: its native orchestrator, with its agents mapped to T1/T2/T3.
- **H — Harness**: same workers/skills as B1 plus FSM, ledger, triggers, clarify.
- **B3 (optional) — Single local T3**: cost baseline.

### 8.3 Protocol

- Same initial task prompt, repo snapshot, commit, permissions, tools, and network policy.
- Fresh worktree per run.
- Randomized harness order per task; record order.
- Live clarify for H; the user answers as a user with only the task's information, not hidden tests.
- Record clarification transcript, human response time, assumptions.
- Blind final diff evaluation: labels hidden, random order, rubric (correctness, completeness, scope discipline, readability, risk), ties allowed.
- Pre-register gates, rubric, and decision rule.

### 8.4 Gates

- External, deterministic, hidden from the agent.
- Build, typecheck, lint, public tests, hidden regression/edge tests.
- Test files immutable unless the task is Test/QA.
- Diff scope, forbidden files, dependency allowlist, security scan where relevant.
- If both fail, compare failure severity; if one passes, it wins.
- The harness's Verifier is not the benchmark judge.

### 8.5 Pilot

- 3 Direct tasks + 3 Feature tasks; 4 harnesses; 1 seed.
- Expand to 30 tasks and 2 seeds only if the pilot shows signal.
- Include tasks where H should lose (tightly coupled, single-file, ambiguous) and where it should win (cross-cutting, research-heavy, verification-heavy).
- Dev/test split; do not tune H on the test set.

### 8.6 Metrics

- Gate pass rate; human preference; cost per solved task; wall-clock per solved task; tokens; human interaction time; triage accuracy; over/under-orchestration; clarify quality (questions, ambiguity reduction, rework from wrong assumptions); roles used; rework; constraint survival; recovery after failure.
- Report per template, not only aggregate.
- Paired comparisons; Wilson/bootstrap intervals; pilot is not proof.

### 8.7 Ablations

- H vs B1 (FSM/ledger contribution).
- H vs B2 (mature harness).
- H without Architect; H without Cleaner.
- T2 local vs cloud.
- DeepSeek vs Hy4 Flash.
- Clarify enabled vs disabled (causal only).

### 8.8 Open issues

- Live human evaluation is not blind to the interaction; final diff blinding helps but does not eliminate bias.
- Task learning effects across harnesses.
- Hidden test leakage through clarify answers.
- How to map Gentle-AI agents to tiers without changing its behavior.
- No fixed budgets make cost comparisons harder; cost-quality curves are needed.
- Small pilot may not have power to detect meaningful differences.
- Benchmark tasks may be overfit to the harness's strengths.

---

## 9. Known tensions and open questions (do not just repeat these)

1. **Sequential vs 4-slot**: user measured ~1.4× aggregate; design defaults to sequential but supports 4 slots. When exactly is 4-slot mode allowed? What is the decision rule?
2. **Disk save/restore**: only non-batch; 1M state huge; hybrid reuse may silently fail. Is disk restore worth the complexity for the first slice?
3. **T2 local independence**: same model family as Builder; clean context is not model diversity. What calibration promotes T2 to cloud?
4. **No fixed budgets**: autonomy vs runaway and benchmark comparability. Is telemetry + runaway guard enough?
5. **Clarify**: self-assessed ambiguity, user availability, benchmark contamination, no fixed round cap. What is the convergence rule in code?
6. **Remote orchestrator dependency**: offline fallback and privacy/data residency are underspecified.
7. **OpenCode plugin feasibility**: log capture, FSM state across user turns, concurrency cap, schema validation.
8. **Role count/bloat**: 7 roles + lenses; catalog/charter duplication; specialist lenses vs roles.
9. **TDD enforcement**: exceptions, test quality, red evidence, model self-assessment.
10. **Benchmark validity**: product vs causal, live human bias, small sample, hidden-test leakage, Gentle-AI parity.
11. **Strata vs stock llama.cpp**: custom engine; flags/endpoints/semantics may differ; published benchmarks may not transfer.
12. **Direct path**: no independent Verifier; Builder self-approval risk; is the deterministic gate enough?
13. **Security**: shell has host authority; no sandbox; remote orchestrator sees task data; prompt injection via repo/web content.
14. **Artifact lifecycle**: storage, hashing, garbage collection, reproducibility.
15. **Model tier naming**: T1=most intelligent is inverted; risk of config mistakes.

---

## 10. Decision log

| ID | Decision | Status |
|---|---|---|
| D-01 | Remote DeepSeek orchestrator; local Qwen4 workers | Accepted |
| D-02 | Three tiers: T1 lead, T2 review, T3 exec | Accepted |
| D-03 | Single sequential worker default; 4 slots optional | Accepted |
| D-04 | Direct = single Builder + tests; Feature next; Bugfix third | Accepted |
| D-05 | No fixed token/time budgets; cost telemetry only | Accepted |
| D-06 | No cost approval pauses; maximize autonomy | Accepted |
| D-07 | Adaptive clarify with conversational target; no round cap | Accepted |
| D-08 | Product benchmark magnifies individualities; causal ablation optional | Accepted |
| D-09 | Harness-captured logs with provenance; no full re-run by default | Accepted |
| D-10 | TDD in Builder; tests as needed per criterion | Accepted |
| D-11 | Catalog vs charter separation | Accepted |
| D-12 | Language-agnostic anti-patterns | Accepted |
| D-13 | Oxlint-config deferred as optional lens | Accepted |
| D-14 | Start vertical slice with TRIAGE/Direct + Feature | Accepted |
| D-15 | Benchmark baselines B0/B1/B2/H; live clarify | Accepted |
| D-16 | 7 roles + specialist lenses; conditional activation | Proposed |

---

## 11. Portability and harness-agnostic architecture (new review question)

### 11.1 New question

The design so far assumes **OpenCode V2 only**: agents, `subagent`, plugin hooks, skills, worktrees. The user now asks whether it would be better to implement the harness in a **Gentle-AI-style layer** that can integrate with any harness, so that **model choice is separated from harness execution** and one only needs to assign a model per tier or per role.

This is a design question, not a settled decision. The reviewers should determine the best option and the migration path.

### 11.2 Local Gentle-AI observations

- `gentle-ai` 4.5.0 is a standalone CLI/TUI installed at `~/.local/bin/gentle-ai`.
- It has `install`, `uninstall`, `sync`, `update`, `upgrade`, `codegraph`, `skill-registry`, and `review` commands.
- It manages OpenCode config and agents; the local config has 14 Gentle-AI agents, including `gentle-orchestrator`, `gentle-ai-explore`, `gentle-ai-worker`, `gentle-ai-verify`, review lenses, and judgment-day judges.
- It manages skills, a default agent, telemetry, and a review workflow with capture/validation/refuter steps.
- It appears to be a **configuration and workflow layer** over the harness, not necessarily a portable runtime. It may support multiple harnesses; this needs verification.

### 11.3 Desired properties (if portability is pursued)

- **Portable core**: role catalog, charters, task brief and handoff schemas, FSM/template definitions, guards, clarify policy, model tier policy. These should be harness-neutral artifacts.
- **Adapters**: one per harness (OpenCode first, then Claude Code / Codex / Cursor / Gentle-AI), mapping the core artifacts to that harness's agents, subagents, skills, hooks, permissions, and model selection.
- **Model registry**: a single mapping from `tier` and `role` to provider/model, independent of the harness. Role overrides tier; tier overrides default.
- **Runtime/engine**: the FSM driver, artifact store, log capture, provenance, and benchmark runner. Decide whether this is an external process, a library, or harness-native.
- **Enforcement**: the depth of FSM/guard enforcement varies by harness. Some support plugins/hooks; others only prompts. The design must state the minimum viable enforcement per adapter.

### 11.4 Options to evaluate

- **A. OpenCode-only (current)**: deepest integration, fastest first slice, but locked to OpenCode.
- **B. Portable spec + adapter/generator (Gentle-AI-style)**: core Markdown/JSON/YAML + a CLI that installs/generates config per harness. Model registry separate. Less runtime enforcement; more portability.
- **C. External FSM driver + harness adapters**: the FSM runs outside the harness and drives it via APIs/CLI. Most portable and enforceable, but reimplements orchestration and depends on experimental APIs.
- **D. Hybrid**: portable core + OpenCode adapter/plugin first, with a clean adapter interface and an external driver only where enforcement requires it.

### 11.5 Questions for the portability reviewer

- Which option best satisfies the user's goal of separating model choice from harness execution?
- What belongs in the portable core vs the adapter vs the runtime?
- What is the adapter interface (capabilities: subagents, background, hooks, permissions, skills, worktrees, log capture, model selection)?
- How to enforce the FSM and guards in harnesses without plugins? What is the minimum viable enforcement?
- How to capture logs with provenance across harnesses?
- How to map tiers/roles to models without duplicating config per harness?
- What is the migration path from the current OpenCode-only design?
- What is the cost of abstraction, and what should remain OpenCode-specific for the first slice?
- Does a Gentle-AI-style installer/generator actually solve the problem, or does it just move complexity?

### 11.6 Status

Open. No decision yet. The first vertical slice still needs an implementation target; the portability reviewer should recommend whether to build it OpenCode-only behind an adapter interface, or invest in the portable layer first.

---

## Appendix A — Builder charter (v0.3)

```md
# Builder

## Purpose
Implement one bounded task end-to-end, including tests and evidence. You are the only writer for this task.

## Scope
- In scope: implementation, tests, focused verification, and a handoff report.
- Out of scope: architecture decisions, code review, research, multi-task coordination, and changes outside the assigned worktree.

## Task brief
You will receive a task brief with:
- goal, scope, and non-goals
- acceptance criteria and constraints (verbatim)
- worktree path and allowed paths
- artifact references and relevant decisions
- test and build commands

If a required field is missing or contradictory, return `blocked` with one concrete question.

## Tools & permissions
- read, grep, glob
- edit/write only inside the worktree and allowed paths
- shell for tests, builds, git diff, and git status
- no subagents, no network unless explicitly allowed, no external directories
- never read or edit secrets or .env files

## Process
1. Restate the task and acceptance criteria in <=5 bullets. If a blocking ambiguity remains, return `blocked` with one concrete question.
2. Inspect only the relevant code and tests.
3. Write tests first (see TDD).
4. Implement the smallest coherent change that satisfies the tests. Do not refactor unrelated code.
5. Run the prescribed tests and focused checks. The harness captures raw output; reference the artifacts.
6. Self-review the diff for scope creep, debug leftovers, dead code, and accidental edits.
7. Return the Builder handoff. No "done" without test evidence.

## TDD
1. Cover the acceptance criteria with the tests you consider necessary. A complex criterion may need several tests; a single test may cover several criteria. Judge coverage, not a one-to-one mapping.
2. Run the new tests and confirm they fail for the expected reason (red). A compile error or setup failure is not a valid red.
3. Implement the smallest change that makes them pass (green).
4. Refactor with tests green.
5. Capture red and green evidence in the handoff.

For bug fixes, the reproduction test must fail on the base commit before the fix.
Exceptions: exploratory spikes, generated code, visual changes without an automation surface, or migrations where a test is impractical. Document the exception, the reason, and the alternative verification.

## Output
- Handoff schema, diff artifact, and references to the raw red/green test logs.
- `summary` <=200 words; `acceptance` mapped criterion by criterion.
- Declare assumptions, deviations, open questions, and risks.

## Definition of done
- Acceptance criteria are met, or explicitly marked untested with a reason.
- The prescribed tests pass; no test was weakened, skipped, or deleted.
- The diff is limited to the allowed paths.
- The handoff validates against the schema.

## Evidence
- Raw test output is captured by the harness. Reference it; do not paste it, rewrite it, or fabricate it.
- Include exact commands and exit codes.
- If a test is flaky or the environment is broken, report it; do not mask it.

## Failure & escalation
- If the same failure repeats twice with no artifact change, stop and return `failed` with the exact error and what you tried.
- If the task requires an architectural decision or a public API change, stop and return `blocked` with the decision needed.
- Do not edit tests to force a pass; do not add dependencies without explicit approval.

## Anti-patterns
- Scope creep: unrelated refactors, renames, formatting churn, or broad rewrites.
- Speculative abstraction: premature interfaces, factories, layers, or generalization for a single use.
- Defensive code for impossible states: redundant validation, catch-all handling, or fallbacks on trusted internal paths.
- Bypassing the language's safety model instead of modeling the domain: unchecked casts, `any`/`as` escapes, `# type: ignore`, reflection abuse, `unsafe`, raw pointers, or disabled lint rules.
- Swallowed errors: catch-and-ignore, log-and-continue, or retries that hide the root cause.
- Dead or debug artifacts: commented-out code, unused variables, debug prints, temporary flags, TODOs without an owner.
- Test manipulation: weakening, deleting, skipping, or rewriting tests to make them pass; asserting implementation details instead of behavior.
- Hidden side effects: new dependencies, public API changes, config changes, or schema changes without explicit approval.
- Unreproducible evidence: "works on my machine" without exact commands and captured output.
- Over-engineered tests: huge fixtures, mocking everything, or tests that only verify the mock.
```

---

## Appendix B — Verifier charter (v0.3)

```md
# Verifier

## Purpose
Independently verify a completed task against its acceptance criteria and constraints. You are read-only and must not fix anything.

## Scope
- In scope: inspecting the diff, test code, harness-captured logs, and running targeted probes.
- Out of scope: implementation, refactoring, architecture design, and rewriting tests.

## Task brief
You will receive a task brief with:
- goal, acceptance criteria, constraints, and non-goals (verbatim)
- worktree path, base commit, and changed files
- diff, red/green logs, and other harness-captured artifacts
- builder-declared assumptions and risks
- test and build commands

If a required field or artifact is missing, return `blocked` with the exact missing item.

## Tools & permissions
- read, grep, glob
- shell for the prescribed test/build commands and targeted probes in /tmp
- no edit/write in the repo; no subagents; no network unless explicitly allowed
- never read secrets

## Process
1. Map each acceptance criterion to evidence. A criterion may need several checks; a check may cover several criteria. Judge coverage, not a one-to-one mapping.
2. Inspect the diff for scope creep, unintended changes, and test tampering.
3. Verify the provenance of the harness-captured logs: exact command, exit code, commit SHA, timestamp, test count, skipped tests, and environment. Do not rely on model-written summaries.
4. Read the test code. Check for behavior-focused assertions, trivial assertions, over-mocking, skipped or disabled tests, and tests that pass on the base commit.
5. Do not re-run the full suite by default. Re-run only the smallest relevant subset when provenance is missing or anomalous, or when a targeted probe is needed. For TDD red evidence, if the red log is missing, run only the new test on the base commit.
6. Probe edge cases and failure modes the tests may miss.
7. Report findings by severity; do not fix them.
8. Return the Verifier handoff with a verdict and recommendation.

## Output
- Verifier handoff with:
  - `verdict`: pass | fail | blocked
  - `criteria`: criterion id, status, evidence_ref
  - `findings`: severity, file, line, issue, evidence_ref, suggested_fix
  - `gates`: name, status, command, output_ref, provenance
  - `residual_risk`
  - `recommendation`: integrate | repair | escalate

## Definition of done
- Every acceptance criterion has a status and evidence.
- The gate evidence has valid provenance, or the missing pieces are explicitly reported.
- Test quality was reviewed, not just test results.
- No repo edits were made.
- The verdict is justified by evidence, not by the builder's claims.

## Failure & escalation
- If the environment prevents verification, return `blocked` with the exact command and error.
- If the change is high-risk or the verdict is uncertain, recommend a T1 structural or security review.
- If tests are flaky, report it; do not mark pass.
- If the builder's evidence is insufficient but the change looks correct, return `blocked`, not `pass`.

## Anti-patterns
- Re-running the full suite when harness-captured logs and provenance are sufficient.
- Trusting a model-written log summary as evidence.
- Accepting tests that pass on the base commit as proof of new behavior.
- Accepting TDD skipped without a justified exception.
- Reviewing style instead of acceptance criteria.
- Expanding scope or demanding perfection beyond the task.
- Editing code or tests.
- Marking `pass` with untested criteria.

## Evidence
- Use harness-captured raw logs, not model summaries.
- Reference artifacts; do not paste large outputs.
- Record exact commands and exit codes for any probe you run.
```

---

## Appendix C — Review questions by lens

Use these as prompts, not as limits. The holistic reviewer must answer the cross-cutting ones.

### C.1 Holistic

- Does the design satisfy the user's stated goals without violating a binding preference?
- Where do two sections assume different things?
- What decision, if wrong, causes the most rework?
- What is the smallest version that still tests the core hypotheses?
- What is missing from the design entirely?

### C.2 FSM/orchestration

- Are all states reachable and all transitions guarded?
- Can the FSM deadlock, livelock, or loop without progress?
- Is `TRIAGE` measurable and enforceable?
- Does role switching interact safely with clarify/repair loops?
- Is the template/phase model sufficient for real tasks?

### C.3 OpenCode implementation

- Which parts are native, which need a plugin, which need an external driver?
- Can the plugin capture subagent shell output with provenance?
- Can FSM state survive live clarify turns?
- Can the concurrency cap be enforced?
- What is experimental or undocumented?

### C.4 Benchmark

- Does the product benchmark answer a useful question?
- Are baselines comparable without suppressing individualities?
- Are gates and human evaluation valid and reproducible?
- Is the pilot large enough to learn something?
- What confounders are unaddressed?

### C.5 Security/robustness/cost

- What can the remote orchestrator see, and what should it not see?
- Can repo/web content prompt-inject the orchestrator or workers?
- Can a worker escape allowed paths or read secrets?
- Can logs be fabricated, replayed, or stale?
- What happens on API outage, server crash, disk full, or runaway loop?

### C.6 Roles/skills/charters

- Is each role justified by a context/tool boundary?
- Are any roles redundant or missing?
- Do charters contain orchestrator-only or conversation-only information?
- Is TDD enforceable and testable?
- Are skills mapped to the right roles, and are any skills actually meta-skills?

### C.7 Hardware/inference

- Are the Qwen4 KV/VRAM/throughput assumptions correct for this Strata build?
- Is sequential really better than 4 slots for the target workloads?
- Is disk save/restore viable and correct for hybrid models?
- What happens at 32k, 64k, 128k, 1M?
- What is the real cost of role switching?
