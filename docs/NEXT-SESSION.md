# Next session — local harness handoff

Fecha: 2026-12-13  
Leer primero este documento. Después: `docs/fsm-spec.md`, `core/README.md`, `core/schemas/*`, `core/charters/*`, `benchmark/metrics-spec.md`.  
Si algo contradice documentos viejos (`docs/design-dossier.md`, reviews), **este documento y `docs/fsm-spec.md` ganan**.

---

## 1. Qué estamos construyendo

Tres artefactos separados:

1. **Runtime (`harness`)** — el harness headless/UI-agnostic: FSM, ledger, sesiones, adapters, gate, controllers. Expone **CLI + API local**. No construye UI propia.
2. **TUI (`harness-tui`)** — app de configuración/management, separada del runtime: providers, models, roles/tiers, compaction, doctor, diff/apply, provisioning de agentes. No ejecuta sesiones.
3. **Benchmark (`harness-bench`)** — runner/evaluador externo, en container, con hidden tests y métricas. No es parte del harness.

**OpenCode** es el primer adapter/backend y aporta la UI de ejecución en el first slice (su TUI). No construimos UI propia; `gentle-shell` es opcional y no se usa.

**Arquitectura:** D — portable core + OpenCode adapter first, **zero portable runtime**. El core no importa OpenCode. La adapter interface se extrae después del primer slice.

---

## 2. Decisiones confirmadas

### 2.1 Tiers y roles

- Tiers: `lead` (T1, más inteligente), `review` (T2), `exec` (T3, local).
- Base roles:
  - **Orchestrator** (lead): decision service stateless; no escribe, no corre shell, no llama subagentes; emite decisiones estructuradas.
  - **Builder** (exec): single writer; implementa + tests; modos `build|repair|cleanup`.
  - **Verifier** (review): clean-context, read-only; verifica criterios, production diff, test quality y provenance.
  - **Researcher** (review): read-only; evidencia con refs.
- Condicional: **Architect** (lead, read-only, ADR/design). Solo cuando se dispara DESIGN.
- Modos/lentes, no roles:
  - `cleanup` = Builder mode.
  - `structural`/`security` = Verifier@lead mode.
  - DB/UX/Systems = lenses/rubrics; no roles.
  - `test_author`/`plan_review` = modos opcionales high-risk.
- Catálogo 8–10 entradas; main loop activa 3–5.
- Hard constraints vs soft quality: una tarea fallida/bloqueada es mejor que una que viola seguridad, secretos, integridad de datos/tests, allowed paths, API pública/deps sin aprobación, o provenance. Soft issues (naming, duplicación menor, estilo) no son razón para fallar; se registran y se sigue.

### 2.2 Model registry y providers

- Archivos: `providers.yaml` (discovery/auth), `models.yaml` (facts/overrides), `models.lock` (resuelto con `source: provider|override|default`), `roles.yaml` (role→tier/model_ref), `compaction.yaml` (política).
- Provider primario: **`opencode-go`** para lead/review cloud; **`strata`** para exec local. Cualquier provider/model debe poder elegirse.
- Modelos disponibles relevantes: `opencode-go/deepseek-v4.1-flash`, `opencode-go/hy4-flash`, `opencode-go/deepseek-v4-pro`; local `strata` 1M/P4.
- Datos de modelos cloud (D-07): catálogo vivo `https://opencode.ai/inference/go/v1/models` + snapshot pinneado `core/catalog/go.catalog.json`; si un campo no está, queda `unknown` y los guards que lo necesiten fallan cerrado; sin defaults inventados.
- El registry es también policy/security boundary: `locality`, `data_class`, capabilities, context, output, cost, fallbacks, compaction.
- TUI separada; CLI + API local para automatización.

### 2.3 Perfiles de inferencia

