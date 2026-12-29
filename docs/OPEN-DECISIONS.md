# Open decisions — before coding

Los subagentes generaron specs y dejaron ~150 TODO. **No hace falta resolverlos todos.** Esta era la lista corta de decisiones que bloqueaban el arranque del desarrollo. El resto puede decidirse durante la implementación.

**Estado: P0 completo (2026-12-14). Fase 0 puede arrancar.**

> **Vigencia (2026-12-29):** las decisiones D-30/D-31 (agentes nativos `alh-*`, CLI determinística y split ejecución/configuración) reemplazan la arquitectura de driver/FSM/Orchestrator Go/adapter/brief de D-03, D-06, D-12..D-14 y D-18..D-29, retirada en dev-0043; esas entradas y nombres/rutas legacy (`harness`, `refs/harness`, `local-harness`) se conservan como historia, con las equivalencias actuales en D-30/D-31. D-32 (decisiones vigentes D-01..D-32) registra la TUI de configuración + CLI y el registro de Muse Glimmer. D-33 (decisiones vigentes D-01..D-33) registra la remediación de auditoría dev-0054..dev-0063: proyección de modelos/permisos, backups externos/restore, GateSeal v2/cadena de evidencia, benchmark nativo post-D-30 y hashing multi-lenguaje. D-34 (decisiones vigentes D-01..D-34) registra los ajustes del workflow nativo dev-0065..dev-0068: tool selection orientado a calidad, cierre documental, context discipline del orquestador y paralelismo seguro. D-35 (decisiones vigentes D-01..D-35) registra los perfiles de harness `sequential`/`parallel` elegidos al cargar/provisionar, su configuración en `core/profiles.yaml`, la TUI/CLI y la proyección al instalador.

Convención: `[P0]` bloquea el primer código; `[P1]` se decide durante el primer slice; `[P2]` se difiere.

---

## P0 — decisiones que bloquean el arranque

### D-01 — Proceso y API del runtime — ✅ RESUELTO
- **Decisión:** `harness` es **CLI foreground**: un proceso por run, sin daemon, sin puerto, sin auth propia. Estado persistido en disco. OpenCode es la única frontera de red (`service`/`--server`/`api`); el harness es su cliente. Attach-or-spawn del server de OpenCode queda P1.
- **TTL / stale work:** evaluación perezosa en `status`/`resume`, sin reloj vivo.
- **Promoción:** a daemon solo si aparece UI viva o runs concurrentes (P2), detrás de la misma interfaz.
- **Fundamento:** Gentle-AI usa binario CLI por operación con la autoridad fuera del host; OpenCode ya aporta el proceso largo; consistente con "zero portable runtime".

### D-02 — Persistencia — ✅ RESUELTO
- **Decisión:** store en `<git-common-dir>/harness/` (ledger, locks, artifacts, gate cache). Ledger `events.jsonl` append-only, una línea por evento, `task_id` filtra. Artifacts content-addressed `artifacts/sha256/<hex>`, inmutables. Locks con `mkdir` atómico + owner (`pid`, `started_at`) + TTL. Escrituras chicas: temp + fsync + rename.
- **Sin SQLite.** Replay del JSONL es la única verdad; si algún día duele, se agrega como caché reconstruible.
- **Worktrees:** fuera del repo, en `${XDG_STATE_HOME}/local-harness/worktrees/<project>/<run>`.
- **Fundamento:** Gentle-AI guarda autoridad en `<git-common-dir>/gentle-ai/reviews` con publicación atómica y sin DB; compartir el common dir hace el store visible para todos los worktrees e inmune a `git clean -x`, checkout y reset. El estado no viaja con el clone (es operativo, no fuente).

### D-03 — Adapter boundary OpenCode — ✅ RESUELTO
> *Vigencia:* arquitectura del driver/FSM/Go/adapter/brief reemplazada por D-30/D-31 (retirada en dev-0043); se conserva como historia.

- **Decisión:** driver externo dueño del FSM. Adapter thin con exactamente dos operaciones: `decide(ledger_view, schema) → decision` y `run_role(brief) → handoff`.
- **`decide`:** llamada HTTP directa, sin sesión de agente: `POST https://opencode.ai/inference/go/openai/v1/chat/completions` con `Authorization: Bearer $OPENCODE_API_KEY` y `model: <id>`. Verificado en docs: Go expone API OpenAI-compatible para clientes externos, además de `/v1/models`, embeddings, systemone y decisions. El harness valida el JSON contra schema y hace un solo repair; si no valida, falla cerrado.
- **`run_role`:** sesión OpenCode vía server/CLI, con agente, modelo y perfil pinneados. Handoff = artifact + pointer en el prompt, nunca payload libre. El worktree lo crea el harness, no `opencode --worktree`.
- **Sin plugin en el first slice.** Plugin solo si el API no alcanza para permisos/tool allowlists por rol.
- **Fail closed:** si el adapter no puede confirmar rol/modelo/perfil usados, el handoff se rechaza.
- **Fundamento:** Gentle-AI mantiene la autoridad fuera del host (binario Go) y entrega resultados por artifacts verificables (`--input review.json`, `--request-hash`, `--expected-revision`), re-derivando las referencias antes de aceptar.

### D-04 — Gate y seal — ✅ RESUELTO
- **Decisión:** `tree_hash` = **git tree object id**, no canonicalización propia:
  `GIT_INDEX_FILE=$tmp git add -A` (tracked + untracked, respeta `.gitignore`) → `git write-tree` → `git update-ref refs/harness/gates/<n> <tree>` para que el GC no lo borre.
  **Formato:** 40 hex en repos SHA-1, 64 en SHA-256. El contrato acepta ambos (`^(?:[a-f0-9]{40}|[a-f0-9]{64})$`); no se envuelve en SHA-256 porque el Verifier necesita el id crudo para resolver el árbol con git.
- `test_files_hash` = hash de los blobs de tests dentro de ese mismo tree. `log_sha256` = artifact del log sellado.
- **Cache key:** `tree_hash + test_files_hash + command_id + env_hash`. `env_hash` = toolchain, lockfiles y env allowlist; sin él, un cambio de dependencias recicla un gate viejo.
- **Check before/after:** si el árbol cambia mientras corre el gate → `GATE_INVALID`. Nada de pruebas sobre código que se movió.
- **Seal = auditoría, no tamper-proof** (C+). El Verifier re-deriva hashes antes de aceptar.
- **Fundamento:** Gentle-AI usa git trees inmutables (`base_tree`/`candidate_tree`) + `expected-revision`/`request-hash` re-derivados, en vez de inventar un hash propio.

### D-05 — Landing — ✅ RESUELTO
- **Decisión:** el harness landea en su propia línea: branch `harness/integration` + worktree en `<state-root>/worktrees/<project>/integration`. **Nunca toca el worktree ni el branch del usuario de forma automática.**
- **Apply:** `commit-tree(verified_tree, -p base)` → merge en el worktree de integración → si el merge cambia el árbol, **re-gate** (post-merge); si falla, abortar en el worktree propio → `REPAIR`/`ESCALATE`. Conflictos: nunca resolución automática.
- **`harness publish --to <branch>`** (explícito, first slice): toma el mismo lock, verifica `landed_commit` + seal; si la rama destino no está checkouteada, avanza la ref; si está checkouteada, `merge --ff-only` solo con worktree limpio; si la base se movió, merge 3-way → re-gate antes de avanzar; conflicto → se niega. Nunca force, nunca rewrite, nunca `reset`.
- **Lock/queue:** `mkdir` + owner (`pid`), reclaim si el pid está muerto, TTL 1h backstop; queue FIFO por timestamp de ticket. `project_id = sha256(realpath(git-common-dir))[:16]`.
- **DONE** exige `landed_commit` + `integration_ref`; `publish` se registra como evento propio del ledger.
- **Fundamento:** Gentle-AI #191 dejó la entrega como política ordinaria del repo; la autoridad termina en el candidato verificado. El vehículo lo da el harness; la decisión de publicar es del usuario.

