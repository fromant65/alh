# Runtime specification v0.1 — `harness`

> **Estado: especificación legacy pre-D-30.** El driver/FSM/Go/adapter están
> retirados (D-30/D-31). Estado y arquitectura vigentes:
> `docs/NEXT-SESSION.md`; decisiones D-30/D-31 en `docs/OPEN-DECISIONS.md`;
> rama de configuración/management en `docs/tui-spec.md`.

Estado: **consolidation draft**. No resuelve decisiones abiertas.
Fecha: 2026-12-13.

Este documento consolida lo ya decidido en `docs/NEXT-SESSION.md`, `docs/fsm-spec.md`, `core/README.md`, `core/schemas/*.json`, `core/charters/*.md` y `benchmark/metrics-spec.md`. **No agrega decisiones nuevas.** Las secciones marcadas `DRAFT` son propuestas explícitamente no vinculantes; `TODO` y `ASSUMPTION` no son decisiones. Si una decisión de producto/diseño no está en esas fuentes, se marca `TODO` o `ASSUMPTION` y se lista en el reporte; no se resuelve acá.

Precedencia documental: `docs/NEXT-SESSION.md` y `docs/fsm-spec.md` ganan sobre documentos viejos (`docs/design-dossier.md`, reviews). Si hay contradicción entre fuentes, se marca `TODO` y se lista; no se elige unilateralmente.

## Leyenda de estado

| Marca | Significado |
|---|---|
| **[D]** | Decidido en una fuente autoritativa; se cita la sección. |
| **TODO** | Decisión de producto/diseño faltante. El texto formula la pregunta; no la responde. El usuario es dueño de la decisión. |
| **ASSUMPTION** | Interpretación de trabajo usada solo para mantener coherente la lectura. **No es una decisión**; debe confirmarse o eliminarse. |
| **DRAFT** | Propuesta candidata para discusión (CLI/API, firmas de adapter, nombres de eventos). No es binding. |

Regla de lectura: solo **[D]** es normativo. `TODO`, `ASSUMPTION` y `DRAFT` no deben implementarse como si estuvieran aprobados.

---

## 0. Propósito y alcance

### 0.1 Artefactos separados [D]

`docs/NEXT-SESSION.md` §1 define tres artefactos:

1. **Runtime (`harness`)** — harness headless/UI-agnostic: FSM, ledger, sesiones, adapters, gate, controllers. Expone **CLI + API local**. No construye UI propia.
2. **TUI (`harness-tui`)** — app de configuración/management, separada del runtime: providers, models, roles/tiers, compaction, doctor, diff/apply, provisioning de agentes. **No ejecuta sesiones.**
3. **Benchmark (`harness-bench`)** — runner/evaluador externo, en container, con hidden tests y métricas. **No es parte del harness.**

OpenCode es el primer adapter/backend y aporta la UI de ejecución en el first slice (su TUI). `gentle-shell` es opcional y no se usa.

### 0.2 Arquitectura [D]

- **D**: portable core + OpenCode adapter first, **zero portable runtime**. El core no importa OpenCode. La adapter interface se extrae después del primer slice (`NEXT §1`, §2.8).
- El runtime OpenCode-specific vive en el adapter; el core es neutral (`core/README.md`).
- La UI de ejecución es host-provided (OpenCode TUI first); la UI de configuración es `harness-tui`; el benchmark es `harness-bench`.

### 0.3 Qué cubre este documento

Cubre los temas pedidos: goals/non-goals, process model, config, adapter, controllers, CLI/API draft, observability, seguridad C+, fases/milestones, open questions/risks.

No cubre, porque no está decidido:

- topología exacta de procesos (daemon vs foreground, lifecycle del CLI);
- transporte exacto de la API local (HTTP vs IPC/UDS/TCP), auth y versionado;
- layout de storage, formato de `models.lock`, schemas de config;
- firmas exactas de la adapter interface;
- nombres/forma final de comandos CLI y endpoints;
- algoritmos de hash, formato de seal, gate cache key;
- política de branch/lock de landing;
- taxonomía final de eventos de observabilidad;
- criterios de salida de cada fase.

Cada uno aparece como `TODO` en la sección correspondiente y en §10.1.

### 0.4 Resumen de lo decidido

- Runtime headless/UI-agnostic; CLI + API local; sin UI propia.
- Driver determinista dueño del FSM; Orchestrator emite decisiones; ledger append-only; run-to-completion; replay.
- Gate final harness-owned con `tree_hash`, `test_files_hash`, `log_sha256`; el Verifier lee el seal; el Builder no se autoaprueba.
- OpenCode es el primer adapter y aporta la UI de ejecución; el core no importa OpenCode; la adapter interface se extrae después del first slice.
- C+ (mismo usuario, shell libre, write scope por policy) con no-garantías explícitas; hidden tests fuera; B/A para repos reales/secretos.
- `harness-tui` (configuración) y `harness-bench` (evaluación) son artefactos separados.

Todo lo demás que no esté en una fuente autoritativa es `TODO` (§10.1).

### 0.5 Review path

1. **§0.4** — qué está decidido.
2. **§10.1** — qué falta decidir; priorizar los TODO por impacto.
3. **§9.2** — contradicción de milestone 1.5.
4. **§5** — controllers (driver, gate, perfil, landing, escalation).
5. **§4** — adapter y mapping OpenCode.
6. **§6** — superficie CLI/API: solo DRAFT; no revisar como contrato.

---

## 1. Goals y non-goals

### 1.1 Goals [D]

| ID | Goal | Fuente |
|---|---|---|
| G-01 | Runtime headless/UI-agnostic; toda operación por CLI + API local; sin UI propia. | `NEXT §1` |
| G-02 | Driver determinista dueño del estado/transición; Orchestrator emite decisiones estructuradas, nunca estados ni `fsm_transition`. | `FSM` intro, §8; `core/README.md` |
| G-03 | Ledger append-only; event log; run-to-completion; idempotency keys; replay. | `NEXT §2.6`; `FSM §9` |
| G-04 | Gate final corrido por el harness; el Builder no se autoaprueba; evidencia sellada con 3 hashes. | `NEXT §2.5`; `FSM §5` |
| G-05 | Core neutral sin imports de OpenCode; adapter OpenCode thin; adapter interface después del first slice. | `NEXT §1`, §2.8; `core/README.md` |
| G-06 | Model registry/policy boundary: locality, data_class, capabilities, context, output, cost, fallbacks, compaction. | `NEXT §2.2` |
| G-07 | Single writer por tarea; Verifier read-only; landing determinista. | `NEXT §2.1`, §2.6; `FSM §10.1` |
| G-08 | Observabilidad por run/task/role/phase con tokens, turnos, costo, gates, perfil, resolución de modelo. | `benchmark/metrics-spec.md` |
| G-09 | Seguridad C+: mismo usuario, shell libre, write scope por policy; sin container. | `NEXT §2.4` |

### 1.2 Non-goals [D]

| ID | Non-goal | Fuente |
|---|---|---|
| NG-01 | No UI propia (TUI, web, dashboards). | `NEXT §1` |
| NG-02 | No TUI de configuración dentro del runtime; `harness-tui` es separada. | `NEXT §1` |
| NG-03 | No benchmark runner/evaluador/hidden tests dentro del runtime; `harness-bench` es separado. | `NEXT §1`, §2.9 |
| NG-04 | No segundo adapter en el first slice. | `NEXT §2.8` |
| NG-05 | No sandbox/container en C+; la superficie es policy, no enforcement. | `NEXT §2.4` |
| NG-06 | No portable runtime; solo core portable + un adapter. | `NEXT §2.8` |
| NG-07 | No parallel writers en el first slice; children/parallel es fase 4. | `NEXT §2.10`; `FSM §12` |
| NG-08 | No auto-compact en el first slice; es milestone 1.5. | `NEXT §2.10` |
| NG-09 | No hard budget de calidad; tokens/tiempo son telemetría; safety ceiling separado. | `NEXT §2.6`, §6; `metrics-spec §4` |

### 1.3 Boundaries [D]

| Artefacto | Posee | No posee |
|---|---|---|
| `harness` runtime | FSM, ledger, gate/seal, artifact store, controllers, scheduler, adapter, CLI/API | UI, benchmark, configuración visual |
| `harness-tui` | Providers, models, roles/tiers, compaction, doctor, diff/apply, provisioning | Ejecución de sesiones, estado de runs, gate |
| `harness-bench` | Task corpus, hidden tests, evaluator A, baselines, métricas comparativas | Estado del FSM, ledger, confianza en logs del harness |
| OpenCode (host) | Agentes, sesiones, tools, permissions, worktrees, TUI de ejecución | Estado del harness, gate, ledger, transiciones |
| `core/` | Schemas, charters, roles, providers, models, policies, FSM | Imports de OpenCode, I/O, red, procesos |

### 1.4 TODO de esta sección

- **TODO-01** — Definir el contrato exacto runtime ↔ CLI ↔ TUI ↔ benchmark: qué operaciones son API pública, cuáles internas, y qué versión de API se congela.
- **TODO-02** — Definir si `harness-tui` consume la misma API local que el CLI o solo archivos/CLI. `NEXT §1` dice que la TUI no ejecuta sesiones, pero no define el canal de management.
- **TODO-03** — Definir cómo se muestra el estado del runtime en la TUI de OpenCode (attach, plugin/status, otro). `NEXT §1` solo dice que OpenCode aporta la UI de ejecución.
- **TODO-107** — Definir el alcance de despliegue: ¿single local machine?, ¿remote/multi-user? El dossier y la review consolidada lo discuten, pero `NEXT`/`FSM` no lo deciden. (Numerado al final para no renumerar.)

---

## 2. Process model

### 2.1 Requisitos documentados [D]

`FSM` intro y §9, más `NEXT §2.6`:

- Hay un **runtime process**, un **CLI** y una **API local** (el handoff permite HTTP o IPC; no elige).
- **Event loop** con eventos en queue.
- **Run-to-completion**: una transición se completa antes de procesar el siguiente evento.
- **Single-threaded dispatcher** para las transiciones de estado.
- El estado vive en un **ledger append-only**; `ctx.storage` es solo cache.
- **Idempotency keys** por operación (ver §2.3).
- **Replay** desde `seq=0` reconstruye el estado.
- **Crash recovery**: replay + reconciliación con `session.compaction.ended`/`session.execution.*` (phase 2) y con el artifact store.
- `constraint_epoch` en ledger y brief; trabajo stale se rechaza.
- El Orchestrator es un decision service; el Driver ejecuta.
- Un decision inválido va a `SCHEMA_REPAIR`, no a transición.

### 2.2 Consecuencias normativas (no agregan decisiones)

Cualquier topología que se elija debe cumplir:

1. **Un solo escritor del estado.** Solo el Driver muta `state`, counters y `constraint_epoch`.
2. **Una transición a la vez.** No hay dos transiciones concurrentes del mismo run; el event loop procesa un evento por vez.
3. **Orden ledger/efecto definido.** El FSM no fija si el ledger se escribe antes o después del side effect; la implementación debe elegir un orden que permita replay e idempotencia (TODO-07). Un efecto fallido se normaliza a un evento FSM existente; no se inventa uno.
4. **Efectos idempotentes.** Las claves del FSM §9 permiten reintentar sin duplicar dispatch/gate/handoff/compact.
5. **Replay determinista.** El estado se reconstruye desde `events.jsonl`; un snapshot es solo cache.
6. **Reconciliación explícita.** Un efecto cuyo resultado es desconocido se reconcilia antes de asumir éxito o fracaso.
7. **Sin estados nuevos.** La cola, el scheduler, los effects y los controllers no son estados FSM.

### 2.3 Idempotencia documentada [D]

`FSM §9`:

```text
dispatch:{run}:{task}:{attempt}
gate:{run}:{task}:{attempt}
compact:{run}:{task}:{attempt}
handoff:{run}:{task}:{attempt}
```

El runtime puede agregar claves para landing/profile **solo si el usuario lo aprueba**; no están en el FSM.

### 2.4 Persistencia y replay documentados [D]

`FSM §9` define `events.jsonl` por run:

```json
{"seq":1,"ts":"...","run_id":"...","task_id":"...","event":"run_start","state_before":"INTAKE","state_after":"TRIAGE","guard":"-","actor":"driver","payload":{},"cost":{}}
```

- Replay desde `seq=0` reconstruye el estado.
- Crash recovery: replay + reconciliar con eventos de compact/execution (phase 2) y artifact store.
- `constraint_epoch` en ledger y brief.

### 2.5 TODO de process model

- **TODO-04** — ¿El runtime es un proceso daemon de larga vida, un proceso foreground por run, o ambos? El pedido y `NEXT §1` mencionan runtime/CLI/API, pero no definen lifecycle ni si el CLI arranca el runtime.
- **TODO-05** — ¿La API local es HTTP, IPC/UDS, JSON-RPC u otra? `NEXT §1` deja “HTTP o IPC” abierto.
- **TODO-06** — Definir transporte, socket/path, auth local, versionado de API, CORS/bind y manejo de errores.
- **TODO-07** — Definir si commands/effects se persisten antes del ACK (outbox/commands log) o si la cola es solo en memoria con replay de ledger. El FSM exige replay del estado, no de commands.
- **TODO-08** — Definir prioridades de cola, backpressure, fairness y límites de comandos pendientes.
- **TODO-09** — Definir concurrencia: `max_active_runs`, workers por run, si un run en `AWAIT_USER`/`AWAIT_HUMAN` libera slot, y cómo convive con el perfil del provider local (global vs per-run, ver TODO-61).
- **TODO-10** — Definir crash recovery operativo: lock de instancia, PID/boot id, workers huérfanos, gates huérfanos, landing parcial, compact interrumpido. El FSM solo dice replay + reconciliación.
- **TODO-11** — Definir shutdown/SIGTERM y si se modela con un evento existente (`user_pause`) o se deja el run para recovery.
- **TODO-12** — Definir el formato de `run.json`/snapshot y si existe telemetría separada del ledger.
- **TODO-13** — Definir qué pasa si un evento no tiene transición o un guard falla: el FSM no lo cubre. No se debe inventar un estado; la decisión es del usuario.

### 2.6 Restricciones del FSM que el process model no puede violar [D]

- Estados simples: `INTAKE`, `TRIAGE`, `PROFILE`, `PROFILE_SWITCH`, `PLAN`, `DESIGN`, `DISPATCH`, `REPRODUCE`, `BUILD`, `GATE`, `VERIFY`, `REPAIR`, `REPLAN`, `BLOCKED`, `SCHEMA_REPAIR`, `INFRA_RETRY`, `PAUSED`, `DONE`, `FAILED`, `ABORTED`, `ABORTED_SAFETY` (`FSM §1`).
- Compuestos: `CLARIFY`, `INTEGRATE`, `ESCALATE`; leaves: `AWAIT_USER`, `AWAIT_HUMAN` (`FSM §1`).
- Phase 2 (no first slice): `COMPACT_CANDIDATE`, `AWAIT_CHILDREN`, `COMPACT_REQUESTED`, `COMPACTING`, `COMPACTED`, `HANDOFF_QUEUED`, `RESUMING`, `COMPACT_FAILED` (`FSM §1`).
- Terminales: `DONE`, `FAILED`, `ABORTED`, `ABORTED_SAFETY` (`FSM §1`).
- `PAUSED` es resumible, no terminal (`FSM §10.3`).
- `STALE_WORK` es evento/guard, no estado (`FSM §10.4`).

---

## 3. Configuración

### 3.1 Archivos documentados [D]

`NEXT §2.2` y §4:

| Archivo | Rol documentado |
|---|---|
| `core/providers.yaml` | Discovery/auth de providers. |
| `core/models.yaml` | Facts/overrides de modelos. |
| `core/models.lock` | Resuelto con `source: provider|override|default`. |
| `core/roles.yaml` | Role → tier/model_ref. |
| `core/compaction.yaml` | Política de compact. |
| `core/policies/*.yaml` | Policies (contenido pendiente; ver TODO). |
| `core/schemas/*.json` | Contratos JSON Schema. |
| `core/charters/*.md` | System prompts worker-facing. |

`NEXT §4` lista como faltantes: `core/roles.yaml`, `core/models.yaml`, `core/providers.yaml`, `core/policies/*.yaml`, ejemplos y validator.

### 3.2 Reglas documentadas [D]

- Schemas JSON Schema Draft 2020-12, `$id` estable; `brief_version`/`handoff_version` explícitos; breaking change sube minor; charters versionados por core release (`core/README.md`).
- Validación: el Driver valida brief antes de dispatch; handoff antes de transición; inválido → `SCHEMA_REPAIR`, no al estado siguiente (`core/README.md`).
- Un handoff se acepta solo si los artefactos/hashes referenciados existen y coinciden (`core/README.md`).
- Tiers: `lead` (T1, más inteligente), `review` (T2), `exec` (T3, local) (`NEXT §2.1`).
- Roles base: Orchestrator (lead), Builder (exec), Verifier (review), Researcher (review); Architect (lead, read-only) condicional (`NEXT §2.1`).
- Modos/lentes, no roles: `cleanup` = Builder mode; `structural`/`security` = Verifier@lead; DB/UX/Systems = lenses; `test_author`/`plan_review` = modos high-risk (`NEXT §2.1`).
- Catálogo 8–10 entradas; main loop activa 3–5 (`NEXT §2.1`).
- Hard constraints vs soft quality: fallar/bloquear es mejor que violar seguridad, secretos, integridad de datos/tests, allowed paths, API pública/deps sin aprobación, provenance; soft issues (naming, duplicación menor, estilo) se registran y se sigue (`NEXT §2.1`).
- Model registry: `providers.yaml` (discovery/auth), `models.yaml` (facts/overrides), `models.lock` (resuelto), `roles.yaml` (role→tier/model_ref), `compaction.yaml` (`NEXT §2.2`).
- Provider primario: `opencode-go` para lead/review cloud; `strata` para exec local. Cualquier provider/model debe poder elegirse (`NEXT §2.2`).
- Modelos relevantes: `opencode-go/deepseek-v4.1-flash`, `opencode-go/hy4-flash`, `opencode-go/deepseek-v4-pro`; local `strata` 1M/P4 (`NEXT §2.2`).
- Si el provider no expone context/output/tools: defaults conservadores **32k / 8k / tools unknown**, con warning y override; nunca asumir 200k en silencio (`NEXT §2.2`).
- El registry es policy/security boundary: `locality`, `data_class`, capabilities, context, output, cost, fallbacks, compaction (`NEXT §2.2`).
- **Precedencia de resolución de modelo: `constraints > role > tier > default`** (pedido del usuario; review consolidada §4.8). No aparece literal en `NEXT`/`FSM`; si se considera una decisión cerrada, elevarla a `NEXT`/`roles.yaml`. Si no, tratarla como TODO.
- El core no importa OpenCode (`core/README.md`; `NEXT §1`).
- El catálogo es orchestrator-facing; el charter es worker-facing; el brief es dinámico; el handoff es el resultado (`core/README.md`).

### 3.3 Contratos que el runtime debe respetar [D]

- `core/schemas/common.v1.json`: `artifact_ref`, `command`, `test_result`, `acceptance`, `finding`, `model_resolution`, `permission_profile`.
- `task-brief.v1.1.json`: campos comunes + rol-específicos por `allOf/if-then`; Builder requiere acceptance/allowed_paths/temp_dir/commands/risk/profile/constraint_epoch/attempt/spec_ref/known_base_failures; Verifier requiere acceptance/commands/risk/constraint_epoch/changed_files/diff_ref/baseline_test_ref/builder_assumptions/builder_risks/gate_ref/gate_command_id/spec_ref/known_base_failures; acceptance text y constraints son verbatim del spec.
- `handoff.v1.1.json`: común + Builder `changes/tests/acceptance/tdd`; Verifier `verdict/criteria/findings/gates/residual_risk/recommendation`; `status=blocked|failed` requiere `blocked_reason`; `blocked_reason=human_decision` requiere `interaction_required` (al menos una opción) y fuerza `status=blocked`; `review_focus`/`known_failures` opcionales; `finding.severity=critical|blocker` bloquea integración; `summary` max 2000 chars.
- `decisions.v1.json`: `TriageDecision`, `PlanDecision`, `RepairDecision`, `ProfileDecision`, `ClarifyDecision`, `IntegrateDecision`.
- `confidence` no existe; `next` es advisory; `constraint_epoch` en brief/handoff; evidencia stale no puede pasar (`NEXT §2.7`).
- Charters no contienen tier/trigger/métricas (`core/README.md`).