- **Default: 1M parallel 1**, MTP on.
- **P4 256k** para tareas cortas o paralelismo; MTP on. 4 slots; slot sessions 0.77 GiB c/u = 3.08 GiB VRAM total; margen chico. El KV (int8) va a RAM pinned: 2.58 GiB por slot.
- **`seq-256k` no es un perfil del harness**; es un fallback manual/externo del operador.
- Rechazar `1M` con `parallel > 1`.
- Fallback real: **conservar el perfil ya cargado** si cumple los mínimos de la tarea (contexto/slots/tools); si no, `PAUSED`/`ESCALATE`.
- Cambio de perfil: restart (~25–30 s), sin workers activos, en task boundary. El Orchestrator elige en `TRIAGE`/`PLAN`; el `ProfileController` hace restart/preflight (`/props`, `/metrics`) y actualiza `limit.context`.
- `1M` cold prefill ~470 s; usar cache/reuse; no cambiar por turno.
- 1M batch 3 es problemático (3 × 10.31 GiB pinned KV = 30.9 GiB); OpenCode 1M mapea a parallel 1.

### 2.4 Ejecución / seguridad

- **C+**: mismo usuario, shell libre, lectura amplia para investigar, escritura limitada a worktree + `/tmp/harness-<run>`, sin container.
- El shell puede salir de la superficie; la superficie es **política**, no sandbox. Secrets/config denegados por policy, no enforcement.
- Gate y artifact store/ledger fuera del worktree; el seal es **auditoría**, no tamper-proof bajo C+.
- Hidden tests/evaluator **fuera del host del agente**; benchmark con evaluador en container (A).
- No usar C+ para repo real con secretos; B/A para eso.

### 2.5 Gate, evidencia y TDD

- El **harness** corre el gate final; el Builder no se autoaprueba.
- Log sellado con 3 hashes: `tree_hash`, `test_files_hash`, `log_sha256`; metadata: command, exit code, timestamps. Se recomputan al final del turno; mismatch → `SEAL_BROKEN`.
- Verifier lee el log sellado; no re-ejecuta la suite completa por defecto; solo subsets/probes ante anomalía.
- TDD: Builder escribe tests; harness corre el repro de bugfix en base commit y sella red log; tests existentes inmutables por hash; tests nuevos permitidos.
- Verdict `fail` es binding; override requiere humano.
- Builder `status=done` significa “listo para el gate”, no “gate pasado”.

### 2.6 FSM

- Spec cerrada: **`docs/fsm-spec.md` v0.1**.
- Driver determinista dueño del estado/transición; Orchestrator emite decisiones (`TriageDecision`, `PlanDecision`, `RepairDecision`, `ProfileDecision`, `ClarifyDecision`, `IntegrateDecision`), nunca estados ni `fsm_transition`.
- Ledger append-only; event log; run-to-completion; idempotency keys; replay.
- Direct: `TRIAGE → PROFILE → CLARIFY? → PLAN(minimal) → DISPATCH → BUILD → GATE → REPAIR? → INTEGRATE → DONE/FAILED`.
- Feature: `... → BUILD → GATE → VERIFY → INTEGRATE → DISPATCH(next) → DONE`.
- Bugfix: Feature + `REPRODUCE` antes de `BUILD`.
- Direct high-risk: `risk=high` → `VERIFY`/T1; `critical/irreversible` → `ESCALATE` humano.
- `INTEGRATE` en Direct: **B**, requerido; `LandingController` con lock/queue por proyecto, apply, gate cache por `tree_hash`, conflictos → `REPAIR`/`ESCALATE`.
- `REPRODUCE`: Builder escribe test; harness lo corre en base y sella.
- `ESCALATE`: compuesto `AWAIT_HUMAN`; payload; TTL configurable (24 h default; security 1 h); timeout `PAUSED`; approvals con `scope: once|task|run`; revalidar epoch/repo al resumir.
- `PAUSED`: history state persistido; validar al resumir; si no coincide → `REPLAN`/`CLARIFY`.
- `STALE_WORK`: evento/guard, no estado; epoch mismatch → `REPLAN`/`CLARIFY`.
- Counters: repair 2, replan 2, schema repair 2, infra retry 3, stall 2, transitions 40 run-global (sin reset por replan/clarify); `verify` 3 **por tarea** (D-24, reset al iniciar cada tarea); `safety > risk > no_progress > same_signature > counters > success`.
- Safety ceiling separado del quality budget; no hay hard budget de tokens/tiempo por tarea.

### 2.7 Contratos y charters

- `core/schemas/common.v1.json`, `task-brief.v1.1.json`, `handoff.v1.1.json`, `decisions.v1.json`.
- `core/charters/orchestrator.md`, `builder.md`, `verifier.md`, `researcher.md`, `architect.md`.
- `confidence` eliminado; `next` advisory; `blocked_reason` obligatorio para blocked/failed; `constraint_epoch` en brief/handoff; evidencia stale no puede pasar.
- Charters sin tier/trigger/métricas; eso va al catálogo. Hard/soft constraints documentado.
- Falta: ejemplos válidos/inválidos + validator de schemas.

