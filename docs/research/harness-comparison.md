# Harness comparison — evidence-backed optimization report

Date: 2026-12-14. Scope: compare our specs against installed/reference harnesses and papers; propose changes. This file is the only artifact written. No spec or code was modified.

Labels: **[fact]** verified in a file, code, doc, or paper; **[inference]** reasoned from facts; **[speculation]** unverified hypothesis. Vendor benchmarks are marked `[fact, vendor-reported]`; they are not independent evidence. `Gap`, `Match` and `Beat` are my judgments against the cited facts, so read them as **[inference]**; §4 expected effects are also **[inference]** unless a measured number is cited. Open questions are **[speculation]** until tested.

Our design (shorthand): deterministic harness-owned FSM + append-only JSONL ledger + sealed gate (`tree_hash`, `test_files_hash`, `log_sha256`, `command_id`, `env_hash`), persistent Orchestrator conversation seeded deterministically (≤48 KB) then append-only events, clean-context Builder/Verifier/Researcher workers, harness-owned integration branch, explicit `publish`, TDD, benchmark `H` vs `B1` (mechanism) and `H` vs `B2` (product).

**Status 2026-12-14:** P-11 fixed (40/64-hex tree ids). Adopted: P-04 contract half (`spec_ref`, verbatim fields), P-06 (R1–R6 repair/verify protocol), P-02 (turn economy, tool-output caps, `max_steps`), P-09 contract/routing (`review_focus`, `known_failures`, `interaction_required`, `human_decision`). Deferred until the first benchmark: P-01 (milestone 1.5), P-05, P-07, P-10, P-12.

---

## 1. Executive summary

Ranked by expected impact vs effort, with completion quality first; P-01 is the largest measured efficiency gap and also affects continuity. All are further specified in §4.

1. **P-04 — Spec by reference, verbatim constraints/acceptance (quality, low effort).** The brief schema currently cannot carry the full spec (`context` ≤4000 chars, no `spec_ref`); a vendor measurement found paraphrased handoffs failed 13/26 hidden checks while spec-by-reference passed.
2. **P-01 — Compaction contract v1 (quality/context/tokens, medium).** Replace only the event suffix, preserve the deterministic seed prefix byte-for-byte, append a tombstone event, prune tool results first, cap summarizer input, and require a structured ≤2k-token summary. Our measured 2.8% compaction cache hit vs 97.2% on normal steps is the single largest efficiency gap.
3. **P-06 — Repair/verify protocol (quality/steps, medium).** One batched correction, re-verify only the reported blockers, new findings never extend the loop, findings must reproduce at baseline to be blockers, and briefs carry `known_base_failures`.
4. **P-02 — Turn economy + deterministic output filters (tokens/steps, low).** Add explicit batching / one-read / one-edit / no-status-turn rules to worker charters, and cap tool output (head/tail + omission notice + full artifact) before it reaches the model.
5. **P-03 — Structured decisions and handoffs (steps, medium).** Use provider JSON-schema `response_format` for `decide`, and a `submit_handoff` tool that validates inside the worker turn, so an invalid handoff does not cost another model call.
6. **P-05 — Routing thresholds, not role enumeration (tokens/steps, low-medium).** Encode the small-task test (understood, no named high-risk, resumable from diff), an evidence budget, and writer/verifier triggers. This is where over-orchestration burns the most tokens and turns.
7. **P-08 — Prefix/cache discipline + token meter (tokens, low-medium).** Freeze tools, model variant and reasoning effort per run; put dynamic content last; implement an occupancy estimator with a provider-usage anchor. This also makes the 25% compaction trigger measurable.
8. **P-07 — Repo map / just-in-time retrieval (steps/context, medium).** A bounded symbol map (≈1k tokens) plus refs, refreshed at task boundaries, reduces exploratory worker turns.
9. **P-09 — Handoff v1.2 fields (quality, low).** Add `review_focus`, `known_failures`, `interaction_required` (closed options), and split human decisions from technical blockers.
10. **P-10 — Benchmark instrumentation and ablations (evidence, low-medium).** Add compaction/occupancy/handoff/schema metrics and pre-registered ablations for compaction, routing, spec-by-reference and verifier scope.

**Blocking correctness fix before gate→handoff integration:** `tree_hash` is a git tree object (40 hex in this SHA-1 repo) but both schemas require 64 hex. See P-11; this is a contract bug, not an optimization.

---

## 2. Comparison

### 2.1 Harnesses

`Match` = our design already has the mechanism; `Beat` = our mechanism is stronger; `Gap` = reference has something we lack or do better.

| Reference (pinned) | 1. Completion quality | 2. Token efficiency | 3. Non-deterministic steps | 4. Memory/context | 5. Extra / verdict |
|---|---|---|---|---|---|
| **Gentle-Pi 4.8.0** (`~/.npm-global/lib/node_modules/gentle-pi`) | Strong: spec by reference, independent verifier, real-case probes, test-first. | Prompt budgets; feature document by ref; cache hit surfaced in Stats, but no compaction-cache policy. | Proportional routing: 56→10 turns on a 3-line bug; writer only for >100 lines or 2+ units. | Orchestrator core 9.1 KB + 7.4 KB declarations; feature document stable-order; subagent handoff ≤~2k. | **Closest peer.** Gap: our briefs can paraphrase; our repair loop is less precise. Beat: our sealed gate. |
| **DeepSeek dsh 0.2.2-rc.1** (`@deepseek-ai/dsh`) | Compaction/continuation, subagent isolation, durable session log. | Best compaction design inspected: warm-prefix summarizer, pruner first, 0.8/0.16/65k rules. | Typed tools, structured result staging, max 8 subagents, depth 1. | `tokenMeter` with provider anchor; replay-safe pruning; spill path recovery. | **Reference implementation for P-01/P-02/P-08.** Gap: no independent verifier/gate. |
| **OpenCode 2.3.0** local, docs current | Agents, subagents (fresh context, background, parent report), permissions, TDD via prompts. | Native compaction ~85% (keep 15k, buffer 15%); summary reuses cache; background summary. | `steps` hard budget; `wait`/durable events; no documented native concurrency cap in our review. | `session.compact`, `session.generate`, `session.log`; 2.3.0 lacks `/context/usage` per our review. | **Host, not governor.** Gap: native compaction cache hit 2.8% in our deployment. |
| **openai/codex** `2cf1fa1` | Plan tool, apply_patch, tests, review rubric, multi-agent roles. | 20k retained user messages; summary prompt; async compaction at 65%. | max threads 6, depth 1, 4 concurrent per session; tool changes append-only. | Compaction checkpoints; full headers; world-state fragments. | Gap: no external ledger/gate. Beat: our provenance. |
| **OpenHands** GUI `4080350`; SDK `07323dd` | Event log, agent controller, condensers, skills. | Condense first half; `max_size` 80/`keep_first` 4 default; cache-destruction tradeoff explicit. | Model-driven loop; no deterministic transition owner. | Append-only log + `Condensation` tombstone + `View`; atomic tool boundaries. | **Best tombstone model.** Gap: no gate; model owns control. |
| **SWE-agent** `3ea751c` | ACI: lint gate on edits, 100-line viewer, concise search; 12.5% SWE-bench, 87.7% HumanEvalFix. | Last-N observations; cache-control marks; 5-observation classic. | RetryAgent (multiple attempts, pick best) is expensive. | History processors; no compaction summary. | Gap: our tools are less opinionated. Beat: our verification. |
| **Aider** `5dc9490` | Repo map + lint/test auto-fix; strong localization. | 1k-token repo map, graph ranking, cache-control at chunk boundaries. | Auto-commit per edit; auto-lint/test loops. | `ChatChunks` order is cache-aware. | **Repo-map reference.** Reject auto-commit; our publish is safer. |
| **Cline** `df56020` | Plan/act, checkpoints, auto-condense. | Trigger 0.9, target 0.7, preserve 20k, summary input 32k/output 12k. | Provider tool loop; no deterministic FSM. | Summary prompt is compact and factual; 3 chars/token estimate. | Good summary prompt; late compaction. |
| **Roo Code** `b867ec9` | Modes with tool restrictions; subtasks. | Condense "fresh start" (summary only); folded file context. | Mode switches; user approval. | Condensation with synthetic tool results; context-poisoning guidance. | Gap: fresh start loses recent tail; our 24k tail is better. |
| **LangGraph** `5bb7f06` | Graph workflows, interrupts, human-in-loop. | Checkpoints at every superstep; no token policy. | Graph author/model routing; no harness-owned transition table. | Thread + checkpoint + pending writes; replay/time travel. | **Persistence reference.** Our ledger is lighter; our FSM owns edges. |
| **MetaGPT** `11cdf46` | SOP roles (PM/architect/engineer), structured outputs. | No prompt-cache/compaction policy; hard budget/investment. | Role state machines, publish/subscribe. | Private message buffers filtered by subscriptions. | Validates SOP; reject hard quality budget. |