### 3.4 TODO de configuración

- **TODO-14** — Definir roots y precedencia de config (core vs user vs env vs CLI), y si el repo target puede aportar config. `NEXT` no lo define; por seguridad, esto debe decidirse explícitamente.
- **TODO-15** — Definir schemas de config y validator (Ajv/Python), y si YAML se parsea a JSON. `NEXT §4` dice que falta el validator.
- **TODO-16** — Definir formato, ubicación y generación de `models.lock`; semántica exacta de `source` (`provider|override|default`).
- **TODO-17 — PARCIAL.** El catálogo (entradas, `model_ref`, triggers, modos, `max_steps`) está en `core/roles.yaml`; el mapping final tier→model sigue abierto. `NEXT §2.2` da providers/modelos, no mapping final.
- **TODO-18** — Definir contenido de `policies/*.yaml`: risk, permissions, gate, landing, profiles, safety, clarify, steps. `NEXT` solo nombra compaction y “policies”.
- **TODO-19 — PARCIAL.** `max_steps` ya existe por rol en `core/roles.yaml`; falta cómo se proyecta al agente OpenCode (campo `steps`).
- **TODO-20** — Definir auth_ref/secrets en providers.yaml y el deny list de secretos.
- **TODO-21** — Definir el mecanismo de enforcement de “core no importa OpenCode” (CI, dependency-cruiser, revisión).

### 3.5 DRAFT de forma (no decidido)

La siguiente forma es solo un recordatorio de campos; los valores y la existencia de cada campo son `TODO`:

```yaml
# DRAFT — no binding
version: 1
tiers:
  lead:   { model_ref: TODO }
  review: { model_ref: TODO }
  exec:   { model_ref: TODO }
roles:
  - id: TODO
    tier: lead|review|exec
    kind: decision|writer|read_only
    charter: TODO
    brief_schema: TODO
    handoff_schema: TODO
    model_ref: TODO
    triggers: [TODO]
    modes: [TODO]
    max_instances: TODO      # first slice secuencial; parallel es fase 4
    max_steps: 60  # per role; see core/roles.yaml
```

---

## 4. Adapter interface

### 4.1 Requisitos documentados [D]

- OpenCode es el primer adapter/backend; aporta la UI de ejecución (TUI) en el first slice (`NEXT §1`).
- La adapter interface se extrae **después** del first slice; no se implementa un runtime portable (`NEXT §2.8`).
- El core no importa OpenCode (`core/README.md`).
- OpenCode V2 provee: agents, `subagent` background, plugin hooks, API/client, permissions, skills, worktrees, model selection (`docs/design-dossier.md §7.1–7.4`; `NEXT §4`).
- El plugin SDK 2.0.4 no expone `ctx.session.compact` ni `experimental.idle`; el driver externo usa API/CLI (`docs/reviews/auto-compact-feasibility.md`).
- `session.wait` y `job` APIs son experimentales (`docs/design-dossier.md §7.2`).
- No hay concurrency cap nativo de subagentes; el plugin debe contar jobs (`docs/design-dossier.md §7.2`).
- Worktrees: uno por parallel writer; `opencode.worktree_create`, session move (`docs/design-dossier.md §7.1`).
- Capturar output de shell de subagentes es un open issue; el harness/plugin debe capturarlo, no el modelo (`docs/design-dossier.md §7.3`).
- Compact: `POST /api/session/{id}/compact`, `POST /api/session/{id}/generate`, eventos durables `session.compaction.*`, `session.execution.*`, `session.step.ended`, `session.inbox.*` (`auto-compact-feasibility.md`).
- En OpenCode 2.3.0 no hay `/context/usage`; usar `session.step.ended` + `session.context` (`auto-compact-feasibility.md`).

### 4.2 Capabilities requeridas (lista de cobertura) [D]

El adapter debe poder exponer, como mínimo, las capacidades que el runtime necesita para mapear roles/FSM:

| Capability | Para qué | Fuente/estado |
|---|---|---|
| `spawn` | Crear worker/sesión para un rol. | `NEXT §2.1`; dossier §7 |
| `wait` | Esperar idle/terminal con deadline. | `FSM §3.4` timeouts; dossier §7.2 |
| `capture` | Capturar diff/output/usage sin confiar en el worker. | `NEXT §2.5`; dossier §7.3 |
| `permissions` | Aplicar permission profile / responder requests. | `NEXT §2.4`; dossier §7.4 |
| `model_selection` | Aplicar `model_resolution` por rol. | `NEXT §2.2`, §2.3 |
| `worktrees` | Crear/mover/eliminar worktrees. | dossier §7.1; `FSM §10.1` |
| `events` | Recibir completion/usage/compaction/permission. | `FSM §9`; `auto-compact-feasibility.md` |
| `interactive_question` | Clarify y approvals humanos. | `FSM §11`, §10.2 |
| `background_subagent` | Children/parallel (fase 4). | `NEXT §2.10`; dossier §7.1 |
| `compaction` | Milestone 1.5. | `NEXT §2.10`; `FSM §12` |

### 4.3 DRAFT de interfaz (no decidido)

Firmas candidatas; **no binding**:

```ts
// DRAFT — no binding
interface ExecutionAdapter {
  readonly id: string;
  capabilities(): AdapterCapabilities;
  preflight(req: PreflightRequest): Promise<PreflightResult>;

  spawn(req: SpawnRequest): Promise<WorkerHandle>;
  wait(handle: WorkerHandle, deadline: Deadline): Promise<WorkerResult>;
  capture(handle: WorkerHandle): Promise<CaptureResult>;
  send(handle: WorkerHandle, msg: WorkerMessage): Promise<void>;
  answer(handle: WorkerHandle, questionId: string, answer: string): Promise<void>;
  cancel(handle: WorkerHandle, graceMs: number): Promise<void>;

  events(after?: EventCursor): AsyncIterable<AdapterNotice>;
  createWorktree(req: WorktreeRequest): Promise<WorktreeHandle>;
  removeWorktree(handle: WorktreeHandle): Promise<void>;
  applyModel(target: ModelTarget, res: ModelResolution): Promise<void>;
  health(): Promise<HealthStatus>;
}
```

Campos candidatos de `SpawnRequest` (todos `TODO` hasta decisión): `run_id`, `task_id`, `role`, `agent_id`, `workspace`, `brief_ref`, `brief_text`, `model_resolution`, `permission_profile`, `profile`, `max_steps`, `temp_dir`, `deadline`, `idempotency_key`, `metadata`.

### 4.4 Mapping OpenCode: notas de fuentes (dossier/feasibility; verificar)

> El dossier es una fuente vieja; `NEXT`/`FSM` ganan. Estos mappings son útiles para implementar, pero **no son decisiones cerradas** hasta verificarlos contra la versión pinneada (TODO-26).

| Capacidad | Lo que dicen las fuentes | Estado |
|---|---|---|
| Agents | `.opencode/agents/*.md`, `mode: primary|subagent`, per-agent `model`, `permissions`, `system`, `steps`. | dossier §7.1 (verify) |
| Background subagent | `subagent` tool: named, always background, isolated child session, last reply forwarded, wakes parent, depth 1. | dossier §7.1 (verify) |
| Plugin | Hooks (`context`, `permission`, `prompt`), event subscription, `ctx.storage`; no compact/idle en SDK 2.0.4. | dossier §7.2; feasibility (verify) |
| API/client | External driver vía `@opencode/client`; `wait`/`job` experimentales. | dossier §7.2 (verify) |
| Permissions | Orchestrator no edit/shell; Builder edit en allowed paths; Verifier read-only; `external_directory` default en V2. | dossier §7.4 (verify) |
| Worktrees | One per parallel writer; `opencode.worktree_create`; session move. | dossier §7.1 (verify) |
| Compact | `POST /api/session/{id}/compact`; `generate`; `session.compaction.*`; native 85%. | feasibility (verify) |
| Usage | `session.step.ended`, `session.context`; `/context/usage` no existe en 2.3.0. | feasibility (verify) |
| TUI | OpenCode TUI es la UI de ejecución del first slice. | `NEXT §1` (D) |

#### 4.4.1 Model/tier projection

Documentado:

- Los tiers (`lead|review|exec`) son clases de capacidad del registry; `roles.yaml` mapea rol→tier/model_ref; `models.lock` resuelve las facts (`NEXT §2.1`, §2.2).
- El adapter recibe un `model_resolution` concreto (`provider/model#variant`), no el tier (`common.v1.json#/$defs/model_resolution`).
- El perfil (`1m|p4-256k|current`) es una propiedad del provider local (contexto/slots/VRAM), separada del modelo; `ProfileController` actualiza `limit.context` (`NEXT §2.3`).
- OpenCode 1M mapea a `parallel=1` (`NEXT §2.3`).

TODO:

- **TODO-28** — Definir la proyección exacta: cómo se aplica `model_resolution` a la sesión/agente, cómo se actualiza `limit.context`, qué pasa si el modelo no está disponible, y cómo se evita cambiar mid-task.
- **TODO-60** — Definir el mecanismo de actualización de `limit.context` en OpenCode (reload/restart).
- **TODO-63** — Definir semántica de `current`/`seq-256k` ya cargado.

### 4.5 TODO de adapter

