# Review consolidada — Local Agent Harness

Fecha: 2026-12-12  
Método: 8 revisiones independientes sobre `docs/design-dossier.md` (FSM, OpenCode V2, portabilidad, seguridad, benchmark, roles/charters, holística y hardware). Todas leyeron el dossier completo; la holística revisó el sistema entero, no un slice. Verificación local read-only del entorno OpenCode/Strata.

---

## Veredicto

**No aprobar el diseño como está escrito.** La dirección es sólida — roles por contexto, contratos con artefactos, single writer, sequential default, evidencia sobre narrativa — pero hay tres promesas load-bearing que no se sostienen:

1. **El FSM no gobierna**: el modelo decide y el plugin valida.
2. **La provenance no es verificable**: el worker puede fabricar el log que el Verifier lee, y el shell no está aislado.
3. **El gate de Direct no existe**: el Orchestrator no puede correrlo ni leerlo, y el Builder se autoaprueba.

Además, el hardware invalida parte del plan: **4×256k y 1M no entran en 32 GB de RAM** con el expert arena; el 1M está out-of-distribution sin YaRN y ya fue OOM-killed; el 4-slot a contextos reales no justifica el default por throughput.

La buena noticia: con los cambios de abajo, el first slice es implementable en semanas. Sin ellos, se construyen charters y un benchmark sobre una base que no puede cumplir lo que promete.

---

## 1. Bloqueantes críticos

| ID | Tema | Evidencia | Fix recomendado | Fuentes |
|---|---|---|---|---|
| **B-01** | El FSM es prosa; el LLM es la autoridad de transición | `fsm_transition` lo llama el Orchestrator; no hay tabla estado/evento/guard; los guards son cualitativos | Driver determinista dueño del estado; el LLM emite decisiones estructuradas; tabla `(from,event,guard,action,to)`; el modelo no llama `fsm_transition` | FSM-01, HOL-C-01 |
| **B-02** | El ledger no existe; hay dos fuentes de verdad | Se referencia en §4.4/§5.5/§8.2/§8.6, sin schema, owner ni storage; el brief lo genera el modelo | Event log append-only con schema; brief renderizado determinísticamente desde un snapshot; Orchestrator stateless | HOL-C-02, FSM-27 |
| **B-03** | La evidencia no es tamper-evident | El worker puede escribir el artifact que el Verifier lee; el commit SHA es HEAD y no hay commits; no hay tree/diff hash | `run_gate`/`run_command` propiedad del harness; artifact store content-addressed; `worktree_hash`, `diff_sha256`, `head_tree_sha`; firma/HMAC; test integrity | HOL-C-03, SEC-LOG-01, OPEN-H-02, ROLES-S-01 |
| **B-04** | Shell y permisos no son enforceables | Shell tiene autoridad de host; `allowed_paths` no aplica a shell; worktree no es sandbox; repo puede inyectar config/AGENTS/skills | Container/VM o repo descartable; home read-only; solo worktree + artifact store; `OPENCODE_DISABLE_PROJECT_CONFIG=1`; config managed; sandbox o bajar explícitamente las garantías | HOL-C-04, SEC-ISO-01, SEC-PI-01, OPEN-C-01 |
| **B-05** | Direct no tiene GATE ni REPAIR; self-approval | Orchestrator no tiene shell/read; no hay estado GATE; el Builder escribe y corre sus propios tests | `TRIAGE → CLARIFY? → BRIEF → BUILD → GATE → (REPAIR_BUILD → GATE)* → DONE/FAIL`; GATE es tool del harness; test integrity; `PROMOTE` a Feature | HOL-H-01, FSM-19, ROLES-I-03 |
| **B-06** | Perfiles de hardware inviables | 4×256k: 10.31 GiB KV + 16.25 GiB arena + 3.5–4 GiB + 2.56 GiB floor ≈ 32.6 GiB > 30.48; 1M sin YaRN, 470 s prefill, OOM-killed; 4-slot real pierde arena | `seq-256k` default; `batch4-64k --batch-mtp` opt-in read-only; `seq-1m` experimental; RAM preflight; supervisor; 64 GB si 4×256k/1M son requisito | HW-H-01, HW-H-02, HW-H-06, HW-H-08 |
| **B-07** | Clarify/benchmark no interpretables | H-only clarify da acceso al oráculo; 6 tareas/1 seed sin poder; gates no ocultos; un solo juez (autor) | Mismo canal `ask_user` + oráculo para todos; pilot = smoke test; gates en container; juez independiente; task matrix; decision rule | EV-01, EV-10, EV-11, EV-18, HOL-H-11, HOL-H-12 |
| **B-08** | Runaway guard inexistente | “Pathological no-progress + extreme spend” sin umbral/acción/dueño; `steps` es un budget fijo escondido | Safety ceiling duro (wall-clock, tokens, GPU-h, transiciones) con kill switch/escalación; no es quality budget; `steps` explícito | FSM-05, HOL-H-08, SEC-COST-01 |
| **B-09** | Nadie integra el patch verificado | Orchestrator no escribe; Builder terminó; Verifier es read-only; `INTEGRATE` no tiene actor | Capacidad `integrator` del harness (aplicar patch + post-merge gate) o Builder aplica el patch verificado y se re-gatea | HOL-H-02, ROLES-R-03 |
| **B-10** | Control plane local expuesto | Proxy 8090 sin auth y bypassea Host check; OpenCode service en 0.0.0.0:49374, `remoteAccepted:true`, password legible por el worker; `webfetch` alcanza loopback | Auth/socket + allowlist en proxy; Strata API key; OpenCode en 127.0.0.1, `remoteAccepted:false`, password rotado, `--auto` bloqueado; sin browser/MCP para workers | SEC-SRV-01, SEC-SRV-03, SEC-PI-03 |