### 2.8 Portabilidad

- D: core neutral; OpenCode adapter thin; runtime OpenCode-specific en el first slice; adapter interface después. No portable runtime, no segundo adapter ahora.
- Model registry con capability/locality/data_class; adapter interface se extrae del código que funciona.

### 2.9 Benchmark

- Evaluador **A**: container Docker separado, hidden tests adentro, sin red, diff one-way; no confía en logs del harness.
- Pilot = smoke test, no ranking. Baselines: B0 stock single T1, B1 native OpenCode delegation tiered, B2 Gentle-AI (native o product trial), H. B2 no se mapea a tiers sin documentar que se modifica; conflicto de interés si construimos capa Gentle-AI-style.
- Mismo prompt/repo/gates; clarify con canal/oráculo; juez independiente; model/profile pinning; gate calibration; task calibration; fault injection; T2 calibration.
- Métricas: `benchmark/metrics-spec.md` (tokens input/cached/output, turns, cost, human time, gates, preference).
- Decision rule: integrity > acceptable rate > human interaction time > cost > preference; pre-registrar.
- Pilot 24–27 runs; confirmatorio 24–30 tareas después.

### 2.10 Auto-compact

- **Milestone 1.5**, al final de fase 1, antes de fase 2. Sin children; un worker.
- Driver externo; native 85% como backstop; custom 25% policy.
- Secuencia: artifacts + handoff → `compact` (steer) + `prompt` (queue) → fin de turno → `compaction.ended` → nuevo turno.
- Subagentes: si hay children activos, **no compactar**; `COMPACT_DEFERRED_CHILDREN`; children/parallel es fase 2.
- Cache hit nativo medido: **2.8%** en compactions vs **97.2%** en steps. Alinear `agents.compaction.model` al mismo modelo+variant antes de optimizar; si sigue bajo, `/generate` + hook `session.compaction`; native fallback. No pre-warm (write+read > write).
- `keep.tokens` 24k; `compaction.auto` 85% backstop; no `buffer:"75%"`.

---

## 3. Archivos

- `docs/fsm-spec.md` — FSM v0.1 cerrada.
- `docs/runtime-spec.md` — arquitectura del runtime, CLI/API, adapter, controllers.
- `docs/benchmark-protocol.md` — protocolo experimental, baselines, evaluator, decision rule.
- `docs/research/harness-comparison.md` — comparación con harnesses/papers y propuestas (P-01..P-12).
- `docs/driver-design.md` — decisiones D-16..D-21 y slices del driver.
- `docs/OPEN-DECISIONS.md` — **P0/P1/P2 antes de codear**.
- `core/README.md` — reglas de contratos.
- `core/schemas/` — common, task-brief v1.1, handoff v1.1, decisions v1; `validate.py`.
- `core/charters/` — Orchestrator, Builder, Verifier, Researcher, Architect.
- `core/roles.yaml`, `core/models.yaml`, `core/providers.yaml`, `core/policies/*` — catálogo y políticas.
- `core/examples/` — ejemplos válidos/inválidos + validator.
- `benchmark/metrics-spec.md` — tokens/turnos.
- `docs/reviews/consolidated-review.md` — review de 8 subagentes; muchas findings ya resueltas.
- `docs/reviews/auto-compact-feasibility.md` — viabilidad/cache de compact.
- `docs/design-dossier.md` — dossier original; puede estar desactualizado en decisiones resueltas.

---

## 4. Qué falta definir/implementar

**Hecho por los subagentes (documentación, no decisiones):**

- `core/roles.yaml`, `core/models.yaml`, `core/providers.yaml`, `core/policies/*.yaml`; 10/10 YAML parsean.
- `docs/runtime-spec.md`; `docs/benchmark-protocol.md`.
- `core/examples/*` + `core/schemas/validate.py`; 6 válidos, 3 inválidos esperados.
- T2 corregido a local (`strata/strata-qwen4-1m`); promoción a cloud solo con calibración.
- Milestone 1.5 corregido: al final de Fase 1, antes de Fase 2.