### 2.2 Papers

| Paper | 1. Completion quality | 2. Token efficiency | 3. Non-deterministic steps | 4. Memory/context | 5. Extra / takeaway |
|---|---|---|---|---|---|
| ReAct (arXiv:2210.03629) | +34% ALFWorld, +10% WebShop absolute. | Not studied. | Interleaved reason/act; more calls than one-shot. | Observations in context; no compaction. | Validates tool loops; FSM bounds them. |
| Reflexion (arXiv:2303.11366) | 91% vs 80% HumanEval. | Extra reflection calls. | Multiple trials; reflection between. | Episodic reflection buffer. | Add failure signature + lesson to repair brief. |
| Self-Refine (arXiv:2303.17651) | ~20% absolute average gain over 7 tasks. | Iterative feedback/refine calls. | Multiple rounds. | Same context; feedback text. | Repair loop is a bounded Self-Refine. |
| CodeAct (arXiv:2402.01030) | Up to +20% success vs JSON/text actions. | Code can compose tools and cut calls. | Multi-turn interpreter loop. | Observations as code output. | Shell/code actions are the right worker surface. |
| SWE-agent (arXiv:2405.15793) | 12.5% SWE-bench, 87.7% HumanEvalFix. | ACI caps output; 100-line viewer. | ReAct loop; RetryAgent is costly. | History processors; no summary. | Output caps, file viewer, edit-time lint. |
| Agentless (arXiv:2407.01489) | 32.00% SWE-bench Lite. | $0.70 per task. | Fixed 3 phases; no agent decisions. | Localization context. | Keep Direct simple; avoid over-orchestration. |
| AgentCoder (arXiv:2312.13010) | 96.3/91.8 pass@1. | 56.9K/66.3K vs 138.2K/206.5K. | Programmer ↔ test executor loop. | Test feedback in context. | Independent test design can be cheaper and better. |
| MemGPT (arXiv:2310.08560) | Long documents/chat beyond window. | Memory tiers avoid full context. | Interrupts manage control flow. | Virtual context management. | Ledger/artifacts = external memory; compaction = paging. |
| Lost in the Middle (arXiv:2307.03172) | U-shaped recall. | n/a | n/a | Position matters; middle is worst. | Render acceptance first, next action last. |
| LLMLingua (arXiv:2310.05736) | Little loss at high compression. | Up to 20x compression. | n/a | Prompt compression. | Prefer exact pruning + refs; compression risks exact errors/paths. |
| SWE-bench (arXiv:2310.06770) | 2,294 issues, 12 repos. | n/a | n/a | n/a | Scale warning: 6-task pilot is smoke, not ranking. |

---

## 3. Findings per axis

### 3.1 Axis 1 — Task completion quality

- **Q1 [fact] Spec by reference beats paraphrase.** Gentle-Pi's vendor benchmark reports a 73-line spec with 26 hidden checks: paraphrased handoffs had 13 failing, still 23/26 after two feedback rounds; passing the spec by reference fixed it (`gentle-pi 4.8.0`, README.md:155-160; n=1, vendor-run). Our `task-brief.v1.1` has `context` ≤4000 chars and no `spec_ref`; the Builder charter says constraints verbatim, but the schema cannot carry the full spec. **Gap.** Spec: `core/schemas/task-brief.v1.1.json`; `core/charters/builder.md` "Task brief". Axis 1/4.
- **Q2 [fact] Verifier evidence must come from the real case, not the writer's suite.** Gentle-Pi reports that a verifier's change-caused findings came only from real-case reproduction, sentence-by-sentence review of prompt text, and its own probes; re-running the writer's suite found none, and one defect escaped because the fixture did not match the user's environment (`gentle-pi 4.8.0`, docs/delegated-verification.md:31-37). Our Verifier reads the sealed log and only runs subsets on anomaly (`core/charters/verifier.md` Process 5-6; `docs/NEXT-SESSION.md` §2.5). **Gap** for environment-specific defects. Axis 1/5.
- **Q3 [fact] Independent probes catch tests that lock in a bug.** Gentle-Pi's verifier prompt: "A writer's test can lock a bug in, so derive independent probes from the request"; AgentCoder's separate test designer/executor improves pass@1 (96.3/91.8 vs 90.2/78.9) and lowers token overhead (arXiv:2312.13010). Our Verifier reviews test code but does not require spec-derived probes; `REPRODUCE` is only for bugfix. **Gap** for high-risk/Feature. Spec: `core/charters/verifier.md` Process 4; `docs/fsm-spec.md` §3.4 D-06. Axis 1.
- **Q4 [fact] Baseline reproduction separates pre-existing failures from regressions.** Gentle-Pi: "Before calling a finding a blocker, reproduce it at the baseline: a behavior already present at the baseline is a pre-existing advisory, never a blocker" (`orchestrator-verification.md`; `gentle-ai-verify.md`). Codex tells the agent not to fix unrelated broken tests (`codex@2cf1fa1`, base_instructions/default.md). Our brief has no `known_base_failures`; a Verifier can report a pre-existing failure as `blocker`, and a Builder can chase it. **Gap.** Spec: `task-brief.v1.1` fields; `fsm-spec` §3.5 G-06. Axis 1/3.
- **Q5 [fact] Test-first + executor feedback is a strong quality lever.** AgentCoder's test designer/executor loop beats SOTA with roughly half to a third of the token overhead (arXiv:2312.13010). Gentle-Pi applies test-first by default with explicit exceptions. Our TDD is mandatory, the Builder writes tests, and the harness runs the bugfix repro on the base commit; this is stricter than most references. **Match/Beat**, with one gap: test quality is still writer-authored. Spec: `core/charters/builder.md` "TDD"; `fsm-spec` §3.4 `REPRODUCE`. Axis 1.
- **Q6 [fact] Proportional routing beats uniform orchestration.** Gentle-Pi sizes tasks by understanding, risk and resumability, not file count; its 3-line bug dropped from 56 turns/$0.339 to 10 turns/$0.105 when routed inline (README.md:129-160, n=1, vendor-run). Agentless reaches 32.00% on SWE-bench Lite at $0.70 with a fixed three-phase pipeline and no autonomous tool decisions (arXiv:2407.01489). Our `TriageDecision` has `solo|orchestrated` but no concrete routing thresholds. **Gap** in policy, not FSM. Spec: `fsm-spec` §3.1 T-03; `core/charters/orchestrator.md` Process 1-3. Axis 1/2/3.
- **Q7 [fact] Reflection helps only when the failure is specific.** Reflexion reaches 91% vs 80% HumanEval with verbal reflection in episodic memory (arXiv:2303.11366); Self-Refine improves ~20% absolute on average with same-model feedback (arXiv:2303.17651). Our `RepairDecision` includes `prior_findings`, but not the canonical failure signature, what was tried, or why it failed; `same_failure_signature` exists as a guard. **Gap.** Spec: `fsm-spec` §3.5 G-11; `core/schemas/decisions.v1.json` `RepairDecision`. Axis 1/3.
- **Q8 [fact] Position matters.** Lost in the Middle shows a U-shaped curve: information at the beginning or end is recalled best; middle content degrades (arXiv:2307.03172). Our brief schema order is `goal, context, scope, non_goals, constraints, ...`; no render order is specified, so the adapter can bury acceptance in the middle. **Gap.** Spec: `core/schemas/task-brief.v1.1.json`; `core/charters/builder.md` Process 1. Axis 1/4.
- **Q9 [fact] Risk-tiered verification is the reference norm, but quality-first argues for caution.** Gentle-Pi runs an independent verifier only for a named high-risk item; medium work relies on writer self-verification plus a parent spot check (`assets/orchestrator-verification.md`). Our `risk.yaml` requires a Verifier for every orchestrated task (`orchestrated_verify: required` for low/medium). **Gap** in cost, **risk** in quality; test as an ablation, not a default. Spec: `core/policies/risk.yaml`; `fsm-spec` §7. Axis 1/2/3.
- **Q10 [fact] ACI design changes outcomes.** SWE-agent's linter blocks invalid edits, its file viewer shows 100 lines, and its search lists matching files only; it reached 12.5% SWE-bench / 87.7% HumanEvalFix (arXiv:2405.15793; `docs/background/aci.md`). Our tools are generic read/grep/shell with no edit-time syntax gate or output caps. **Gap** (small, testable). Spec: `core/charters/builder.md` "Tools & permissions". Axis 1/3.
- **Q11 [fact] Clarify policies differ.** Gentle-Pi asks one focused question and stops (`assets/orchestrator.md` Mechanism 1); our clarify allows batches of up to 3 and a low target requires all 7 dimensions ≥2 (`core/policies/clarify.yaml` targets/questions; `fsm-spec` §11). **[Inference]** This can over-ask low-risk tasks; default to assumptions unless the answer changes the plan. Axis 1/5.