---

## 2. Contradicciones cross-cutting

| # | Contradicción | Secciones | Resolución |
|---|---|---|---|
| 1 | FSM gobierna vs LLM decide | §1.1, §4.1–4.2, §7.2 | Driver determinista; LLM emite decisiones, no transiciones |
| 2 | Single writer vs Cleaner | §2, §3.2, §3.3, Ap. A | Diferir Cleaner; o post-VERIFY con nuevo green log y re-verificación |
| 3 | Verifier read-only vs tests en base commit | Ap. B, §7.4 | `baseline_test_ref` capturado por el harness; probes en copia descartable |
| 4 | Commit SHA provenance vs no commits | §5.4, Ap. A | `worktree_hash`/`diff_sha256`/`head_tree_sha`; scratch commit opcional |
| 5 | Test files immutable vs TDD | §8.4, §1.3.9, Ap. A | Tests existentes inmutables por hash; tests nuevos permitidos; hidden tests fuera |
| 6 | No budgets vs runaway/steps | §1.3.4, §4.3, §7.1 | Safety ceiling separado del quality budget; `steps` documentado |
| 7 | 7 roles vs ceiling 3–4 | §2, §3.2, §1.3.10 | 3–4 roles + modos; condicionales no implementados hasta medir |
| 8 | Orchestrator ciego vs plan/integrate | §3.2, §4.2, §5.2 | Read-only scoped (`ledger_query`, `artifact_read`, `repo_map`) o separar Architect |
| 9 | 4-slot vs single writer/disk/batch | §1.2, §4.6, §7.4 | 4-slot solo read-only fan-out ≤64k; sin parallel writers en v1 |
| 10 | Portable core vs OpenCode-specific state/tools | §11.3, §7.2 | Core neutral; adapter OpenCode thin; estado en driver/ledger |
| 11 | Product benchmark individualities vs same tools | §1.3.7, §8.3 | Product trial vs mechanism experiment; capability envelope común |
| 12 | Clarify solo H vs same initial prompt | §8.3, D-08 | Mismo canal/oráculo; H conserva su política; etiquetar producto vs mecanismo |
| 13 | Non-goal “distributed” vs remote orchestrator | §1.4, D-01 | Reescribir: “single local worker machine + remote model API” |
| 14 | T1/T2/T3 invertido | §3.1, §8.7 | `lead/review/exec`; un solo mapping; test de config |
| 15 | Verdict advisory vs gate | §5.3, Ap. B, §4.2 | `fail` binding; override con aprobación humana; severity→verdict policy |
| 16 | B2 baseline vs inspiración de portabilidad | §8.2, §11.2 | B2 nativo o fuera del pilot; no construir la capa y usarla como baseline neutral |

