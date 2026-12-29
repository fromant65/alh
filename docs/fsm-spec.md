# FSM specification v0.1

> **Estado: histórica — superseded por D-30/D-31.** El FSM/driver externo ya
> no se ejecuta (retirado en dev-0043, `205de63`). Se conserva como
> referencia histórica; arquitectura vigente en `docs/NEXT-SESSION.md` y
> `docs/OPEN-DECISIONS.md` (D-30/D-31).

Estado: draft para implementar el driver.  
Alcance del first slice: **Direct + Feature + Bugfix**. Auto-compact sin children: **milestone 1.5**, al final de fase 1. Children/parallel: fase 2. Research/Review-only y Operate quedan fuera.  
Principios: el **driver** es dueño del estado y de la transición; el Orchestrator (LLM) emite decisiones estructuradas, nunca estados destino. El estado vive en un ledger append-only; `ctx.storage` es solo cache. Eventos en queue, run-to-completion, single-threaded dispatcher.

---

## 1. Estados

| Estado | Tipo | Propósito | Dueño |
|---|---|---|---|
| `INTAKE` | simple | Normalizar request, constraints, IDs, ambigüedad inicial | Driver |
| `TRIAGE` | simple | Decidir `solo|orchestrated`, task class, riesgo, roles requeridos, profile | Orchestrator + Driver |
| `PROFILE` | simple | Verificar que el perfil de inferencia actual sirve para la tarea | Driver |
| `PROFILE_SWITCH` | simple | Restart de Strata/modelo a 1M/P4/fallback; sin workers activos | Scheduler |
| `CLARIFY` | compuesto | Preguntas adaptativas hasta convergencia | Orchestrator + Driver |
| `AWAIT_USER` | leaf | Esperando respuesta del usuario | Driver |
| `PLAN` | simple | Producir/actualizar task graph, acceptance, roles | Orchestrator + Driver |
| `DESIGN` | simple | ADR/diseño read-only si se requiere | Architect |
| `ADVISORY` | simple | Tarea read-only del plan (`researcher`/`architect`): handoff como artifact, sin gate/verify/landing | Researcher/Architect |
| `DISPATCH` | simple | Elegir próxima tarea ready, lease de worker, componer brief | Driver |
| `REPRODUCE` | simple | Bugfix: test de reproducción falla en base commit | Builder + harness |
| `BUILD` | simple | Builder ejecuta (`build|repair|cleanup`) y devuelve handoff | Builder |
| `GATE` | simple | Gate determinista del harness: tests/build/lint/seal | Harness |
| `VERIFY` | simple | Verifier clean-context: criterios, diff, test quality | Verifier |
| `REPAIR` | simple | Construir repair brief con findings; máx 2 ciclos | Driver |
| `INTEGRATE` | compuesto | Landear árbol verificado: lock de proyecto, apply, post-merge gate | LandingController |
| `REPLAN` | simple | Revisar plan tras stall/nueva info; máx 2 | Orchestrator + Driver |
| `BLOCKED` | simple | Bloqueo estructurado con `blocked_reason` | Worker/Verifier |
| `SCHEMA_REPAIR` | simple | Re-dispatch con schema exemplar; máx 2 | Driver |
| `INFRA_RETRY` | simple | Timeout/outage/worker lost; retry/backoff | Driver |
| `ESCALATE` | compuesto | Aprobación humana | Driver |
| `AWAIT_HUMAN` | leaf | Esperando approve/reject/resume | Driver |
| `PAUSED` | simple | Pausa resumible (usuario/offline/infra) | Driver |
| `DONE` | terminal | Tarea/run completado con evidencia | Driver |
| `FAILED` | terminal | Fallo no recuperable | Driver |
| `ABORTED` | terminal | Abort del usuario | Driver |
| `ABORTED_SAFETY` | terminal | Safety breaker | Driver |

Phase 2 (no en first slice): `COMPACT_CANDIDATE`, `AWAIT_CHILDREN`, `COMPACT_REQUESTED`, `COMPACTING`, `COMPACTED`, `HANDOFF_QUEUED`, `RESUMING`, `COMPACT_FAILED`.

---

## 2. Eventos

### Entrada / control

`run_start`, `user_message`, `user_abort`, `user_pause`, `user_resume`, `user_override`, `constraint_override`, `safety_trip`, `run_finished`.

### Triage / profile

`triage_decision`, `triage_invalid`, `triage_revise`, `profile_ok`, `profile_mismatch`, `profile_ready`, `profile_failed`.

### Clarify

`clarify_needed`, `clarify_question`, `clarify_answer`, `clarify_timeout`, `clarify_converged`, `clarify_user_stop`, `no_progress`.

### Plan / design

`plan_ready`, `plan_invalid`, `unresolved_blocker`, `design_required`, `design_ready`, `design_blocked`, `replan_requested`, `replan_ready`, `replan_exhausted`.

### Execution

`task_ready`, `no_task_ready`, `brief_invalid`, `dispatch`, `reproduced`, `not_reproduced`, `worker_handoff`, `handoff_invalid`, `worker_timeout`, `worker_lost`.

### Gate / verify