- **TODO-22** — Definir la interfaz exacta: firmas, lifecycle, errores, timeouts, cancelación, idempotencia y capability negotiation. La interfaz se extrae después del first slice (`NEXT §2.8`), pero el runtime necesita un port mínimo ahora.
- **TODO-23** — Definir el mapping rol→agente OpenCode: nombres, `mode`, `permissions`, `system`, `steps`, model/variant. `NEXT §4` dice que falta configurar agentes/permissions.
- **TODO-24** — Definir cómo el worker entrega el handoff: archivo, tool `submit_handoff`, último mensaje, artefacto. El schema existe; el mecanismo no.
- **TODO-25** — Definir el rol del plugin: telemetría, permissions, captura de shell, o ninguno. El SDK 2.0.4 limita compact/idle.
- **TODO-26** — Definir pin de versión OpenCode y feature detection de endpoints experimentales (`wait`, `context/usage`, compact).
- **TODO-27** — Definir ingestión/reconciliación de eventos: SSE vs log durable, gaps, `session.execution.*`, `session.compaction.*`, permisos, forms. El FSM exige reconciliación en crash recovery, no el mecanismo.
- **TODO-29** — Definir lifecycle de worktrees: cuántos, quién los crea/elimina, cleanup, base commit, si el landing usa uno separado.
- **TODO-30** — Definir mapping de children/background subagent para fase 4: parentID, report, timeout, reconciliación.
- **TODO-31** — Definir canal de interactive questions: forms de OpenCode, CLI, TUI, o combinación; idempotencia de respuestas.
- **TODO-32 (RESOLVED)** — Política de tool output: `core/policies/tool-output.yaml` define caps 8192/4096/1024, notice con chars podados y artifact ref, `never_truncate`, la regla de test logs y el artifact SHA-256. `core/charters/{builder,verifier,researcher}.md` §Turn economy fija batching, lecturas/ediciones únicas y el techo de pasos (`max_steps` en `core/roles.yaml`). El harness corre y sella el gate; el worker no autoría el log (`NEXT §2.5`).
- **TODO-33** — Definir concurrency cap de subagentes y cómo se contabiliza sin cap nativo.

---

## 5. Controllers

### 5.1 Driver y ledger

#### 5.1.1 Documentado [D]

- El **Driver** es dueño del estado y de la transición; el Orchestrator emite decisiones estructuradas, nunca estados (`FSM` intro, §8).
- El estado vive en un **ledger append-only**; `ctx.storage` es cache (`FSM` intro).
- Eventos en queue, run-to-completion, single-threaded dispatcher (`FSM` intro).
- La tabla `(from, event, guard, action, to)` es la autoridad; prioridad de guards `safety > user_abort > infra > schema_invalid > blocked > failure > success > default` (`FSM §3`).
- La tabla completa está en `FSM §3.1–3.7`; **no se copia ni se modifica acá**. El runtime debe respetar esa tabla; el formato de carga es TODO-34.
- Decisiones: `TriageDecision`, `PlanDecision`, `RepairDecision`, `IntegrateDecision`, `ProfileDecision`, `ClarifyDecision` (`FSM §8`; `decisions.v1.json`). `DesignDecision` no existe: el Architect devuelve handoff `design` y la aprobación del ADR es un `PlanDecision` con `adr_ref` (D-13).
- Un decision inválido → `SCHEMA_REPAIR`, no transición (`FSM §8`).
- Templates: Direct, Feature, Bugfix (`FSM §7`).
  - Direct: `TRIAGE → PROFILE → CLARIFY? → PLAN(minimal) → DISPATCH → BUILD → GATE → REPAIR? → INTEGRATE → DONE/FAILED`; no Verifier salvo high-risk; `INTEGRATE` requerido (B).
  - Feature: `... → BUILD → GATE → VERIFY → INTEGRATE → DISPATCH(next) → DONE`; `INTEGRATE` por tarea verificada, serializado por LandingController.
  - Bugfix: Feature + `REPRODUCE` antes de `BUILD`; Builder escribe test; harness lo corre en base commit limpio y sella red log.
- Direct high-risk: `risk=high` → `VERIFY`/T1; `critical/irreversible` → `ESCALATE` humano (`FSM §14`).
- `BUILD` handoff: `status=done` → GATE; `blocked` → BLOCKED; `failed && repair_ok` → REPAIR; `!repair_ok` → ESCALATE (`FSM D-09..D-12`).
- `BLOCKED` con `blocked_reason=human_decision` → `ESCALATE`/`AWAIT_HUMAN` con la pregunta y opciones cerradas de `interaction_required`; no `CLARIFY` (`FSM X-16`).
- `GATE`: `gate_pass` → VERIFY si orchestrated, INTEGRATE si solo; `gate_fail` → REPAIR/ESCALATE; `gate_error` → INFRA_RETRY (`FSM G-01..G-04`).
- `VERIFY`: `verify_pass` → INTEGRATE; `verify_fail` → REPAIR/ESCALATE; `verify_blocked` → INFRA_RETRY/CLARIFY; `stale_work` → REPLAN (`FSM G-05..G-10`).
- `INTEGRATE`: `integrate_ok` → DISPATCH/DONE; `integrate_conflict` → REPAIR/ESCALATE/REPLAN; `post_gate_fail` → REPAIR/ESCALATE (`FSM I-01..I-05`).
- `ESCALATE/AWAIT_HUMAN`: approve/reject/timeout (`FSM X-10..X-12`).
- `PAUSED`: `user_resume` → origin; `user_abort` → ABORTED (`FSM X-13..X-14`).
- Globales: `safety_trip` → ABORTED_SAFETY; `user_abort` → ABORTED; `user_pause` → PAUSED; `constraint_override` → REPLAN/CLARIFY; `transition_limit` (>=40) → ABORTED_SAFETY (`FSM Z-01..Z-05`).

#### 5.1.2 Counters [D]

| Counter | Max | Incremento | Reset |
|---|---:|---|---|
| `repair` | 2 | Entrar a `REPAIR` | Nunca por `REPLAN`/`CLARIFY` |
| `verify` | 3 | Entrar a `VERIFY` | Nunca |
| `replan` | 2 | Entrar a `REPLAN` | Nunca |
| `schema_repair` | 2 | Entrar a `SCHEMA_REPAIR` | Nunca |
| `handoff_invalid` | 2 | Handoff inválido | Nunca |
| `infra_retry` | 3 | Entrar a `INFRA_RETRY` | Nunca |
| `stall` | 2 | Ciclo sin progreso | Solo con progreso medible |
| `transitions` | 40 | Cada transición | Nunca |

- Precedencia: `safety > risk > no_progress > same_signature > counters > success` (`FSM §6`).
- `no_progress`: `criteria_delta=0 && failing_tests_delta=0 && new_evidence=0` durante 2 ciclos (`FSM §4.3`).
- `same_failure_signature`: misma firma canónica 2 veces; normalizar timings/paths/pointers (`FSM §4.3`).
- Un counter agotado → `ESCALATE`/`FAILED`, nunca `DONE` (`FSM §6`).
- `repair` y `verify` son ceilings, no pasos a agotar: un ciclo es un batch de blockers y el recheck es blocker-scoped; un finding nuevo no extiende el ciclo (`FSM §6`, §3.5.1).
- Safety ceiling separado del quality budget; no hay hard budget de tokens/tiempo por tarea (`NEXT §2.6`).

#### 5.1.3 Validación de contratos [D]

`core/README.md`:

1. Driver valida task brief antes de dispatch.
2. Worker devuelve handoff; Driver lo valida antes de cualquier transición.
3. Brief/handoff inválido → `SCHEMA_REPAIR`, no al estado siguiente.
4. Handoff aceptado solo si artefactos/hashes referenciados existen y coinciden.
5. `summary` ≤2000 caracteres; sin chain-of-thought, sin secretos, sin logs crudos.
6. Artefactos por path + SHA-256; nunca pegar archivos/transcripts completos.

#### 5.1.4 TODO de Driver/ledger

- **TODO-34** — Definir el formato machine-readable de la tabla FSM (YAML/JSON), cómo se cargan los guards/actions y cómo se testea la consistencia con `fsm-spec §3`.
- **TODO-35** — Definir el modelo de actions/effects: ¿la action devuelve `EffectIntent[]`?, ¿cómo se normaliza un completion a un evento FSM?, ¿qué pasa si un effect falla? El FSM lista acciones, no el mecanismo.
- **TODO-36** — Definir el modelo de datos de run/task (campos, estados de scheduling, leases, deadlines) fuera de los estados FSM.
- **TODO-37** — Definir campos extra del ledger (`event_id`, `prev_hash`, `instance_id`, `causation_id`) y si hay hash chain. El FSM solo da el ejemplo base.
- **TODO-38** — Definir implementación exacta de guards: `decision_schema_valid`, `deps_ok`, `role_tier_ok`, `profile_matches_task`, `landing_lock`, `landing_tree_match`, `test_integrity`, `tree_match`, `post_gate_pass`, `criteria_met`, `no_blocking_findings`, `residual_risk_ok`, `constraint_epoch_mismatch` (`FSM §4.1`).
- **TODO-39** — Definir qué hace el runtime ante un evento sin transición o un guard que lanza excepción. El FSM no lo cubre; no se debe inventar un estado.
- **TODO-40** — Resolver el counter `verify` max 3: el FSM lo lista, pero no hay un guard/transición explícito para agotarlo. No agregar transición sin decisión.
- **TODO-41** — Resolver eventos usados en la tabla pero ausentes del event list: `triage_revise` (T-10), `unresolved_blocker` (P-04), `no_progress` (C-07), `transition_limit` (Z-05). No inventar semántica.
- **TODO-42** — Definir cómo se construye el `RunView` compacto para el Orchestrator y cuánto contexto incluye (`core/charters/orchestrator.md`).
- **TODO-43** — Definir el formato de decisión: prompt JSON, tool custom, o ambos. `NEXT §2.6` dice que el Orchestrator emite decisiones; no define el canal.
- **TODO-44** — Definir safety ceiling: wall-clock, tokens, GPU, transiciones, no-progress, runaway; valores y acción. `NEXT §6` dice que falta; `FSM §4.4` solo lo nombra.
- **TODO-45** — Definir replay/verify operativo: `harness replay`, `harness ledger verify`, snapshot, retención. `FSM §9` solo define el formato mínimo.

### 5.2 Gate y Seal

#### 5.2.1 Documentado [D]