---

## 3. Lo que se sostiene

- La base de evidencia de §2 es honesta e incluye contra-evidencia (Cognition, Kim et al., Agentless).
- La capa de contratos de §5 es la mejor parte: artefactos por referencia, criterios verbatim, provenance como objetivo.
- Direct-first y sequential default son las decisiones de reducción de riesgo correctas.
- La dirección de roles por contexto, single writer y clean-context Verifier está alineada con la evidencia.
- La lista de open issues es sincera; el problema es que algunos son load-bearing y no pueden quedar como preguntas.

---

## 4. Arquitectura v1 recomendada

### 4.1 Capas

```
core/        roles.yaml, fsm/*.yaml, schemas/*.json, charters/*.md,
             models.yaml, policies/*.yaml          (sin imports de OpenCode)
runtime/     driver determinista, ledger append-only, artifact store,
             run_gate, log provenance, scheduler, sandbox
adapters/    opencode/ (agents, subagent mapping, plugin hooks, permissions)
benchmark/   tasks, gates, oracle, runner, metrics
```

**Regla:** portable core, one adapter, zero portable runtime. El first slice corre en OpenCode; el core se escribe neutral; la adapter interface se extrae después.

### 4.2 Roles v1

| Rol | Tier | Boundary | Output |
|---|---|---|---|
| Orchestrator | lead | Conversación + plan global; sin write/shell; read-only scoped | Decisiones estructuradas + ledger |
| Builder | exec | Write/shell en un task; sin subagents/red | Build handoff |
| Verifier | review | Read-only source + probes; fresh context | Verify handoff |
| Researcher | review | Read-only repo/web | Research handoff |

Modos, no roles nuevos: `architect` (ADR, T1), `cleanup` (Builder post-green, diferido), `structural/security` (`verifier@T1`), `db/ux/systems` (rubric overlay), `test_author`/`plan_review` (high-risk). El catálogo solo lista roles implementados.

### 4.3 FSM

- Driver determinista, local, dueño del estado y del ledger.
- Orchestrator = decision service stateless: recibe un view compacto del ledger y devuelve `TriageDecision`, `PlanDecision`, `RepairDecision`.
- Tabla formal `(from, event, guard, action, to, priority)`.
- Terminales `DONE | FAILED | ABORTED | PAUSED`; `ESCALATE` compuesto con approve/reject/resume; `REPLAN` y `REPRODUCE` reales; mapping `status → transition`.
- `GATE` como estado/tool del harness; `PROMOTE` de Direct a Feature.
- Clarify con `ambiguity_vector` 0–3, target→mínimos, `AWAIT_USER`, timeout, `constraint_epoch`; convergencia, no round cap.
- Safety ceiling separado: wall-clock, tokens, GPU-h, transiciones, no-progress semántico; kill switch/escalación.

### 4.4 Contratos

- Brief/handoff v1.1: `worktree_hash`, `diff_sha256`, `head_tree_sha`, `prior_findings`, `attempt`, `baseline_test_ref`, `blocked_reason`, `command_id`, `timeout_s`, `criterion.verification_method`, `model_resolution`, `permission_profile`.
- `submit_handoff` valida JSON Schema in-session; schema repair con max 1–2; artifact refs como URI (`artifact://id#Lx-Ly`).
- TDD: event timeline de edits/commands; red/green capturados por el harness; base repro por el harness; tests nuevos vs existentes; excepciones aprobadas por el Orchestrator.
- Test integrity: no borrar/skipear/debilitar tests existentes; hidden tests fuera del worktree; cache de gates firmado por `tree_hash + lockfile + toolchain + argv + env`.