### D-06 — Campos faltantes del brief — ✅ RESUELTO
- **`requires` (root-required):** `{ min_context_tokens, slots, tool_calling }`, resuelto por el **driver desde policy** (rol + task_class), no por el Orchestrator. El Orchestrator puede subirlo, nunca bajarlo. Guard: `context >= min && parallel >= slots && tools == true`; `tools: unknown` → `capability_unknown`, falla cerrado. Sin default silencioso.
- **`gate_ref` + `gate_command_id` (verifier-required):** URI del seal y comando de policy (`test.unit`, `build`). El driver valida el par y el `tree_hash` antes del dispatch.
- **`baseline_test_ref`:** semántica fijada como seal del red log en el base; el driver lo exige cuando `task_class=bugfix` (JSON Schema no puede expresarlo sin ese campo). No se agregó `red_log_ref` para evitar campo duplicado.
- **Versión:** `task-brief.v1.1` amendado in-place; ejemplos actualizados; validator 6 válidos / 3 inválidos esperados. Desde el inicio de la implementación, todo cambio breaking bumpea versión.

### D-07 — Datos de modelos cloud — ✅ RESUELTO
- **Fuente primaria:** catálogo público `GET https://opencode.ai/inference/go/v1/models` (sin key; 37 modelos; trae `limit.context`/`limit.output`, `capabilities.tools`/`structured_output`/`reasoning`, `cost` con multiplicadores horarios y `api.base_url`).
- **Fallback:** snapshot pinneado en `core/catalog/go.catalog.json` con `_meta.fetched_at` y `source`. **No hay defaults inventados** (nada de 32k/8k): si el modelo no está ni en el catálogo vivo ni en el snapshot, el campo queda `unknown` y todo guard que lo necesite falla cerrado.
- **Precedencia por campo:** override explícito (fechado y registrado) > catálogo vivo (TTL) > snapshot > `unknown` → fail closed.
- **Mapeo de IDs:** `opencode-go/<id>` en OpenCode ↔ `<id>` en la API de Go. Un 403/404 en ejecución es fallo cerrado, nunca fallback silencioso.
- **Reemplaza** la recomendación anterior de 32k/8k/tools unknown.
- **Fundamento:** el catálogo ya es la fuente de verdad que el principio "provider data wins" exigía; inventar defaults solo agrega datos falsos.

### D-08 — Perfil P4 / memoria local — ✅ RESUELTO
- **No se suman números de docs.** Fuente: `/props` + `/metrics` del provider. Medido con 1M/1 slot cargado: GPU **23.47/24 GiB** (650 MiB libres), RAM **23.52/30.48 GiB** (~7.1 disponibles); `expert_cache_mib=16.14`, `arena_mib=2.58`, `images=true`.
- **Semántica fijada:** `2.58 GiB` = RAM pinned por slot 256k (KV int8); `10.31 GiB` = RAM pinned para 1M; `3.08 GiB` = VRAM total de 4 slot sessions (0.77 c/u); `16.25 GiB` = expert arena **en RAM**, opcional/elástica (cae a mmap), no requisito de carga.
- **Clasificación:** `fits` / `degrades` / `wont_load`. Solo `wont_load` es fail closed. **`degrades` es aceptable** (riesgo de latencia, no de carga).
- **Límite real:** RAM. El log del 1M con `--batch 3` avisa que 3 × 10.31 GiB de KV no entran en 30.5 GiB; por eso `1M` con `parallel > 1` se rechaza.
- **Visión:** configurada (`--vision`, `images:true`, mmproj 861 MiB, proceso `strata-vision` con `gpu:false`) → CPU, no VRAM.
- **Agnosticismo:** qwen4 es un caso medido. Otro provider declara su propio `/props`+`/metrics` o falla cerrado. `core/policies/profiles.yaml` §`memory_model` refleja componentes y clasificación, sin constantes del modelo.

### D-11 — Alcance de la TUI — ✅ RESUELTO
- **Decisión:** solo configuración/management: providers/models/roles/compaction/doctor/provisioning. No ejecuta sesiones. Runtime headless; UI de ejecución = OpenCode TUI.
- **Bloquea:** solo `docs/tui-spec.md`, no el runtime.

### D-12 — Contexto del Orchestrator — ✅ RESUELTO
- **Decisión:** **conversación persistente por run**, no snapshot por llamada.
- **Seed determinístico** desde el ledger (una vez, al inicio): charter + goal + constraints + repo facts. Tope **48 KB** (~8k tokens aproximados; 5–6 bytes/token, no exacto) verificado por test.
- **Después: append-only.** Eventos estructurados (dispatch, handoff resumido, gate, verify, counters). El prefijo queda estable y el cache pega.
- **Snapshot completo** solo para arranque y recovery (crash/resume), nunca como payload de cada decisión.
- **Compactación** de la conversación = milestone 1.5, con registro de generación.
- **Contenido:** diffs y findings permitidos cuando la decisión los necesita; secretos/credenciales siempre excluidos (regla de seguridad, no de privacidad).
- **Fundamento:** Claude Code, Codex, OpenCode y Gentle-AI mantienen al orquestador en conversación; el prefijo estable da cache hits (medido en este proyecto: 2.8% vs 97.2% cuando se reescribe el prefijo). El razonamiento previo del modelo se preserva.
- **Ledger:** sigue siendo la fuente de verdad; la conversación es vista de trabajo derivada.

### D-13 — `DesignDecision` — ✅ RESUELTO
- **Decisión:** se elimina `DesignDecision` de `fsm-spec §8`. El Architect devuelve handoff `design` (ADR + opciones + recomendación). Si el Orchestrator debe aprobar el ADR, emite `PlanDecision` con `adr_ref`.
- **Fundamento:** diseño = artefacto, no decisión de control; Gentle-AI lo trata como documento (`design/`, `gentle_design`).

### D-14 — `profile_degraded` — ✅ RESUELTO
- **Decisión:** annotation del ledger + telemetría (`requested_profile`, `effective_profile`, `degraded_reason`). No es evento ni estado del FSM.
- **Fundamento:** es un hecho, no una transición; Gentle-AI publica estado en un archivo (`agent-status`), no como evento.

### D-15 — Lenguaje del runtime — ✅ RESUELTO
- **Decisión:** TypeScript + **Bun** (1.4.5 instalado). CLI foreground; binario único vía `bun build --compile`.
- **Librerías previstas:** Ajv (Draft 2020-12), `yaml`, `Bun.spawn` para git/comandos, `fetch` para OpenCode y Go.
- **Sin módulos del core en otro lenguaje.** Un adapter futuro en otro lenguaje es un **proceso** que habla el mismo contrato, no un módulo enlazado.
- **Fundamento:** el harness es plano de control (I/O + validación); el tiempo lo domina la inferencia. TS+Bun es el ecosistema nativo de OpenCode y el de mejor soporte para JSON Schema. Rust/Go no aportan rendimiento relevante acá.

### D-16 — Artifact store — ✅ RESUELTO
- Content-addressed `<store>/artifacts/sha256/<2>/<hex>` + sidecar `<hex>.json`; ref `artifact://sha256/<hex>`; escritura temp+fsync+rename; dedupe; GC diferido.