- El **harness** corre el gate final; el Builder no se autoaprueba (`NEXT §2.5`).
- Log sellado con 3 hashes: `tree_hash`, `test_files_hash`, `log_sha256`; metadata: command, exit code, timestamps (`NEXT §2.5`; `core/README.md`).
- Los hashes se recomputan al final del turno; mismatch → `SEAL_BROKEN` (`NEXT §2.5`).
- `tree_hash`: tracked + untracked content (`core/README.md`).
- `test_files_hash`: existing test files (`core/README.md`).
- `log_sha256`: raw output (`core/README.md`).
- El Verifier lee el log sellado; no re-ejecuta la suite completa por defecto; solo subsets/probes ante anomalía (`NEXT §2.5`).
- TDD: Builder escribe tests; harness corre el repro de bugfix en base commit y sella red log; tests existentes inmutables por hash; tests nuevos permitidos (`NEXT §2.5`).
- `verdict=fail` es binding; override requiere humano (`NEXT §2.5`).
- Builder `status=done` significa “listo para el gate”, no “gate pasado” (`NEXT §2.5`; `core/README.md`).
- Artifact store y ledger fuera del worktree; el seal es auditoría, no tamper-proof bajo C+ (`NEXT §2.4`, §2.5).
- Gate cache por `tree_hash`; `INTEGRATE` reutiliza el gate si el árbol no cambió (`FSM §7`, §10.1).
- Acciones FSM: `gate.run(command_id)`, `seal.log(tree_hash, test_files_hash, log_sha256)`, `gate.cache.get(tree_hash)`, `gate.cache.put(tree_hash, seal_ref)`, `post_gate.run()` (`FSM §5`).
- Un gate fail puede ir a REPAIR/ESCALATE; un gate error a INFRA_RETRY (`FSM G-01..G-04`).

#### 5.2.2 TODO de Gate/Seal

- **TODO-46** — Definir algoritmos/canonicalización exactos de `tree_hash`, `test_files_hash`, `log_sha256`. `core/README.md` define el contenido, no el algoritmo. No inventar uno.
- **TODO-47** — Definir el schema del seal y su relación con `common.v1.json#/$defs/test_result` (que ya exige command/status/exit/output_ref/log_sha256/tree_hash/test_files_hash/timestamps).
- **TODO-48** — Definir la gate cache key: el FSM dice `tree_hash`; el review consolidada sugiere tree + lockfile + toolchain + argv + env. No decidir; marcar.
- **TODO-49** — Definir la fuente de comandos del gate (policy vs brief), allowlist, env, timeouts, límites de output y process group.
- **TODO-50** — Definir test integrity: globs, parser de skip, tests nuevos vs existentes, semántica de “inmutable”, y qué hacer si no se puede parsear.
- **TODO-51** — Resolver `SEAL_BROKEN`: `NEXT §2.5` lo nombra, pero no está en el event list del FSM. ¿Se mapea a `gate_fail`, `gate_error`, `BLOCKED` o se agrega al FSM? No decidir.
- **TODO-52** — Definir end-of-turn validation: cuándo se recalcula, qué se compara (handoff vs seal), y cómo se mapea un mismatch a un evento existente.
- **TODO-53** — Definir artifact store: layout, index, refs (`artifact://...`), write path, GC, retención, permisos.
- **TODO-54** — Definir post-gate: comandos, cache, diferencia con el gate normal, y mapeo `post_gate_fail`.
- **TODO-55** — Definir criterio de `not_reproduced`: test que pasa, falla por compile/setup, o no reproduce; `FSM` dice “falla por comportamiento, no compile/setup” pero no el parser.
- **TODO-56** — Definir cómo se integran hidden tests sin que el runtime los vea; el benchmark es externo (`NEXT §2.4`, §2.9).

### 5.3 ProfileController

#### 5.3.1 Documentado [D]

- Default: **1M parallel 1**, MTP on (`NEXT §2.3`).
- **P4 256k** para tareas cortas o paralelismo; MTP on; 4 slots; slot sessions 0.77 GiB c/u = 3.08 GiB VRAM total; margen chico; KV int8 en RAM pinned (2.58 GiB/slot) (`NEXT §2.3`).
- **`seq-256k` no es un perfil del harness**; es fallback manual/externo del operador (`NEXT §2.3`; `FSM §10`).
- Rechazar `1M` con `parallel > 1` (`NEXT §2.3`).
- Fallback real: **conservar el perfil ya cargado** si cumple los mínimos de la tarea (contexto/slots/tools); si no, `PAUSED`/`ESCALATE` (`NEXT §2.3`).
- Cambio de perfil: restart (~25–30 s), sin workers activos, en task boundary (`NEXT §2.3`).
- El Orchestrator elige en `TRIAGE`/`PLAN`; el `ProfileController` hace restart/preflight (`/props`, `/metrics`) y actualiza `limit.context` (`NEXT §2.3`).
- `1M` cold prefill ~470 s; usar cache/reuse; no cambiar por turno (`NEXT §2.3`).
- `1M` batch 3 es problemático (3 × 10.31 GiB pinned KV = 30.9 GiB); OpenCode 1M mapea a parallel 1 (`NEXT §2.3`).
- `PROFILE` es un gate pre-task, no un template state; el FSM usa `PROFILE`/`PROFILE_SWITCH`; el controller posee restart, preflight y actualización de `limit.context`; no es un FSM de sesión separado (`FSM §14` decisión 1).
- `1M` exige `parallel=1`; `P4` exige 256k/4 y VRAM libre; si el switch falla, se conserva el perfil actual; si cumple mínimos, se registra la annotation `profile_degraded` (ledger/telemetría) y sigue; si no, `PAUSED`/`ESCALATE` (`FSM §10`; D-14).
- `switch_attempts < 2`; al segundo fallo → `ESCALATE` (`FSM T-08`, T-09).

#### 5.3.2 TODO de ProfileController

- **TODO-57** — Definir archivo/estructura de perfiles (`profiles.yaml` no está en la lista de `NEXT §2.2`; `compaction.yaml` sí). No inventar ubicación.
- **TODO-58** — Definir launcher/restart concreto, health checks, timeouts, criterios de `props_match(n_ctx, slots)`, VRAM/RAM mínimos y monitoreo OOM.
- **TODO-59 — RESUELTO (D-14).** `profile_degraded` = annotation del ledger + telemetría (`requested_profile`, `effective_profile`, `degraded_reason`). No es evento ni estado.
- **TODO-60** — Definir cómo se actualiza `limit.context` en OpenCode y si requiere reload/restart del server/provider.
- **TODO-61** — Definir si el perfil es global/machine-wide o por run, y cómo se serializan switches con runs concurrentes.
- **TODO-62** — Definir mínimos de tarea (context/slots/tools) por rol/template y el fallback exacto.
- **TODO-63** — Definir semántica de `current`, `1m`, `p4-256k` y el tratamiento de un perfil `seq-256k` ya cargado.

### 5.4 LandingController

#### 5.4.1 Documentado [D]

- `INTEGRATE` es un composite con `LANDING_QUEUED → LANDING_APPLY → LANDING_GATE → done` (`FSM §10.1`).
- Lock/queue por proyecto: un landing a la vez; las sesiones paralelas esperan en `LANDING_QUEUED`; el lock se libera al terminar el gate (`FSM §10.1`).
- Apply: aplica el árbol/patch verificado al branch/worktree de integración. Direct: cherry-pick/commit del único árbol; Feature: patch de la tarea verificada (`FSM §10.1`).
- Gate cache: si el `tree_hash` landeado coincide con el verificado, se reutiliza el log sellado; si cambió (rebase/merge), corre `post_gate` (`FSM §10.1`).
- Conflictos: `integrate_conflict` → `REPAIR`/`ESCALATE`; nunca merge silencioso (`FSM §10.1`).
- Evidencia: `landing_ok`, `landed_commit`, `tree_hash`, `gate_ref`; `DONE` exige `landing_ok` (`FSM §10.1`).
- Direct `INTEGRATE` es **requerido (B)**; no es opcional (`FSM §14` decisión 3).
- `landing_lock`, `landing_tree_match`, `landing_ok`, `post_gate_pass` son guards (`FSM §4.1`).
- Conflictos: `integrate_conflict` → `REPAIR` si `repair_ok`; si no, `ESCALATE`/`REPLAN` (`FSM I-02`, I-03).

#### 5.4.2 TODO de LandingController

- **TODO-64** — Definir identidad de proyecto, lock file, heartbeat, stale lock, queue y fairness. El FSM solo dice “lock/queue por proyecto”.
- **TODO-65** — Definir target branch, integration worktree, base commit/ancestor, y si se landea a la branch actual o a una branch de integración.
- **TODO-66** — Definir mecánica exacta de apply (git commands), autor/mensaje de commit, y cómo se preserva el `tree_hash`.
- **TODO-67** — Definir la gate cache key completa; `FSM` dice `tree_hash`, el review sugiere más componentes.
- **TODO-68** — Definir post-gate y su relación con el gate normal.
- **TODO-69** — Definir crash recovery durante apply (árbol parcial, lock, commit).
- **TODO-70** — Definir mapeo de conflictos y prioridad de la queue.
- **TODO-71** — Definir schema de evidencia de landing y su lugar en el ledger.

### 5.5 Escalation y Pause

#### 5.5.1 `ESCALATE` / `AWAIT_HUMAN` [D]

Payload (`FSM §10.2`):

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

- TTL por reason: security/destructive 1 h; ambiguity/repeated_failure 24 h; configurable (`FSM §10.2`; `NEXT §2.6`).
- `human_decision` no es un blocker técnico: el payload incluye `interaction_required` (pregunta y opciones cerradas, `recommended_id` si existe); no se re-pregunta por `CLARIFY` (`FSM §3.6.1`).
- Timeout → `PAUSED`; nunca auto-approve (`FSM §10.2`).
- `human_approved`/`human_rejected` con `scope: once|task|run`, reason y `resume_state`; ledger (`FSM §10.2`).
- Al resumir, revalidar `constraint_epoch`, `tree_hash` y estado del repo; si cambió → `REPLAN` (`FSM §10.2`).
- Irreversible/security: humano. Riesgo semántico alto: auditoría T1 automática; el humano no reemplaza el review, autoriza (`FSM §10.2`).
- `verdict=fail` es binding; override requiere humano (`NEXT §2.5`).
- `ESCALATE` es compuesto con `AWAIT_HUMAN` (`FSM §14` decisión 6).