`gate_pass`, `gate_fail`, `gate_error`, `verify_pass`, `verify_fail`, `verify_blocked`, `stale_work`.

### Repair / integrate

`repair_ready`, `repair_exhausted`, `integrate_ok`, `integrate_conflict`, `post_gate_fail`.

### Exception / human

`blocked`, `schema_fixed`, `schema_exhausted`, `infra_ready`, `infra_exhausted`, `human_approved`, `human_rejected`, `human_timeout`, `transition_limit`.

Phase 2: `compact_requested`, `compact_started`, `compact_ended`, `compact_failed`, `handoff_queued`, `handoff_delivered`, `child_report`, `child_timeout`.

---

## 3. Transition table

Prioridad de guards cuando compiten: `safety > user_abort > infra > schema_invalid > blocked > failure > success > default`. Cada transición es determinística para un `(state, event, guard)`.

### 3.1 Intake, triage, profile

| ID | From | Event | Guard | Action | To |
|---|---|---|---|---|---|
| T-01 | `INTAKE` | `run_start` | — | Crear run/task IDs; extraer constraints verbatim; proponer ambiguity target | `TRIAGE` |
| T-02 | `INTAKE` | `user_abort` | — | Cerrar run; ledger | `ABORTED` |
| T-03 | `TRIAGE` | `triage_decision` | `decision_schema_valid` | Registrar mode/task_class/risk/roles/profile | `PROFILE` |
| T-04 | `TRIAGE` | `triage_invalid` | `schema_repair_ok` | Pedir re-decisión con schema exemplar | `SCHEMA_REPAIR` |
| T-05 | `PROFILE` | `profile_ok` | `profile_matches_task` | Registrar profile; decidir clarify | `CLARIFY` si `ambiguity_target>high_floor`, si no `PLAN` |
| T-06 | `PROFILE` | `profile_mismatch` | `no_active_workers` | Solicitar switch al scheduler | `PROFILE_SWITCH` |
| T-07 | `PROFILE_SWITCH` | `profile_ready` | `props_match(n_ctx,slots)` | Registrar perfil efectivo; actualizar adapter | `PLAN` |
| T-08 | `PROFILE_SWITCH` | `profile_failed` | `switch_attempts<2` | Reintentar o pedir perfil alternativo | `PROFILE` |
| T-09 | `PROFILE_SWITCH` | `profile_failed` | `switch_attempts>=2` | Escalar con diagnóstico | `ESCALATE` |
| T-10 | `PROFILE` | `triage_revise` | `clarify_changed_scope` | Re-triage | `TRIAGE` |

### 3.2 Clarify

| ID | From | Event | Guard | Action | To |
|---|---|---|---|---|---|
| C-01 | `CLARIFY` | `clarify_needed` | `target_not_met` | Preguntar batch ≤3 con default+impacto | `AWAIT_USER` |
| C-02 | `CLARIFY` | `clarify_converged` | `all_blocking_minima_met` | Registrar vector/assumptions | `PLAN` |
| C-03 | `AWAIT_USER` | `clarify_answer` | `answer_valid` | Actualizar `ambiguity_vector`; `constraint_epoch++` | `CLARIFY` |
| C-04 | `AWAIT_USER` | `clarify_timeout` | `target=high` | Registrar assumptions; avisar | `PLAN` |
| C-05 | `AWAIT_USER` | `clarify_timeout` | `target=low` | Pausar | `PAUSED` |
| C-06 | `AWAIT_USER` | `clarify_user_stop` | — | Registrar assumptions | `PLAN` |
| C-07 | `CLARIFY` | `no_progress` | `2 rounds sin cambio de vector` | Cerrar con assumptions o escalar | `PLAN` / `ESCALATE` |
| C-08 | `CLARIFY` | `user_override` | `new_target` | Actualizar target; epoch++ | `CLARIFY` |
| C-09 | `AWAIT_USER` | `user_abort` | — | Cerrar | `ABORTED` |

### 3.3 Plan, design, replan

| ID | From | Event | Guard | Action | To |
|---|---|---|---|---|---|
| P-01 | `PLAN` | `plan_ready` | `schema_valid && deps_ok` | Persistir task graph; calcular ready set | `DISPATCH` |
| P-02 | `PLAN` | `plan_ready` | `design_required` | Crear design task | `DESIGN` |
| P-03 | `PLAN` | `plan_invalid` | `schema_repair_ok` | Re-dispatch con exemplar | `SCHEMA_REPAIR` |
| P-04 | `PLAN` | `unresolved_blocker` | — | Escalar o clarificar | `CLARIFY` / `ESCALATE` |
| P-05 | `DESIGN` | `design_ready` | `adr_valid` | Actualizar plan/brief; re-plan | `PLAN` |
| P-06 | `DESIGN` | `design_blocked` | `reason=ambiguity` | Clarificar | `CLARIFY` |
| P-07 | `DESIGN` | `design_blocked` | `reason=architecture` | Escalar | `ESCALATE` |
| P-08 | `PLAN` | `replan_requested` | `replan_counter<2` | Construir delta de plan | `REPLAN` |
| P-09 | `REPLAN` | `replan_ready` | `schema_valid` | Reemplazar plan; incrementar replan | `PLAN` |
| P-10 | `REPLAN` | `replan_exhausted` | `replan_counter>=2` | Escalar | `ESCALATE` |