### D-17 — Event schema del ledger — ✅ RESUELTO
- Unión tipada; `state_entered` suma `{event, guard, actor, task_id?}`; eventos nuevos por slice (`decision`, `human_requested`, `human_resolved`); payloads grandes por ref; agregar es non-breaking, cambiar exige `v:2` o tipo nuevo.

### D-18 — Tabla FSM — ✅ RESUELTO
- Tabla TS `as const satisfies Row[]` con ids del spec + registries de guards/actions puros; `step` exige exactamente una transición; acciones como descriptores; tests de completitud, unicidad, tabla, guards, determinismo y replay.

### D-19 — Conversación del Orchestrator — ✅ RESUELTO
- `<run>/conversation.jsonl` append-only; seed puro y canónico; user antes de la llamada, assistant después de validar; decisiones como artifacts + `decision` en el ledger; recovery reconstruye seed + decisiones y falla cerrado si falta; compactación por generación con tombstone (1.5).

### D-20 — Adapter OpenCode — ✅ RESUELTO
> *Vigencia:* arquitectura del driver/FSM/Go/adapter/brief reemplazada por D-30/D-31 (retirada en dev-0043); se conserva como historia.

- CLI-first (`opencode run --standalone --format json`) detrás de `runRole()`; handoff en `temp_dir/handoff.json`; un agente OpenCode por rol con `steps`/modelo/variant/permisos; nunca `--auto`; `--standalone` por rol (sin dependencia del service compartido; el server privado carga `OPENCODE_CONFIG_CONTENT`); modelo efectivo y usage verificados contra `session_v2` de `opencode.db` (fail closed); model IDs reales (`strata/strata-qwen4-1m`, `strata/strata-qwen4-256k-p4`).

### D-21 — Brief producer — ✅ RESUELTO (enmendado por D-28)
> *Vigencia:* arquitectura del driver/FSM/Go/adapter/brief reemplazada por D-30/D-31 (retirada en dev-0043); se conserva como historia.

- Driver renderiza el brief; `spec_ref` preserva el pedido original textual (artifact persistido al inicio); acceptance criteria del plan pueden ser parafraseados por el Orchestrator (sin check de substring); constraints se pasan verbatim desde la entrada; `known_base_failures` desde baseline gate cacheado por `(base_commit, command_id, env_hash)`; orden de render fijo con golden test.
- **Detalle completo:** `docs/driver-design.md`.

### D-22 — Driver 0.8c: Feature/Bugfix loop — ✅ RESUELTO (a implementar)
> *Vigencia:* arquitectura del driver/FSM/Go/adapter/brief reemplazada por D-30/D-31 (retirada en dev-0043); se conserva como historia.

- **Verifier = estado FSM `VERIFY` (G-01a)** para toda tarea orquestada; el Orchestrator no planifica tareas de verificación. Los planes son unidades de trabajo (builder/researcher/architect).
- **Clarify diferido:** no hay canal `ask_user` en el CLI headless; ambigüedad → assumptions o `ESCALATE`. Las filas C quedan en la tabla para el setup de la TUI.
- **Findings sintéticos del gate:** un gate fail se convierte en `{severity:"blocker", issue:"gate failed: <command>", evidence_ref:<seal>}` para alimentar R1/RepairDecision, sin inventar un Verifier.
- **Próximo slice:** 0.8c (driver Feature/Bugfix + Verifier + repair).

### D-23 — Tareas read-only del plan (`researcher`/`architect`) — ✅ RESUELTO
> *Vigencia:* arquitectura del driver/FSM/Go/adapter/brief reemplazada por D-30/D-31 (retirada en dev-0043); se conserva como historia.

- Los planes pueden incluir tareas `researcher`/`architect` además de `builder`; `verifier` sigue prohibido en planes (D-22).
- Camino FSM dedicado `ADVISORY`: `D-18` (`DISPATCH + task_ready` con `task_advisory_ready` -> `ADVISORY`), `A-01` (`worker_handoff` válido -> `DISPATCH`), `A-02`/`A-03` (`handoff_invalid` retry/escalate). No pasan por baseline, `REPRODUCE`, `BUILD`, `GATE`, `VERIFY` ni `INTEGRATE`/landing.
- El driver crea un worktree detached del harness en el commit base actual, valida el brief/handoff de rol, guarda el handoff como artifact (`report` JSON) y pasa los handoffs de dependencias directas como `artifacts` a las tareas dependientes (read-only y builder inicial/repair). El resultado expone `advisories[]` separado de `tasks[]` (builders landeados); planes solo-read-only cierran por `D-03b` -> `DONE`.
- **Implementado:** dev-0032 (FSM, 99 filas) y dev-0033 (driver, 463 tests).

### D-24 — Tope de `verify` por tarea — ✅ RESUELTO
> *Vigencia:* arquitectura del driver/FSM/Go/adapter/brief reemplazada por D-30/D-31 (retirada en dev-0043); se conserva como historia.

- El contador `verify` tiene tope **3 por tarea** (verificación inicial + hasta 2 reparaciones en el scope de la tarea); se reinicia al iniciar cada tarea. Excederlo en una tarea falla cerrado con `DriverError` antes de entrar a `VERIFY` (el estado queda en `GATE`).
- Los demás contadores (`repair`, `handoff_invalid`, `schema_repair`, `replan`, `infra_retry`, `stall`, `transitions`) siguen siendo run-global según `fsm-spec` §6.
- **Implementado:** dev-0034 (`incrementVerifyCount`, 465 tests).

### D-25 — Clarify: canal y flujo pre-plan — ✅ RESUELTO (canal + pre-plan)
> *Vigencia:* arquitectura del driver/FSM/Go/adapter/brief reemplazada por D-30/D-31 (retirada en dev-0043); se conserva como historia.

- **Canal:** interfaz `ClarifyChannel` en `src/driver/clarify.ts`. Por ahora dos implementaciones: terminal interactiva (texto, default e impacto; línea vacía = default; EOF = usuario paró) y rondas scripteadas por JSON (`--answers <archivo>`). La tool de preguntas de OpenCode no es invocable desde el CLI headless actual (el Orchestrator va por HTTP directo a Go y los roles usan `opencode run --standalone` one-shot); cuando el harness corra integrado en OpenCode se agrega una implementación del canal (question tool o mensaje con opciones).
- **Flujo pre-plan:** el `ambiguity_target` del `TriageDecision` ahora se usa: `high` -> `T-05b` -> `PLAN`; `low`/`medium` -> `T-05a` -> `CLARIFY`. En `CLARIFY` el driver pide `ClarifyDecision` (kind `clarify`), valida target/questions (máx 3)/assumptions/converged, y recorre `C-01 -> AWAIT_USER -> C-03 -> CLARIFY` con respuestas del canal, `C-02` a `PLAN` al converger, `C-04` (timeout high -> `PLAN` con assumptions), `C-05` (timeout low -> `PAUSED`), `C-06` (usuario paró -> `PLAN`) y `C-07a/b` (`no_progress` tras 2 rondas sin cambio de preguntas: assumptions -> `PLAN`, si no `ESCALATE`). Timeout con target `medium` falla cerrado (TODO CL-2 de `core/policies/clarify.yaml`). Un canal ausente cuando hacen falta preguntas falla cerrado.
- **Epoch:** cada ronda de respuestas aceptada incrementa `constraint_epoch` en 1 y se registra con el evento aditivo `constraint_epoch_changed`; briefs y validación de handoffs usan el epoch vigente (0 si no hubo respuestas).
- **Pendiente:** disparadores posteriores que implican replanificar (`G-09` verifier blocked ambiguo, `D-08a` repro no reproducida ambigua) siguen como estaban (G-09 falla cerrado).
- **Implementado:** dev-0035 (canal) y dev-0036 (driver/CLI/ledger, 514 tests).