#### 5.5.2 `PAUSED` [D]

`FSM §10.3`:

- Persistir: `paused_from`, `resume_state`, `constraint_epoch`, `task_id`, `attempt`, `profile`, `mode`, `worker_lease`, `checkpoint_ref`, `pending_user_messages`, `artifact_refs`.
- Triggers: `user_pause`, `orchestrator_unavailable`, `infra_timeout`, `clarify_timeout` con target bajo, `human_timeout`, pausa manual.
- Si hay worker activo: checkpoint/cancel con grace period; no pausar en medio de un write.
- Al resumir: validar ledger, artifact hashes, `tree_hash`, perfil y worker; si algo cambió o falta → `REPLAN`/`CLARIFY`.
- `ABORTED_SAFETY` no se reanuda; `PAUSED` sí.
- `PAUSED` es history state resumible, no terminal (`FSM §14` decisión 7).

#### 5.5.3 TODO de Escalation/Pause

- **TODO-72** — Definir canal de approvals: CLI, TUI de OpenCode, `harness-tui`, API; identidad/auth del humano; idempotencia de approve/reject.
- **TODO-73** — Definir persistencia de timers/TTL y qué pasa si el runtime está caído cuando vence.
- **TODO-74** — Definir si el payload puede llevar campos extra (`created_at`, `ttl_s`, `decision_history`) y su schema.
- **TODO-75** — Definir semántica de `scope: task/run` (¿afecta escalations futuras del mismo task/run?).
- **TODO-76** — Definir `checkpoint_ref` y el mecanismo de checkpoint/cancel del worker.
- **TODO-77** — Definir cómo se reanuda `PAUSED` cuando `origin` ya no es válido y cómo se elige `REPLAN` vs `CLARIFY`.
- **TODO-78** — Definir `pending_user_messages` y el orden con `AWAIT_USER`/`AWAIT_HUMAN`.

### 5.6 Brief rendering [D]

El driver renderiza el brief en un orden fijo; los detalles críticos no van en el medio (`FSM §3.4` `brief.render(task)`; `core/README.md`). El orden es:

1. `goal`
2. `acceptance_criteria` (texto verbatim)
3. `constraints` (texto verbatim)
4. `allowed_paths`
5. `spec_ref` y referencias a artefactos
6. la próxima acción única, al final

- Si un campo no aplica al rol, se omite sin reordenar el resto.
- `spec_ref` es el artifact URI del spec o request verbatim y es la fuente de verdad; `context` es un resumen acotado y no lo reemplaza. El adapter no parafrasea `acceptance_criteria[].text` ni `constraints[]`.
- El brief se valida ya renderizado (§5.1.3); inválido → `SCHEMA_REPAIR`.

---

## 6. CLI y API local — DRAFT

**No hay decisión sobre la superficie.** Esta sección es una propuesta candidata para discusión; el usuario es dueño de nombres, transporte, auth, versionado y semántica. No implementar como contrato. Los nombres y paths de las tablas son **placeholders de cobertura**, no una propuesta aprobada ni una preferencia.

### 6.1 CLI candidato (DRAFT)

| Comando | Propósito | Evento FSM propuesto |
|---|---|---|
| `harness run start ...` | Iniciar run; devolver `run_id` + attach | `run_start` |
| `harness run status <run_id>` | Estado/task/counters/perfil/modelo | — |
| `harness run list` | Listar runs | — |
| `harness run pause/resume/stop <run_id>` | Control | `user_pause`/`user_resume`/`user_abort` |
| `harness run message <run_id>` | Clarify/mensaje | `clarify_answer`/`user_message` |
| `harness run override <run_id>` | Cambiar constraint | `constraint_override`/`user_override` |
| `harness models resolve` | Resolver modelo; opcional escribir lock | — |
| `harness models list/show` | Ver registry | — |
| `harness profiles status/preflight` | Perfil actual/preflight | — |
| `harness gate show/verify` | Ver/verificar seal | — |
| `harness landing status` | Lock/queue/post-gate | — |
| `harness escalate list/show/approve/reject/resume` | Approvals | `human_*` |
| `harness events tail/ledger query/verify` | Observabilidad/auditoría | — |
| `harness artifacts get` | Leer artifact | — |
| `harness report <run_id>` | Métricas | — |
| `harness doctor` | Salud | — |
| `harness config validate` | Validar config | — |

### 6.2 API candidata (DRAFT)

| Método | Path | Propósito |
|---|---|---|
| `POST` | `/v1/runs` | Crear run |
| `GET` | `/v1/runs`, `/v1/runs/{id}` | Listar/estado |
| `POST` | `/v1/runs/{id}/pause|resume|abort` | Control |
| `POST` | `/v1/runs/{id}/messages` | Clarify/mensaje |
| `POST` | `/v1/runs/{id}/overrides` | Constraint override |
| `GET` | `/v1/runs/{id}/events` | Stream de eventos |
| `GET` | `/v1/runs/{id}/tasks`, `/report` | Task graph/métricas |
| `POST` | `/v1/models/resolve` | Resolver |
| `GET` | `/v1/models`, `/v1/profiles` | Registry/perfiles |
| `GET` | `/v1/gates/{id}`, `?tree_hash=` | Seal/cache |
| `POST` | `/v1/gates/{id}/verify` | Verificar hashes |
| `GET` | `/v1/landings`, `/v1/projects/{id}/lock` | Landing/lock |
| `GET` | `/v1/escalations`, `/v1/escalations/{id}` | Escalations |
| `POST` | `/v1/escalations/{id}/decision` | Approve/reject/resume |
| `GET` | `/v1/doctor`, `/v1/health` | Salud |
| `GET` | `/v1/artifacts/{sha256}` | Artifact read-only |

### 6.3 TODO de CLI/API

- **TODO-79** — Decidir transporte (HTTP vs IPC/UDS/TCP), auth local, bind, TLS (si aplica), versionado y formato de errores.
- **TODO-80** — Decidir nombres finales, payloads, idempotencia (`Idempotency-Key`, `expected_seq`), paginación, SSE/streaming.
- **TODO-81** — Decidir qué operaciones son públicas vs internas: ¿se expone `gate.run`?, ¿`landing.apply`?, ¿`profile.switch`? Propuesta: no exponer mutaciones que salten el FSM.
- **TODO-82** — Decidir el canal de approvals/questions (CLI vs API vs TUI) y la identidad del humano.
- **TODO-83** — Decidir el `attach` a OpenCode TUI (URL/sesión/comando) y qué parte es responsabilidad del adapter.
- **TODO-84** — Decidir si el CLI habla con el runtime o lee archivos; el FSM exige que el estado sea del Driver, no del CLI.
- **TODO-85** — Decidir exit codes, formatos `--json` y compatibilidad.

---

## 7. Observabilidad

### 7.1 Definiciones documentadas [D]

`benchmark/metrics-spec.md`:

- Tokens: `input`, `cached_read`, `cached_write`, `output`, `reasoning`, `total`, `cache_hit_ratio`.
- Normalización por provider: DeepSeek/OpenAI (`prompt_cache_hit_tokens` → `cached_read`, `prompt_cache_miss_tokens` → `input`, `completion_tokens` → `output`); Anthropic (`cache_read_input_tokens`, `cache_creation_input_tokens`, input restante); Strata (log `prompt N = R reused + C read` → `cached_read=R`, `input=C`, `output` del bloque `generated`; si no hay log, usage del response).
- Turnos: `model_steps`, `orchestrator_steps`, `worker_steps`, `tool_calls`, `subagent_spawns`, `gate_runs`, `repair_cycles`, `human_interactions`, `transitions`.
- No confundir “turno” con “tool call” ni con “transición”; reportar los tres.
- Registro por tarea: `run_id`, `task_id`, `template`, `role`, `phase`, `outcome`, `tokens`, `turns`, `cache_hit_ratio`, `wall_clock_s`, `human_time_s`, `cost_usd`, `model_resolution`, `profile`, `gate_result` (`metrics-spec §2`).
- Dónde medir: OpenCode (`session.usage.recorded`, `session.step.ended`, `SessionStats`; `/context/usage` no está en 2.3.0), provider usage, harness ledger por `run_id/task_id/role/phase`, benchmark/evaluator externo (`metrics-spec §3`).
- Reporte: por tarea/template/rol/fase; tokens separados; `tokens_per_solved_task`, `turns_per_solved_task`, `cost_per_solved_task`; mediana/IQR; outliers aparte; no usar tokens/turnos como hard budget; reportar `cache_hit_ratio` por tarea y por compaction; reportar tiempo humano de clarify/approval (`metrics-spec §4`).
- Decisiones: integrity/gates/calidad primero; después costo/tiempo; no rankear con muestra chica (`metrics-spec §5`).

### 7.2 Requisitos de instrumentación [D]

- El harness registra ledger por `run_id/task_id/role/phase`, transiciones, gate runs, repair cycles, human interactions (`metrics-spec §3`).
- El benchmark/evaluador externo registra gate result, outcome y cost; **no confía en logs del harness** (`metrics-spec §3`).
- El reporte de runtime debe poder exportar el registro por tarea de §2; el benchmark agrega/compara.

### 7.3 TODO de observabilidad

- **TODO-86** — Definir taxonomía de eventos del runtime (nombres, familias, atributos), separada o no del ledger. `metrics-spec` define métricas, no eventos.
- **TODO-87** — Definir storage de telemetría (ledger `cost`, archivo sidecar, DB) y retención.
- **TODO-88** — Definir cómo se capturan `session.step.ended`/usage de OpenCode por versión y cómo se correlacionan con `task_id/role/phase`.
- **TODO-89** — Definir price table/fuente de costos, costo local Strata (0/GPU-hour/amortizado) y `cost_usd` cuando falta precio.
- **TODO-90** — Definir métricas de cache: gate hit, prompt cache, compaction cache; cómo se calcula `cache_hit_ratio` por compact.
- **TODO-91** — Definir redacción de prompts/logs, retención y acceso.
- **TODO-92** — Definir agregación local (`harness report`) vs benchmark; no rankear en runtime.