### 3.4 Dispatch, reproduce, build

| ID | From | Event | Guard | Action | To |
|---|---|---|---|---|---|
| D-01 | `DISPATCH` | `task_ready` | `deps_ok && role_tier_ok && profile_ok` (excluye roles advisory) | Lease worker; render brief; idempotency key | `BUILD` |
| D-02 | `DISPATCH` | `task_ready` | `task_class=bugfix && !reproduced` (excluye roles advisory) | Crear repro task | `REPRODUCE` |
| D-18 | `DISPATCH` | `task_ready` | `task_advisory_ready` (`role=researcher|architect` + ready/deps/role_tier/profile) | Render brief read-only; ejecutar researcher/architect | `ADVISORY` |
| D-03 | `DISPATCH` | `no_task_ready` | `all_tasks_done` | Integrar/cerrar | `INTEGRATE` / `DONE` |
| D-04 | `DISPATCH` | `no_task_ready` | `blocked` | Rutear bloqueo | `BLOCKED` |
| D-05 | `DISPATCH` | `brief_invalid` | `schema_repair_ok` | Re-render con exemplar | `SCHEMA_REPAIR` |
| D-06 | `REPRODUCE` | `reproduced` | `repro_test_fails_on_base` | Adjuntar repro; volver a dispatch | `DISPATCH` |
| D-07 | `REPRODUCE` | `not_reproduced` | `attempts<2` | Reintentar con más evidencia | `REPRODUCE` |
| D-08 | `REPRODUCE` | `not_reproduced` | `attempts>=2` | Clarificar o escalar | `CLARIFY` / `ESCALATE` |
| D-09 | `BUILD` | `worker_handoff` | `status=done && schema_valid` | Sellar gate; registrar handoff | `GATE` |
| D-10 | `BUILD` | `worker_handoff` | `status=blocked` | Registrar `blocked_reason` | `BLOCKED` |
| D-11 | `BUILD` | `worker_handoff` | `status=failed && repair_ok` | Preparar repair | `REPAIR` |
| D-12 | `BUILD` | `worker_handoff` | `status=failed && !repair_ok` | Escalar | `ESCALATE` |
| D-13 | `BUILD` | `handoff_invalid` | `handoff_invalid_count<2` | Re-pedir schema; no transición | `BUILD` |
| D-14 | `BUILD` | `handoff_invalid` | `handoff_invalid_count>=2` | Escalar | `ESCALATE` |
| D-15 | `BUILD` | `worker_timeout` / `worker_lost` | `infra_retry_ok` | Backoff; re-dispatch | `INFRA_RETRY` |
| D-16 | `BUILD` | `user_abort` | — | Abortar | `ABORTED` |
| D-17 | `BUILD` | `safety_trip` | — | Safety stop | `ABORTED_SAFETY` |
| A-01 | `ADVISORY` | `worker_handoff` | `handoff_done_valid` | Guardar handoff como artifact; volver a dispatch | `DISPATCH` |
| A-02 | `ADVISORY` | `handoff_invalid` | `handoff_invalid_count<2` | Re-pedir schema (mismo estado) | `ADVISORY` |
| A-03 | `ADVISORY` | `handoff_invalid` | `handoff_invalid_count>=2` | Escalar | `ESCALATE` |

Las tareas read-only (`researcher`/`architect`) del plan no pasan por `REPRODUCE`, `BUILD`, `GATE`, `VERIFY` ni `INTEGRATE`/landing: `D-18` las lleva a `ADVISORY`, `A-01` vuelve a `DISPATCH` y el loop cierra por `D-03b` cuando no quedan tareas. Su handoff queda como artifact y se pasa como `artifacts` a las tareas dependientes directas.

### 3.5 Gate, verify, repair

| ID | From | Event | Guard | Action | To |
|---|---|---|---|---|---|
| G-01 | `GATE` | `gate_pass` | `test_integrity && tree_match` | Sellar log; registrar evidencia | `VERIFY` si orchestrated; `INTEGRATE` si solo |
| G-02 | `GATE` | `gate_fail` | `repair_ok` | Adjuntar findings; repair | `REPAIR` |
| G-03 | `GATE` | `gate_fail` | `!repair_ok` | Escalar | `ESCALATE` |
| G-04 | `GATE` | `gate_error` | `infra_retry_ok` | Retry/backoff | `INFRA_RETRY` |
| G-05 | `VERIFY` | `verify_pass` | `no_blocking_findings && criteria_met` | Registrar verdict | `INTEGRATE` |
| G-06 | `VERIFY` | `verify_fail` | `repair_ok` | Adjuntar findings; repair | `REPAIR` |
| G-07 | `VERIFY` | `verify_fail` | `!repair_ok` | Escalar | `ESCALATE` |
| G-08 | `VERIFY` | `verify_blocked` | `reason=environment` | Infra retry | `INFRA_RETRY` |
| G-09 | `VERIFY` | `verify_blocked` | `reason=ambiguity` | Clarificar | `CLARIFY` |
| G-10 | `VERIFY` | `stale_work` | `constraint_epoch_mismatch` | Replan | `REPLAN` |
| G-11 | `REPAIR` | `repair_ready` | `repair_counter<2` | Construir brief con `prior_findings` | `BUILD` |
| G-12 | `REPAIR` | `repair_exhausted` | `repair_counter>=2` | Escalar | `ESCALATE` |