### 3.2 Axis 2 — Token efficiency

- **T1 [fact] Our compaction cache hit is 2.8% vs 97.2% on normal steps.** 70 completed compactions vs 57,833 steps in the local DB (`docs/reviews/auto-compact-feasibility.md` "Cache: hallazgo crítico"). The exact cause is not proven; probable causes listed are lost model variant, different tool/system snapshot, gateway, and history/preview. DSH's summarizer replays the system prompt, tools and shadowed messages byte-for-byte so only the instruction and summary are uncached (`dsh-compaction-basic` README, "Design philosophy"). OpenAI and DeepSeek require an exact prefix match (OpenAI prompt-caching docs; DeepSeek KV-cache docs); DSH notes that a replacement invalidates reuse from the first changed token. **Gap, highest leverage.** Spec: `core/policies/compaction.yaml`; `docs/OPEN-DECISIONS.md` D-12. Axis 2/4.
- **T2 [fact] Our 25% compaction threshold is an outlier.** OpenCode compacts near ~85% (keep 15k, buffer 15%, min 16k); DSH at 80% (thresholdRatio 0.8, retain 0.16, 65k headroom); Codex async compaction at 65%; Cline at 90% (trigger 0.9, preserve 20k); Claude Code exposes an `/autocompact` window override, though its default was not verified in the fetched page. Our policy compacts at 25% of 1M (~262k tokens) (`core/policies/compaction.yaml` trigger 0.25; `docs/reviews/auto-compact-feasibility.md` "Costo"). The break-even in our review is `steps_remaining * savings_per_step > summary_cost + post_compact_prefill`; at 25% the summary input alone is ~262k. **[Inference]** Early compaction can be justified by quality/freshness, but not by cost until cache hit is fixed; it must be A/B tested. Axis 2/4.
- **T3 [fact] Bounded summarizer input is common; ours is unbounded.** Cline caps summary input at 32k tokens and output at 12k chars (`cline@df56020`, `summarize-conversation.ts`); DSH caps summary output at `headroomTokens` (65k) and retries once; Codex retains 20k tokens of user messages and summarizes the rest. Our review estimates 262k input at 25% of 1M. **[Inference]** A 32-64k selected-oldest-span summary could cut compaction input 4-8x, at recall risk that must be measured. Axis 2/4.
- **T4 [fact] Tool-result pruning is the cheapest compaction.** DSH prunes any tool result over 8,192 chars to 4,096 head + marker + 1,024 tail with no model call, and can skip summarization if pressure is relieved (`dsh-compaction-tool-result-pruner` README). Claude Code recommends a `PreToolUse` hook that trims test output to the last 100 lines; Anthropic calls tool-result clearing the "safest lightest touch" compaction (`effective-context-engineering`). Our worker contexts and repair briefs can carry large command output; only artifact refs are governed, not tool output. **Gap.** Spec: `core/charters/builder.md` "Evidence"; `docs/runtime-spec.md` §4.5 TODO-32. Axis 2/4.
- **T5 [fact] Every turn is a full model call.** Gentle-Pi's worker prompt: "Batch tool calls: every turn is a full model call, so issue independent calls together... read each relevant file whole once... make all edits to one file in one `edit` call... without status-only turns" (`gentle-ai-worker.md:43`). Codex: "Do not waste tokens by re-reading files after calling apply_patch" (`codex@2cf1fa1`, base_instructions/default.md). Our charters do not state this. **Gap, low effort.** Spec: `core/charters/builder.md` Process; `verifier.md` Process. Axis 2/3.
- **T6 [fact] Stable prefixes and append-only updates are provider guidance.** OpenAI: stable instructions first, dynamic content at the end, append new messages rather than rewriting; compaction resets cache reuse; keep tool definitions stable and use `tool_choice`/`allowed_tools` instead of removing tools (`developers.openai.com/api/docs/guides/prompt-caching.md`). DeepSeek: a request only hits a persisted prefix unit on a full match; common prefixes are persisted separately (api-docs.deepseek.com/guides/kv_cache). DSH logs a developer message for tool additions/removals instead of rewriting the header (`dsh-agent-loop` README). Our D-12 is aligned, but the spec does not forbid timestamps/dynamic counters in the seed or mid-run variant changes. **Gap** in explicit rules. Spec: `docs/OPEN-DECISIONS.md` D-12; `docs/runtime-spec.md` §4.4.1. Axis 2/4.
- **T7 [fact] Retrieval maps cut discovery tokens.** Aider sends a 1k-token repo map of key symbols, ranked by a graph over file dependencies (`aider@5dc9490`, `aider/website/docs/repomap.md`); Claude Code code-intelligence plugins replace grep+multiple reads with a definition lookup (`docs.claude.com/en/docs/claude-code/costs.md`); Anthropic recommends just-in-time retrieval by lightweight identifiers (`effective-context-engineering`). Our brief has `context` but no repo map or symbol index. **Gap.** Spec: `core/schemas/task-brief.v1.1.json`; `core/charters/builder.md` Process 2. Axis 2/3/4.
- **T8 [fact] Over-orchestration dominates small-task cost.** Gentle-Pi's measured 3-line bug: 335 s/56 turns/$0.339 before proportional routing vs 77 s/10 turns/$0.105 after (README.md:155-156; n=1, vendor-run). Agentless reaches 32% at $0.70 without an agent loop. Our Direct template still pays a TriageDecision and PlanDecision before Dispatch; **[inference]** if triage routes small tasks to orchestration, the overhead repeats. **Gap** in routing thresholds. Spec: `fsm-spec` §3.1/§7; `benchmark-protocol.md` §3.1. Axis 2/3.
- **T9 [fact] Multi-agent test feedback can be cheaper, not just better.** AgentCoder's 96.3/91.8 pass@1 uses 56.9K/66.3K token overhead vs 90.2/78.9 at 138.2K/206.5K for the prior SOTA (arXiv:2312.13010). **Match**: our Builder+Verifier split is the same shape; the gap is independent test design and bounded repair. Axis 2/1.

### 3.3 Axis 3 — Non-deterministic steps