### D-26 — Timeout de role runner — ✅ RESUELTO
> *Vigencia:* arquitectura del driver/FSM/Go/adapter/brief reemplazada por D-30/D-31 (retirada en dev-0043); se conserva como historia.

- Se elimina el `DEFAULT_RUN_TIMEOUT_MS` de 5 minutos que el adapter aplicaba a `opencode run`: mató un worker sano en el primer smoke real de Feature (arranque en frío del modelo local ~3 min + trabajo normal), contra NG-09 ("no hard quality budget; tiempo es telemetría; safety ceiling separado").
- Por defecto el role runner no aplica timeout (espera el exit normal, el `steps` de OpenCode, un error o interrupción del SO/usuario). Un caller puede pasar un deadline explícito con `--role-timeout-ms <ms>` (`WiringInput.roleTimeoutMs`), validado como entero positivo; se forwardea solo si está definido.
- **Implementado:** dev-0037 (518 tests). El smoke real Feature/Bugfix posterior pasó con `llama/muse-glimmer-1.5` (`dev/probes/0038-real-feature-bugfix-smoke.md`).

### D-27 — Config de agentes OpenCode V2 y escritura del architect — ✅ RESUELTO
> *Vigencia:* arquitectura del driver/FSM/Go/adapter/brief reemplazada por D-30/D-31 (retirada en dev-0043); se conserva como historia.

- El fragmento generado por `buildConfigFragment` usa la forma V2 (`agents.<id>` con `system`, `model` con `#variant` si aplica, y `permissions` como reglas ordenadas `{action, resource, effect}`), no los campos legacy `agent`/`permission`/`prompt`/`variant`.
- `harness-architect` escribe **solo en su `temp_dir`** (donde va `handoff.json`): reglas `edit * deny` → `edit <temp_dir resuelto>/* allow`, `shell * deny`, `subagent * deny`. `temp_dir` ausente o con `*`/`?` falla cerrado. El resto de los roles conserva la intención anterior (builder edit+shell; verifier/researcher solo shell; sin subagents).
- Verificado con OpenCode v2.3.0 (`opencode debug agents --standalone` y smoke real `real-advisory-1` de researcher + architect con `llama/muse-glimmer-1.5`; `dev/probes/0038-real-feature-bugfix-smoke.md`).
- **Implementado:** dev-0038 (521 tests). Policy `core/policies/permissions.yaml` `architect-readonly` actualizada a `write: temp_only` (handoff) y `shell: none`.

### D-28 — Enmienda D-21: los acceptance del plan pueden parafrasear — ✅ RESUELTO
> *Vigencia:* arquitectura del driver/FSM/Go/adapter/brief reemplazada por D-30/D-31 (retirada en dev-0043); se conserva como historia.

- `spec_ref` sigue siendo el pedido original textual (artifact del request/benchmark spec).
- El Orchestrator puede redactar los acceptance criteria del plan con sus palabras; el driver **no** exige que aparezcan como substring literal de `spec_ref`. El helper `missingVerbatim` permanece en `src/brief/verbatim.ts` sin cablearse como gate.
- Motivo: el Go Orchestrator real parafrasea (visto en `real-feature-2`/`real-bugfix-1`) y las constraints pueden venir por flag/entrada sin estar en el texto del request; exigir literalidad requería prompt nuevo + ruta `plan_invalid`/`SCHEMA_REPAIR` sin beneficio para el benchmark.
- Las constraints del usuario siguen viajando verbatim al brief; `core/schemas/task-brief.v1.1.json` actualiza solo las descripciones de `acceptance_criteria[].text` y `constraints`.
- **Docs actualizados:** `docs/OPEN-DECISIONS.md` (D-21), `docs/driver-design.md` §6.

### D-29 — Direct repair loop — ✅ RESUELTO
> *Vigencia:* arquitectura del driver/FSM/Go/adapter/brief reemplazada por D-30/D-31 (retirada en dev-0043); se conserva como historia.

- `runDirect` ahora implementa la reparación que la spec ya exigía (`G-02`/`G-11`/`G-03`): ante gate fail sube log/seal como artifacts, arma un único batch sintético de blocker (D-22), pide y valida un `RepairDecision` (kind `repair`, `task_id` y `strategy`), transiciona `GATE -> REPAIR -> BUILD` con brief `phase: repair` (`attempt` 2/3, `prior_findings`, artifacts del gate, strategy en contexto) y re-corre el gate. Máximo 2 builds de repair; el tercer fallo escala con `gate_repair_exhausted`. El camino inicial de Direct (brief, `tmp/`, dispatch, landing) queda igual.
- **Implementado:** dev-0039 (523 tests).

### D-30 — Orchestrator en OpenCode (estilo Gentle AI) — ✅ RESUELTO (migración completada)
- **Decisión del usuario:** mover el Orchestrator a OpenCode y reemplazar el driver externo + Orchestrator Go HTTP por agentes OpenCode nativos, siguiendo el patrón de Gentle AI.
- **Resultado (2026-12-19):** migración nativa completada en los slices dev-0043, dev-0044 y dev-0045:
  - `843d707` `refactor: retire legacy driver and adopt native ledger v2` (dev-0043): retirados driver externo, FSM, Orchestrator Go, adapter y brief/handoff externos; ledger v2 (`run_started`, `gate_sealed`, `landed`, `published`, `run_finished`).
  - `9fe42c8` `refactor(alh): rename to alh and move OpenCode installer into config CLI` (dev-0044).
  - `30c4f4c` `feat(cli): add native execution tools for gate, ledger, artifacts, and landing` (dev-0045).
- **Estado verificado:** 145 tests (`bun test`), typecheck limpio, `python3 core/schemas/validate.py` OK (fallback builtin-subset); `alh config install-open-code` aplicado a la config global real con backup `opencode.json.bak-pre-alh-20261219T175401Z`, y smoke nativo real pasado (`dev/probes/0046-native-alh-smoke.md`).
- **Vigente:** el detalle de nombres, contrato de agentes y split de ramas está en D-31.