---

## 8. Seguridad C+

### 8.1 Modelo documentado [D]

`NEXT §2.4`:

- **C+**: mismo usuario, shell libre, lectura amplia para investigar, escritura limitada a worktree + `/tmp/harness-<run>`, sin container.
- El shell puede salir de la superficie; la superficie es **política**, no sandbox.
- Secrets/config denegados por policy, no enforcement.
- Gate y artifact store/ledger fuera del worktree; el seal es **auditoría**, no tamper-proof bajo C+.
- Hidden tests/evaluator **fuera del host del agente**; benchmark con evaluador en container (A).
- No usar C+ para repo real con secretos; B/A para eso.

### 8.2 No-garantías documentadas [D]

C+ no garantiza:

- aislamiento de shell ni de filesystem;
- inmutabilidad de ledger/artefactos ante el mismo usuario;
- prevención de prompt injection desde el repo;
- prevención de exfiltración de secretos;
- redaction de egress a providers cloud;
- aislamiento multi-usuario/multi-tenant;
- enforcement de `allowed_paths` sobre shell;
- detección de debilitamiento semántico de tests más allá de hashes.

### 8.3 Controles documentados [D]

- Write scope: worktree + temp dir; allowed paths en brief; permisos del adapter; gate/artefactos fuera (`NEXT §2.4`).
- Secretos/config: deny por policy; charters prohíben leer secretos; no hay enforcement (`NEXT §2.4`; charters).
- Evidencia: harness-owned gate/seal; hashes; artifact store fuera; seal auditoría (`NEXT §2.5`).
- Hidden tests: fuera del host; evaluator A container; diff one-way (`NEXT §2.4`, §2.9).
- C+ solo para repos descartables/sin secretos; B/A para repo real (`NEXT §2.4`).
- No hard budgets de calidad; safety ceiling separado (`NEXT §2.6`).

### 8.4 TODO de seguridad

- **TODO-93** — Definir el deny list exacto de secretos/config y cómo se aplica (policy vs adapter vs ambos).
- **TODO-94** — Definir write-scope enforcement y qué hacer ante un write fuera de scope (¿`blocked`, `gate_fail`, `FAILED`?). El FSM no lo define.
- **TODO-95** — Definir control plane local: bind, auth, `OPENCODE_DISABLE_PROJECT_CONFIG=1`, managed config, no project plugins/skills/MCP, `remoteAccepted`, password rotation. `NEXT §4` lo lista como setup pendiente; no está decidido como spec.
- **TODO-96** — Definir egress/data_class/redaction y si hay proxy. `NEXT §6` marca “egress a providers cloud sin redaction” como riesgo abierto.
- **TODO-97** — Definir cómo se verifica que hidden tests no estén en el worktree/host.
- **TODO-98** — Definir threat model formal y criterios B/A; `NEXT` solo da la dirección.
- **TODO-99** — Definir permisos de artifact store/ledger y si hay hash chain/firma. `NEXT` dice auditoría, no tamper-proof.
- **TODO-100** — Definir si las recomendaciones de la review consolidada (control plane loopback/auth, secrets, MCP deny, etc.) se adoptan; la review no es una decisión cerrada.

---

## 9. Fases y milestones

### 9.1 Orden documentado [D]

`NEXT §7`:

| Fase | Contenido documentado |
|---|---|
| **0** | Core artifacts + driver/ledger + gate + schemas/charters + roles/models/policies. |
| **1** | OpenCode adapter + Direct end-to-end + gate/seal + C+. |
| **1.5** | Auto-compact sin children + A/B compact on/off. |
| **2** | Feature + Verifier + TDD/evidence + LandingController. |
| **3** | Benchmark smoke (B0/B1/H) + evaluator A. |
| **4** | Confirmatorio; children/parallel + compact con children; segundo adapter solo si hay necesidad real. |

### 9.2 Scheduling resuelto [D]

Milestone 1.5 va **al final de Fase 1 y antes de Fase 2**. `NEXT §7` fue corregido; `TODO-101` queda resuelto.

### 9.3 Contenido documentado por fase

#### Fase 0 — Core [D]

`NEXT §7`, §4:

- `core/roles.yaml`, `core/models.yaml`, `core/providers.yaml`, `core/policies/*.yaml`.
- Driver determinista + ledger append-only; sin imports de OpenCode.
- Gate/seal; schemas/charters; ejemplos/validator (faltan).
- `models.lock` y validación de config.
- CLI/API skeleton (forma TODO).
- Tests de FSM/ledger/gate/replay (mecanismo TODO).

#### Fase 1 — OpenCode adapter + Direct [D]

`NEXT §7`, §4:

- OpenCode adapter: agents, permissions, system/subagent, plugin/client 2.3.x.
- Direct end-to-end.
- Gate/seal + C+.
- Setup: `OPENCODE_DISABLE_PROJECT_CONFIG=1`; managed config; provider IDs; Docker evaluator (para benchmark).
- Perfil 1M/P4 y `limit.context` (mecanismo TODO).
- TUI de ejecución (OpenCode) y attach (forma TODO).

#### Fase 2 — Feature + Verifier [D]

`NEXT §7`, §2.5, §2.6:

- Feature + Verifier clean-context.
- TDD/evidence; REPRODUCE.
- LandingController.
- Gate cache, conflictos, post-gate.
- Escalation/Pause.
- Tests de evidencia stale, test integrity, repair.

#### Fase 3 — Benchmark smoke [D]

`NEXT §2.9`, §7:

- Pilot = smoke test, no ranking.
- B0 stock single T1; B1 native OpenCode delegation tiered; H.
- Evaluator A container, hidden tests, sin red, diff one-way.
- 24–27 runs (pilot); mismo prompt/repo/gates; clarify con canal/oráculo; juez independiente; model/profile pinning; gate/task calibration; fault injection; T2 calibration.
- Métricas de `metrics-spec`; decision rule pre-registrada.
- `docs/benchmark-protocol.md` falta (`NEXT §4`).

#### Milestone 1.5 — Auto-compact sin children [D]

`NEXT §2.10`; `FSM §12`:

- Al final de fase 1, antes de fase 2 (contradicción §9.2).
- Sin children; un worker.
- Driver externo; native 85% backstop; custom 25% policy.
- Secuencia: artifacts + handoff → `compact` (steer) + `prompt` (queue) → fin de turno → `compaction.ended` → nuevo turno.
- Subagentes: si hay children activos, **no compactar**; `COMPACT_DEFERRED_CHILDREN`; children/parallel es fase 2/4.
- Cache hit nativo medido: 2.8% en compactions vs 97.2% en steps; alinear `agents.compaction.model` al mismo modelo+variant; si sigue bajo, `/generate` + hook `session.compaction`; native fallback; no pre-warm.
- `keep.tokens` 24k; `compaction.auto` 85% backstop; no `buffer:"75%"`.
- Tests: orden compact→handoff, compact mid-turn, child report durante compact, crash después del compact, retry idempotente, modelo remoto.

#### Fase 4 — Children/parallel + confirmatorio [D]

`NEXT §2.10`, §7:

- Children/parallel; `AWAIT_CHILDREN`; compact con children.
- Confirmatorio 24–30 tareas.
- Segundo adapter solo si hay necesidad real.
- Deferred: 4×256k/1M batch, disk restore, Cleaner/Architect/Auditor como roles, portable runtime, cross-harness.

### 9.4 TODO de fases

- **TODO-102** — Definir exit criteria y deliverables por fase; `NEXT §7` da objetivos, no criterios de aceptación.
- **TODO-103** — Definir test strategy/acceptance por fase (unit, replay, crash, adapter contract, C+ security, benchmark).
- **TODO-104** — Definir quién es dueño de `docs/benchmark-protocol.md` y cuándo se escribe.
- **TODO-105** — Definir el gate entre fase 3 y fase 4 (¿qué resultados del smoke habilitan el confirmatorio?).
- **TODO-106** — Definir el diseño del A/B compact on/off (tareas, métricas, muestra, criterio de comparación) además del orden de implementación.
- **TODO-108** — Definir cómo se mapean `RUNNING` y los estados `COMPACT_*` de `FSM §12` al FSM v0.1 sin agregar estados, y si `COMPACT_DEFERRED_CHILDREN` es evento, guard o telemetría.

---

## 10. Open questions, riesgos y supuestos

### 10.1 Decisiones faltantes (TODO)