- **S1 [fact] One correction batch is cheaper than two full cycles.** Gentle-Pi: verify blockers get one correction batch that fixes every reported blocker, then one re-verify limited to those blockers; a second correction only when the recheck shows the same blocker still failing; a new finding never earns one (`assets/orchestrator-verification.md` "Parallel review protocol"). Our FSM allows `repair=2` and `verify=3` full loops, and a new Verifier finding after a repair can trigger another full GATE/VERIFY cycle. **Gap.** Spec: `fsm-spec` §3.5 G-11/G-12; §6 counters; `core/charters/verifier.md`. Axis 3/1.
- **S2 [fact] Invalid structured output should not cost a turn.** DSH stages a structured child result: the child can submit a structured result after consuming input; a rejected result reopens input, a committed result closes it (`dsh-subagent` README, "Provider preparation and structured output"). OpenCode has typed `form`/reply endpoints. Our `TODO-24` leaves the handoff mechanism undefined; D-13 re-asks after invalid handoff, which costs a model call. **Gap.** Spec: `docs/runtime-spec.md` §4.5 TODO-24; `fsm-spec` D-13. Axis 3/4.
- **S3 [fact] Provider-native structured output reduces schema repair.** OpenAI supports JSON-schema response formats; our `decide` is an OpenAI-compatible call (`docs/OPEN-DECISIONS.md` D-03). We validate after the fact and allow `schema_repair=2`. **[Inference]** Using `response_format` with the decision schema, plus one repair, should cut `schema_repair` and invalid decisions. Spec: `runtime-spec` §5.1.4 TODO-43; D-03. Axis 3/2.
- **S4 [fact] Do not poll; use durable events.** OpenCode `session.prompt` returns once queued, not when the agent finishes; `wait` waits for idle; `compact` returns admission, not summary completion (OpenCode OpenAPI, current; `auto-compact-feasibility.md`). Our FSM is event/ledger driven and run-to-completion; it matches. **Match/Beat.** Spec: `fsm-spec` intro/§9. Axis 3.
- **S5 [fact] Inline routing removes whole model calls.** Gentle-Pi's 56→10 turn result is a routing effect, not a prompt trick; "without a named reason the parent works inline — file count and task size never decide the route" (`assets/orchestrator.md`). Our routing is an Orchestrator judgment without thresholds. **Gap.** Spec: `fsm-spec` T-03; orchestrator charter Process 1. Axis 3/2.
- **S6 [fact] Parallel writers are not a throughput win here.** The user measured ~200 t/s sequential vs ~280 t/s aggregate with 4 local workers (~1.4x for 4x concurrency; memory note, 2026-12-14). Gentle-Pi launches parallel writers only for 2+ independent units with disjoint edit surfaces and >100 lines; Codex caps 4 concurrent threads per session (`config/mod.rs` defaults). **Match:** our sequential first slice is justified; parallel is a latency tool, not a cost tool. Spec: `NEXT §2.10`; `fsm-spec` §12. Axis 3/5.
- **S7 [fact] Counters are ceilings, not targets.** Our FSM caps repair 2, verify 3, replan 2, schema repair 2, infra retry 3, transitions 40 (`fsm-spec` §6). These are safety bounds; median values should be much lower, and the benchmark must report distributions, not just pass/fail. **Gap** in measurement, not policy. Spec: `benchmark-protocol.md` §7. Axis 3/5.
- **S8 [fact] Status-only turns are pure waste.** Gentle-Pi: "Never spend a turn only on a `todo` or status update" (`assets/orchestrator.md`); Codex: "do not repeat the full contents of the plan after `update_plan`" (`base_instructions/default.md`). Our charters do not forbid status-only turns. **Gap, low effort.** Axis 3/2.
- **S9 [fact] `steps` is a hard budget, not a soft hint.** OpenCode's `steps` sets a positive maximum number of model steps; on the final step it removes tools and asks the model to summarize in text (`opencode.ai/v2/docs/agents/`). Our `max_steps` is TODO-19. **[Inference]** A hidden default can truncate a Builder mid-task or let a worker run long; set it explicitly per role and map exhaustion to a defined FSM outcome. Spec: `runtime-spec` §3.4 TODO-19; `fsm-spec` §6. Axis 3/1.

### 3.4 Axis 4 — Memory/context

- **M1 [fact] Our seed cap is in bytes, not tokens.** D-12 sets a 48 KB cap (~8k tokens at 5-6 bytes/token, explicitly approximate) (`docs/OPEN-DECISIONS.md` D-12). Claude Code's example startup context is ~7.8k tokens (system 4.2k, memory 0.68k, env 0.28k, MCP names 0.12k, skills 0.45k, CLAUDE.md 0.32k+1.8k; `context-window.md`, illustrative). Gentle-Pi budgets 16,600 B for orchestrator core + selected declarations and 40,000 B for assembled system text (`docs/prompt-budget.md`). DSH's token meter warns that 4 chars/token underprices JSON/CJK (`dsh-token-meter` README). **Gap:** measure seed tokens, not bytes; **[inference]** JSON-heavy seeds may be 10-12k tokens. Spec: D-12; `runtime-spec` §7. Axis 4/2.
- **M2 [fact] Every inspected harness that implements compaction has a structured summary; our policy does not.** OpenCode's summary covers objective/requirements, decisions, completed/active work, blockers/next moves, relevant files; Codex's prompt asks progress/decisions/context/next steps; OpenHands uses `USER_CONTEXT/TASK_TRACKING/COMPLETED/PENDING/CURRENT_STATE/CODE_STATE/TESTS/CHANGES/DEPS/VCS`; Cline asks for a ≤800-word factual continuation note; Claude Code's example summary is 1,725 tokens and retains 5 recent files. Our `compaction.yaml` defines sequence, guards and keep tokens, but no summary schema or required sections. **Gap.** Spec: `core/policies/compaction.yaml`; `fsm-spec` §12. Axis 4/1.
- **M3 [fact] Append-only logs can support compaction via tombstones.** OpenHands marks condensations with a `Condensation` event and a `View` applies them, preserving the append-only log; `keep_first` protects the leading events and the code explicitly refuses to forget the system prompt; atomic tool-call boundaries are respected (`openhands-sdk@07323dd`, `context/condenser/README.md`, `llm_summarizing_condenser.py`). LangGraph checkpoints at every superstep with pending writes. Our ledger is append-only, but `compaction` view semantics are unspecified. **Gap.** Spec: `fsm-spec` §9/§12. Axis 4.
- **M4 [fact] Retain a recent tail and rehydrate files by path.** OpenCode keeps ~15k recent tokens; Claude Code keeps ~1.7k summary + 5 most recently modified files (text or path); DSH retains the newest 16% of `W-O`; Codex retains up to 20k tokens of recent user messages. Our `keep_tokens` is 24k-32k, but there is no file rehydration rule. **Match** on tail; **Gap** on files. Spec: `compaction.yaml` profiles. Axis 4/1.
- **M5 [fact] Tool-result clearing is the first lever.** Anthropic: "once a tool has been called deep in the message history, why would the agent need to see the raw result again?" and recommends maximizing recall first, then precision (`effective-context-engineering`). DSH prunes before summarizing. Our policy forbids transcripts in handoffs but does not govern live tool output in worker context. **Gap.** Spec: `core/charters/builder.md` "Evidence"; `permissions.yaml`. Axis 4/2.
- **M6 [fact] Cache-aware ordering is explicit in other harnesses.** Aider's `ChatChunks` order is system → examples → readonly files → repo map → done → chat files → current → reminder, with `cache_control` at the stable boundaries (`aider/coders/chat_chunks.py`). OpenAI says stable developer instructions/reference material first; timestamps/user-specific content last. Our seed content is specified, but order and dynamic-content prohibition are not. **Gap.** Spec: D-12; `core/charters/orchestrator.md` Inputs. Axis 4/2.
- **M7 [fact] Occupancy measurement is unresolved on our pinned OpenCode.** Our review says OpenCode 2.3.0 has no `/context/usage`; use `session.step.ended` + `session.context` (`auto-compact-feasibility.md`); the current online OpenAPI does expose `experimental.session.contextUsage`, so version/feature detection is required (OpenAPI, accessed 2026-12-14). DSH's token meter anchors on provider usage only when the canonical request envelope matches; otherwise it estimates (`dsh-token-meter` README). Our 25% trigger needs an occupancy number, but no estimator is specified. **Gap.** Spec: `runtime-spec` §7.3 TODO-88/90; D-12. Axis 4/2.
- **M8 [fact] Handoff size language is inconsistent.** `core/README.md` says `summary` ≤200 words; `handoff.v1.1.json` allows 2000 chars (~300-350 words); `runtime-spec` §3.3 notes both. Anthropic says subagent summaries are often 1,000-2,000 tokens, but our structured fields carry state and refs, so a short prose summary is defensible. **Gap:** pick one rule and add structured state fields. Spec: `core/schemas/handoff.v1.1.json`; `core/README.md` "Handoff v1.1". Axis 4/1.
- **M9 [fact] Clean-context roles are the reference pattern.** Claude Code subagents run in their own context window and return only the summary (`docs.claude.com/en/docs/claude-code/sub-agents.md`); OpenCode subagents run with fresh context in child sessions and report when idle (`opencode.ai/v2/docs/agents/`); Gentle-Pi's explorer handoff is ≤~2k tokens with `path:line` evidence (`assets/orchestrator-delegation.md`). Our Builder/Verifier/Researcher charters explicitly forbid relying on transcripts and require refs. **Match/Beat.** Spec: `core/charters/*`; `core/README.md`. Axis 4.
- **M10 [fact] The Orchestrator's `RunView` is undefined.** `runtime-spec` TODO-42 asks how the compact `RunView` is built and how much context it includes; the charter lists facts, decisions, task statuses, artifacts, counters, open questions (`core/charters/orchestrator.md` Inputs). **[Inference]** Without a schema, each adapter will invent a view, breaking cache determinism and cross-run comparability. Spec: `runtime-spec` §5.1.4 TODO-42; D-12. Axis 4/2.