### 4.5 Seguridad mínima

- Repo descartable o container/VM con home read-only, solo worktree + artifact store, sin red salvo proxy allowlist.
- `OPENCODE_DISABLE_PROJECT_CONFIG=1`; config managed; no project plugins/skills; MCP deny-by-default; sin browser/desktop MCP para workers.
- Strata y OpenCode en loopback/socket con auth; `remoteAccepted:false`; `--auto` bloqueado; password rotado.
- Egress proxy/redaction antes de DeepSeek; `data_class` por task; repo/web/logs como data, no instrucciones.
- Safety ceiling y revisión humana del diff para high-risk.

### 4.6 Hardware

- Default `seq-256k`: 2.58 GiB KV + 16.25 GiB expert arena + 3.5–4 GiB buffers + 2.56 GiB floor ≈ 24.9 GiB; entra en 30.48 GiB.
- `batch4-64k --batch-mtp` opt-in solo para fan-out read-only; medir aparte.
- `seq-1m` experimental, fuera del first slice; requiere YaRN, `--kv-resident 0`/k8v4, cgroup protegido y needle test.
- 4×256k/1M no entran con 32 GB; 64 GB es la palanca más barata si son requisito.
- Supervisor con health check/restart/resume; estado `MODEL_UNAVAILABLE`; conversation cache explícito (hoy off/0–2.5 GiB, no 8); `/slots` save/restore no habilitado.
- Medir TTFT, prefill, p50/p95 inter-token, end-to-end task time; no basar el default en el 1.4× (confundido por MTP/contexto/expert tier/versión).

### 4.7 Benchmark

- Pilot = smoke test de ingeniería: 24–27 runs; B0/B1/H/H-adv; B2 solo 3 tareas o fuera; 1 seed + 2 seeds en subset.
- Product trial vs mechanism experiment separados. H vs B1 es el comparativo causal; B2 es referencia de producto.
- Mismo canal `ask_user` + oráculo/answer bank + proxy independiente; registrar leakage; H conserva su política.
- Gates en container, hidden tests y evaluator fuera del worktree; `.git` stripped; test infra congelada; existing tests hash-checked; new tests permitidos.
- Juez independiente (humano no autor + LLM externo), ciego a brazo/gates; blinding check; kappa.
- Model/version pinning; cache flush; single slot; environment hash; task calibration; fault injection; decision rule lexicográfica.
- Métricas con fórmula/fuente/ground truth; costo cash/total con sensibilidades; mediana/IQR; no p-values con n=6.

### 4.8 Portabilidad

- Opción D: core portable + OpenCode adapter first; adapter interface después del slice; no portable runtime.
- `models.yaml` con provider/model/version/locality/data_class/capabilities/context/cost/fallbacks; precedencia `constraints > role > tier > default`; un solo registry para catalog/adapter/benchmark.
- Gentle-AI no resuelve model registry; es packaging + workflow + review runtime. Copiar solo el generador es la mitad equivocada.
- B2 no debe mapearse a tiers sin documentar que se modifica; si se construye una capa Gentle-AI-style, B2 deja de ser baseline neutral.

---

## 5. Qué cambia en el dossier