#### 3.5.1 Protocolo repair/verify (R1–R6)

- **R1 — Un solo batch de blockers.** En `gate_fail`/`verify_fail`, el driver arma **un** repair brief con todos los blockers y su evidencia; nunca un repair por finding.
- **R2 — Repair por batch.** `REPAIR` corrige el batch completo. Sin expansión de scope.
- **R3 — Recheck blocker-scoped.** El recheck (gate o verify) cubre solo los blockers reportados y sus regresiones directas. Un finding nuevo durante el recheck se registra como advisory o como nueva task; no extiende el mismo ciclo de repair.
- **R4 — Reproducción en baseline.** Un finding es blocker solo si reproduce en el base commit o es una regresión nueva. Una falla preexistente es advisory salvo que la tarea la cambie explícitamente.
- **R5 — Known base failures.** `known_base_failures` viaja en el brief; el Verifier no reporta esos fallos como blockers.
- **R6 — Probes independientes.** Para bugfix y tareas high-risk, el Verifier deriva probes de los acceptance criteria y corre el comando exacto de falla del usuario cuando el brief lo provee.

### 3.6 Integrate, done, exceptions

| ID | From | Event | Guard | Action | To |
|---|---|---|---|---|---|
| I-01 | `INTEGRATE` | `integrate_ok` | `landing_ok && post_gate_pass` | Commit/merge; sellar; registrar `landed_commit` | `DISPATCH` si quedan tasks; `DONE` si no |
| I-02 | `INTEGRATE` | `integrate_conflict` | `repair_ok` | Reparar conflicto | `REPAIR` |
| I-03 | `INTEGRATE` | `integrate_conflict` | `!repair_ok` | Escalar/replan | `ESCALATE` / `REPLAN` |
| I-04 | `INTEGRATE` | `post_gate_fail` | `repair_ok` | Repair | `REPAIR` |
| I-05 | `INTEGRATE` | `post_gate_fail` | `!repair_ok` | Escalar | `ESCALATE` |
| X-01 | `BLOCKED` | `blocked` | `reason=ambiguity` | Clarificar | `CLARIFY` |
| X-02 | `BLOCKED` | `blocked` | `reason=brief/artifact` | Re-dispatch/replan | `DISPATCH` / `REPLAN` |
| X-03 | `BLOCKED` | `blocked` | `reason=architecture` | Design/replan | `DESIGN` / `REPLAN` |
| X-04 | `BLOCKED` | `blocked` | `reason=environment/permission` | Infra retry o escalar | `INFRA_RETRY` / `ESCALATE` |
| X-05 | `BLOCKED` | `blocked` | `reason=dependency/scope` | Replan | `REPLAN` |
| X-06 | `SCHEMA_REPAIR` | `schema_fixed` | — | Volver al origen (history) | `origin` |
| X-07 | `SCHEMA_REPAIR` | `schema_exhausted` | — | Escalar | `ESCALATE` |
| X-08 | `INFRA_RETRY` | `infra_ready` | — | Volver al origen (history) | `origin` |
| X-09 | `INFRA_RETRY` | `infra_exhausted` | — | Pausar/fallar | `PAUSED` / `FAILED` |
| X-10 | `ESCALATE/AWAIT_HUMAN` | `human_approved` | `approval_scope` | Resume/integrate/done | `INTEGRATE` / `DONE` / `REPLAN` |
| X-11 | `ESCALATE/AWAIT_HUMAN` | `human_rejected` | — | Replan/fallar/abortar | `REPLAN` / `FAILED` / `ABORTED` |
| X-12 | `ESCALATE/AWAIT_HUMAN` | `human_timeout` | — | Pausar | `PAUSED` |
| X-13 | `PAUSED` | `user_resume` | — | Volver al estado previo | `origin` |
| X-14 | `PAUSED` | `user_abort` | — | Abortar | `ABORTED` |
| X-15 | `DONE/FAILED/ABORTED/ABORTED_SAFETY` | `run_finished` | — | Cerrar ledger | terminal |
| X-16 | `BLOCKED` | `blocked` | `reason=human_decision` | Escalar con la pregunta y las opciones cerradas de `interaction_required` | `ESCALATE` |

#### 3.6.1 Human decision

- `BLOCKED` con `blocked_reason=human_decision` → `ESCALATE`/`AWAIT_HUMAN` con la pregunta y las opciones cerradas de `interaction_required`; nunca `CLARIFY` (X-16).
- Un worker o el Verifier usa `human_decision` solo para una elección que el harness no puede tomar desde el spec: tradeoff de producto, aprobación o preferencia del usuario. Los bloqueos técnicos conservan su `blocked_reason` (`brief`, `ambiguity`, `architecture`, `environment`, `permission`, `dependency`, `scope`, `test_integrity`).