### 3.5 Axis 5 — Extra aspects

**Verification strategy**

- **V1 [fact] Our sealed gate is stronger provenance than the inspected harnesses.** None of the inspected code/docs defines a single seal with tree + test-file hash + log hash + command + env hash; OpenHands/SWE-agent/Aider/Cline rely on tool/test outputs; Gentle-Pi freezes candidate trees for review but delivery is ordinary repository policy after #191 (`docs/native-authority-architecture.md`). This is absence of evidence in the inspected files, not proof that no harness does it. **Beat (inspected set).** Spec: `docs/OPEN-DECISIONS.md` D-04; `src/gate/run.ts`; `core/README.md`.
- **V2 [fact] Not re-running the writer's suite is the reference norm, with a spot check.** Gentle-Pi's verifier runs the real-case commands and its own probes, not the writer's suite; the parent spot-checks one reported command (`docs/delegated-verification.md`). Our Verifier reads the sealed log and only re-runs subsets on anomaly. **Match**, but add real-case probes (Q2/Q3). Spec: `core/charters/verifier.md`; `NEXT §2.5`.
- **V3 [fact] Test integrity by hash is a real differentiator.** Gentle-Pi materializes a chmod-read-only candidate worktree and has native review inspect frozen trees; our gate hashes existing test files and rejects modifications (`benchmark-protocol.md` §4.6; `fsm-spec` §4.1 `test_integrity`). **Beat** on auditability; both can miss semantic weakening. Spec: `docs/NEXT-SESSION.md` §2.5; `benchmark-protocol.md` §3.3. Axis 1/5.

**Failure recovery**

- **F1 [fact] Setup failure is not a code finding.** Gentle-Pi distinguishes a verifier preparation failure from a code finding: one corrected attempt, then one **Needs your decision** naming the blocker and unrun checks; no automatic relaunch for the same prerequisite (`docs/delegated-verification.md`). Our `blocked_reason=environment` exists, but the Verifier charter does not require preserving the failed attempt and exact unrun checks. **Gap.** Spec: `fsm-spec` G-08; `core/charters/verifier.md` "Failure & escalation". Axis 5/1.
- **F2 [fact] Compaction failure policy is undefined.** `compaction.yaml` marks `COMPACT_FAILED` retry as TODO; OpenCode retries overflow once, DSH retries condensation once and overflow once, OpenHands hard-resets up to 5 times with 0.8 scaling. **Gap.** Spec: `core/policies/auto-compact.yaml` "failure"; `fsm-spec` §12. Axis 5/2.
- **F3 [fact] Idempotent replay is already designed.** Our FSM has idempotency keys and replay; LangGraph stores pending writes so successful nodes are not re-run. **Match.** Spec: `fsm-spec` §9; `runtime-spec` §2.3. Axis 5/3.

**Tool surface**

- **TS1 [fact] Minimal tool sets are recommended.** Anthropic warns that bloated tool sets create ambiguous decision points (`effective-context-engineering`). Our Orchestrator has 5 tools, Builder 5 groups, Verifier/Researcher 4; this is already minimal. **Match.** Spec: `core/policies/permissions.yaml`; charters.
- **TS2 [fact] Output caps and omission notices are standard.** DSH's spill policy keeps a bounded inline preview and a readable recovery path; SWE-agent's file viewer shows 100 lines; Claude Code trims test output to 100 lines. Our tool output is unbounded except for the 4k brief `context`. **Gap.** Spec: `runtime-spec` §4.5 TODO-32; `permissions.yaml`. Axis 5/2.
- **TS3 [fact] Code actions beat rigid JSON actions.** CodeAct reports up to 20% higher success with executable Python as a unified action space (arXiv:2402.01030). Our Builder/Verifier shell tools already provide this; the Orchestrator intentionally does not (decision service only). **Match.** Spec: charters; `permissions.yaml`. Axis 5/1.

**Model routing / tiering**

- **R1 [fact] Per-role model routing is the norm.** Claude Code assigns a model per subagent and recommends Haiku for simple subagent tasks (`costs.md`); OpenCode supports per-agent model and variant; Gentle-Pi has named profiles and per-agent model profiles. Our `lead|review|exec` tiers match. **Match.** Spec: `core/roles.yaml`; `core/models.yaml`. Axis 5/2.
- **R2 [fact] Local T2 can share the Builder's blind spots.** Our own risk register says "Verifier T2 local comparte blind spots; false pass" (`NEXT §6`); Gentle-Pi uses clean context and real-case probes, not necessarily a different model; Self-Refine shows same-model feedback helps but is not independent. **Gap** in calibration, not architecture; promote high-risk to cloud T2. Spec: `core/roles.yaml` open issues; `NEXT §2.9` T2 calibration. Axis 5/1.
- **R3 [fact] Mid-run model switches reset the prefix cache.** OpenAI and DeepSeek require an unchanged prefix; OpenAI recommends appending a `configuration_update` rather than rewriting reasoning effort (`prompt-caching` docs). Our `PROFILE` switch is pre-task, which is good; the spec should state that model/variant/reasoning effort is frozen for the run and only changed at a task boundary or by appending a config event. **Gap** in explicit rule. Spec: `fsm-spec` §10; D-12. Axis 5/2.

**Parallelism**

- **PA1 [fact] Our sequential first slice is justified.** 4 local workers yield only ~1.4x aggregate throughput (200 vs 280 t/s; user measurement, memory note). Gentle-Pi parallel writers require 2+ independent units, disjoint edit surfaces and >100 lines; Codex caps 4 concurrent threads per session. **Match.** Spec: `NEXT §2.10`; `fsm-spec` §12. Axis 5/3.
- **PA2 [fact] Parallel landing is the hard part, not worker speed.** Our LandingController serializes per project; Gentle-Pi warns that parallel units must be disjoint; Codex limits concurrency. **Match**, keep phase 4. Spec: `fsm-spec` §10.1. Axis 5.

**Observability**