**Estado (2026-12-14): P0 completo. Fase 0 iniciada.**

1. ✅ P0 resuelto: D-01 a D-15 (`docs/OPEN-DECISIONS.md`). D-09/D-10 quedan en P1 por timing.
2. ✅ Lenguaje: **TypeScript + Bun 1.4.5** (TypeScript 7.0.2); binario único probado (105 MB).
3. ✅ `git init` + commit inicial `79e2b90` (55 archivos).
4. ✅ **Slice 0.1**: store en `<git-common-dir>/harness/`, ledger JSONL append-only por run, replay determinístico, CLI `harness runs|status|log`; 11 tests.
5. ✅ **Slice 0.2**: gate completo (tree hash, pin en `refs/harness/gates/<tree>`, seal, cache key, before/after, maxBuffer 256 MiB) y loop dogfoodeado con `dev-0001`/`dev-0002`; 33 tests, typecheck limpio.
5b. ✅ **Paquete A del reporte** (`dev-0004`–`dev-0006`): contrato con `spec_ref`/`known_base_failures`/`interaction_required`; protocolo repair/verify R1–R6; turn economy, `tool-output.yaml` y `max_steps`.
5c. ✅ **Driver design D-16..D-21** (`docs/driver-design.md`): artifact store, event schema, tabla FSM, conversación del Orchestrator, adapter y brief producer.
5d. ✅ **Driver 0.3–0.4b2**: artifact store content-addressed; motor FSM con tabla de **88 filas** del path Direct; **230 tests**. 0.4c (Reproduce/Feature) diferido.
5e. ✅ **Driver 0.5 y 0.7**: seed/conversation/decide con Ajv y repair; spec artifact, verbatim check, renderBrief y baseline gate cacheado; **285 tests**.
5f. ✅ **Driver 0.6 adapter**: agentes por rol, `--standalone` con `OPENCODE_CONFIG_CONTENT`, handoff validado, modelo efectivo y tokens desde `session_v2`; IDs reales `strata/strata-qwen4-1m` y `strata/strata-qwen4-256k-p4`; **319 tests**.
5g. ✅ **Driver 0.5c/0.6c/0.8**: cliente Go real con schemas self-contained; lock + land + publish; `runDirect`, wiring y `harness run`; **376 tests**. **Primer e2e real del driver**: modelo local, gate y landing reales, `DONE` (ver `dev/probes/0022-driver-e2e.md`).
5h. ✅ **Run real completo** (`real-e2e-5`, y `real-e2e-6` sin `max_tokens`): Orchestrator Go real + worker OpenCode local + gate + landing. Go requiere `x-opencode-session` y user-agent propio; los contratos de decisión van en el system prompt; **sin cap de completion inventado** (lo aplica el provider/modelo). Resultado `DONE`, landed `7561c40…` en `harness/integration`; **381 tests**.
5i. ✅ **FSM 0.4c**: **95 filas** con Reproduce y ramas Feature (`D-02`, `D-03a/b`, `D-06..D-08b`, `I-01a/b`); driver Direct sigue verde; **399 tests**.
5j. ✅ **Driver 0.8c1a** (`dev-0028`): `runFeature` single-task con `VERIFY` (Verifier read-only T2 local), repair R1–R6 (batch único, `RepairDecision`, recheck blocker-scoped, findings nuevos advisory), blocker sintético del gate, `SCHEMA_REPAIR` máx 2, baseline/diff/gate/handoff como artifacts, ledger `verify_dispatched`/`verify_verdict`/re-dispatch por attempt, plan contract sin tareas verifier, CLI `--mode direct|feature`; Direct intacto; **417 tests**.
5k. ✅ **Driver 0.8c1b** (`dev-0029`): `runFeature` multi-tarea con deps (validación completa del grafo, selección ready determinística en orden de plan, worktree/base por tarea sobre el tip de integración, landing encadenado con `I-01a`/`I-01b`, reset de estado por tarea con contadores globales, escalación parcial); **424 tests**.
5l. ✅ **Driver 0.8c2** (`dev-0030`): `runBugfix` + CLI `--mode bugfix`; `REPRODUCE` antes de `BUILD` por tarea bugfix: Builder escribe el test de repro, el harness aplica el diff en un worktree base limpio, corre y sella el gate (red/green log + artifacts); `D-02`/`D-06`/`D-07`/`D-08b`, Clarify diferido (`ambiguous:false`); red log sellado = `baseline_test_ref` en briefs builder/verifier (y reparaciones); ledger `reproduce_dispatched`/`reproduce_sealed`; **437 tests**. Supuesto TODO-55: `reproduced=true` iff el gate sellado sobre base+repro da `fail` (no distingue aún fallas de compile/setup).
5m. ✅ **Fixes técnicos del repaso** (`dev-0031`): matching R3 normalizado (NFKC, case, whitespace, puntuación final), replay rechaza re-dispatch con rol distinto, y anotaciones de `core/` sincronizadas con D-07/D-22/D-06; **439 tests**.
5n. ✅ **D-23 tareas read-only del plan** (`dev-0032` + `dev-0033`): estado FSM `ADVISORY` (`D-18`, `A-01..A-03`; **99 filas**) y driver para `researcher`/`architect` en worktree detached sin baseline/REPRODUCE/gate/Verifier/landing; handoff como artifact, propagado a dependientes directas; `FeatureRunResult.advisories`; planes solo-read-only cierran por `D-03b`; **463 tests**.
5o. ✅ **D-24 `verify` por tarea** (`dev-0034`): contador se reinicia por tarea, tope 3 por tarea con check fail-closed antes de entrar a `VERIFY`; multi-tarea con 4 verificaciones totales pasa; demás contadores run-global; **465 tests**.
5p. ✅ **D-25 Clarify** (`dev-0035` + `dev-0036`): canal `ClarifyChannel` (terminal interactiva + `--answers` JSON; tool de OpenCode se enchufa al integrar), flujo pre-plan `T-05a/T-05b` con `ambiguity_target` real y `C-01..C-07`, `constraint_epoch_changed` en ledger + epoch en briefs/handoffs; **514 tests**. `G-09`/`D-08a` (replan) pendientes.
5q. ✅ **D-26 timeout de roles** (`dev-0037`): sin timeout por defecto en el adapter (se eliminó el cap inventado de 5 min); `--role-timeout-ms` opcional explícito; **518 tests**. **Smoke real Feature y Bugfix OK** con Go real + worker GPU-only `llama/muse-glimmer-1.5` (`dev/probes/0038-real-feature-bugfix-smoke.md`): Feature con Clarify real convergido, builder, gate, verifier y landing; Bugfix con 2 tareas, `REPRODUCE` sellado en base, repair real y verifier.
5r. ✅ **D-27 config V2 + architect temp_dir** (`dev-0038`): fragmento de agentes en forma V2 (`agents`, `system`, `permissions` ordenadas, `model#variant`); `architect` con `edit * deny` → `edit <temp_dir>/* allow`, `shell/subagent deny`; **521 tests**. **Smoke real Advisory OK** (`real-advisory-1`: researcher + architect con `llama/muse-glimmer-1.5`, worktrees detached limpios, handoffs como artifacts, sin integration branch, main intacto; `dev/probes/0038-real-feature-bugfix-smoke.md`). Policy de permisos actualizada.
5s. ✅ **D-28/D-29** (`dev-0039`): `spec_ref` conserva el pedido verbatim y el Orchestrator puede parafrasear acceptance (sin check de substring; helper `missingVerbatim` sin cablear); `runDirect` suma repair loop R1–R6 (`G-02`/`G-11`/`G-03`, batch sintético D-22, `RepairDecision`, repair brief con artifacts del gate, máx 2 repairs y escalación al tercer fallo); **523 tests**.
5t. ✅ **Setup (parcial)**: `docs/tui-spec.md` (management-only, TODO/ASSUMPTION registry, commit `d72d06d`) y **Evaluator A draft** (`dev-0040`): `benchmark/evaluator/{snapshot,run}.ts`, `container/{evaluate.ts,Dockerfile}`, README con contrato one-way/digest/no-red/no-root y 26 tests nuevos (`tests/evaluator.test.ts`); **549 tests**. Dockerfile/runner aún no ejercitados contra Docker real (decisión de no construir por memoria); `T08/T09/T10/T11/T30` siguen draft.
5u. ✅ **Hardening adapter** (`dev-0041`): `runRole` setea `OPENCODE_DISABLE_PROJECT_CONFIG=1` además de `OPENCODE_CONFIG_CONTENT` (verificado en OpenCode 2.3.0 con `opencode debug agents --standalone`: ignora `.opencode/agents` de proyecto); **549 tests**.
5v. ✅ **D-30 agentes OpenCode nativos** (`dev-0042`): prompts nativos en `core/opencode/*.md`, instalador V2 `src/opencode/install.ts` + `scripts/install-opencode.ts` (merge idempotente, backup atómico) y **aplicado a `~/.config/opencode/opencode.json`** (backup `opencode.json.bak-pre-harness-20261219T171639Z`). Verificado con `opencode debug agents --standalone`: `harness-orchestrator` primario visible + `harness-builder/verifier/researcher/architect` ocultos, conviviendo con build/plan/gentleman/gentle-orchestrator y los 14 agentes legacy; `default_agent` sigue `gentle-orchestrator`. **567 tests**.
6. Pendiente de la migración D-30: tools CLI nativas de gate/sellado/ledger/landing para el orquestador (estilo `gentle-ai`), **retirar driver externo/FSM/Orchestrator Go y sus tests**, ajustar benchmark/evaluator/TUI al camino nativo, decidir si `default_agent` pasa a `harness-orchestrator`, build/calibración real del evaluator Docker, decisiones D-09 del pilot (mezcla de tasks, thresholds, oráculo clarify, B2, juez, safety ceiling).
7. Próximo: seguir D-30 — implementar las tools CLI nativas y retirar el driver + Go; después evaluator/pilot.