### 3.7 Global transitions

| ID | From | Event | Guard | Action | To |
|---|---|---|---|---|---|
| Z-01 | cualquier estado no terminal | `safety_trip` | — | Snapshot, ledger, stop | `ABORTED_SAFETY` |
| Z-02 | cualquier estado no terminal | `user_abort` | — | Cancelar workers; ledger | `ABORTED` |
| Z-03 | cualquier estado no terminal | `user_pause` | `no_critical_write` | Checkpoint; pausar | `PAUSED` |
| Z-04 | cualquier estado con trabajo activo | `constraint_override` | `epoch++` | Marcar trabajo stale | `REPLAN` / `CLARIFY` |
| Z-05 | cualquier estado | `transition_limit` | `transitions>=40` | Safety stop | `ABORTED_SAFETY` |

---

## 4. Guards

### 4.1 Estructurales

- `decision_schema_valid`, `schema_valid`, `brief_valid`, `handoff_valid`, `adr_valid`.
- `task_advisory_ready`: `task.role` es `researcher` o `architect` y `ready`, `deps_ok`, `role_tier_ok` y `profile_ok` son true; `task_ready` (D-01) y `task_bugfix_unreproduced` (D-02) excluyen esos roles.
- `deps_ok`: todas las dependencias de la tarea están `done`.
- `role_tier_ok`: rol asignado existe y su tier coincide con el registry.
- `profile_matches_task`: perfil activo (1M/P4; `seq-256k` solo como fallback externo/degradado) cumple el brief.
- `no_active_workers`: no hay worker lease activo.
- `landing_lock`: el proyecto tiene el lock de integración.
- `landing_tree_match`: el árbol landeado conserva el `tree_hash` verificado.
- `landing_ok`: apply/merge completado y `landed_commit` registrado.
- `test_integrity`: tests existentes no modificados/borrados/skipeados; nuevos permitidos.
- `tree_match`: `tree_hash`/`test_files_hash` del gate coinciden con el árbol final.
- `post_gate_pass`: gate post-merge pasó.
- `criteria_met`: todos los acceptance criteria `pass` o `untested` con waiver aprobado.
- `no_blocking_findings`: ningún finding `blocker`/`critical` abierto.
- `residual_risk_ok`: riesgo residual aceptado o waiver.
- `constraint_epoch_mismatch`: el trabajo se hizo contra un epoch viejo.

### 4.2 Contadores

- `repair_ok`: `repair_counter < 2`.
- `replan_ok`: `replan_counter < 2`.
- `schema_repair_ok`: `schema_repair_counter < 2`.
- `handoff_invalid_count < 2`.
- `infra_retry_ok`: `infra_retry_counter < 3`.
- `switch_attempts < 2`.
- `transitions < 40`.

### 4.3 Progreso

- `no_progress`: `criteria_delta=0 && failing_tests_delta=0 && new_evidence=0` durante 2 ciclos.
- `same_failure_signature`: misma firma canónica 2 veces (normalizar timings/paths/pointers).
- `stall_counter >= 2` → `REPLAN`/`ESCALATE`.

### 4.4 Riesgo / safety

- `risk=high` requiere Verifier/T1 audit o human gate.
- `safety_trip`: wall-clock/tokens/GPU/transition ceiling o runaway.
- `no_critical_write`: no pausar en medio de un write/commit.

---

## 5. Acciones

- `ledger.append(event, state_before, state_after, guard, actor, cost)`.
- `artifact.write(path, bytes, sha256)`; store fuera del worktree.
- `brief.render(task)`, `handoff.validate(schema)`.
- `worker.dispatch(role, brief, idempotency_key)`.
- `gate.run(command_id)`; `seal.log(tree_hash, test_files_hash, log_sha256)`.
- `verifier.dispatch(brief, evidence_refs)`.
- `landing.acquire(project_id)`, `landing.enqueue(project_id)`, `landing.apply(tree_hash)`, `landing.release()`.
- `gate.cache.get(tree_hash)`, `gate.cache.put(tree_hash, seal_ref)`.
- `post_gate.run()`; `landed_commit` record.
- `profile.switch(profile)`, `profile.validate(props/metrics)`.
- `user.ask(question_batch)`, `human.escalate(payload)`.
- `worker.cancel(lease)`, `worker.checkpoint()`.
- `safety.stop(reason)`.
- `compaction.request()` (phase 2).

---

## 6. Counters and precedence

| Counter | Max | Increment | Reset |
|---|---:|---|---|
| `repair` | 2 | Entrar a `REPAIR` | Nunca por `REPLAN`/`CLARIFY` |
| `verify` | 3 | Entrar a `VERIFY` | Por tarea (al iniciar cada tarea) |
| `replan` | 2 | Entrar a `REPLAN` | Nunca |
| `schema_repair` | 2 | Entrar a `SCHEMA_REPAIR` | Nunca |
| `handoff_invalid` | 2 | Handoff inválido | Nunca |
| `infra_retry` | 3 | Entrar a `INFRA_RETRY` | Nunca |
| `stall` | 2 | Ciclo sin progreso | Se resetea solo con progreso medible |
| `transitions` | 40 | Cada transición | Nunca |