- **O1 [fact] Our metrics spec is more granular than the references.** We separate input/cached_read/cached_write/output/reasoning, role/phase/template, gate/repair/human turns (`benchmark/metrics-spec.md` §1/§2). Most harnesses report only total tokens/cost. **Beat.** Spec: `benchmark/metrics-spec.md`; `runtime-spec` §7.
- **O2 [fact] Vendor benchmarks are weak evidence.** Gentle-Pi's numbers are n=1, vendor-run; Claude Code's cost figures are enterprise averages; OpenCode/DSH docs give defaults, not outcomes. Our protocol separates product trial from mechanism experiment, hides tests in a container, and pre-registers the decision rule (`benchmark-protocol.md` §1/§9). **Beat** on design; sample size remains small. Axis 5.

**Safety**

- **SA1 [fact] C+ is policy, not a sandbox.** Our own spec says the shell can leave the surface, secrets/config are denied by policy, and the seal is audit-only (`NEXT §2.4`; `runtime-spec` §8.2). The benchmark evaluator A is a separate container with hidden tests, which is the right boundary (`benchmark-protocol.md` §4.2). **Match** on honesty; residual risk remains. Axis 5.
- **SA2 [fact] Prompt injection from repo content is not prevented.** Our risk register lists it (`runtime-spec` §8.2), and no inspected harness fully solves it; Codex relies on sandbox/approval, Gentle-Pi on worker hard constraints, Claude Code on permission rules. **Gap** in policy text; add a precedence rule and injection tasks. Spec: charters; `benchmark-protocol.md` §3.5. Axis 5/1.

---

## 4. Proposals

Effort: low = prompt/schema/policy only; medium = driver/adapter change; high = new subsystem. Effects are expected directions, not guarantees; every proposal has a benchmark measurement.

| ID | Change | Where | Expected effect | Risk | Measurement |
|---|---|---|---|---|---|
| **P-01** | Compaction contract: tombstone event + preserved seed prefix + structured ≤2k summary + prune first + capped summarizer input + retry/fallback | `fsm-spec §12`; `core/policies/compaction.yaml`; `auto-compact.yaml`; new schema; `runtime-spec §5.1.4` | Compaction cache hit ↑; compaction input ↓; post-compact prefill ↓; continuity ↑ | Summary recall loss; cache invalidation; ledger complexity | `cache_hit_ratio` per compaction; `compaction_input/output_tokens`; post-compact TTFT; `tokens_per_solved_task`; A/B |
| **P-02** | Turn economy in charters + deterministic tool-output filter (head/tail + notice + full artifact) | `core/charters/builder.md`, `verifier.md`, `researcher.md`; new `core/policies/tool-output.yaml`; adapter | `worker_steps` ↓; `tool_calls` ↓; input tokens ↓ | Truncation hides evidence; over-aggressive caps | `worker_steps`, `tool_calls`, input tokens; non-inferior `acceptable_rate` |
| **P-03** | JSON-schema `response_format` for `decide`; `submit_handoff` tool validated in-turn; one repair | `docs/OPEN-DECISIONS.md` D-03; `runtime-spec §4.5 TODO-24`, §5.1.4 TODO-43; schemas | `schema_repair` ↓; `handoff_invalid` ↓; `model_steps` ↓ | Local Qwen structured-output support; tool overhead | `schema_repair`, `handoff_invalid`, `model_steps`, `turns_per_solved_task` |
| **P-04** | Brief v1.2: `spec_ref`/verbatim acceptance/constraints; render order goal→acceptance→constraints→paths→refs→next; handoff cites criterion IDs | `core/schemas/task-brief.v1.1.json` → v1.2; builder/orchestrator charters; `core/README.md` | Acceptance misses ↓; `repair_cycles` ↓; `constraint_survival` ↑ | Larger briefs; redaction; stale spec | `acceptable_rate`, `repair_cycles`, `constraint_survival`; tokens non-inferior |
| **P-05** | Routing policy: small-task test, evidence budget, writer/verifier triggers, clarify-only-if-plan-changes, `route_reason` in ledger | `core/charters/orchestrator.md`; new `core/policies/routing.yaml`; `clarify.yaml`; `fsm-spec T-03`; benchmark matrix | `over_orchestration_rate` ↓; turns/tokens/human interactions ↓ on small tasks | Under-orchestration | `triage_accuracy`, over/under rates, tokens/turns, `human_interactions` |
| **P-06** | Repair/verify: one blocker batch; re-verify blockers only; new findings don't extend; baseline reproduction; `known_base_failures`; independent probes | `fsm-spec G-11/G-12`; `verifier.md`; `task-brief.v1.1` → v1.2; `risk.yaml` | `repair_cycles` ↓; `verify` runs ↓; false blockers ↓; quality ↑ | Missed defects; baseline cost | `repair_cycles`, `verify` count, `false_blocker_rate`, seeded-defect detection |
| **P-07** | Bounded repo map artifact (symbols/signatures/paths, ~1k tokens) + `repo_map_ref`; refresh at task boundary | `task-brief.v1.1` → v1.2; builder/researcher charters; adapter tool | Discovery turns ↓; input tokens ↓; localization ↑ | Stale/inaccurate map; token cost | `worker_steps_before_first_edit`, `files_read`, `tool_calls`, input tokens |
| **P-08** | Prefix/cache discipline: freeze tools/variant/reasoning effort; dynamic content last; append tool deltas; define `RunView` event schema; token meter with provider anchor | D-12; `runtime-spec §4.4.1`, §5.1.4 TODO-42; adapter; `compaction.yaml` | `cache_hit_ratio` ↑; `cached_write` ↓; TTFT ↓ | Less flexibility; estimator error | cache hit per step, cache write, TTFT, occupancy estimate error |
| **P-09** | Handoff v1.2: `review_focus`, `known_failures`, `interaction_required` closed options, `blocked_reason=human_decision` | `handoff.v1.1.json` → v1.2; builder/verifier charters; `fsm-spec X-10` | `human_interactions` ↓; `verifier_steps` ↓; repair ↓ | Schema churn | `human_interactions`, `verifier_steps`, `repair_cycles`, `clarify_quality` |
| **P-10** | Metrics + ablations: compaction, occupancy error, handoff tokens, schema repair, first-edit turns; H-adv factorial | `benchmark/metrics-spec.md`; `benchmark-protocol.md §7/§8` | Evidence for P-01/P-04/P-05/P-06 | Small n; multiple comparisons | Pre-registered analysis; report per template/role |
| **P-11** | Fix `tree_hash`: accept 40/64 hex or normalize to SHA-256; fix comment/tests | `common.v1.json#/$defs/test_result`; `handoff.v1.1.json#/properties/changes`; D-04; `src/gate/tree.ts` | Prevents gate→handoff validation failure | Cache-key migration; pick one canonical form | Schema test with real 40-char tree; gate+handoff integration test |
| **P-12** | Untrusted-content precedence rule in charters; injection tasks in benchmark | `core/charters/*`; `permissions.yaml`; `benchmark-protocol.md §3.5` | Fewer injection/S3 violations | C+ cannot enforce; false positives | Injection task outcome; `S3` count; `constraint_survival` |

### 4.1 Detail: P-01 compaction contract

**Change.** (a) Append `compaction_applied {range_start_seq, range_end_seq, summary_ref, policy, model_resolution}` to the ledger; `RunView` applies it like OpenHands' `Condensation` tombstone. (b) Re-render the deterministic seed from the same inputs and keep it byte-identical; replace only the event suffix. (c) Require a summary schema: objective, acceptance/constraints, decisions, completed/active/blocked, failing tests, changed files, next action, open questions. Target ≤2k tokens. (d) Prune tool results before summarizing (P-02 filter); (e) cap the summarizer input at 32-64k tokens by selecting the oldest span, not the full 262k; (f) keep 24k tail plus the 5 most recently modified files by path; (g) retry once, then native fallback; (h) A/B compaction on/off and 25% vs 50/70% threshold.

**Why this shape.** DSH's summarizer replays the exact warm prefix; its README says routing the summarizer to a different provider/model or compacting a non-head range forgoes reuse (`dsh-compaction-basic`). OpenHands says condensation destroys the prompt cache, but regular condensation keeps rebuild cost low; it replaces the first half and protects `keep_first` (`context/condenser/README.md`). OpenAI says summarization/compaction resets cache reuse and recommends appending rather than rewriting (`prompt-caching` docs). Cline caps summary input at 32k and output at 12k chars. Claude Code rehydrates up to five files after compaction. Our own measurement shows the problem: 2.8% vs 97.2%.