Fase 0 restante: driver/FSM sobre el ledger y artifact store. Schemas, charters, roles/models/policies, ledger y gate ya existen.

---

## 5. Entorno local

- **Strata**: 127.0.0.1:8080 directo; 8090 proxy autoload. Perfil actual 256k parallel 1; 1M/P4 vía launchers `modelo-qwen4-*` y proxy. **KV streaming int8 en RAM pinned**: 1M = 10.31 GiB; P4 256k = 4 × 2.58 GiB (misma pileta). **Expert arena = 16.25 GiB de RAM** (no entra: ~10.7 disponibles → mmap). **VRAM**: expert cache auto (~14.96 GiB), slot sessions 0.77/slot, MTP 0.93, reserve 512 MiB; 670 MiB libres con todo cargado. 30.5 GB RAM; la restricción real es RAM, no VRAM.
- **OpenCode**: CLI 2.3.0, `@opencode/plugin` 2.0.4; config global V1 con 14 agentes; `opencode models` lista `opencode-go/*` y `strata/*`; Docker 29.10.1, bwrap; no Podman.
- **Proyecto**: `~/dev/local_harness` es git repo desde 2026-12-14; store en `.git/harness/`; Bun 1.4.5 y TypeScript 7.0.2 (devDeps locales).
- **Cuentas**: OpenCode Go auth stored; Gemini API key stored.