- §1.1: “harness on OpenCode V2” → “portable core + OpenCode V2 reference adapter”.
- §1.4: reescribir non-goal “distributed”; aclarar single local worker + remote model API.
- §3.1: `lead/review/exec`; model registry con capability/locality/data_class.
- §3.2: 4 roles + modos; catálogo solo con roles implementados; Architect/Cleaner/Auditor diferidos o modos.
- §4: tabla de transiciones; driver/ledger; GATE; ESCALATE compuesto; clarify vector; safety ceiling; perfil de hardware como config de sesión.
- §5: campos faltantes; status→transition; schema repair; artifact lifecycle; log provenance; TDD timeline; test integrity.
- §6: repair modes; precedencia; producción diff review; verdict binding; quitar “T1” del charter; skills core.
- §7: driver + OpenCode adapter; `run_gate`; sandbox; managed config; standalone server; worktree limits; supervisor.
- §8: pilot smoke test; clarify parity/oracle; gates fuera; juez independiente; model pinning; cost model; decision rule.
- §11: decisión D; core/adapter/runtime; model registry; support matrix; adapter interface después del slice.

---

## 6. Secuencia de implementación

**Fase -1 — Hardening + spikes (2–4 días).** Cerrar control plane local; managed config; `OPENCODE_DISABLE_PROJECT_CONFIG=1`; spike de `run_gate`/log capture con un subagent real; tabla FSM; model registry; hardware preflight y re-medición seq/batch.

**Fase 0 — Core.** `roles.yaml`, `fsm/*.yaml`, `schemas/*.json`, `charters/*.md`, `models.yaml`; driver determinista + ledger append-only; sin imports de OpenCode.

**Fase 1 — OpenCode adapter + Direct.** Generar agentes; permissions; `run_gate`; un Direct task end-to-end con GATE y evidencia.

**Fase 2 — Feature.** Verifier, TDD timeline, test integrity, repair mode, integración; re-gate post-merge.

**Fase 3 — Benchmark smoke.** B0/B1/H, 1 Direct + 1 Feature, 2 seeds; instrumentación; decision rule; independent judge.

**Fase 4 — Product trial / confirmatorio.** 24–30 tareas, H vs B1 + B0; roles/lenses adicionales; segundo adapter solo si hay necesidad real.

**Diferir:** 4×256k, 1M, disk restore, Cleaner/Architect/Auditor como roles, portable runtime, cross-harness.

---

## 7. Decisiones que necesitan tu input

1. **Roles:** ¿4 roles + modos (recomendado) o mantener 7 roles con charters completos?
2. **Clarify en benchmark:** ¿mismo canal `ask_user` + oráculo para todos (recomendado), o H-only y etiquetar “H + human oracle”?
3. **Presupuesto:** ¿safety ceiling duro sin quality budget (recomendado), o autonomía sin control?
4. **Hardware:** ¿`seq-256k` default (recomendado) o invertir en 64 GB para 4×256k/1M?
5. **Portabilidad:** ¿core portable + OpenCode adapter first (recomendado), o runtime portable desde el día uno?
6. **Alcance del first slice:** ¿Direct+Feature con 3–4 roles, o intentar los 7 roles?

---

## 8. Fuentes de las revisiones

- **FSM/orquestación:** FSM-01…FSM-28; veredicto: no implementable como statechart; 5 P0.
- **OpenCode V2:** C-01/C-02, H-01…H-09; veredicto: viable con híbrido plugin-first, single writer, sin worktree por writer.
- **Portabilidad:** C-01/C-02, H-01…H-07; veredicto: D, core portable + adapter first; model registry y evidence CLI.
- **Seguridad:** R/ PI/ISO/LOG/ART/SRV/COST/SC/OBS/BENCH; veredicto: no seguro para repo real; condiciones mínimas.
- **Benchmark:** EV-01…EV-28; veredicto: pilot no rankea; smoke test y protocolo propuesto.
- **Roles/charters:** R/C/S/K/I; veredicto: 4 roles + modos; charters v0.4, no prompts finales.
- **Holística:** C-01…C-04, H-01…H-23, P-01…P-08; veredicto: no aprobar; driver+ledger como core.
- **Hardware:** H-01…H-17; veredicto: seq-256k justificado, 4×256k/1M no; 64 GB si son requisito.