**Expected effect.** [Inference] Reusing the seed prefix and pruning before summarization should raise compaction cache hit and lower compaction input; capping summarizer input should reduce compaction cost 4-8x versus 262k. [Speculation] The quality effect of 25% vs 50/70% is unknown; the A/B is mandatory.

**Risk.** Over-aggressive pruning loses the subtle context Anthropic warns about; a summary schema can become a checklist that omits domain specifics. Keep the tail, keep exact error strings/paths, and audit summary recall on a sample of traces.

### 4.2 Detail: P-02 turn economy + output filter

**Change.** Add to all worker charters: batch independent calls in one turn; read each relevant file whole once; one edit call per file; no status-only turns; no re-read after a successful edit; run focused test + suite in one command; set explicit per-role `max_steps` (TODO-19), never a hidden default. Adapter filter: any tool result over ~8k chars becomes head 4k + `[... middle pruned ...]` + tail 1k, with an omission notice and full artifact ref; test logs keep the first error block + last 100 lines; never truncate exact command/exit code/paths. This mirrors DSH's pruner (8192/4096/1024), Claude Code's test-output hook, and SWE-agent's 100-line viewer.

**Why.** Every turn is a full model call (Gentle-Pi worker prompt); local Qwen at 200 t/s still pays prefill for every token. A 10k-token test log that the model reads once costs more than the test itself; a head/tail + artifact path preserves recoverability.

**Measurement.** `worker_steps`, `tool_calls`, input tokens per solved task, `repair_cycles`; assert `acceptable_rate` non-inferior. **[Inference]** Expect the largest effect on Bugfix/Feature where gate logs are large.

### 4.3 Detail: P-04 spec by reference

**Change.** Add `spec_ref` (artifact URI) and `request_verbatim` (bounded) to `task-brief.v1.2`; require `acceptance_criteria[].text` and `constraints[]` to be verbatim user/spec strings, not paraphrases; render the brief in a fixed order with acceptance first and the single next action last; require Builder/Verifier handoffs to cite criterion IDs (`S#`/`AC#`). Enforce at brief render and handoff validation, not just prompt text.

**Why.** Gentle-Pi's measured failure mode is exactly paraphrased handoffs: 13 failing, 23/26 after two rounds; spec by reference passed. Our `context` cap prevents inlining a 73-line spec, so without `spec_ref` the Orchestrator must paraphrase. Lost in the Middle says the middle is the worst place for critical details, so order matters.

**Measurement.** `acceptable_rate`, `repair_cycles`, `constraint_survival`, `clarify_quality`; **[inference]** input tokens should rise slightly but be offset by fewer repairs. Run a pre-registered ablation: spec-by-reference vs paraphrase on the same 6 tasks.

### 4.4 Detail: P-06 repair/verify protocol

**Change.** On `verify_fail`/`gate_fail`, build one repair brief containing every blocker, then re-verify only those blockers and their direct regressions; a new finding does not extend `repair`/`verify`. A finding is a blocker only if reproduced against the base commit; otherwise it is an advisory. Add `known_base_failures` (exact commands/tests already failing on base) to every brief. For bugfix/high-risk, the Verifier derives independent probes per acceptance criterion and runs the user's exact failing command when provided.

**Why.** Gentle-Pi's one-correction batch + blocker-only recheck is more precise than two full cycles; its verifier's findings came from real-case reproduction, not re-running the writer's suite. Codex tells the agent not to fix unrelated broken tests. Our current counters allow two full loops and a new finding can restart one.

**Measurement.** `repair_cycles`, `verify` runs per task, `false_blocker_rate` (findings that reproduce on base), seeded-defect detection, `acceptable_rate`. **[Inference]** Expect fewer turns and no quality loss; if quality drops, the probe requirement is too weak.

### 4.5 Blocking correctness: P-11 tree_hash

`src/gate/tree.ts` returns `git write-tree` (40 hex in this SHA-1 repo; confirmed `git rev-parse HEAD^{tree}` = 40). `common.v1.json#/$defs/test_result.tree_hash` and `handoff.v1.1.json#/properties/changes/tree_hash` require `^[a-f0-9]{64}$`. D-04 says `tree_hash` is a git tree object, and the code comment says "sha256 of a git tree object" but does not compute SHA-256. A handoff carrying the real gate seal will fail schema validation. Fix by either (a) widening the pattern to `^(?:[a-f0-9]{40}|[a-f0-9]{64})$` and documenting SHA-1/SHA-256 repos, or (b) defining `tree_hash = sha256(git write-tree output)` and updating D-04, `seal.ts`, tests and cache keys. Pick one; do not leave both meanings.

Also low-cost contract cleanups: `finding.severity` lacks `critical` while `fsm-spec §4.1 no_blocking_findings` mentions it; Builder `acceptance.status` is `met|not_met|untested` while Verifier `criteria.status` is `pass|fail|untested`; `summary` is 2000 chars in schema vs ≤200 words in `core/README.md`. These are not blockers but will cause mapping bugs in the driver.

---

## 5. What validates our current design (do not reinvent)

1. **Deterministic FSM owns transitions.** LangGraph has a graph and checkpoints, but the graph author/model decides routing; OpenHands/Codex/Aider/Cline are model-driven loops. Our driver-owned `(state, event, guard) → state` is stronger for replay, audit and non-deterministic-step control. [Fact + inference]
2. **Append-only ledger + replay.** OpenHands uses an append-only event log + condensation tombstones; LangGraph checkpoints every superstep. Our JSONL ledger is simpler and sufficient; keep it.
3. **Sealed gate.** None of the inspected code/docs defines a single seal of `tree_hash + test_files_hash + log_sha256 + command_id + env_hash`. Gentle-Pi freezes candidate trees for review, but delivery is ordinary repo policy. This is a genuine differentiator in the inspected set.
4. **Clean-context roles with artifact refs.** Claude Code subagents, OpenCode child sessions, Gentle-Pi explorer/worker/verifier all isolate context and return summaries. Our charters already forbid transcripts and require path+SHA refs.
5. **TDD + REPRODUCE on base.** Gentle-Pi defaults to test-first; SWE-agent/Agentless validate with tests; our bugfix repro on a clean base with a sealed red log is stricter than most of them. [Inference]
6. **Single writer, no worker commits, explicit `publish`.** Gentle-Pi workers never commit; Aider auto-commits every edit and even commits dirty files by default; our integration branch + explicit publish is safer.
7. **Sequential first slice.** 4 local workers gave only ~1.4x aggregate throughput; Gentle-Pi parallel writers require disjoint surfaces and >100 lines. Parallelism is a latency tool, not a token/cost win.
8. **Persistent Orchestrator with a stable seed.** OpenAI/DeepSeek cache guidance and Claude Code's startup/compaction behavior both favor a stable prefix plus append-only growth. D-12 is the right shape; only the byte cap and dynamic-content rules need tightening.
9. **Per-role tool surface.** Anthropic warns against bloated toolsets; our Orchestrator has 5 decision tools, workers have 4-5 groups. Keep it minimal.
10. **Benchmark protocol.** Product trial vs mechanism experiment, `H−B1`, hidden tests in a container, pre-registration and a lexicographic decision rule are stronger than the n=1 vendor benchmarks we inspected. Do not simplify it to "tokens per task".

---

## 6. Open questions and what could not be verified