### D-31 — Nombre `alh` y split ejecución / CLI de configuración — ✅ RESUELTO
- **Decisiones del usuario:** agentes `alh-*` (`alh-orchestrator` primario visible + subagentes ocultos `alh-builder`, `alh-verifier`, `alh-researcher`, `alh-architect`); CLI/binario/proyecto `alh`; `default_agent` sigue siendo `gentle-orchestrator` por ahora.
- **Rama de ejecución:** prompts nativos en `core/opencode/*.md` + herramientas deterministas de ledger/gate/artifacts/landing/store (`alh ledger|gate|artifact|land|publish|runs|log|status`; store `<git-common-dir>/alh`, gate refs `refs/alh/gates/<tree>`, integración `alh/integration`, landing refs `refs/alh/landing/<task>`). No hay driver/FSM/Go/adapter/brief.
- **Rama de configuración/management:** instalador `src/config/opencode-install.ts` detrás de `alh config install-open-code` (`--config`, `--core`, `--dry-run`, `--no-backup`; target default `~/.config/opencode/opencode.json`); futuro doctor/diff/apply/providers/models/roles/compaction/TUI según `docs/tui-spec.md` (registro TODO abierto). Esa rama nunca ejecuta sesiones ni toca run state; la de ejecución es dueña de agentes + evidencia determinista.
- **Benchmark/evaluador:** fuera de ambas ramas (`benchmark/evaluator/` draft; sin build/run real con Docker aún; T08/T09/T10/T11/T30 siguen draft).
- **Docs legacy:** `docs/driver-design.md`, `docs/fsm-spec.md` y `docs/runtime-spec.md` quedan como referencia histórica con banner de estado.
> *Actualización (2026-12-19, D-33):* sin reescribir la historia anterior, el instalador ahora requiere `core/roles.yaml` y proyecta el `model_ref` de la rol homónima al `model` de cada agente `alh-*` (fail-closed), emite reglas V2 de permisos endurecidas (denies de `read`/`edit` de secretos con excepciones `.env.example`, `external_directory` ask+denies, reglas shell de `git commit`/`git push` por rol), parsea JSONC y guarda backups en el store externo. La rama de configuración sumó backups externos con `list`/`restore`, validación cruzada, fallbacks vacíos y endurecimiento de la TUI según D-33; `docs/tui-spec.md` conserva sus TODO/ASSUMPTION abiertos.
>
> **Estado de implementación (dev-0047, `b40f4b3`, 2026-12-19):** primer slice de la CLI de configuración externa shipped: `alh config roles|models|providers|validate|set-role|set-model|set-provider-enabled`. Lectura JSON read-only; `validate` chequea YAML/root/`version:1`, shapes/ids/refs de roles/models/providers, tiers, `active`, `fallbacks` y bounds de roles activos (exit 0 si completa aunque `ok:false`; sin facts/limits/capabilities/cost, charters/schemas/policies/permissions, red ni `models.lock`); mutaciones limitadas a `model_ref`/`tier`/`active`, `compaction`/`fallbacks` y `enabled`, con edición quirúrgica que preserva bytes/comentarios/orden, candidato re-validado antes de escribir, diff unificado LCS, hashes sha256, backup timestamped por default (`--no-backup`), `--dry-run` sin write/backup y escritura atómica preservando modo; `set-provider-enabled` en cloud devuelve warning no bloqueante `provider.cloud_egress` (`allowed_with_warning`, sin redacción automática) y nunca guarda/imprime credenciales. No ejecuta sesiones ni toca run state; editar `roles.yaml` no cambia el modelo de los agentes nativos `alh-*` (omiten `model`/`steps`/`variant`). Gate verificado con `alh gate run` + `alh gate verify` (`valid: true`), tree `68dfd9eb45ef172b3a2d53fbf11bd425a5b922ca`, ledger `dev-0047` finished `done`; 198 tests pasan (`bun test`, 10 archivos), `bun run typecheck` limpio, `python3 core/schemas/validate.py` pasa (fallback builtin-subset). Siguen abiertos/no implementados: schemas/validator completos (`TODO-15`), formato/provenance de `models.lock` (`TODO-16`), formato de override fechado/registrado, doctor y provider health/preflight (`TODO-TUI-02`/`TODO-TUI-07`, PV-1), refresh de catálogo, diff/apply multi-archivo con transacciones/locks/CAS/crash recovery (`TODO-TUI-04`), coordinación con sesiones activas (`TODO-TUI-05`), UX de credenciales (`TODO-TUI-08`), límites de edición de charters/skills/permissions (`TODO-TUI-09`), edición de políticas de compaction/perfiles y la TUI.

### D-32 — TUI de configuración + CLI y registro de Muse Glimmer — ✅ RESUELTO
- **Decisión del usuario (TUI + CLI conviven):** la TUI interactiva `alh config tui [--core <dir>]` convive con la CLI de configuración; no la reemplaza, los comandos CLI siguen para scripts/agentes. Implementada en dev-0049 (`dd22b93`, 222 tests en ese punto) sobre la misma capa `src/config/{management,validation,diff}.ts` (misma validación de candidato, edición quirúrgica YAML preservando bytes/comentarios/orden, diff unificado, backup `.bak-pre-alh-<ts>` y escritura atómica preservando modo), dentro del límite de `docs/tui-spec.md` (D-11/D-31), sin dependencias nuevas, sin modelos locales ni red.
- **Alcance/UI shipped:** terminal interactiva full-screen con raw mode + alternate screen y renderer ANSI puro; requiere TTY (`stdin.isTTY && stdout.isTTY`), sin TTY falla `config tui requires an interactive terminal (TTY)` exit 1 sin escape output. Pantallas: Home (core dir, resumen de validación, menú Roles/Models/Providers/Validate), listas + edición de Roles (picker de modelos existentes, ciclo de tier lead/review/exec, toggle active), Models (compaction/fallbacks inline), Providers (toggle enabled; warning de egress cloud al habilitar cloud), Preview compartido (diff unificado, scroll, warnings), Validate (findings). Ediciones staged que solo se escriben tras Preview + confirmación explícita `y` (`n`/Esc cancela); tras aplicar recarga + estado con backup path; `q`/Ctrl-C sale (`q` en editor de texto es carácter); Esc vuelve; resize re-render; estado de terminal/cursor/raw mode se restaura en `finally` en todos los caminos (errores/Ctrl-C incluidos). `src/config/tui/{input,renderer,app,runner,index}.ts`, dispatch + check no-TTY en `src/cli/config.ts`, línea de ayuda en `src/cli/usage.ts`, 24 tests en `tests/config-tui.test.ts`; CLI previa intacta. Smoke PTY manual pasado: alternate screen enter/leave, exit 0, Home `Roles (10)`, `Models (6)`, `Providers (4)`, `Validation: ok (0 findings)`, navegación Home → Roles → builder → Edit builder y picker incluye `llama/muse-glimmer-1.5`.
- **Sigue abierto/no implementado (TODOs preservados):** doctor report/schema, health/preflight probes, `models.lock`, override provenance/formato fechado, catalog refresh, UX de credenciales, apply multi-archivo/locks/CAS/crash recovery, coordinación con sesiones activas, edición de políticas de perfil/compaction, límites de edición de charters/skills/permissions, app separada `alh-tui`.
- **Pedido del usuario (registro de Muse Glimmer):** registrar `llama` + `llama/muse-glimmer-1.5` como modelo configurado, implementado en dev-0050 (`60b58c8`, 222 tests): provider `llama` (`openai_compatible`, enabled, optional false, local/internal, `base_url: http://127.0.0.1:9930/v1`, auth `none` con placeholder local/sin credenciales almacenadas, discovery HTTP `/v1/models`, router autoload sleeping hasta pedido, GPU-only `--n-gpu-layers 999`/`--parallel 1`, evitar junto a Strata Qwen4 con RAM justa; `PV-3` health/preflight TODO: `/props` devolvió `n_ctx: 0` sleeping) y modelo `llama/muse-glimmer-1.5` (provider `llama`, `provider_model_id: muse-glimmer-1.5`, display_name `Muse Glimmer 1.5`, tier_hint `exec`, local/internal, capabilities `{tools: true, vision: true, source: override}`, limits `{context: 262144, source: override}`, cost local USD 0 input/output source `local`, compaction `unprofiled`, fallbacks `[]`, status `available`).
- **Hechos observados (`MD-5` RESUELTO):** `GET http://127.0.0.1:9930/v1/models` (sleeping): `owned_by llamacpp`, source `preset`, input modalities `text/image/video`, output `text`, `context_length 1048576` (train), `meta.n_ctx 262144` (configurado), `n_ctx_train 1048576`, `n_params 27854794240`, ftype `Q4_K - Small`, mmproj presente; tool use observado en probe 0046. `limits.output`, `json` y `reasoning` quedan unknown/ausentes per D-07 (no inventados); `MD-1..MD-4` sin cambios.
- **Estado verificado:** `alh config validate` sobre el core real `ok: true`, findings `[]`; `alh config models` muestra 6 modelos y `providers` 4 providers; `set-role builder --model llama/muse-glimmer-1.5 --dry-run` genera diff limpio de una línea; no se cambió el default de roles; ningún modelo local fue cargado/llamado y qwen4 quedó intacto. Gate con tree `916996faec78a0a0501b93b18e94502b934b1895` verificado (`alh gate verify` valid true); ledger dev-0049 y dev-0050 finished `done`.
- **Actualización de estado de implementación (dev-0052, `0e414e0`, 2026-12-19):** la edición de Models de la TUI reemplazó los editores de texto libre por controles seleccionables únicamente, sin inputs de texto libre en la TUI de configuración (`TextEditorState` eliminado; sin flujo `Type text`/`BACKSPACE`). **Compaction** abre un picker de opción única en `alh config > Models > Edit <model-id> > Compaction`: opciones derivadas de los datos de config; si `<coreDir>/policies/profiles.yaml` existe y parsea, `unprofiled` primero, luego claves de perfil seleccionables en orden del archivo (entradas objeto, no `kind: external_manual`, no `selectable: false`; el repo actual da `unprofiled`, `1m`, `p4-256k` y excluye `seq-256k`), fusionadas con valores `compaction` no vacíos distintos de los modelos cargados y el valor staged actual si falta, deduplicadas, con `(current)` en el valor actual; si falta `profiles.yaml` cae a valores `compaction` de los modelos + `unprofiled` (en el core actual da `unprofiled`, `1m`, `p4-256k`); UP/DOWN o j/k mueven, Enter selecciona en staged, Esc cancela sin cambio, q/Ctrl-C salen; sin tipeo. **Fallbacks** abre una checklist ordenada multi-select en `alh config > Models > Edit <model-id> > Fallbacks` con todos los modelos en orden configurado excepto el actual (self nunca aparece), marcadores `[ ] <id>` y `[<n>] <id>` (posición 1-based en el orden staged), lista inicial = fallbacks staged actuales; UP/DOWN o j/k mueven, Space (`char: ` / `SPACE`) alterna (quita y renumerda preservando orden, o agrega al final), Enter acepta la lista staged, Esc descarta los toggles y vuelve sin cambio, q/Ctrl-C salen; selección vacía se puede aceptar en staged pero Preview & apply luego muestra el error existente de `setModel` (`--fallbacks requires at least one model id`) al editar sin write/backup. Filas `Compaction: <value>`, `Fallbacks: <joined o (none)>`, `Preview & apply`; footer `UP/DOWN move  ENTER choose/apply  ESC cancel  q quit  Ctrl-C exit`. Role model picker, tier cycle, active toggle, provider enabled toggle, staged edits con Preview + `y` explícito, `n`/Esc cancela, y la misma capa de management/validación/diff/backup/escritura atómica/reload permanecen. Verificación: 229 tests pasan (`bun test`, 11 archivos, 3186 expect calls), `bun run typecheck` limpio, `python3 core/schemas/validate.py` pasa (fallback builtin-subset); gate verificado (`valid: true`) con tree `ccd2e9ab58237f11d7177d1127c4191908ba310a`, ledger `dev-0052` finished `done`. Smoke PTY manual: exit 0, alternate screen enter/leave, picker Compaction mostró `unprofiled (current)`, `1m`, `p4-256k` y no `seq-256k`; checklist Fallbacks mostró `[1]`/`[2]`, todos los modelos no-self incluido `llama/muse-glimmer-1.5`, self ausente; Home mostró Roles (10), Models (6), Providers (4), Validation ok. No se reabrió ninguna decisión; registro TODO/ASSUMPTION y decisiones previas intactos; doctor, `models.lock`/override provenance, catalog refresh, credenciales, locks/CAS multi-archivo, coordinación con sesiones activas, edición de políticas de perfil/compaction, límites de edición de charters/skills/permissions y app separada `alh-tui` siguen abiertos; los comandos CLI de config no cambiaron.