`repair` y `verify` son **ceilings**, no pasos a agotar: un ciclo es un batch de blockers (R1–R2) y el recheck es blocker-scoped (R3). Un finding nuevo no abre otro ciclo ni extiende el actual; se registra como advisory o nueva task. Los máximos numéricos no cambian. D-24: el tope de `verify` (3) es **por tarea**; el contador se reinicia al iniciar cada tarea y excederlo en una tarea falla cerrado antes de entrar a `VERIFY`. Los demás contadores siguen siendo run-global (sin reset por replan/clarify).

Precedencia de terminación: `safety > risk > no_progress > same_signature > counters > success`. Cuando un guard de contador se agota → `ESCALATE`/`FAILED`; nunca `DONE`.

---

## 7. Template matrix

| Estado | Direct | Feature | Bugfix |
|---|---|---|---|
| `INTAKE` | required | required | required |
| `TRIAGE` | required | required | required |
| `PROFILE` | required | required | required |
| `CLARIFY` | optional | optional | optional |
| `PLAN` | required (minimal) | required | required |
| `DESIGN` | no | optional | optional |
| `ADVISORY` | no | si el plan incluye `researcher`/`architect` | si el plan incluye `researcher`/`architect` |
| `DISPATCH` | required | required | required |
| `REPRODUCE` | no | no | **required** |
| `BUILD` | required | required | required |
| `GATE` | required | required | required |
| `VERIFY` | promoted if `risk=high`; `critical` → `ESCALATE`; else no | required | required |
| `REPAIR` | if gate fails | if gate/verify fails | if gate/verify fails |
| `INTEGRATE` | **required** | required | required |
| `DONE` | required | required | required |

Direct: `TRIAGE → PROFILE → CLARIFY? → PLAN(minimal) → DISPATCH → BUILD → GATE → REPAIR? → INTEGRATE → DONE/FAILED`. No Verifier salvo high-risk. El `INTEGRATE` de Direct es el landing determinista del árbol verificado; el Gate se reutiliza por `tree_hash` si el árbol no cambió.

Feature: `... → BUILD → GATE → VERIFY → INTEGRATE → DISPATCH(next) → DONE`. `INTEGRATE` es por tarea verificada, serializado por el LandingController.

Bugfix: como Feature + `REPRODUCE` antes de `BUILD`; el Builder escribe el repro test, el harness lo corre en un worktree limpio sobre `base_commit` y sella el red log. El test debe fallar por comportamiento, no por compile/setup.

---

## 8. Decision service contracts

El Orchestrator no emite estados. Emite:

- `TriageDecision { mode, task_class, risk, required_roles, profile, ambiguity_target, reasons }`
- `PlanDecision { tasks[], deps, acceptance, role, design_required, profile }`
- `RepairDecision { task_id, prior_findings, strategy, scope }`
- `IntegrateDecision { task_ids, artifacts, post_gate }`
- `ProfileDecision { profile, reason }`
- `ClarifyDecision { target, questions[], assumptions }`

El driver valida schema y guards, calcula `to`, ejecuta la acción y escribe el ledger. Un decision inválido → `SCHEMA_REPAIR`, no transición.

---

## 9. Persistence and replay

`events.jsonl` por run:

```json
{"seq":1,"ts":"...","run_id":"...","task_id":"...","event":"run_start","state_before":"INTAKE","state_after":"TRIAGE","guard":"-","actor":"driver","payload":{},"cost":{}}
```

- Replay desde `seq=0` reconstruye el estado.
- Idempotency keys: `dispatch:{run}:{task}:{attempt}`, `gate:{run}:{task}:{attempt}`, `compact:{run}:{task}:{attempt}`, `handoff:{run}:{task}:{attempt}`.
- Crash recovery: replay + reconciliar con `session.compaction.ended`/`session.execution.*` (phase 2) y con el artifact store.
- `constraint_epoch` en ledger y brief; trabajo stale se rechaza.

---

## 10. Profile controller

`PROFILE` es un **gate pre-task**, no un template state:

1. `TRIAGE`/`PLAN` emite `ProfileDecision` (1M/P4; `seq-256k` es un perfil manual/externo, no una opción del harness).
2. Driver verifica perfil actual (`/props`, `/metrics`).
3. Si coincide → `PLAN`.
4. Si no → `PROFILE_SWITCH`; requiere `no_active_workers`; scheduler reinicia; valida `n_ctx`/`slots`; actualiza `limit.context` del adapter; vuelve a `PROFILE`.
5. `1M` exige `parallel=1`; `P4` exige 256k/4 y VRAM libre. Si el switch falla, el controller **conserva el perfil ya cargado**. Si ese perfil cumple los mínimos de la tarea (contexto/slots/tools), registra la annotation `profile_degraded` (ledger/telemetría, no evento) y sigue; si no, `PAUSED`/`ESCALATE`. No reinicia a `seq-256k` dentro del harness; ese perfil es un fallback manual/externo del operador.

---

## 10.1 Landing controller (B)

`INTEGRATE` es un composite con `LANDING_QUEUED → LANDING_APPLY → LANDING_GATE → done`.