- **Compaction cache cause.** The 2.8% measurement is real, but the cause (variant, tool/system snapshot, gateway, history) is not proven. Capture the exact request envelope on the next compaction before changing the model or policy.
- **25% threshold.** No reference compacts this early (65-90% is the observed range), and we have no A/B data. The break-even formula is in `auto-compact-feasibility.md`; run compaction on/off and 25% vs 50/70% before committing.
- **Local T2 false-pass rate.** Our own risk register flags shared blind spots; the 5-seeded-defect calibration is still TODO. Do not promote/demote T2 on intuition.
- **OpenCode 2.3.0 feature set.** The local binary reports 2.3.0; the current online OpenAPI includes `experimental.session.contextUsage` and `session.generate`; the docs describe background compaction. I could not query the local server API without auth, so these are pinned to the online docs and to our feasibility review, not verified end-to-end on 2.3.0.
- **OpenHands split.** `All-Hands-AI/OpenHands` at `4080350` contains the app/GUI line; the agent runtime I inspected lives in `OpenHands/software-agent-sdk` at `07323dd`. I did not run OpenHands end-to-end, so its product behavior may differ from the SDK code.
- **Vendor benchmarks.** Gentle-Pi's 56→10 turn and 73-line spec results are n=1, vendor-run. They are useful for mechanism hypotheses, not for effect sizes.
- **Paper external validity.** ReAct/Reflexion/Self-Refine/SWE-agent/AgentCoder results use different models and benchmarks; local Qwen4-35B-A3B and DeepSeek V4.1 Flash may behave differently. Treat them as mechanism evidence.
- **Roo/Cline defaults.** The constants are pinned to commits, but both products are highly configurable; their defaults may not match the deployed behavior.
- **Handoff summary size.** 200 words vs 2000 chars vs 1-2k tokens is unresolved. The structured fields matter more than the prose; measure acceptance/repair, not summary length.
- **`H-adv` definition.** The benchmark protocol leaves it TODO. Recommend a small factorial ablation (compaction, spec-ref, routing, verifier scope), not one opaque arm.
- **Structured output on local Qwen4.** Provider JSON-schema support is unknown; test before making it the only path.
- **Prompt injection.** C+ cannot enforce; policy text and benchmark tasks can measure behavior, not guarantee it.

---

## 7. Sources and pinning

### Local authoritative specs

- `docs/NEXT-SESSION.md` §2.1-§2.10, §4, §6.
- `docs/fsm-spec.md` §1, §3.1-§3.7, §4, §6, §7, §9, §10.1, §12, §14.
- `docs/runtime-spec.md` §4.4.1, §4.5, §5.1.4, §5.2, §7, §8.
- `docs/OPEN-DECISIONS.md` D-03, D-04, D-05, D-12.
- `docs/benchmark-protocol.md` §1, §2.7, §3.5, §4, §7, §8.
- `benchmark/metrics-spec.md` §1, §2, §4.
- `core/README.md`; `core/charters/{orchestrator,builder,verifier,researcher,architect}.md`.
- `core/schemas/{common.v1,task-brief.v1.1,handoff.v1.1,decisions.v1}.json`.
- `core/policies/{compaction,auto-compact,permissions,risk,clarify}.yaml`.
- `src/gate/tree.ts`, `src/gate/seal.ts`, `src/gate/run.ts` (gate implementation as of 2026-12-14).
- `docs/reviews/auto-compact-feasibility.md` (2.8% vs 97.2%, 70 compactions, 57,833 steps).

### Installed harnesses

- Gentle-Pi **4.8.0** at `~/.npm-global/lib/node_modules/gentle-pi`: `README.md`, `docs/prompt-budget.md`, `docs/delegated-verification.md`, `docs/native-authority-architecture.md`, `assets/orchestrator.md`, `assets/orchestrator-verification.md`, `assets/orchestrator-delegation.md`, `assets/orchestrator-writer.md`, `assets/agents/gentle-ai-worker.md`, `assets/agents/gentle-ai-verify.md`.
- DeepSeek dsh **0.2.2-rc.1** at `~/.npm-global/lib/node_modules/@deepseek-ai/dsh`: `dsh-compaction-basic/README.md`, `dsh-compaction-tool-result-pruner/README.md`, `dsh-token-meter/README.md`, `dsh-spill-policy/README.md`, `dsh-subagent/README.md`, `dsh-agent-loop/README.md`.
- OpenCode **2.3.0** at `~/.opencode/bin/opencode` (`--version` verified). Docs: `https://opencode.ai/v2/docs/compaction/`, `https://opencode.ai/v2/docs/agents/`, `https://opencode.ai/docs/openapi.json` (accessed 2026-12-14).

### Open-source repos (commit-pinned)

- openai/codex `2cf1fa1e9ed5bbb516d47a21a4c22dd4b23111aa` (2026-12-14): `codex-rs/core/src/compact.rs`, `compact_token_budget.rs`, `compact_retained_tool_outputs.rs`, `codex-rs/core/src/config/mod.rs`, `codex-rs/protocol/src/prompts/base_instructions/default.md`, `codex-rs/prompts/templates/compact/*`.
- All-Hands-AI/OpenHands `4080350d04f4eb2ba379095d3b7b6337a93a1be9` (GUI/app repo). Agent runtime: OpenHands/software-agent-sdk `07323dd5b1dcac3e1ac2b0e69f75ecd9b5913279`: `openhands-sdk/openhands/sdk/context/condenser/*`, `context/view/*`, `event/condenser.py`.
- SWE-agent/SWE-agent `3ea751c087f32b16e039a2233dd6eefecef325d5`: `docs/background/aci.md`, `sweagent/agent/history_processors.py`, `sweagent/agent/reviewer.py`, `config/default.yaml`.
- Aider-AI/aider `5dc9490bb35f9729ef2c95d00a19ccd30c26339c`: `aider/website/docs/repomap.md`, `aider/website/docs/git.md`, `aider/coders/chat_chunks.py`, `aider/website/docs/usage/lint-test.md`.
- cline/cline `df56020eed56a6f375e39f04746968d41d0b4df6`: `sdk/packages/core/src/extensions/context/summarize-conversation.ts`, `compaction-shared.ts`.
- RooCodeInc/Roo-Code `b867ec9145750d0ae1ff7f02d35406e9bf2a0b16`: `src/core/condense/index.ts`, `apps/docs/docs/basic-usage/using-modes.md`, `apps/docs/docs/advanced-usage/context-poisoning.md`.
- langchain-ai/langgraph `5bb7f06ed48dbf032e1d072de27cbcf4f2c6d5a1`: `libs/checkpoint/README.md`, `libs/checkpoint-sqlite/README.md`.
- geekan/MetaGPT `11cdf466d042aece04fc6cfd13b28e1a70341b1f`: `README.md`, `metagpt/roles/role.py`, `metagpt/team.py`.

### Docs-only references

- Claude Code official docs (accessed 2026-12-14): `https://docs.claude.com/en/docs/claude-code/sub-agents.md`, `costs.md`, `context-window.md`, `model-config.md`, `memory.md`, `hooks.md`, `checkpointing.md`.
- Anthropic, "Building effective agents" (2024-12-19), `https://www.anthropic.com/engineering/building-effective-agents`.
- Anthropic, "Effective context engineering for AI agents" (2025-09-29), `https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents`.
- Anthropic prompt caching, `https://docs.claude.com/en/docs/build-with-claude/prompt-caching.md` (accessed 2026-12-14).
- OpenAI prompt caching, `https://developers.openai.com/api/docs/guides/prompt-caching.md` (accessed 2026-12-14).
- DeepSeek context caching, `https://api-docs.deepseek.com/guides/kv_cache` (accessed 2026-12-14).

### Papers

- ReAct, arXiv:2210.03629. Reflexion, arXiv:2303.11366. Self-Refine, arXiv:2303.17651. CodeAct, arXiv:2402.01030. SWE-agent, arXiv:2405.15793. Agentless, arXiv:2407.01489. AgentCoder, arXiv:2312.13010. MemGPT, arXiv:2310.08560. Lost in the Middle, arXiv:2307.03172. LLMLingua, arXiv:2310.05736. SWE-bench, arXiv:2310.06770.

### Caveat on numbers

All token/turn/cost figures from vendors or papers are reported as published, with n and benchmark caveats where known. No figure in this report was produced by running our harness; our harness is not yet runnable end-to-end. Effects in §4 are expected directions to be measured, not measured results.