> *Actualización (2026-12-19, D-33):* sin reescribir la historia anterior, la TUI/CLI de configuración recibió la remediación de auditoría: backups fuera del repo (`$XDG_STATE_HOME/alh/backups`) con `config backups list`/`restore`; fallbacks vacíos válidos y seteables (CLI/TUI); validación cruzada adicional y warnings; TUI con preview CAS, manejo de señales, parser ESC con estado, windowing en pantallas chicas, sanitización/anchos y tier inválido preservado; el instalador proyecta modelos de rol y permisos endurecidos. El registro TODO/ASSUMPTION sigue abierto y no se reabrieron decisiones previas.

### D-33 — Remediación de auditoría: proyección, backups, GateSeal v2, benchmark nativo y permisos — ✅ RESUELTO
- **Contexto y decisiones del usuario (2026-12-19):** tras la auditoría se resolvieron ocho preguntas y se implementaron en dev-0054..dev-0063 (docs-only en dev-0064):
  1. **Proyección de modelos:** `alh config install-open-code` requiere `core/roles.yaml` y proyecta el `model_ref` de la rol homónima al `model` de cada agente nativo `alh-*`, fail-closed ante roles/refs faltantes, inválidos, duplicados o vacíos; los agentes siguen sin `steps`/`variant`. Editar `roles.yaml` no reescribe agentes instalados: se reproyecta al reinstalar. Un override de tests por proyecto para el gate queda como trabajo futuro.
  2. **Fallbacks vacíos y warning de egress:** `fallbacks: []` es válido y seteable (`--fallbacks ""`, `--clear-fallbacks`, checklist TUI vacía); la TUI envía solo campos cambiados; un modelo local/internal con fallback cloud/external emite el warning no bloqueante `model.cloud_fallback_egress`; la validación suma `compaction` contra perfiles seleccionables de `policies/profiles.yaml` (cuando existe), `catalog.active_default`, `defaults.tier_provider` y warning `roles.disabled_provider`; las mutaciones no-op también validan.
  3. **Backups fuera del repo + restore:** backups en `$XDG_STATE_HOME/alh/backups` (default `~/.local/state/alh/backups`), ids collision-safe, sidecar de metadata, bytes/mode originales, `.gitignore` legacy `*.bak-pre-alh-*`; `alh config backups list`/`restore` (core o `--config`, `--dry-run`, `--no-backup`, validación/diff; restore JSON suprime contenido/diff); escrituras atómicas temp+fsync+rename+fsync de directorio preservando modo/symlink en management e instalador; el instalador parsea JSONC (comentarios/trailing commas; reescribir normaliza a JSON pretty).
  4. **GateSeal v2 y cadena de evidencia:** GateSeal v2 con `command`, `exit_code`, `signal`, `started_at`, `ended_at`, `env_allow` ordenado y formatos de hash estrictos; v1 es legacy read-only y se rechaza en land/publish; `gate verify` devuelve `valid` solo con integridad (incluido `pinned`) y `result: pass`, exponiendo `version`, `integrity_ok`, `passed`, `result`, `checks`; `land` verifica sello v2 contra árbol pinneado, hashes, ArtifactStore y evento `gate_sealed` de la run, `taskId` estricto, actualiza `refs/alh/landing/<task>` solo tras éxito y guarda logs/seals únicos de post-gate en ArtifactStore con `post_gate_*_ref` opcionales en `landed`/`published`; `publish` exige commit landed en la run, árbol/evidencia pinneados y alcanzabilidad desde `alh/integration` (también en la librería); el lock de run cubre side-effect+append; ledger v2 con lock por run, re-lectura+fsync+ciclo de vida (`run_started` primero, sin eventos tras `run_finished`) y validación de `run_id`/timestamp.
  5. **Entorno filtrado del gate y flujo del orquestador:** hijo con base (`PATH`, `HOME`, `TMPDIR`, `LANG`, `LC_ALL`, `TZ`, `CI`, `NODE_ENV`, `BUN_ENV`) + variables curadas de toolchains + allow explícito `--allow-env`/`ALH_GATE_ENV_ALLOW`; todo valor pasado se hashea y no se heredan secretos; `testFilesHash` cubre test dirs/patrones multi-lenguaje; `lockfilesHash` cubre todos los lockfiles conocidos en raíz y anidados; `env_hash` incluye toolchains detectados; el prompt del orquestador pide aprobación por `question` antes de permitir una variable faltante (nombre solamente, nunca secretos).
  6. **Benchmark nativo post-D-30:** `H` = harness nativo `alh` (`alh-orchestrator` + subagentes ocultos `alh-*` con prompts/permisos de `core/opencode/*.md`, proyección de `model_ref` de roles vía `alh config install-open-code`, y evidencia determinística con CLI `alh`: ledger, gate run/verify, artifact, land, publish), sin driver externo/FSM/contadores de transición/replay; `B1` = delegación nativa de OpenCode tiered sin agentes/prompts/permisos/proyección `alh-*` ni evidencia CLI `alh`; `B0` = agente único stock; `B2` = Gentle-AI nativo/product trial; `B3` = local único opcional; `H-adv` sigue TODO. Fidelidad de `H` = evidencia nativa observable (run activo, evento/sello `gate_sealed` pass, uso de verifier/subagentes, `landed`/evidencia cuando aplique), no estados/transiciones FSM ni `REPRODUCE`; el detalle FSM pre-D-30 es histórico.
  7. **Permisos endurecidos + honestidad de docs:** reglas V2 ordenadas con denies de `read`/`edit` de secretos, excepciones `.env.example`, `external_directory` ask+denies, reglas shell de `git commit`/`git push` por rol; prompts con guía de input no confiable, inspección git post-builder y flujo `--allow-env`; C+ es política, no sandbox: `shell` corre con autoridad del host y puede bypassar reglas `read`/`edit`; los docs deben decirlo explícitamente.
  8. **Hashing amplio multi-lenguaje + docs de override:** hashing de tests/lockfiles/toolchains multi-lenguaje según punto 5; el override de tests por proyecto queda declarado como futuro (sin inventarlo); documentación de override/provenance sigue abierta (TODO-15/16).