- **Lock/queue por proyecto:** un landing a la vez; las sesiones paralelas esperan en `LANDING_QUEUED`. El lock se libera al terminar el gate.
- **Apply:** aplica el árbol/patch verificado al branch/worktree de integración. En Direct es un cherry-pick/commit del único árbol; en Feature es el patch de la tarea verificada.
- **Gate cache:** si el `tree_hash` landeado coincide con el verificado, se reutiliza el log sellado; si cambió (rebase/merge), corre `post_gate`.
- **Conflictos:** `integrate_conflict` → `REPAIR`/`ESCALATE`; nunca merge silencioso.
- **Evidencia:** `landing_ok`, `landed_commit`, `tree_hash`, `gate_ref`; `DONE` exige `landing_ok`.

---

## 10.2 Escalation contract

`ESCALATE` es compuesto: `AWAIT_HUMAN` con payload, TTL y resume.

```json
{
  "escalation_id": "esc_...",
  "run_id": "...",
  "task_id": "...",
  "reason": "irreversible|security|ambiguity|repeated_failure|constraint_conflict|permission|safety",
  "summary": "<=2000 characters",
  "evidence_refs": ["artifact://..."],
  "options": ["approve", "reject", "resume", "abort"],
  "risk": "low|medium|high|critical",
  "expires_at": "...",
  "resume_state": "BUILD|VERIFY|...",
  "constraint_epoch": 3
}
```

- TTL por reason: security/destructive 1 h; ambiguity/repeated_failure 24 h; configurable.
- Si el origen es `blocked_reason=human_decision`, el payload incluye `interaction_required` (pregunta, opciones cerradas y `recommended_id` si existe) y conserva `options` como verbos de control (`approve`/`reject`/`resume`/`abort`) (§3.6.1).
- Timeout → `PAUSED`; nunca auto-approve.
- `human_approved`/`human_rejected` con `scope: once|task|run`, reason y `resume_state`; ledger.
- Al resumir, revalidar `constraint_epoch`, `tree_hash` y estado del repo; si cambió → `REPLAN`.
- Irreversible/security: humano. Riesgo semántico alto: auditoría T1 automática; el humano no reemplaza el review, autoriza.

---

## 10.3 Pause/resume contract

`PAUSED` es un history state resumible, no un terminal.

- Persistir: `paused_from`, `resume_state`, `constraint_epoch`, `task_id`, `attempt`, `profile`, `mode`, `worker_lease`, `checkpoint_ref`, `pending_user_messages`, `artifact_refs`.
- Triggers: `user_pause`, `orchestrator_unavailable`, `infra_timeout`, `clarify_timeout` con target bajo, `human_timeout`, pausa manual.
- Si hay worker activo: checkpoint/cancel con grace period; no pausar en medio de un write.
- Al resumir: validar ledger, artifact hashes, `tree_hash`, perfil y worker; si algo cambió o falta → `REPLAN`/`CLARIFY`.
- `ABORTED_SAFETY` no se reanuda; `PAUSED` sí.

---

## 10.4 Stale work contract

- `constraint_epoch` en brief, task, artifacts y evidencia.
- Si el epoch actual ≠ epoch del trabajo: evento `stale_work`; marcar artifacts/task como stale; cancelar/checkpoint del worker; rutear a `REPLAN` (cambio claro) o `CLARIFY` (cambio ambiguo).
- `GATE`/`VERIFY` rechazan evidencia con epoch viejo; no puede ser `pass`.
- No existe estado `STALE_WORK`; es evento/guard.

---

## 11. Clarify protocol

- `ambiguity_vector` 0–3 por dimensión: goal, scope, acceptance, constraints, non-goals, environment, risk.
- Target: high → goal/scope/acceptance ≥2; medium → +constraints/risk ≥2; low → todas ≥2.
- Stop: todas las mínimas; usuario “listo”; 2 rondas sin cambio con ≥1 pregunta; siguiente pregunta no cambia el plan; timeout.
- `AWAIT_USER` con timeout: high → assumptions + proceed; low → `PAUSED`.
- `constraint_epoch++` en cada respuesta; trabajo stale → `REPLAN`/`STALE_WORK`.
- Sin round cap fijo; la convergencia es el guard.

---

## 12. Phase 1.5: auto-compact without children

Scope: al final de fase 1, antes de fase 2. Sin children; un worker.

Estados: `COMPACT_CANDIDATE → COMPACT_REQUESTED → COMPACTING → COMPACTED → HANDOFF_QUEUED → RESUMING → RUNNING`, fallo `COMPACT_FAILED`. `AWAIT_CHILDREN` es fase 2.

Guards: autonomous; occupancy ≥25%; `min_tokens`; growth; cooldown; task boundary; no critical section; no pending question; no active children; no compact in flight. Native 85% queda como backstop. Driver externo; cache hit se mide y se corrige antes de optimizar. Children/parallel y compact con children son fase 2.

---

## 13. Diagramas