---

## 6. Riesgos / decisiones abiertas

- C+ no es boundary de seguridad; repo real/secretos requieren B/A. Egress a providers cloud sin redaction; hidden tests fuera del host.
- Compact nativo hit 2.8%; arreglar variant/tool snapshot antes de milestone 1.5.
- T2 local vs cloud: calibrar con diffs defectuosos; promover si false-pass alto.
- B2 Gentle-AI: baseline vs inspiración de portabilidad; no mezclar.
- Profile switch restart; 1M cold prefill; 1M batch >1 prohibido.
- Benchmark: muestra chica; no rankear con 6 tareas/1 seed; juez independiente; clarify oracle.
- No hard budgets de calidad; safety ceiling separado; `steps` de OpenCode es un budget fijo real, setearlo explícito.

---

## 7. Orden de desarrollo

- **Fase 0**: core artifacts + driver/ledger + gate + schemas/charters + roles/models/policies.
- **Fase 1**: OpenCode adapter + Direct end-to-end + gate/seal + C+.
- **Milestone 1.5**: auto-compact sin children + A/B compact on/off. **Va al final de Fase 1, antes de Fase 2.**
- **Fase 2**: Feature + Verifier + TDD/evidence + LandingController.
- **Fase 3**: benchmark smoke (B0/B1/H) + evaluator A.
- **Fase 4**: confirmatorio; children/parallel + compact con children; segundo adapter solo si hay necesidad real.