- **Mapa de remediación (todos gateados, verificados y ledgers dev kicked `done`):**
  - dev-0054 `e9adc19` fix(config): harden surgical YAML edits and decouple test fixtures
  - dev-0055 `4073a40` fix(gate): harden seals, verification, and env hashing
  - dev-0056 `1d194e8` fix(ledger): serialize run writes and harden locks
  - dev-0057 `7139405` fix(landing): verify gate evidence chain and landing artifacts
  - dev-0058 `40ef325` fix(config): allow empty fallbacks and complete validation
  - dev-0059 `7cdc9a1` fix(config): move backups to state store and add restore
  - dev-0060 `2221c0d` feat(config): project role models and harden agent permissions
  - dev-0061 `73caedc` fix(tui): harden preview apply, input parsing, signals and rendering
  - dev-0062 `3a701fd` fix(evaluator): enforce test integrity, isolate hidden tests, clean up timeouts
  - dev-0063 `6729355` fix(cli): polish argument parsing, artifact integrity and cleanup
- **Estado verificado (HEAD documental previo `6729355`):** 441 tests pasan / 0 fallan (`bun test`, 19 archivos, 6255 expect calls), `bun run typecheck` limpio y `python3 core/schemas/validate.py` pasa con fallback builtin-subset (`jsonschema` Python ausente); `alh config validate` sobre el core del worktree da `ok: true`, findings `[]`.
- **Pendientes/residuales (no reabrir decisiones; siguen visibles):** override de tests por proyecto para el gate (futuro); validación real en Docker/CI del entrypoint root + hijo no-root + permisos de hidden sources del evaluador (tests directos/fake solamente; T08/T09/T10/T11/T30 draft); doctor/health, `models.lock`, refresh de catálogo, credenciales, locks/CAS multi-archivo y coordinación de sesiones activas (`docs/tui-spec.md`); `default_agent` sigue `gentle-orchestrator`; D-09 (pilot benchmark) y D-10 (auto-compact) siguen abiertas en P1. La config real `~/.config/opencode/opencode.json` fue reaplicada el 2026-12-20 (modelos proyectados y permisos endurecidos; backup externo en `~/.local/state/alh/backups/`).

### D-34 — Ajustes del workflow nativo: tool selection, cierre documental, contexto y paralelismo — ✅ RESUELTO (mergeado y reaplicado 2026-12-28)
- **Contexto (2026-12-28):** pedido explícito del usuario para ajustar el harness a partir de observaciones de uso real (`NEXT-SESSION.md` §6.7–§6.9): workers no verificaban UI con tools disponibles, el workflow no cerraba documentación, el contexto del orquestador se concentraba en `shell`, y el orquestador no paralelizaba aunque el plan lo pidiera. Se implementó en worktree aislado (`/tmp/opencode/alh-workflow-adjustments`, rama `feat/native-workflow-adjustments`) mientras el harness seguía en uso; cuando el usuario confirmó que el harness no se estaba usando, se mergeó a `master` (fast-forward a `1ef84c4`) y se reaplicó `alh config install-open-code` el 2026-12-28 (backup externo `.../20261228T234910Z-d2a2277d368e.bak`; dry-run posterior `changed:false`).
- **Decisiones:**
  1. **Tool selection orientado a calidad (dev-0066):** los cinco prompts razonan qué herramientas/evidencia disponibles conviene usar según categoría/riesgo de la tarea, prefieren observación directa cuando mejora la confianza, optimizan calidad y no costo/tokens (tokens no limitantes salvo límite del parent), piden permiso para instalar tools/MCPs extra si mejoran sustancialmente el resultado, y no usan una receta fija ni checklist cerrada. Roles: builder/verifier usan la evidencia más fuerte aplicable y marcan no verificado/untested; researcher usa repo search primero y browser/web/MCP cuando aporta; architect usa read/search/MCP permitido y devuelve pedidos faltantes al parent; orchestrator elige delegación/verificación por categoría y pide la evidencia más fuerte al builder.
  2. **Cierre documental (dev-0065):** paso explícito en el workflow del orquestador después de verificar y antes del resumen final; campo `docs` en el handoff del builder (`updated` con paths o `not required` con motivo; docs fuera de allowed paths van a open questions); verifier revisa docs afectados cuando cambian comportamiento/workflow/configuración/decisiones; prohibido inventar decisiones o documentar comportamiento no implementado.
  3. **Context discipline del orquestador (dev-0067):** salidas de shell proporcionales a la evidencia necesaria; evitar volcar diffs/logs/tests/archivos grandes; preferir `read`/`grep` acotados, `git status --porcelain`, `git diff --stat`/`--numstat`, `git diff -- <path>` o chunks, filtros/heads/tails/counts, redirección a archivo con lectura selectiva, y JSON/refs compactos de `alh gate run` (loguear sólo al depurar fallo). No habilita saltear checks esenciales ni perder evidencia observada. Protocolo de medición en `dev/probes/0067-orchestrator-shell-context.md`; los prompts nuevos ya están instalados y la comparación real antes/después queda pendiente de abrir sesiones nuevas comparables.
  4. **Paralelismo seguro (dev-0068):** un writer por archivo/path; read-only (`researcher`/`architect`/verificación independiente) pueden correr concurrentes si sus scopes son independientes; builders concurrentes sólo cuando el plan particiona tareas independientes con allowed paths disjuntos, sin archivos/artefactos/recursos mutables compartidos y sin dependencias; ante solapamiento, estado compartido o duda se serializa. `builder.md` acota su ownership a sus allowed paths y prohíbe tocar cambios concurrentes o recursos compartidos.