```mermaid
stateDiagram-v2
  [*] --> INTAKE
  INTAKE --> TRIAGE
  TRIAGE --> PROFILE
  PROFILE --> CLARIFY: ambiguity
  PROFILE --> PLAN: clear
  CLARIFY --> AWAIT_USER: question
  AWAIT_USER --> CLARIFY: answer
  CLARIFY --> PLAN: converged
  PLAN --> DESIGN: design_required
  PLAN --> DISPATCH: tasks ready
  DESIGN --> PLAN
  DISPATCH --> BUILD
  BUILD --> GATE
  GATE --> VERIFY: orchestrated
  GATE --> INTEGRATE: direct pass
  GATE --> REPAIR: fail
  VERIFY --> INTEGRATE: pass
  VERIFY --> REPAIR: fail
  REPAIR --> BUILD
  INTEGRATE --> DISPATCH: next task
  INTEGRATE --> DONE: all done
  DONE --> [*]
```

```mermaid
stateDiagram-v2
  [*] --> INTAKE
  INTAKE --> TRIAGE
  TRIAGE --> PROFILE
  PROFILE --> CLARIFY
  CLARIFY --> PLAN
  PLAN --> DISPATCH
  DISPATCH --> BUILD
  BUILD --> GATE
  GATE --> REPAIR: fail
  REPAIR --> BUILD
  GATE --> INTEGRATE: pass
  INTEGRATE --> DONE
  DONE --> [*]
```

---

## 14. Resolved decisions (v0.1)

| # | Pregunta | Decisión |
|---|---|---|
| 1 | `PROFILE` | **Gate pre-task + `ProfileController` service.** El FSM usa `PROFILE`/`PROFILE_SWITCH`; el controller posee restart, preflight (`/props`, `/metrics`) y actualización de `limit.context`. No es un FSM de sesión separado. |
| 2 | `VERIFY` en Direct high-risk | Direct solo para riesgo low/medium. `risk=high` → `VERIFY` con escalación T1; `risk=critical/irreversible` → `ESCALATE` humano. Si el riesgo sube durante `BUILD`, el Builder devuelve `blocked`; el driver re-triagea y promueve a Feature/VERIFY. |
| 3 | `INTEGRATE` en Direct | **Requerido (B).** Direct landea su árbol verificado con el `LandingController`; `GATE → INTEGRATE → DONE`. Integración determinista, gate cache por `tree_hash`, lock/queue por proyecto; conflictos → `REPAIR`/`ESCALATE`. |
| 4 | `REPRODUCE` | **El Builder escribe el test; el harness lo corre en el base commit** en un worktree limpio y sella el red log. El Builder no auto-certifica. Si no reproduce en 2 intentos → `CLARIFY`/`ESCALATE`. |
| 5 | `AWAIT_CHILDREN` / compact | **Auto-compact sin children = milestone 1.5**, al final de fase 1 y antes de fase 2. `AWAIT_CHILDREN`/compact con children/parallel = fase 2. |
| 6 | `ESCALATE` | Compuesto con `AWAIT_HUMAN`. Payload: `escalation_id`, `run_id`, `task_id`, `reason`, `summary`, `evidence_refs`, `options`, `risk`, `expires_at`, `resume_state`, `constraint_epoch`. TTL default **24 h** configurable por reason (security/destructive 1 h; ambiguity/repeated failure 24 h); timeout → `PAUSED`, nunca auto-approve. Approve/reject con `scope: once|task|run`, reason y `resume_state`; se registra en ledger y se revalida epoch/repo al resumir. Irreversible/security requiere humano; riesgo semántico alto puede ir a auditoría T1 sin humano. |
| 7 | `PAUSED` | **History state persistido**: `paused_from`, `resume_state`, `constraint_epoch`, `task_id`, `attempt`, `profile`, `mode`, `worker_lease`, `checkpoint_ref`, `pending_user_messages`, `artifact_refs`. `user_resume` vuelve al estado previo; al resumir se validan ledger, hashes, `tree_hash`, perfil y worker; si algo no coincide → `REPLAN`/`CLARIFY`. |
| 8 | `STALE_WORK` | **Evento/guard, no estado.** En epoch mismatch: marcar stale, cancelar/checkpoint, `epoch++`, ir a `REPLAN` (o `CLARIFY` si el cambio es ambiguo). |
| 9 | Tareas read-only del plan (D-23) | `researcher`/`architect` usan el estado `ADVISORY` (`D-18`, `A-01..A-03`), worktree detached del harness, sin baseline/REPRODUCE/GATE/VERIFY/landing; el handoff se guarda como artifact y viaja a dependientes directas. |
| 10 | Canal Clarify (D-25) | `ClarifyChannel` host-agnóstico: terminal interactiva por default y rondas scripteadas (`--answers`) para e2e/benchmark; tool de preguntas de OpenCode se enchufa cuando el harness corra en OpenCode. El flujo pre-plan (`T-05a`/`T-05b` + `C-01..C-07`) usa el `ambiguity_target` del triage; `constraint_epoch` incrementa por ronda aceptada (`constraint_epoch_changed`). `G-09`/`D-08a` (replan) quedan pendientes. |

Nota: `Z-04` se interpreta como `REPLAN`/`CLARIFY`; no existe el estado `STALE_WORK`.