| ID | Decisión faltante | Sección |
|---|---|---|
| TODO-01 | Contrato runtime ↔ CLI/TUI/benchmark; API pública vs interna | §1.4 |
| TODO-02 | Canal de management de `harness-tui` | §1.4 |
| TODO-03 | Cómo se muestra el estado en la TUI de OpenCode | §1.4 |
| TODO-04 | Topología de procesos/lifecycle del runtime | §2.5 |
| TODO-05 | Transporte de la API local (HTTP/IPC) | §2.5 |
| TODO-06 | Auth/versionado/bind/errores de API | §2.5 |
| TODO-07 | Persistencia de commands/effects; outbox | §2.5 |
| TODO-08 | Prioridades/backpressure/fairness de cola | §2.5 |
| TODO-09 | Concurrencia de runs/workers/await states | §2.5 |
| TODO-10 | Crash recovery operativo (locks, huérfanos) | §2.5 |
| TODO-11 | Shutdown/SIGTERM | §2.5 |
| TODO-12 | `run.json`/snapshot/telemetría | §2.5 |
| TODO-13 | Evento sin transición / guard exception | §2.5 |
| TODO-14 | Roots/precedencia de config | §3.4 |
| TODO-15 | Schemas de config/validator | §3.4 |
| TODO-16 | `models.lock` formato/ubicación/source | §3.4 |
| TODO-17 | Catálogo de roles: en roles.yaml; tier→model abierto | §3.4 |
| TODO-18 | Contenido de policies | §3.4 |
| TODO-19 | `max_steps` en roles.yaml; proyección a OpenCode pendiente | §3.4 |
| TODO-20 | Auth/secrets en providers | §3.4 |
| TODO-21 | Enforcement de “core no OpenCode” | §3.4 |
| TODO-22 | Interfaz exacta de adapter | §4.5 |
| TODO-23 | Mapping rol→agente OpenCode | §4.5 |
| TODO-24 | Mecanismo de handoff | §4.5 |
| TODO-25 | Rol del plugin | §4.5 |
| TODO-26 | Pin de versión/feature detection | §4.5 |
| TODO-27 | Ingestión/reconciliación de eventos | §4.5 |
| TODO-28 | Model/tier/profile projection | §4.4.1 |
| TODO-29 | Lifecycle de worktrees | §4.5 |
| TODO-30 | Children/background subagent | §4.5 |
| TODO-31 | Canal de interactive questions | §4.5 |
| TODO-32 | Tool output: resuelto en `core/policies/tool-output.yaml` + charters | §4.5 |
| TODO-33 | Concurrency cap de subagentes | §4.5 |
| TODO-34 | Tabla FSM machine-readable | §5.1.4 |
| TODO-35 | Modelo de actions/effects | §5.1.4 |
| TODO-36 | Modelo run/task | §5.1.4 |
| TODO-37 | Campos extra del ledger/hash chain | §5.1.4 |
| TODO-38 | Implementación de guards | §5.1.4 |
| TODO-39 | Evento sin transición | §5.1.4 |
| TODO-40 | Counter `verify` max 3 | §5.1.4 |
| TODO-41 | Eventos faltantes del event list | §5.1.4 |
| TODO-42 | `RunView` | §5.1.4 |
| TODO-43 | Formato de decisión | §5.1.4 |
| TODO-44 | Safety ceiling | §5.1.4 |
| TODO-45 | Replay/verify operativo | §5.1.4 |
| TODO-46 | Algoritmos de hashes | §5.2.2 |
| TODO-47 | Schema del seal | §5.2.2 |
| TODO-48 | Gate cache key | §5.2.2 |
| TODO-49 | Comandos/env/timeouts del gate | §5.2.2 |
| TODO-50 | Test integrity | §5.2.2 |
| TODO-51 | `SEAL_BROKEN` mapping | §5.2.2 |
| TODO-52 | End-of-turn validation | §5.2.2 |
| TODO-53 | Artifact store | §5.2.2 |
| TODO-54 | Post-gate | §5.2.2 |
| TODO-55 | `not_reproduced` | §5.2.2 |
| TODO-56 | Hidden tests | §5.2.2 |
| TODO-57 | Archivo de perfiles | §5.3.2 |
| TODO-58 | Launcher/preflight/perfil | §5.3.2 |
| TODO-59 | `profile_degraded` — resuelto: annotation (D-14) | §5.3.2 |
| TODO-60 | `limit.context` update | §5.3.2 |
| TODO-61 | Perfil global vs run | §5.3.2 |
| TODO-62 | Mínimos por tarea | §5.3.2 |
| TODO-63 | `current`/`seq-256k` | §5.3.2 |
| TODO-64 | Proyecto/lock/queue | §5.4.2 |
| TODO-65 | Target branch/worktree | §5.4.2 |
| TODO-66 | Apply/commit | §5.4.2 |
| TODO-67 | Gate cache key | §5.4.2 |
| TODO-68 | Post-gate | §5.4.2 |
| TODO-69 | Crash durante apply | §5.4.2 |
| TODO-70 | Conflictos/queue | §5.4.2 |
| TODO-71 | Evidencia de landing | §5.4.2 |
| TODO-72 | Canal/identidad de approvals | §5.5.3 |
| TODO-73 | Timers/TTL | §5.5.3 |
| TODO-74 | Campos extra de escalation | §5.5.3 |
| TODO-75 | Scope task/run | §5.5.3 |
| TODO-76 | Checkpoint/cancel | §5.5.3 |
| TODO-77 | Resume/`origin` inválido | §5.5.3 |
| TODO-78 | Pending user messages | §5.5.3 |
| TODO-79 | Transporte/auth/versión de API | §6.3 |
| TODO-80 | Nombres/payloads/idempotencia | §6.3 |
| TODO-81 | Operaciones públicas vs internas | §6.3 |
| TODO-82 | Canal de approvals/questions | §6.3 |
| TODO-83 | Attach OpenCode | §6.3 |
| TODO-84 | CLI ↔ runtime | §6.3 |
| TODO-85 | Exit codes/JSON | §6.3 |
| TODO-86 | Taxonomía de eventos | §7.3 |
| TODO-87 | Storage de telemetría | §7.3 |
| TODO-88 | Captura OpenCode | §7.3 |
| TODO-89 | Costos | §7.3 |
| TODO-90 | Cache metrics | §7.3 |
| TODO-91 | Redacción/retención | §7.3 |
| TODO-92 | Agregación runtime vs benchmark | §7.3 |
| TODO-93 | Deny list de secretos | §8.4 |
| TODO-94 | Write-scope enforcement | §8.4 |
| TODO-95 | Control plane hardening | §8.4 |
| TODO-96 | Egress/redaction | §8.4 |
| TODO-97 | Hidden tests verification | §8.4 |
| TODO-98 | Threat model/B/A | §8.4 |
| TODO-99 | Artifact/ledger permissions | §8.4 |
| TODO-100 | Adopción de recomendaciones de review | §8.4 |
| TODO-101 | Orden de milestone 1.5 | §9.2 |
| TODO-102 | Exit criteria por fase | §9.4 |
| TODO-103 | Test strategy por fase | §9.4 |
| TODO-104 | Benchmark protocol ownership | §9.4 |
| TODO-105 | Gate fase 3→4 | §9.4 |
| TODO-106 | Diseño del A/B compact on/off | §9.4 |
| TODO-107 | Alcance de despliegue (single/remote/multi-user) | §1.4 |
| TODO-108 | Mapeo de `RUNNING`/`COMPACT_*`/`COMPACT_DEFERRED_CHILDREN` | §9.4 |

### 10.2 Riesgos documentados

| Riesgo | Fuente |
|---|---|
| C+ no es boundary de seguridad; repo real/secretos requieren B/A. | `NEXT §6` |
| Egress a providers cloud sin redaction. | `NEXT §6` |
| Compact nativo hit 2.8%; arreglar variant/tool snapshot antes de milestone 1.5. | `NEXT §6`; feasibility |
| T2 local vs cloud: calibrar con diffs defectuosos; promover si false-pass alto. | `NEXT §6` |
| B2 Gentle-AI: baseline vs inspiración de portabilidad; no mezclar. | `NEXT §6` |
| Profile switch restart; 1M cold prefill; 1M batch >1 prohibido. | `NEXT §6` |
| Benchmark muestra chica; no rankear con 6 tareas/1 seed; juez independiente; clarify oracle. | `NEXT §6` |
| No hard budgets de calidad; safety ceiling separado; `steps` de OpenCode es budget fijo real, setear explícito. | `NEXT §6` |
| OpenCode API/plugin experimental; 2.3.0 sin `/context/usage`; SDK 2.0.4 sin compact/idle. | feasibility; dossier |
| Hardware 32 GB; 4×256k/1M no entran; OOM. | review consolidada §4.6; `NEXT §5` |
| Verifier T2 local comparte blind spots; false pass. | dossier §3.4; `NEXT §6` |
| Test integrity puede no detectar debilitamiento semántico. | review consolidada B-03 |
| Landing conflict/parallel; pérdida de trabajo. | `FSM §10.1`; `NEXT §6` |
| Crash mid-effect; duplicados/perdidos. | `FSM §9` (replay/reconciliación) |
| Prompt injection desde repo. | review consolidada B-04 |
| Scope creep a UI/benchmark. | `NEXT §1` |

### 10.3 Assumptions usadas (no son decisiones)

| ID | Assumption | Estado |
|---|---|---|
| A-01 | `SEAL_BROKEN` se puede representar como código de falla de `gate_fail`/finding, no como estado/evento FSM. | **No decidido**; confirmar con TODO-51. |
| A-02 | `profile_degraded` es una anotación de ledger/telemetría, no un evento FSM. | **Decidido** (D-14). |
| A-03 | `COMPACT_DEFERRED_CHILDREN` es un guard/telemetría, no un evento FSM. | **No decidido**; confirmar con TODO-108. |
| A-04 | `RUNNING` en `FSM §12` es shorthand del estado FSM previo, no un estado nuevo. | **No decidido**; confirmar con TODO-108. |
| A-05 | Los nombres de operaciones/eventos de OpenCode en §4.4 son version-specific y deben verificarse/pinnearse. | **No decidido**; TODO-26. |
| A-06 | La tabla FSM se puede cargar desde una representación machine-readable sin cambiar su semántica. | **No decidido**; TODO-34. |

---

## 11. Mapa de fuentes

- `docs/NEXT-SESSION.md` — handoff autoritativo; artefactos, tiers, providers, perfiles, C+, gate, FSM, contratos, portabilidad, benchmark, auto-compact, entorno, riesgos, orden.
- `docs/fsm-spec.md` — estados, eventos, tabla, guards, acciones, counters, templates, decisiones, persistencia/replay, ProfileController, LandingController, escalation, pause, stale work, clarify, phase 1.5, resolved decisions.
- `core/README.md` — core neutral, versionado, validación, artefactos/evidencia, brief/handoff, decisiones, catálogo vs charter.
- `core/schemas/common.v1.json`, `task-brief.v1.1.json`, `handoff.v1.1.json`, `decisions.v1.json`.
- `core/charters/{orchestrator,builder,verifier,researcher,architect}.md`.
- `benchmark/metrics-spec.md` — tokens, turnos, registro, fuentes, reporte, decisiones.
- `docs/reviews/auto-compact-feasibility.md` — compact, cache 2.8%, eventos, secuencia, SDK limits.
- `docs/reviews/consolidated-review.md` — findings y recomendaciones; no todas son decisiones cerradas.