- **Mapa (todos gateados, `gate verify` válido y ledgers dev `done`):** dev-0065 `b889c37` feat(agents): add documentation closure to native workflow; dev-0066 `5f0b285` feat(agents): guide quality-oriented tool selection; dev-0067 `7b72418` feat(agents): bound orchestrator shell context; dev-0068 `5be2acb` feat(agents): allow safe parallel delegation on disjoint paths.
- **Estado verificado (dev-0068):** 445 tests pasan / 0 fallan (`bun test`, 19 archivos, 6360 expect calls), `bun run typecheck` limpio (incluye `src`, `tests`, `benchmark`), `python3 core/schemas/validate.py` pasa con fallback builtin-subset (`jsonschema` Python ausente).
- **Pendiente:** correr la medición real de contexto/calidad del protocolo 0067 y el re-smoke de los flujos de workflow/paralelismo en sesiones nuevas con los prompts ya instalados; el dry-run del instalador da `changed:false` y los agentes instalados verifican los prompts nuevos. Cualquier cambio posterior de prompts/roles requiere reaplicar `alh config install-open-code` en sesión nueva.

### D-35 — Perfiles de harness secuencial/paralelo elegidos al cargar — ✅ RESUELTO (2026-12-29)

- **Contexto:** pedido del usuario (2026-12-29) para mantener dos perfiles disponibles, elegir el perfil al cargar el harness y no dinámicamente por tarea, con listas de modelos configurables por perfil (los 10 roles del catálogo) y selección desde `alh config tui`. El perfil paralelo debe empujar al orquestador a tareas más atómicas; el secuencial a priori no. Investigación previa: cambiar Qwen4 1M ↔ p4-256k usa archivos locales sin descarga de red, pero hace stop/restart y recarga completa del modelo (~60–80 s observado), por lo que el switch per-task es costoso.
- **Decisiones (confirmadas con el usuario):**
  1. **Configuración:** nuevo `core/profiles.yaml` con `active` y perfiles fijos `sequential` (default) / `parallel`; cada perfil tiene un mapa `models` de rol→`model_ref` para cualquiera de los 10 roles del catálogo (fallback al `model_ref` de `core/roles.yaml`). `orchestrator_prompt_addendum` opcional es una ruta relativa al core bajo `opencode/` (solo la usa el perfil paralelo). Las acciones sobre `active`/modelos por rol son ediciones quirúrgicas de un solo archivo con la capa management existente.
  2. **Relación con perfiles locales (`core/policies/profiles.yaml`):** sin campo duplicado; el perfil de inferencia local requerido se deriva del campo `profile` de los modelos locales elegidos. La validación rechaza mezclar perfiles locales incompatibles (`1m`/`p4-256k`) dentro de un mismo perfil de harness y perfiles derivados no seleccionables/inexistentes en `policies/profiles.yaml`; los hechos de memoria siguen viviendo solo en `policies/profiles.yaml` (D-08).
  3. **Proyección al instalador:** se mantienen exactamente los cinco agentes `alh-*`; `alh config install-open-code` exige `core/roles.yaml` y `core/profiles.yaml` válidos (fail-closed), resuelve `profile.models[role] ?? role.model_ref`, appendea el addendum al `system` del orquestador solo si el perfil activo lo define, y no cambia `default_agent`. El seed `sequential` reproduce los modelos/prompt previos: dry-run real 2026-12-29 `changed:false`, sin escribir la config real.
  4. **Atomicidad en paralelo:** `core/opencode/profiles/parallel-orchestrator.md` empuja tareas atómicas, handoffs que resetean contexto, contexto acotado al slot y paralelismo solo con paths disjuntos/independientes; secuencial no lleva addendum.
  5. **TUI + CLI:** Home → Profiles lista `sequential`/`parallel` con `(active)` y `local_inference` derivado; Profile edit permite Set active y modelo por cada uno de los 10 roles con model picker (sin texto libre), Preview/CAS/backup/escritura atómica solo sobre `core/profiles.yaml`, con aviso de `install-open-code` + sesión nueva y recarga local manual; nunca escribe config de OpenCode, carga/descarga modelos ni toca run state. CLI convive: `config profiles`, `config set-profile <profile>`, `config set-profile-model <profile> <role> --model <ref>` con `--dry-run`/`--no-backup`.
- **Mapa:** dev-0075 `d5d7e1b` schema/validación/lectura CLI; dev-0076 `e03a2db` management/CLI; dev-0077 `7564519` instalador + addendum; dev-0078 `dfcc5c2` TUI Profiles; dev-0079 docs (README/NEXT-SESSION/OPEN-DECISIONS/tui-spec).
- **Estado verificado (dev-0078):** 466 tests pasan / 0 fallan (`bun test`, 19 archivos, 6934 expect calls), `bun run typecheck` limpio, `python3 core/schemas/validate.py` pasa con fallback builtin-subset; `alh config validate --core core` `ok:true` sin findings; `alh config install-open-code --dry-run --core core` real `changed:false` (sin write/backup).
- **Pendiente/abierto:** el switch de perfil local 1M↔p4-256k sigue siendo manual (recarga ~60–80 s, sin workers activos; no se cargó/descargó ningún modelo); no hay switch dinámico por tarea ni per-run selection (`TODO-17`/`TODO-28`), y launcher/restart/preflight local (`TODO-58`..`TODO-63`) siguen abiertos. `default_agent` sigue `gentle-orchestrator`; la config real de OpenCode no requirió reaplicación porque el dry-run dio `changed:false`.

---

## P1 — decidir durante el primer slice

- API exacta (endpoints, payloads, errores, versionado).
- Formato de `models.lock` y semántica de `source`.
- Cost model (cloud pricing + GPU/h + human/h).
- Judge rubric/kappa y task manifest.
- Clarify proxy/latency/replay y leakage audit.
- T2 calibration thresholds (5 seeded-defect diffs).
- B2 version/operator independence.
- Auto-compact failure retry y `COMPACT_DEFERRED_CHILDREN` telemetry.
- Warm-up/Latin square/order.
- Network policy/egress/redaction bajo C+.
- **D-09 Pilot del benchmark** (fase 3): mix/cantidad de tareas, thresholds, clarify oracle, B2, evaluator isolation, cost rates. Recomendación vigente: 3 Direct + 3 Feature, mismo oráculo, B2 como product trial, evaluator A en container, juez independiente, 1 seed + subset.
- **D-10 Auto-compact cache** (milestone 1.5): alinear `agents.compaction.model`, medir `cache.read/(input+cache.read)`, `/generate` + hook `session.compaction` como fallback.

## P2 — diferir

- Children/parallel + compact con children.
- Segundo adapter (Claude Code/Codex/etc.).
- Runtime portable.
- 64 GB RAM si 4×256k/1M pasan a ser requisito.
- TUI polish y dashboards.

---

## Regla de trabajo

1. **P0 resuelto.** Fase 0 arranca.
2. P1 se decide con evidencia del primer slice.
3. P2 no entra hasta que el first slice esté validado.

El detalle completo está en `docs/runtime-spec.md`, `docs/benchmark-protocol.md`, `core/policies/*` y `docs/NEXT-SESSION.md`. Los TODO/ASSUMPTION de esos documentos son propuestas, no decisiones.
