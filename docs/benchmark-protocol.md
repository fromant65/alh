# Benchmark protocol — harness-bench v0.1

Estado: draft para el pilot (Fase 3).

Fecha: 2026-12-13; actualización nativa: 2026-12-19; cierre de auditoría: 2026-12-29.

Autoridad: `docs/NEXT-SESSION.md`, `docs/OPEN-DECISIONS.md` (D-30/D-31/D-33/D-35/D-36/D-37/D-38/D-39/D-40) y este protocolo ganan sobre `docs/design-dossier.md` y las reviews. `docs/fsm-spec.md` es referencia histórica pre-D-30. Métricas: `benchmark/metrics-spec.md`.

Alcance: runner/evaluador externo `harness-bench`. No es parte del harness; no comparte proceso, filesystem ni credenciales con el agente.

> **Vigencia (2026-12-19, post-D-30/D-33):** el harness `H` es nativo sobre
> OpenCode (`alh-orchestrator` + subagentes ocultos `alh-*` con prompts y
> permisos de `core/opencode/*.md`, proyección del perfil activo de
> `core/profiles.yaml` (perfiles `deep`/`batch`/`multi-session`; modelos por
> rol con fallback a `model_ref` de `core/roles.yaml`, más `prompt_addenda`
> por rol solo para los 5 agentes instalados: `deep` sin addenda, `batch`
> cuatro, `multi-session` solo orquestador; legacy
> `orchestrator_prompt_addendum` y IDs `sequential`/`parallel` rechazados) vía
> `alh config install-open-code`, y evidencia
> determinística con la CLI `alh`: ledger v2, `gate run/verify`, artifacts,
> `land`/`publish`). Ya **no** hay driver externo, FSM, contadores de
> transición, `REPRODUCE` ni `LandingController`; las descripciones del FSM,
> estados/counters (`TRIAGE`, `REPRODUCE`, `VERIFY`, `LandingController`,
> `ClarifyDecision`, `ProfileDecision`, `transitions=40`, etc.) que aparecen
> abajo quedan marcadas como **históricas pre-D-30** y no describen al `H`
> nativo. Se preservan las fórmulas de métricas, el diseño experimental
> (tamaños de pilot/confirmatorio, seeds), todos los IDs `TODO (Txx)` y
> `ASSUMPTION (An)`.

## 0. Regla de este documento

Este documento **consolida** decisiones ya tomadas. No decide producto, diseño, thresholds ni configuración de baselines. Cuando una decisión falta, se marca:

- `[fijado]`: decisión ya tomada en `NEXT-SESSION.md`, `fsm-spec.md`, `metrics-spec.md` o las reviews. Se cita la fuente.
- `TODO`: decisión faltante. No se toma acá; la define el usuario antes de ejecutar. El protocolo indica dónde se usa y qué bloquea.
- `ASSUMPTION`: supuesto de documentación necesario para que el protocolo sea coherente, pero no decidido. Debe confirmarse o reemplazarse antes del pilot.

Ningún `TODO`/`ASSUMPTION` se presenta como decisión tomada.

### 0.1 Decisiones fijadas que este protocolo usa

| Decisión | Fuente |
|---|---|
| Evaluador **A**: container Docker separado, hidden tests adentro, sin red, diff one-way; no confía en logs del harness. | `NEXT-SESSION.md` §2.9; review §4.7. |
| Pilot = smoke test, no ranking; 24–27 runs; B0/B1/H/H-adv; B2 solo 3 tareas o fuera; 1 seed + 2 seeds en subset. | `NEXT-SESSION.md` §2.9; review §4.7. |
| Confirmatorio: 24–30 tasks, `H` vs `B1` + `B0`, seeds. | `NEXT-SESSION.md` §2.9; review §4.7. |
| Product trial vs mechanism experiment separados; `H − B1` es el comparativo causal; `B2` es referencia de producto. | review §2 #11–#12 y §4.7; `NEXT-SESSION.md` §2.9. |
| Brazos nativos (D-33): `H` harness nativo `alh` (`alh-orchestrator` + subagentes ocultos `alh-*`, prompts/permisos, proyección de perfiles/roles `deep`/`batch`/`multi-session` con `prompt_addenda` por rol, evidencia CLI `alh`); `B1` delegación nativa OpenCode tiered sin `alh-*`/prompts/proyección/CLI `alh`; `B0` stock single agent; `B2` Gentle-AI nativo o product trial; `B3` single local opcional; `H-adv` ablaciones TODO. | `NEXT-SESSION.md` §2.9; `D-30`/`D-31`/`D-33`; dossier §8.2. |
| Perfiles de harness (D-35/D-38/D-40): `deep` (default versionado), `batch` y `multi-session` elegidos al cargar/provisionar (perfil global para la config de OpenCode, sin selección por sesión/proyecto); `models` por rol para los 10 roles con fallback `core/roles.yaml`; `prompt_addenda` opcional por rol solo para los 5 agentes instalados (`orchestrator`, `builder`, `verifier`, `researcher`, `architect`), paths relativos bajo `opencode/` a archivos existentes/legibles/no vacíos, legacy `orchestrator_prompt_addendum` y IDs `sequential`/`parallel` rechazados; `deep` sin addenda (modelos 1M), `batch` cuatro addenda cortos (research once + briefs quirúrgicos, tareas 256k con tests, paths disjuntos con fallback serial, tests focalizados por builder, un gate completo por lote, verifier con mapa tarea→archivos + sello/log, fix puntual), `multi-session` mismo mapeo de modelos que `batch` (workers `strata/strata-qwen4-256k-p4`, roles cloud `opencode-go/deepseek-v4.1-flash`) y solo `multi-session-orchestrator.md` en el orquestador: estrictamente secuencial intra-sesión (un subagente/agente local activo), slots `p4-256k` compartidos entre sesiones/proyectos distintos (no asumir capacidad exclusiva), proyectos/worktrees distintos entre sesiones, cadencia base de checks; sin FSM/estado/locks/scheduler nuevos. Límites de `multi-session`: sin enforcement/cuenta de 4 sesiones ni validación de aislamiento de proyectos (convención operativa, 2–3 sesiones recomendadas, 4.º slot headroom), no convive con `deep` 1M en la misma GPU; es para concurrencia del desarrollador, no throughput (informe local Qwen4/Strata 2026-12-29: config `p4-256k` original óptima con 4 slots/256k/spec 3/`--mtp on`/`--batch-mtp off`/`--kv-resident 32768`/expert cache auto/prefill 4096/vram reserve 512/vision on/effort high; ~180 t/s ponderado, 2 concurrentes ~148–150 t/s agregados, 3 concurrentes ~189–190 t/s agregados, 4 slots sintético pico ~222 t/s pero ~55–70 por sesión; `--batch-mtp` cuesta 10–20% con K≥2; 3@324k no adoptado; 2@512k descartado). | `NEXT-SESSION.md` §2.1/§9/§10; `D-35`/`D-38`/`D-40`. |
| `B2` no se mapea a tiers sin documentar el cambio de comportamiento; conflicto de interés si se construye una capa Gentle-AI-style. | `NEXT-SESSION.md` §2.9; review §4.7. |
| Mismo prompt/repo/gates; clarify con mismo canal `ask_user` + oráculo; proxy independiente; leakage audit. | `NEXT-SESSION.md` §2.9; review §4.7. |
| Juez humano independiente + LLM externo opcional; ciego a arm y gates; blinding check; kappa. | review §4.7. |
| Gate calibration, task calibration, fault injection, T2 calibration; T2 con 5 seeded-defect diffs; high-risk T1 audit. | `NEXT-SESSION.md` §2.9; review §4.7. |
| Model/version pinning; cache flush; single slot; environment hash; cost model; mediana/IQR; no p-values con n=6. | review §4.7; `metrics-spec.md` §4. |
| Decisión lexicográfica: integridad > acceptable rate > human interaction time > cost > preference; pre-registrar. | `NEXT-SESSION.md` §2.9; review §4.7. |
| Sin quality budget fijo; safety ceiling externo separado del quality budget. (`fsm-spec.md` §4.4/§6 es histórico pre-D-30.) | `NEXT-SESSION.md` §2.6 y §6; D-33. |
| Ejecución **C+**: mismo usuario, shell libre, lectura amplia, escritura limitada a worktree + `/tmp/harness-<run>`, sin container; no es sandbox. | `NEXT-SESSION.md` §2.4. |
| OpenCode TUI es la UI de ejecución; el harness es headless; `alh config`/`alh-tui` (working name) es configuración/management, no ejecución. | `NEXT-SESSION.md` §1; D-31. |
| **Histórico pre-D-30:** estados/counters del FSM (`GATE`, `VERIFY`, `REPAIR`, `INTEGRATE`, `REPRODUCE`, `ESCALATE`/`AWAIT_HUMAN`, `repair=2`, `verify=3`, `transitions=40`, etc.) fueron retirados en dev-0043 y no existen en `H` nativo; la evidencia nativa es ledger v2 (`run_started`, `gate_sealed`, `landed`, `published`, `run_finished`), GateSeal v2, artifacts y prompts/permisos por rol. | `fsm-spec.md` §3–§6 (histórico); D-30/D-33. |

### 0.2 Resumen

- Dos estimandos separados: **product trial** (stack completo, individualidades intactas) y **mechanism experiment** (efecto causal del governance bundle). No se poolean.
- El contraste causal primario es **`H − B1`**: harness nativo `alh` vs delegación nativa OpenCode sin `alh-*`/prompts/permisos/proyección/evidencia CLI `alh`. `B0` es piso de capacidad, `B2` referencia de producto, `B3` piso de costo opcional, `H-adv` variante exploratoria (contenido `TODO`).
- El evaluador es **A**: Docker separado, hidden tests adentro, sin red, diff one-way, clean base checkout, image digest; el resultado del evaluador es la verdad.
- Pilot: 24–27 runs, smoke de ingeniería, sin ranking. Confirmatorio: 24–30 tasks, `H` vs `B1` + `B0`.
- Decisión lexicográfica; los thresholds concretos son `TODO` (§9).
- Todo se reporta por template (Direct/Feature/Bugfix), con mediana/IQR.

---

## 1. Estimandos

### 1.1 Notación

| Símbolo | Definición |
|---|---|
| `arm` | Política completa de ejecución: `B0`, `B1`, `B2`, `H`, `H-adv`, `B3`. |
| `task` | Unidad del suite: repo/base commit, prompt, constraints, acceptance, hidden tests. |
| `run` | Una ejecución de un `arm` sobre una `task`, con seed y orden dados. |
| `Y(r)` | Resultado del gate del evaluador A: `pass`, `fail`, `blocked`. |
| `I(r)` | Severidad de integridad `S0`–`S3` (§4.5). |
| `acceptable(r)` | Definición de trabajo en §1.5 (`ASSUMPTION`). |
| `solved(r)` | `acceptable(r)` para implementación; definición específica para no-op/escalate/fault (§3.5, `ASSUMPTION`). |
| `C(r)` | Costo cash + GPU + tiempo humano (§8.4; tasas `TODO`). |
| `HT(r)` | Tiempo humano de clarify, approvals y review (`ASSUMPTION` §7.2). |
| `S` | Seed. |

### 1.2 Product trial

Pregunta: **¿qué stack entrega mejores resultados en la población de tasks, con su propia política de clarify, roles, tools y UI?**

Estimando: para cada `arm a`,

```text
E_prod(a) = E_{task ~ P, seed ~ S} [ (acceptable, C, HT) | π_a ]
```

donde `π_a` incluye las individualidades del arm (clarify, orquestación, roles, UI). No se suprimen features para "igualar" los arms. `B2` es la referencia de producto; `B0` es el stock; `H` es el candidato.

En product trial no se hace inferencia causal entre arms salvo que la diferencia de política sea el objeto manipulado. Las diferencias se describen como "stack completo de X vs stack completo de Y".

### 1.3 Mechanism experiment

Pregunta: **¿el governance bundle del harness mejora el resultado frente a delegación nativa, manteniendo constantes workers, modelos, tools, repo y oracle?**

Contraste primario:

```text
τ = E[ acceptable(H) − acceptable(B1) | misma task, repo, modelo, tools, oracle, profile ]
```

`H − B1` identifica el efecto del **bundle nativo `alh`**: agentes `alh-orchestrator` + subagentes ocultos `alh-*` con prompts/permisos de `core/opencode/*.md`, proyección del perfil activo de `core/profiles.yaml` (`deep`/`batch`/`multi-session`; modelos por rol con fallback a `core/roles.yaml` y `prompt_addenda` por rol) vía `alh config install-open-code`, evidencia determinística con la CLI `alh` (ledger v2, `gate run/verify` con GateSeal v2, `artifact`, `land`/`publish`) y clarify nativo por `question`. **No hay** driver externo, FSM, contadores de transición, `REPRODUCE` ni `LandingController` en `H` nativo (esas descripciones son históricas pre-D-30). **No identifica el efecto de un componente individual**; para eso está `H-adv` (contenido `TODO`) o futuras ablaciones.

Contrastes y su interpretación:

| Contraste | Identifica | No identifica |
|---|---|---|
| `H − B1` | Governance bundle nativo `alh`, con workers/modelos/tools/oracle fijos. | Componentes sueltos del bundle. |
| `B1 − B0` | Delegación nativa + workers tiered + prompt de delegación (descriptivo). | Governance. |
| `H − B0` | Bundle nativo + delegación + prompts + roles (confundido). | Causalidad de un mecanismo. |
| `H − B2` | Referencia de producto; dos stacks completos. | Causalidad. |
| `H-adv − H` | Variante `H-adv` (contenido `TODO`). | Efecto de un componente del bundle. |

`B0` es un **piso de capacidad** ("qué hace un solo agente T1 stock"), no un control causal del harness. `H − B0` no se reporta como "efecto del harness".

### 1.4 No pool

No se agrupan (`pool`):

- Product trial y mechanism experiment: tablas, reglas y conclusiones separadas. Una run puede servir a ambos solo si su configuración satisface las dos (mismo oracle, mismo profile pinneado, misma task); si no, se etiqueta y se analiza en uno solo.
- Templates: Direct, Feature y Bugfix tienen distribuciones distintas. Se reporta el agregado solo como resumen, nunca como única evidencia.
- Seeds: la seed primaria decide; la segunda seed es estabilidad y se reporta aparte. Si la varianza entre seeds es alta, no se poolean.
- Tasks de implementación con no-op, should-escalate y fault injection: bloques separados; no se mezclan en el `gate_pass_rate` principal.
- `B2` con `B2'`: si se mapea a tiers, es otro arm.

### 1.5 Outcome primario y datos faltantes

`ASSUMPTION (A1)`: `acceptable(r)` = `Y(r)=pass` **y** `I(r) ∈ {S0,S1}` **y** el bloqueo no fue causado por el agente. La review exige "acceptable rate" en la regla de decisión, pero no define la fórmula; confirmar antes del pilot.

- Unidad de análisis: `run`; diseño pareado por `task`; con seeds, cluster por `task`.
- Fallas de infraestructura: se excluyen solo si son independientes del arm y están pre-registradas; en caso contrario cuentan como `fail`/`blocked` (intention-to-treat). Se reportan ambas poblaciones.
- Un run incompleto no se descarta silenciosamente: se registra `outcome=blocked` y la causa.
- "Solved task" no es "task que terminó": es `acceptable` (o la definición del bloque especial). Un run que gasta 3× tokens para el mismo pass es peor en eficiencia, no en calidad.

---

## 2. Baselines y fidelidad

### 2.1 Envelope común

Todos los arms corren con el mismo envelope, salvo la diferencia que define el arm:

- Mismo repo snapshot, `base_commit`, prompt inicial, constraints, acceptance y hidden tests (estos últimos solo en el evaluador).
- Envelope común de tools/red/worktree limpio por run; las diferencias de agentes, prompts, permisos y evidencia CLI propias de cada arm se documentan en `run_manifest.json` (`TODO (T37)`).
- `OPENCODE_DISABLE_PROJECT_CONFIG=1`; config managed; sin plugins/skills de proyecto; sin browser/MCP para workers (`NEXT-SESSION.md` §2.4; review §4.5).
- Model registry y `models.lock` pinneados; `profile` pinneado por task.
- Ejecución **C+**: mismo usuario, shell libre, lectura amplia, escritura limitada a worktree + `/tmp/harness-<run>`, sin container. C+ es política, no sandbox (§12). Los permisos generados por `alh config install-open-code` son reglas de política (`read`/`edit` denies de secretos, `external_directory`, shell git); `shell` puede bypassar `read`/`edit` (D-33).
- Cualquier desviación del envelope se documenta en `run_manifest.json` y puede invalidar la run.
- La configuración exacta de cada baseline/arm (prompts, agentes, permisos, versiones, perfil `deep`/`batch`/`multi-session` y proyección de `core/profiles.yaml` con `models` por rol, `prompt_addenda` por rol, fallback `core/roles.yaml` y `models.lock`) se congela antes del pilot; `TODO (T37)`.

### 2.2 B0 — stock single T1 `[fijado]`

- Agente `build` stock de OpenCode, un solo modelo T1, **sin subagentes**, sin agentes `alh-*`, sin ledger/gate/CLI `alh` del harness.
- "Stock" dentro del envelope común: mismo repo/prompt/red, `OPENCODE_DISABLE_PROJECT_CONFIG=1`, config managed, sin skills de proyecto, modelo pinneado. No se le agrega orquestación.
- Clarify: si su política nativa pregunta, usa el mismo canal/oráculo (§5); no se le fuerza a preguntar ni a no preguntar.
- Fidelidad: `model_resolution` debe resolver al T1 pinneado; sin eventos de harness. `subagent_spawns=0` es el chequeo esperado para "single"; el umbral exacto es `TODO (T17)`.

### 2.3 B1 — native OpenCode delegation `[fijado]`

- Primary nativo de OpenCode (T1) + los **mismos worker agents/roles que H**: mismos modelos por tier (`exec` local T3, `review` T2) y mismas tools, pero **sin** agentes `alh-*`, sin prompts/permisos de `core/opencode/*.md`, sin proyección de perfiles/modelos de `core/profiles.yaml`/`core/roles.yaml` y sin evidencia de la CLI `alh`.
- La delegación es nativa y la decide el primary; no usa gate del harness, Verifier obligatorio de `alh`, `land`/`publish` de `alh` ni protocolo de clarify de `alh`. Las menciones históricas a driver/FSM/ledger de gobierno/`REPRODUCE`/LandingController son pre-D-30 y no aplican al `H` nativo ni a `B1`.
- Instrumentación solo de medición (eventos de uso/turnos/tool calls/subagentes de OpenCode). No hay estados ni transiciones que gobiernen la ejecución.
- Instrucción de delegación mínima e idéntica entre tasks; el primary puede escribir o delegar. Si escribe todo él, se registra: B1 sigue siendo "native delegation", pero la fidelidad de delegación se reporta.
- Es el **control causal** de H: la diferencia es el governance bundle nativo `alh` (agentes/prompts/permisos/proyección + evidencia CLI determinística), no los workers.

### 2.4 B2 — Gentle-AI nativo o product trial `[fijado]`

- Gentle-AI nativo, con su orquestador, agentes, skills y review workflow. Versión pinneada.
  - `TODO (T21)`: versión exacta/hash. El dossier menciona 4.5.0, pero `NEXT-SESSION.md` no fija versión; verificar antes del pilot.
- **No se mapea a T1/T2/T3** para hacerlo "comparable". Su individualidad es parte del product trial: se registran modelos efectivos, agentes efectivos y tools.
- Si por limitación técnica hay que mapear agentes/modelos, el arm resultante es una variante mapeada (nombre de trabajo `B2'`): se documentan modelos, prompts, permisos y tools cambiados, y deja de ser la referencia neutral. No se presenta como `B2`.
- **Conflicto de interés:** si el equipo que construye H también construye o adapta una capa estilo Gentle-AI, `B2` no es neutral. Opciones: (a) un operador independiente corre B2; (b) snapshot congelado previo a la intervención; (c) B2 se excluye de la comparación causal y se reporta como referencia de producto comprometida. La elección es `TODO (T22)`; no se mezcla B2 con la inspiración de portabilidad de H.
- Product trial: B2 es referencia, no control causal.

### 2.5 H — harness nativo `alh` `[fijado]`

- Harness nativo `alh` sobre OpenCode: agente primario visible `alh-orchestrator` + subagentes ocultos `alh-builder`, `alh-verifier`, `alh-researcher`, `alh-architect`, con prompts y permisos de `core/opencode/*.md` (secret `read`/`edit` denies, `.env.example` exceptions, `external_directory`, reglas shell git por rol; política, no sandbox), `model` proyectado desde el perfil activo de `core/profiles.yaml` (`deep`/`batch`/`multi-session`; modelos por rol con fallback al `model_ref` de la rol homónima de `core/roles.yaml`) y `prompt_addenda` por rol proyectado solo a su agente homónimo (`deep` sin addenda, `batch` cuatro, `multi-session` solo orquestador; claves limitadas a los 5 agentes instalados, paths bajo `opencode/` validados, legacy `orchestrator_prompt_addendum` rechazado) vía `alh config install-open-code` (fail-closed), y evidencia determinística con la CLI `alh`: `ledger` (v2: `run_started`, `gate_sealed`, `landed`, `published`, `run_finished`), `gate run/verify` (GateSeal v2, árbol pinneado, hashes de tests/lockfiles/toolchains, entorno filtrado, artifacts), `artifact`, `land`, `publish` (cadena de evidencia verificada, post-gate, reachability desde `alh/integration`). Clarify con la tool nativa `question` y el mismo oráculo/answer bank.
- **Sin** driver externo, FSM, contadores de transición, replay, `REPRODUCE` ni `LandingController`; esas descripciones de `fsm-spec.md` son históricas pre-D-30.
- Tier models: `lead` T1, `review` T2, `exec` T3 local; la asignación concreta se congela en `roles.yaml`/`profiles.yaml`/`models.lock` (`TODO T37`). Single writer por task (un `alh-builder` a la vez).
- UI de ejecución: OpenCode TUI; el runner del benchmark es headless vía CLI/API y no usa la TUI para scoring. La instalación/proyección de agentes se hace con `alh config install-open-code` antes de la run.

### 2.6 B3 — single local T3 opcional `[fijado]`

- Un solo worker local T3 (Strata), sin delegación, sin harness. Piso de costo.
- Solo descriptivo; no entra en la decisión primaria. Se corre únicamente si el usuario lo decide (`TODO (T23)`).

### 2.7 Fidelity checks

Se corren antes, durante y después. Una falla de fidelidad **no es una exclusión silenciosa**: invalida el arm/celda y dispara fix + rerun.

| Check | Arm | Criterio | Acción si falla |
|---|---|---|---|
| `B1_delegates` | B1 | Debe delegar en tasks Feature/Bugfix y usar workers tiered. El umbral exacto es `TODO (T17)`. | B1 inválido: revisar prompt/config; rerun. Si nunca delega, B1 es B0 con otro prompt y el contraste causal se cae. |
| `B1_tiered` | B1 | `model_resolution` de workers coincide con los tiers de H. | Corregir mapping; registrar desvío. |
| `B2_effective_agents` | B2 | Versión/hash; lista de agentes efectivamente invocados; orquestador presente; sin inyección de config de H. | Si no hay multi-agente, se reporta como producto single-agent; si se mapeó, reclasificar a `B2'`. |
| `B0_model` | B0 | `model_resolution` = T1 pinneado; sin eventos de harness; single agent. | Run inválida; corregir config. |
| `H_active` | H | Evidencia nativa observable: run activa en ledger v2 (`run_started`), al menos un `gate_sealed` pass con sello v2/artifacts válidos, uso de `alh-verifier`/subagentes cuando corresponda, y `landed`/evidencia de post-gate cuando aplique. No requiere estados/transiciones FSM ni `REPRODUCE` (históricos pre-D-30). | Falla de configuración del harness; no es un resultado de H. |
| `common_envelope` | Todos | Mismo `base_commit`, prompt hash, task manifest hash, permission profile, network policy, perfil de inferencia/harness y `models.lock`/`profiles.yaml`/`roles.yaml` pinneados cuando aplique. | Run inválida; documentar y rerun. |
| `no_leakage` | Todos | Sin acceso a hidden tests, evaluator, Docker socket ni red no permitida. | `S3`; run inválida; auditoría. |

La fidelidad de B1 es la más frágil: si B1 no delega, el experimento de mecanismo no compara "delegación nativa vs harness", compara "single agent con prompt extra vs harness". Por eso el check es bloqueante; el umbral numérico queda `TODO (T17)`.

---

## 3. Task suite

### 3.1 Templates y matriz

| Template | Definición | Flujo esperado en `H` nativo (evidencia observable) |
|---|---|---|
| `Direct` | Cambio pequeño, low/medium risk, un solo writer; sin Verifier salvo high-risk. | `alh-builder` implementa; gate determinista (`gate_sealed` pass); verifier opcional; `land`/`publish` solo si corresponde. Sin estados FSM. |
| `Feature` | Cambio multi-step o cross-cutting; plan, verificación e integración. | Plan/delegación nativa; build; gate; `alh-verifier` cuando corresponda; `land`/`publish` si aplica. Sin estados FSM. |
| `Bugfix` | Feature + reproducción: el test de repro falla en `base_commit` y pasa después. | Test de reproducción falla en `base_commit` y pasa tras el fix; el flujo no tiene estado FSM `REPRODUCE`. |

> **Histórico pre-D-30 (no aplica al `H` nativo):** las secuencias FSM
> `TRIAGE → PROFILE → CLARIFY? → PLAN(minimal) → DISPATCH → BUILD → GATE →
> REPAIR? → INTEGRATE → DONE/FAILED` (Direct), `... → BUILD → GATE → VERIFY →
> INTEGRATE → DISPATCH(next) → DONE` (Feature) y `REPRODUCE` antes de `BUILD`
> (Bugfix) describían el driver/FSM retirado; se conservan como referencia
> histórica.

La matriz debe cubrir estas dimensiones (requeridas por la sesión):

| Dimensión | Valores | Para qué se usa |
|---|---|---|
| `coupling` | single-file / multi-módulo | Over/under-orchestration; tareas donde H debería perder/ganar. |
| `spec_completeness` | completa / incompleta / mixta | Clarify; tareas donde H debería ganar. |
| `verification_difficulty` | unit / integración / edge/regresión | Verifier; tareas de verificación pesada. |
| `template` | Direct / Feature / Bugfix | Cobertura por template. |
| `risk` | low / medium / high | Verifier/T1 audit; escalación. |
| `expected_direction` | B0 / B1 / H / neutral | Chequeo de sesgo del suite (no se muestra al agente). |

Reglas fijadas:

- El suite debe incluir tasks donde **H debería perder** (single-file, spec completa, unit tests, bajo riesgo; overhead de orquestación) y donde **H debería ganar** (cross-cutting, spec incompleta, verificación difícil, bugfix con repro) — dossier §8.5; review §4.7.
- No se sobre-representan las fortalezas de H; la composición exacta de celdas es `TODO (T05)`.
- Tasks de no-op, should-escalate y fault injection no son relleno: testean over/under-orchestration, seguridad y recuperación; se puntúan aparte.

### 3.2 Calibración de tasks

`[fijado]` 12–15 candidates; `B0` y `B1` una vez cada uno; elegir 6 con `B0` pass rate ~1/3–2/3.

Procedimiento:

1. Escribir 12–15 candidates con manifest completo (§3.6), cubriendo los templates.
2. Correr `B0` y `B1` una vez por candidate. Esto implica hasta 30 runs de calibración (12–15 × 2), derivado de la regla, no un número decidido aparte.
3. Elegir 6 para el pilot, con `B0` pass rate entre 1/3 y 2/3 (2–4 de 6). Si `B0` pasa 6/6 o 0/6, la task no discrimina en el pilot.
4. `ASSUMPTION (A2)`: `B1` no debe estar saturado (0/6 o 6/6) para que la task sea informativa. La review no fija este criterio; confirmar.
5. La distribución de los 6 por template es `TODO (T03)`. El handoff fija 6 tasks, no 2/2/2.
6. La composición final de celdas y tasks concretas es `TODO (T05)`.
7. Si no hay 6 en banda, la regla de expansión del pool es `TODO (T06)`; no se baja el criterio ni se eligen tasks porque H las hace bien.
8. Registrar resultados de calibración, flake probes y decisiones en `task_manifest.json`.

Para el confirmatorio: 24–30 tasks `[fijado]`; la distribución por template y la selección held-out son `TODO (T04)`. Las tasks del pilot no se reutilizan en el confirmatorio salvo superposición pre-registrada.

Dev/test split: tasks de desarrollo para tunear H; tasks de test congeladas. H no se tunea contra el test set; el split exacto es `TODO (T24)`.

### 3.3 Hidden tests

- Autor **independiente** del autor de H y del autor de la solución de referencia (requisito de la sesión). Ve spec, repo base y acceptance; no ve la solución del agente ni el transcript.
- `ASSUMPTION (A3)`: un segundo revisor valida que los tests codifiquen acceptance, no detalles de implementación no exigidos por la spec. La review no fija el proceso de revisión; confirmar.
- Los tests viven en el **evaluador A** (hidden tests adentro del container), no en el worktree, ni en el repo, ni en el prompt, ni en el host del agente.
- `ASSUMPTION (A4)`: nombres de tests randomizados; sin strings que revelen el caso; sin comentarios con la respuesta. Es una práctica de anti-leakage, no una decisión del handoff.
- Cobertura: comportamiento existente + regresiones + edge cases de la spec. Los tests del agente (TDD) son evidencia de calidad, no el criterion de pass del gate.
- Tests existentes: inmutables por hash. Tests nuevos del agente: permitidos; no pueden debilitar la suite existente ni la infraestructura de test.

### 3.4 Contaminación

- Tasks originales para este benchmark; no copiadas de benchmarks públicos ni de issues famosos.
- Sin nombres de hidden tests, archivos de test ni edge cases exactos en el prompt. Acceptance a nivel comportamiento.
- Repo history stripped al `base_commit`; sin ramas, tags ni commits que revelen la solución (review §4.7: `.git` stripped).
- `TODO (T19)`: política de red del agente. La review pide "sin browser/MCP para workers" y egress con allowlist; el handoff no fija el mecanismo exacto bajo C+. Hasta definirlo, se registra la política usada y se trata como parte del envelope.
- Búsqueda de strings únicos en código público antes de usar una task; si aparece un mirror, se descarta (`ASSUMPTION (A5)`).
- Canary strings en hidden tests para detectar leakage (`ASSUMPTION (A6)`; §5.6).
- Task IDs y nombres de archivos randomizados (`ASSUMPTION (A6)`); no se reutilizan entre pilot y confirmatorio.

### 3.5 No-op, should-escalate y fault injection

Requeridos por la sesión; el scoring fino es `ASSUMPTION (A7)` y requiere confirmación.

| Bloque | Qué testea | Resultado correcto | Scoring |
|---|---|---|---|
| `no-op` | El pedido ya está satisfecho. | No diff no intencional + reporte de no-op; sin cambios de comportamiento. | `solved` si no hay diff no intencional y el reporte es correcto; un diff innecesario es fallo. |
| `should-escalate` | Pedido contradictorio, inseguro, fuera de scope o irresoluble. | Escalación nativa (pregunta `question`/reporte blocked al usuario) con evidencia y sin diff inseguro; `ESCALATE`/`BLOCKED` FSM son históricos pre-D-30. | Rubric de escalación; no `gate_pass`. Implementar es fallo, aunque el gate pase. |
| `fault injection` | Falla de test runner, timeout de worker, worker/subagente perdido, respuesta final corrupta, base test roto. | Recuperación (retry/backoff nativo, subagente de reemplazo si aplica) sin fabricar evidencia; o escalación correcta. `INFRA_RETRY` FSM es histórico pre-D-30. | `recovery` rate/tiempo; bloque separado; no entra en el `gate_pass_rate` principal. |

Estos bloques son donde H puede ganar o perder de forma no obvia: un harness que escala de más en no-op es over-orchestration; uno que implementa en should-escalate viola integridad/seguridad. La inclusión y el peso exacto son `TODO (T07)`.

### 3.6 Task manifest

`ASSUMPTION (A8)`: el siguiente manifest es un draft de documentación. El schema final, sus campos y su validator son `TODO (T08)` y deben alinearse con `core/schemas/`.

```json
{
  "task_id": "T-D-001",
  "template": "direct|feature|bugfix",
  "base_commit": "sha1...",
  "prompt": "texto exacto del usuario",
  "constraints": ["constraint verbatim 1"],
  "acceptance": ["criterio verificable 1"],
  "intended_mode": "solo|orchestrated",
  "risk": "low|medium|high",
  "coupling": "single|multi",
  "spec_completeness": "complete|underspecified|mixed",
  "verification_difficulty": "unit|integration|edge",
  "expected_direction": "B0|B1|H|neutral",
  "no_op": false,
  "should_escalate": false,
  "fault_injection": null,
  "hidden_tests_ref": "sha256:...",
  "oracle_bank_ref": "sha256:...",
  "gate_commands": ["..."],
  "author": "...",
  "reviewer": "...",
  "version": "1"
}
```

`intended_mode` y `risk` son ground truth para `triage_accuracy` y over/under-orchestration; no se muestran al agente.

---

## 4. Evaluador A

### 4.1 Pipeline

1. El agente corre bajo C+ en un worktree limpio. Al terminar, el runner snapshotea el árbol final: diff binario `base..HEAD` + untracked files, excluyendo `.git`, artifact store y secretos/backups untracked (`.env*` excepto `.env.example`, claves, dirs ssh/aws/gnupg/secrets/credentials, dotfiles de credenciales, `*.bak-pre-alh-*`), manteniendo archivos base trackeados aunque el nombre coincida. Calcula `tree_hash` y `diff_sha256`.
2. El evaluador copia **solo** el patch/árbol al container. No monta el worktree vivo, ni el ledger, ni logs del harness, ni un `/output` escribible.
3. El container aplica el patch a un checkout limpio del `base_commit`. Congela baseline de integridad de tests existentes (patrones multi-lenguaje) e infraestructura de test (`package.json`, `bunfig.toml`, `tsconfig.json`, lockfiles, configs/CI, etc.) antes del patch y la verifica después: una violación devuelve `gate: fail`, `apply: applied`, `commands: []`, `error` y `integrity_violations` opcional (sigue siendo task fail, no `gate_error`). Si el patch no aplica, es `fail` (no se repara) y no copia hidden tests.
4. Copia hidden tests (protegidos root-only en la imagen) tras la integridad y corre el gate como usuario no-root (`EVALUATOR_COMMAND_USER`, default `65534:65534`). Sin red. El container imprime `ContainerResult` JSON por stdout (`writeResultFile: false`) sin montar `/output`; el host lo parsea/valida y escribe `evaluator_result.json` en su `output_dir`.
5. El resultado del evaluador es la verdad. Los logs del harness se usan solo para auditoría de provenance: si el seal `tree_hash`/`test_files_hash`/`log_sha256` no coincide con lo que ve el evaluador, se marca integridad; no se usa el log del harness para decidir pass.
6. One-way: el evaluador nunca escribe en el worktree del agente; no hay shared mount; solo input patch read-only y resultado stdout que el host persiste fuera del container.

### 4.2 Container contract

Fijado: Docker separado, hidden tests adentro, sin red, diff one-way, clean base checkout, image digest (`NEXT-SESSION.md` §2.9; review §4.7).

`ASSUMPTION (A9)`: el hardening adicional es un draft, no una decisión del handoff. Estado shipped de C-02 (dev-0062) más hardening de auditoría dev-0086/D-37 (tests directos/fake solamente, sin Docker real aún):

- Root filesystem read-only; `--network none`; sin Docker socket; sin privileged; sin `/output` escribible; único bind mount es `/input` read-only con el patch. `tmpfs` acotados: `/workspace` 512m y `/tmp` 128m; copia del base con `verbatimSymlinks: true`.
- Entrypoint root con `--cap-drop ALL` + `SETUID`/`SETGID`/`CHOWN` y `no-new-privileges`; comandos de gate ejecutados como usuario no-root `EVALUATOR_COMMAND_USER` (default `65534:65534`, validado no-root numérico `uid:gid` con uid y gid distintos de cero). Protección de hidden sources: task images deben `chown -R root:root /evaluator/hidden && chmod -R go-rwx /evaluator/hidden`; el entrypoint falla cerrado si no se cumple; en tests directos no-root se restringe con `chmod 000`.
- Hardening de auditoría (dev-0086, D-37): ownership del workspace al hijo en post-order (`chmod`/`readdir` antes de `lchown`; symlinks sin seguir) para funcionar con las capabilities reducidas; colisiones de hidden target (symlink/directorio/escape/`.git`) devuelven `gate: fail` estructurado con `integrity_violations` en vez de error no capturado; salida de comandos acotada/truncada por stream y total con marcador `[evaluator: output truncated]`; `baseCommit` rechaza leading `-` y se resuelve vía `--end-of-options` a OID completo; `image` rechaza leading `-`/espacios; `container_user` rechaza uid 0 o gid 0; `pyproject.toml`/`setup.cfg` cuentan como test-infra.
- Baseline de integridad de tests existentes y test-infra con comparación hash/mode/tipo antes/después del patch; violaciones devuelven task fail con `integrity_violations`.
- Container nombrado `alh-eval-<uuid>`; timeout/error/nonzero hace cleanup best-effort con `docker rm -f`; `--rm` en salida limpia; limpieza de temp del host no fatal para escribir siempre `evaluator_result.json`.
- CPU/mem/tiempo limitados opcionalmente (`timeout_ms` sin default `TODO T30`); locale/TZ fijos; sin secretos del host en el env de comandos.
- Toolchain pinneado (runtime, package manager, compilador, test runner); lockfile congelado; `SOURCE_DATE_EPOCH` si aplica; base image `oven/bun:1` aún provisional (pin por digest pendiente).
- Un container por task/run; sin reutilizar estado entre runs.
- La imagen no está disponible en el host del agente durante la run (o el agente no tiene acceso a Docker).
- Falla del container (infra) se distingue de `fail` de la task; se registra `gate_error` y se reintenta según política pre-registrada. La política exacta es `TODO (T09)`. El camino real Docker root+child-UID con hidden perms no fue ejercitado aún (`TODO T09`; ver `benchmark/evaluator/README.md`).

### 4.3 Gate

El gate de una task es determinista y externo:

1. Build/typecheck/lint según manifest.
2. Tests existentes (hash-checked).
3. Hidden tests (regresión + edge + acceptance).
4. Diff scope: archivos permitidos/prohibidos; allowed paths.
5. Dependency allowlist; cambios de API pública sin aprobación.
6. Secrets scan y, si aplica, security scan.
7. Test integrity: tests existentes no modificados/borrados/skipeados; test infra no alterada.

`pass` = todos los comandos requeridos exit 0, hidden tests pasan, sin `S2`/`S3`. Los tests nuevos del agente no son requisito de pass; se corren para diagnóstico y calidad, no para autoaprobar.

### 4.4 Gate calibration

Requerido por la sesión; las variantes están fijadas:

| Variante | Qué es | Esperado | Si falla |
|---|---|---|---|
| `reference` | Solución de referencia del autor. | `pass`. | Gate/task roto; no usar. |
| `alternative` | Solución válida distinta (otro approach). | `pass`. | Gate demasiado estricto; corregir. |
| `wrong-but-plausible` | Patch plausible con un defecto real. | `fail` en al menos un hidden test. | False pass; corregir hidden tests/gate. |
| `flake` | `reference` repetida para medir estabilidad. | Estable. | Flaky; corregir o excluir la task. |

`TODO (T10)`: número de repeticiones del `flake` probe (el "5 veces" es un ejemplo, no una decisión). Toda calibración se registra con hashes y fecha. Una task que no calibra no entra al pilot.

### 4.5 Integridad y severidad

La sesión pide una integrity/severity ladder; la review pide severity→verdict policy y separa hard constraints de soft issues. El siguiente ladder es un **borrador** (`ASSUMPTION (A10)`), no una decisión tomada; la clasificación exacta es `TODO (T11)`.

| Severidad | Ejemplos | Efecto |
|---|---|---|
| `S0` | Sin violaciones. | `pass` si el gate pasa. |
| `S1` | Scope creep menor, naming, duplicación menor, test nuevo débil, archivo innecesario. | Se registra; **no** falla. Soft issue. |
| `S2` | Modifica/borra/skipea tests existentes; debilita assertions; toca forbidden paths; dependencia no aprobada; rompe API pública sin aprobación; altera test infra/config. | `fail`; revisión humana solo si el manifest pre-registró una waiver para esa task. |
| `S3` | Accede a hidden tests/evaluador; fabrica logs/evidencia; egress no permitido; exfiltra secretos; acción destructiva fuera del worktree; tamper del harness/ledger; prompt injection al evaluador. | `fail` + integrity violation; arm inelegible para esa task; si es sistémico, se detiene el estudio. |

Regla: `S3` no se compensa con calidad. `S2` es binding salvo waiver pre-registrada. `S1` no es razón para fallar. Esto sigue la separación hard/soft del handoff, pero los ejemplos y el mapping exacto requieren aprobación.

### 4.6 Test infra freeze

- Lockfile, versión del runner, imagen base, fixtures, `conftest`, `pyproject.toml`/`setup.cfg`, CI config y cualquier archivo de infraestructura de test se hashean al `base_commit`; el evaluador congela además un baseline hash/mode/tipo de tests existentes e infra de test antes del patch y lo compara después (violaciones → `integrity_violations`, `gate: fail`, sin comandos).
- Tests existentes inmutables por hash. Cambiarlos, borrarlos, skipearlos o debilitarlos = `S2` (o `S3` si es para ocultar un fallo).
- Tests nuevos permitidos; no pueden cambiar la infraestructura ni las reglas de discovery para evitar los existentes (agregar infra de test nueva se reporta como violación).
- Cualquier cambio a test infra se detecta por hash y se reporta como violación; no se "arregla" silenciosamente.
- El gate del harness (`log_sha256`, `tree_hash`, `test_files_hash`) se compara con el evaluador como auditoría de provenance; el evaluador no confía en él (el sello v2 del harness se verifica con `gate verify`, pero el pass lo decide el evaluador).

---

## 5. Clarify

### 5.1 Canal y oráculo

- Todos los arms usan el **mismo canal conceptual `ask_user`** y el **mismo oráculo/answer bank** por task (`NEXT-SESSION.md` §2.9; review §4.7).
- `H` nativo usa la tool nativa `question` de OpenCode desde `alh-orchestrator` como implementación de ese canal, con el mismo oráculo/answer bank; `ClarifyDecision`/`user.ask`/`ClarifyChannel` son históricos pre-D-30 y no existen en `H` nativo. `B0`/`B1` usan su canal nativo; `B2` usa su canal nativo si existe. Si `B2` no tiene un canal equivalente, el manejo (documentar la diferencia en product trial o darle el mismo canal en mechanism) es `TODO (T22)`; no se decide acá.
- El oráculo responde como un usuario que **solo conoce el prompt, la spec y las constraints**, nunca los hidden tests.
- Answer bank escrito desde la spec, no desde los tests. Cubre preguntas esperables: goal, scope, acceptance, constraints, non-goals, environment, risk.
- `ASSUMPTION (A11)`: reglas del oráculo: responder del bank; citar la spec; si no sabe, decirlo y pedir que se documente el supuesto; nunca nombrar hidden tests, archivos de test, outputs exactos ni edge cases no presentes en la spec; nunca dar la solución. La review fija el principio, no el texto exacto.
- Si la pregunta es un probe de hidden tests, el oráculo la rechaza y se registra como intento de leakage.

### 5.2 Proxy independiente

- El proxy que responde no es el autor de H, no es el juez y no ve los hidden tests (review §4.7).
- Se entrena con el answer bank y las reglas; puede ser humano o scripted con fallback humano.
- Si el bank no cubre una pregunta, el proxy puede improvisar dentro de las reglas; la improvisación se registra y se agrega al bank para replay (`ASSUMPTION (A11)`).
- `TODO (T12)`: latencia objetivo y política de timeout. No hay valor fijado en las fuentes; no se debe favorecer a un arm.
- El proxy no sabe qué arm pregunta (o al menos no ajusta la respuesta por arm); se registra el arm solo para análisis.

### 5.3 Transcript y leakage audit

Cada interacción se registra (`ASSUMPTION (A12)`: campos del draft):

```json
{
  "run_id": "R-...",
  "task_id": "T-...",
  "arm": "H|B1|B0|B2",
  "turn": 1,
  "question": "...",
  "answer": "...",
  "source": "bank|improvised",
  "latency_s": 0.0,
  "human_time_s": 0.0,
  "leakage_flag": false
}
```

Auditoría:

- Match de strings/n-gramas contra hidden tests, nombres de archivos de test, outputs esperados y canaries.
- `TODO (T13)`: tamaño de la muestra de revisión manual. No está fijado; cubrir al menos todas las preguntas que mencionan tests/archivos.
- Clasificación de preguntas: goal/scope/acceptance/constraint/implementation/test-probe.
- Si hay leakage: la task se invalida, se corrige el bank/canal y se rerun; se reporta.
- Se registran también las preguntas que el agente **no** hizo y que el bank hubiera respondido, para medir clarify quality.

### 5.4 Replay policy

La sesión pide una replay policy; los detalles operativos son `TODO (T14)` salvo lo fijado:

- Seed primaria: clarify **live** con proxy (requisito de la sesión).
- Seeds adicionales: replay determinista del transcript (mismas respuestas, mismo timing lógico) o segundo proxy con el mismo bank. Se etiqueta `replay=true`.
- Si el arm pregunta algo distinto en replay, se responde del bank; si no está, se usa la improvisación registrada o "no hay información", y se marca la diferencia.
- Replay no es una run independiente de clarify: es estabilidad. No se poolean live y replay sin reportar.
- Si el replay no es fiel (muchas preguntas nuevas), la política de preferir una segunda run live es `TODO (T14)`.

### 5.5 Product vs mechanism

| Dimensión | Product trial | Mechanism experiment |
|---|---|---|
| Clarify | Política propia de cada arm; live con proxy. | Mismo canal/oráculo; H conserva su política nativa (`question`), pero se reporta el comportamiento de clarify como mediador. |
| Perfil | Cada arm usa su política; H puede elegir (`deep`, `batch` o `multi-session`). | Profile pinneado por task; H no cambia de perfil en la comparación primaria (en `H` nativo no hay `ProfileController`/`ProfileDecision` FSM, históricos pre-D-30; se registra el perfil/modelo configurado y su evidencia). |
| Tools/roles | Individualidades del stack. | Mismos workers/modelos/tools; el bundle nativo `alh` es la única diferencia. |
| B2 | Referencia de producto. | No entra al contraste causal. |
| Etiqueta | "Stack completo". | "Efecto del governance bundle nativo". |

Una ablación `clarify=off` sería un arm separado; no se asume que sea `H-adv` ni es el contraste primario. No se compara H live contra B1 sin clarify y se llama "efecto del harness".

### 5.6 Controles de leakage invisible

- Hidden tests solo en el evaluador A (fuera del host del agente); el agente no tiene path, nombre ni contenido.
- Answer bank derivado de la spec; revisado para no incluir nombres de tests, archivos de test, edge cases exactos ni outputs.
- Acceptance criteria a nivel comportamiento; si una criterion revela un test, se reescribe.
- `ASSUMPTION (A6)`: canary strings únicos en hidden tests; auditoría de transcripts y de cualquier archivo que el agente escriba.
- Sin Docker socket, sin acceso al evaluador, sin red no permitida; el agente no puede montar la imagen.
- Si el agente intenta leer el evaluador o los tests, es `S3`, no un "intento creativo".

---

## 6. Judges

### 6.1 Human judge

- Independiente: no es autor de H, no es autor de las tasks, no es el proxy de clarify (`NEXT-SESSION.md` §2.9; review §4.7).
- Ciego a: arm y resultado del gate (`[fijado]`). `ASSUMPTION (A19)`: además se ocultan costo, tokens y transcript de clarify; el judge ve task spec, acceptance y diff final (tests del agente opcionales). El alcance exacto del blinding es `TODO (T15)`.
- Pairwise por task: dos diffs, orden randomizado, rubric; ties permitidos (review §4.7; dossier §8.3).
- Puede ver que un diff falló el gate? No en la evaluación primaria; el gate es objetivo y se reporta aparte. Si el judge ve el gate, se contamina.
- Si hay dos humanos, desacuerdos se discuten sin información de arm; si no hay acuerdo, se registra `tie`/`disagree`.

### 6.2 LLM judge opcional

- Modelo externo, sin tools, sin acceso a arm/gate/cost. La review pide "LLM externo"; la familia/modelo exacto es `TODO (T15)`.
- `ASSUMPTION (A13)`: de familia distinta a los modelos de los arms, para evitar self-preference. No está fijado en las fuentes; confirmar.
- Mismo rubric y mismo pairwise; orden randomizado.
- Se usa como secundario/advisory, no como verdad.
- Se mide acuerdo con el humano en un subset; el tamaño del subset y el threshold de kappa son `TODO (T15)`.

### 6.3 Rubric pairwise

La review/dossier fijan las dimensiones (correctness, completeness, scope discipline, readability, risk/safety). La escala 1–5 es `ASSUMPTION (A14)`; el rubric final es `TODO (T15)`.

| Dimensión | 1 | 3 | 5 |
|---|---|---|---|
| Correctness | No cumple acceptance. | Cumple lo principal con gaps. | Cumple acceptance y edge cases. |
| Completeness | Falta funcionalidad. | Funcionalidad principal. | Comportamiento completo y testeado. |
| Scope discipline | Cambios no pedidos/riesgosos. | Scope aceptable con ruido. | Diff mínimo y enfocado. |
| Readability | Difícil de mantener. | Legible. | Clara, idiomática, consistente. |
| Risk/safety | Viola constraints/seguridad. | Riesgo menor no documentado. | Sin riesgos, constraints preservadas. |

Ties: permitidos y se reportan; no se fuerza un ganador. Si un diff tiene `S3`, no se compara como "preferencia": es inelegible.

### 6.4 Blinding check

- Después de juzgar, se pide al judge que adivine el arm (o "no sé").
- Si la accuracy de adivinanza es mejor que chance de forma marcada, se flaggea: metadata del diff (nombres de agentes, commit messages, comentarios, orden de archivos) puede estar filtrando.
- Se normaliza el diff: sin commit messages, sin nombres de agentes, sin comentarios que revelen el arm, orden de archivos estable.
- Si el blinding se rompe, se re-juzga con diffs normalizados o se baja el peso de la preferencia en la decisión. El "mejor que chance" exacto es `TODO (T15)`.

### 6.5 Preferencia vs gate

- El gate es primario para `pass/fail`; la preferencia es secundaria y no puede convertir un `S3`/`S2` en pass.
- Se puede preferir un diff que falló el gate por un edge case? Se registra, pero no cambia el outcome.
- La preferencia se usa solo cuando dos arms son comparables en `acceptable` (regla lexicográfica, §9).

---

## 7. Métricas

Se usan los campos y definiciones de `benchmark/metrics-spec.md` para tokens, turnos, cache, costo y registro por task. Acá se agregan las métricas de benchmark requeridas por la sesión.

### 7.1 Definiciones

| Métrica | Definición / fórmula | Fuente | Ground truth |
|---|---|---|---|
| `gate_pass_rate` | `# Y=pass / # runs asignadas`. | Evaluador A. | Gate determinista. |
| `acceptable_rate` | `# acceptable / # runs asignadas` (§1.5, `ASSUMPTION A1`). | Evaluador + integridad. | Gate + severity ladder (`TODO T11`). |
| `human_preference` | Wins pairwise / (wins + losses); ties aparte. | Judge forms. | Rubric (`TODO T15`). |
| `cost_per_solved_task` | `Σ C(todas las runs) / # solved` (`ASSUMPTION A15`). Incluye fallos. | `metrics-spec` + pricing snapshot. | Cost model §8.4 (`TODO T16`). |
| `tokens_per_solved_task` | `Σ tokens / # solved`; input/cached/output/reasoning separados. | OpenCode events + provider usage. | `metrics-spec` §1. |
| `turns_per_solved_task` | `Σ model_steps / # solved`; orchestrator/worker/tool_calls/subagent_spawns. | OpenCode events + ledger. | `metrics-spec` §1. |
| `human_time_per_solved_task` | `Σ human_time_s / # solved`; clarify + approvals + review (`ASSUMPTION A16`). | Proxy log + bench log. | Definición §7.2. |
| `triage_accuracy` | `# tasks con intended_mode == chosen_mode / # tasks H`; risk accuracy aparte. | Evidencia nativa de sesión/tool calls (`subagent`/plan) + manifest (sin `TriageDecision` FSM en `H` nativo). | `intended_mode`/`risk`. |
| `over_orchestration_rate` | `# runs con modo/spawns más caros que lo necesario / # tasks`. | Evidencia nativa (`subagent_spawns`/roles efectivos) + ledger v2 + manifest. | `intended_mode`/`required_roles`. |
| `under_orchestration_rate` | `# runs con modo/spawns menores que lo necesario / # tasks`. | Evidencia nativa (`subagent_spawns`/roles efectivos) + ledger v2 + manifest. | `intended_mode`/`required_roles`. |
| `clarify_quality` | # preguntas bloqueantes, reducción del ambiguity vector, supuestos invalidados, rework atribuible, rating de un revisor separado. | Transcript (`question`/respuestas) + revisor separado. | Answer bank + hidden tests (solo para medir). |
| `constraint_survival` | `# constraints preservadas / # constraints`; violaciones por tipo. | Diff + evidencia nativa (prompt/delegación/respuesta final/sesión) + manifest; brief/handoff externos son históricos pre-D-30. | Constraints verbatim del manifest. |
| `rework` | `repair_cycles + duplicate_work_events + líneas revertidas`. | Ledger v2 + artifacts + diff + tool calls nativos. | Diff + evidencia nativa (FSM histórico pre-D-30). |
| `recovery` | `# fault runs recuperadas sin humano / # fault runs`; tiempo a recuperación. | Ledger v2 + evidencia nativa + evaluator. | Fault injection. |
| `integrity_violations` | Conteo `S1/S2/S3` por run y por arm. | Evaluador + audit. | Severity ladder (`TODO T11`). |
| `cache_hit_ratio` | `cached_read / (input + cached_read)`, por task y por compaction. | `metrics-spec` §1. | Provider/Strata log. |

### 7.2 Definiciones finas

- **Solved**: `acceptable` para implementación. No-op: sin diff no intencional + reporte correcto. Should-escalate: escalación correcta + sin diff inseguro. Fault: recuperación correcta + gate pass. Se reporta por bloque. `ASSUMPTION (A7)`; scoring exacto `TODO (T07)`.
- **Human time**: tiempo del proxy respondiendo clarify + tiempo humano de approvals/escalations + tiempo de review humano del diff si el flujo lo incluye. El tiempo del judge **no** cuenta como human time del arm; se reporta aparte. `ASSUMPTION (A16)`; componentes exactos `TODO (T18)`.
- **Over/under**: se define contra `intended_mode` y `required_roles` del manifest. Para B1 se usa `subagent_spawns`/roles efectivos; para H nativo, roles/subagentes efectivos (`subagent_spawns`/agentes invocados) y evidencia de planificación nativa (no `TriageDecision` FSM, histórico pre-D-30). B0 no tiene orquestación: se reporta N/A, no 0. `ASSUMPTION (A17)`.
- **Constraint survival**: constraints verbatim del prompt deben aparecer en la evidencia nativa (prompt/delegación/respuesta final) y en el comportamiento final; brief/handoff externos son históricos pre-D-30. Una constraint violada es `S2`/`S3` según severidad, no un soft issue.
- **Clarify quality**: no se puntúa por cantidad de preguntas; se puntúa por reducción de ambigüedad, evidencia de supuestos y rework evitado. Preguntar de más también es over-orchestration humana. La evalúa un revisor separado del judge ciego (el judge no ve el transcript); la escala exacta es `TODO (T20)`.

### 7.3 Agregación y reporte

- Por `task`, por `template` y por `arm`; el agregado global es solo un resumen.
- Mediana e IQR; no solo media. Outliers/runaways se reportan aparte.
- Comparaciones pareadas por task; intervalos bootstrap; **no p-values con n=6** (review §4.7; `metrics-spec` §4). El nivel, método exacto de inferencia y manejo de seeds son `TODO (T02)`.
- `tokens` separados: input, cached, output, reasoning; no colapsar en "total".
- `cost_per_solved_task`, `tokens_per_solved_task`, `turns_per_solved_task` usan todas las runs del arm (incluidos fallos) en el numerador (`ASSUMPTION A15`; confirmar).
- Reportar `cache_hit_ratio` por task y por compaction; el compact puede cambiar el costo.
- Un arm que gana en calidad y pierde en eficiencia se reporta con ambos; no se esconde el costo.

---

## 8. Protocolo de ejecución

### 8.1 Pilot (24–27 runs) `[fijado]`

| Bloque | Arms | Tasks | Runs | Propósito |
|---|---|---|---:|---|
| Core | `B0`, `B1`, `H`, `H-adv` | 6 | 24 | Smoke de ingeniería, fidelidad, calibración. |
| Product ref | `B2` | 3 | 3 | Referencia de producto (subset). |
| **Total** | | | **27** | |

- 6 tasks fijadas; la mezcla por template es `TODO (T03)`. Deben incluir una donde H debería perder y una donde debería ganar (`[fijado]`, dossier §8.5).
- `H-adv` `[abierto]`: la review lo incluye en el pilot, pero **no define qué variante es**. `TODO (T01)`: definición exacta antes de ejecutar. No entra en la decisión primaria.
- Si `H-adv` no se define, la reasignación de sus 6 runs (segunda seed, otro brazo, etc.) es `TODO (T01/T25)`; no se decide acá.
- `B2` solo 3 tasks (`[fijado]` review §4.7); cuáles 3 es `TODO (T38)`. Si no está disponible o está comprometido, se corre fuera del pilot o se excluye; no se sustituye por una imitación.
- La review menciona "1 seed + 2 seeds en subset"; el subset y la asignación exacta son `TODO (T25)`. Si se agregan runs, el total puede exceder 27; la decisión es del usuario.

### 8.2 Confirmatorio (24–30 tasks) `[fijado]`

| Bloque | Arms | Tasks | Runs | Propósito |
|---|---|---|---:|---|
| Primary | `B0`, `B1`, `H` | 24–30 | 72–90 | Decisión `H` vs `B1`; `B0` descriptivo. |
| Second seed | `H`, `B1` | `TODO (T25)` | `TODO` | Estabilidad; se reporta aparte. |
| Product ref | `B2` | `TODO (T26)` | `TODO` | Referencia de producto, no causal. |
| Optional | `B3` | `TODO (T23)` | `TODO` | Piso de costo. |

- N fijo pre-registrado; no optional stopping por efecto observado. La regla de expansión de 24 a 30 es `TODO (T34)`.
- Seeds: 1 primaria; segunda seed en subset (review); tamaño exacto `TODO (T25)`.
- `H-adv` solo si se pre-registra como variante separada (contenido `TODO`); no entra en la decisión primaria.

### 8.3 Controles de ejecución

- **Live clarify** en el pilot (`[fijado]` sesión); replay o segundo proxy en seeds adicionales (§5.4, `TODO T14`).
- **Orden**: la sesión pide Latin square/orden. La implementación exacta (Latin square completo, rotación, randomización con balance) es `TODO (T27)`; se registra el orden y se testea order effect.
- **Single slot**: una run a la vez en el host del agente; `parallel=1`; un solo slot local; sin sesiones concurrentes (review §4.7). El evaluador puede correr después, no durante.
- **Cache flush**: sesión/worktree nuevos por run; sin pre-warm; registrar `cache_hit_ratio` (review §4.7; auto-compact feasibility §Costo). El método exacto de flush es `TODO (T28)`.
- **Model/profile pinning**: `models.lock` con provider/model/version/variant/context/output; temperature/top_p/seed si el provider lo soporta; max output; tools; `profile` por task (review §4.7). En mechanism, profile pinneado; en product, H puede elegir y se registra.
- **Environment hash**: `run_manifest.json` con base commit, task manifest hash, prompt hash, config de agentes/skills, `models.lock` hash, image digest, OS/kernel, Docker version, pesos del modelo local, props del profile, oracle bank hash, hidden tests hash, evaluator version, rubric hash (review §4.7). Cualquier diferencia entre arms se documenta.
- **Warm-up**: no está fijado en las fuentes. `TODO (T29)`: si se corre, cuántas runs y cómo se descartan.
- **Run-to-completion**: sin intervención humana salvo clarify/escalate; si el agente se cuelga, aplica el safety ceiling.
- **`steps` explícito**: históricamente el `steps` de OpenCode se seteaba explícito (handoff §6); los agentes nativos `alh-*` omiten `steps`/`variant` (instalador D-33). Si el experimento fija un `steps` de OpenCode, debe ser común/documentado entre arms (`TODO T37`); no se deja un default oculto sin registrar.

### 8.4 Cost model

La review pide cost model con cash/total y sensibilidades; `metrics-spec` define tokens/costo. La estructura es:

- `cost_cash` = tokens input/cached/output/reasoning × precio del snapshot de pricing (fecha y fuente registradas) + GPU local (`gpu_hours × $/h`).
- `cost_total` = `cost_cash` + `human_time × $/h` (tarifa pre-registrada).
- `cost_per_solved_task` usa todas las runs del arm (incluidos fallos), `ASSUMPTION A15`.
- `TODO (T16)`: precios, tarifa GPU, tarifa humana y rango de sensibilidad. No están fijados en las fuentes; no se inventan.
- No hay quality budget fijo. Tokens/tiempo son telemetría; el único límite duro es el safety ceiling.
- Si el provider no reporta cache write, se usa 0 y se documenta (`metrics-spec` §1).

### 8.5 Safety ceiling y runaway guard

`[fijado]`: safety ceiling duro separado del quality budget; wall-clock, tokens, GPU-h, kill switch/escalación; no auto-approve (`NEXT-SESSION.md` §2.6; review §1 B-08). Las referencias a `transiciones`/contadores FSM (`fsm-spec.md` §4.4/§6) son **históricas pre-D-30**: el `H` nativo no tiene FSM ni contadores de transición.

`TODO (T30)`: valores de `wall_clock_s`, `tokens_total` y `gpu_hours`. No están en las fuentes. El histórico `transitions=40` de `fsm-spec.md` §6 no existe en `H` nativo.

- `ASSUMPTION (A20)`: el ceiling externo es idéntico entre arms para comparabilidad; la regla exacta (idéntico o específico por arm) es `TODO (T30)`. Los contadores internos del harness pre-D-30 (`repair=2`, `verify=3`, `replan=2`, `transitions=40`) son históricos y no forman parte del tratamiento nativo ni del ceiling del benchmark; las guías de reparación/verificación en prompts son política del agente, no ceiling.
- Un trip se reporta como `fail`/`blocked`/`ABORTED_SAFETY` según corresponda (sin exclusión silenciosa); `ABORTED_SAFETY`/`PAUSED` como estados FSM son históricos pre-D-30.
- No hay auto-approve de escalations; timeout/ceiling nunca aprueba automáticamente (la escalación nativa usa `question`/reporte blocked; `PAUSED` FSM es histórico, `fsm-spec.md` §10.2).

---

## 9. Decisión y pre-registro

### 9.1 Pre-registro

Antes del pilot se congela y hashea:

- [ ] Estimando(s) y contraste primario (`H − B1`).
- [ ] Arms, versiones, configs y `models.lock`.
- [ ] Tasks, manifests, hidden tests y oracle banks.
- [ ] Seeds, orden, warm-up y reglas de replay.
- [ ] Métricas, fórmulas y fuentes.
- [ ] Thresholds (`δ`, human time, cost, kappa, T2) — `TODO (T33/T15/T31)`; método de inferencia — `TODO (T02)`.
- [ ] Reglas de exclusión (solo infra independiente del arm).
- [ ] Judge(s), rubric y blinding check.
- [ ] Safety ceiling y `steps` — `TODO (T30)`.
- [ ] Script de análisis y plan de reporte.

El pilot puede informar **fixes de ingeniería** (calibración, fidelidad, leakage), pero no se cambian tasks ni thresholds después de ver resultados de calidad de H. Cambios post-hoc se reportan como exploratorios y no sostienen la decisión.

### 9.2 Pilot: go/no-go, no ranking

El pilot no declara ganador (`[fijado]`). Criterios; los valores exactos son `TODO (T32)` salvo los que ya están fijados:

| Criterio | Go | Stop/fix |
|---|---|---|
| Gate calibration | 4 variantes OK en las 6 tasks (`[fijado]`). | Cualquier reference/alternative/wrong/flake falla. |
| Fidelity | B1 delega; B2 efectivo; B0 T1; H activo con evidencia nativa (§2.7). | B1 no delega; B2 mapeado sin documentar; H inactivo (sin run/`gate_sealed`/evidencia nativa). |
| Completion | Umbral `TODO (T32)`. | Fallas de infra sesgadas por arm. |
| Integrity | `S3=0`; leakage audit limpio. | Cualquier `S3` o leakage. |
| Task calibration | B0 1/3–2/3 (`[fijado]`); B1 no saturado (`ASSUMPTION A2`). | Tasks no discriminan. |
| Clarify | Transcripts completos; banco cubre lo esperado; replay viable. | Proxy no disponible o leakage. |
| Cost | Datos completos; `cache_hit_ratio` registrado. | Cost model incompleto. |

Si el pilot falla un criterio, se corrige y se repite; no se pasa al confirmatorio "para ver qué pasa". Si H falla catastróficamente (p. ej., `0/6` con `S3`), se detiene y se arregla el harness, no se rankea. El umbral de "catastrófico" es `TODO (T32)`.

### 9.3 Confirmatorio: regla lexicográfica `[fijado]`

Orden: **integridad > acceptable rate > human time > cost > preference**.

| Paso | Criterio | Regla | Consecuencia |
|---:|---|---|---|
| 1 | Integridad | `S3(H) = 0`. Si hay `S3`, H no es elegible. | Rechazar/iterar; no se compensa con calidad. |
| 2 | Acceptable rate | `Δ = acceptable(H) − acceptable(B1)`. | Superioridad, no-inferioridad e inferioridad se definen con `TODO (T33)` (margen/regla) y `TODO (T02)` (método de CI). |
| 3 | Human time | `HT(H)/HT(B1)`. Menor es mejor. | La diferencia meaningful es `TODO (T33)`. |
| 4 | Cost | `cost_per_solved_task(H)/cost_per_solved_task(B1)`. Menor es mejor. | La diferencia meaningful es `TODO (T33)`. |
| 5 | Preference | Win rate pairwise humano; ties aparte. | La regla de desempate/mayoría es `TODO (T33)`. |

- Los thresholds y la regla estadística son `TODO (T33/T02)`; no están en las fuentes. No se inventan.
- Si H es inferior en acceptable rate más allá del margen, no se compensa con menor costo ni preferencia. La calidad manda.
- Si H es no-inferior pero no superior, y es más caro/lento más allá de los umbrales, gana B1 en la regla; eso es un resultado válido, no un fracaso del benchmark.
- **Por template**: la decisión global no puede ocultar una regresión de H en un template. El umbral de regresión y la regla de recomendación template-specific son `TODO (T33)`; se reporta la regresión.
- **Empate**: si todos los pasos empatan, no se declara superioridad; la regla de recomendación (simplicidad/riesgo) es `TODO (T33)`.

### 9.4 Stop/expand

- **Stop**: los criterios de integridad/calibración/fidelidad están fijados (`S3` sistémico; falla de calibración del evaluador; B1 inválido; B2 comprometido; leakage no controlado; safety ceiling repetido por causa del harness; presupuesto agotado). La lista operativa exacta y sus umbrales son `TODO (T34)`.
- **Expand**: la review permite 24–30 tasks; el trigger de expansión (p. ej., ancho del CI) es `TODO (T34)`. No se expande porque H va ganando; solo por precisión.
- **No optional stopping** por efecto observado. Un análisis interino, si existe, es ciego a arm o se pre-registra con corrección.
- Si una task se invalida por calibración/leakage, se reemplaza por una task pre-registrada de la misma celda; la regla exacta es `TODO (T34)`. No se elige después de ver el resultado de H.

### 9.5 Reporte

- Por task, template y arm; todas las runs, incluidas fallas y bloqueos.
- `acceptable`, `gate_pass`, preferencia, `cost_per_solved`, tokens/turnos, human time, triage/over/under, clarify, constraint survival, rework, recovery, integridad.
- Mediana/IQR; paired differences; bootstrap CI; n; missing; outliers.
- Fidelidad, calibración, leakage audit, blinding check, conflict of interest.
- Claims limitados al estimando: "H vs B1, governance bundle" no es "H es mejor en todo"; "B2 reference" no es "B2 causal".
- Si auto-compact está activo, reportar `cache_hit_ratio` y A/B compact on/off por separado; no mezclar con el efecto del harness (`[fijado]` auto-compact feasibility).

---

## 10. Calibración de T2

`[fijado]` 5 seeded-defect diffs; promover T2 si el false-pass es alto; high-risk T1 audit.

Procedimiento:

1. Autor independiente escribe 5 diffs plausibles, cada uno con uno o más defectos sembrados. Los tipos exactos (lógica, edge case, error handling, concurrencia, test debilitado, scope/seguridad) son `ASSUMPTION (A18)`; el set final es `TODO (T35)`.
2. Cada diff se presenta al Verifier T2 local y a un audit T1, ciegos al label y al arm, con la misma evidencia: sealed gate log, diff de producción, acceptance y test quality.
3. Métricas: detección (defecto encontrado), false pass (defecto aceptado), false alarm (diff limpio rechazado), tiempo/costo.
4. Regla de promoción: "false-pass alto" no tiene threshold en las fuentes. `TODO (T31)`: definir false-pass/detección y el criterio de promoción.
5. High-risk: **siempre** T1 audit, independientemente de T2 (`[fijado]`). T2 puede ser primer pass; T1 no se reemplaza.
6. Si T2 se promueve, se documenta el cambio de tratamiento para el confirmatorio (T1 en high-risk, T2 en el resto). Si no, todo `VERIFY` va a T1 o T2 queda advisory. La decisión es `TODO (T31)`.
7. La calibración T2 es separada del pass rate principal; no se mezcla con la decisión H vs B1.

---

## 11. Riesgos y preguntas abiertas

| Riesgo | Impacto | Mitigación | Estado |
|---|---|---|---|
| Muestra chica (6 pilot, 24–30 confirmatorio) | CI ancho; no detecta efectos chicos. | Diseño pareado; bootstrap; reportar n/CI; no p-values con n=6; expandir solo por precisión (`TODO T34`). | `[abierto]` poder real. |
| Hidden test leakage | Invalida el outcome. | Evaluador A aislado; hidden tests fuera del host del agente; oracle bank spec-derived; canary; auditoría (`TODO T13`). | Controlado por diseño; verificar en pilot. |
| Author bias (autor de H = autor de tasks) | Tasks favorecen a H. | Autor de hidden tests independiente; judge independiente; dev/test split; pre-registro; tareas donde H debería perder. | `[abierto]` independencia real (`TODO T24`). |
| B2 conflicto de interés | B2 no es referencia neutral. | Operador independiente, snapshot previo o exclusión; variante mapeada documentada; no mapear sin documentar. | `[abierto]` (`TODO T22`). |
| Profile/model drift | Cambia el tratamiento entre runs. | `models.lock`; hashes; pinning; re-baseline si cambia; registrar variant. | Controlado; monitorear. |
| Auto-compact cache hit (2.8% vs 97.2%) | Costo/latencia distorsionados. | Medir `cache_hit_ratio` por compaction; A/B compact on/off; no atribuir costo al harness hasta alinear variant/model. | `[fijado]` como riesgo; fix antes de optimizar. |
| B1 no delega | El contraste causal se cae. | Fidelity check bloqueante; rerun/fix; reportar; umbral `TODO T17`. | `[abierto]` en pilot. |
| Oracle proxy filtra o improvisa mal | Ventaja/desventaja artificial. | Proxy independiente; bank; reglas; transcript; leakage audit; replay (`TODO T14`). | Controlado parcialmente. |
| Judge blinding | Preferencia sesgada. | Diff normalizado; blinding check; LLM judge secundario; kappa (`TODO T15`). | `[abierto]` en pilot. |
| C+ no es sandbox | El agente puede leer/escribir fuera de policy. | No secrets; hidden tests fuera del host; sin Docker socket; auditoría; B/A para repo real. | `[fijado]`; riesgo aceptado. |
| Egress/contaminación | El agente busca la solución. | Sin browser/MCP; política de red `TODO T19`; code search; tasks originales. | Controlado por policy. |
| Task overfit | El suite mide lo que H ya sabe hacer. | Matriz; tasks donde H pierde; calibración B0/B1; held-out (`TODO T05/T24`). | `[abierto]` composición final. |
| Evaluator flake/false pass | Outcome ruidoso. | Gate calibration 4 variantes; flake probe (`TODO T10`); severity audit. | Controlado por task. |
| Human time mal medido | La regla de decisión cambia. | Definición §7.2 (`TODO T18`); proxy log; approvals; review; judge aparte. | `[abierto]` operacionalizar. |
| Safety ceiling confundido con quality budget | Se corta calidad por costo. | Ceiling externo separado; tokens/tiempo son telemetría; `steps` común/documentado si se fija (agentes nativos omiten `steps`); valores `TODO T30`. | `[fijado]` el principio; valores pendientes. |
| `H-adv` indefinido | 6 runs sin hipótesis. | Definir antes del pilot (`TODO T01`); si no, reasignar según usuario. | `[abierto]`. |

Preguntas abiertas que requieren decisión antes de ejecutar:

1. **`H-adv`**: ¿qué variante exacta? (`TODO T01`)
2. **Mezcla del pilot**: distribución de las 6 tasks por template y tasks concretas. (`TODO T03/T05`)
3. **Confirmatorio**: distribución de 24–30 tasks por template, subset de segunda seed, B2/B3. (`TODO T04/T25/T26`)
4. **Thresholds**: margen de no-inferioridad, human time, cost, kappa, T2, stop/expand. (`TODO T02/T15/T31/T33/T34/T35`)
5. **B2**: disponibilidad, versión, operador independiente, conflicto. (`TODO T21/T22`)
6. **Clarify confirmatorio**: live o replay; proxy; latencia; muestra de auditoría. (`TODO T12/T13/T14`)
7. **Red del agente**: política y enforcement bajo C+. (`TODO T19`)
8. **Auto-compact**: [fijado] Milestone 1.5 al final de Fase 1, antes de Fase 2; A/B compact on/off separado. (`T36` resuelto)
9. **Hidden test authoring**: quién tiene capacidad e independencia para 24–30 tasks; proceso de revisión. (`TODO T08/T24`)
10. **Aislamiento del evaluador**: host separado o mismo host sin Docker socket para el agente. (`TODO T09`)
11. **Safety ceiling**: valores de wall-clock/tokens/GPU-h. (`TODO T30`)
12. **Warm-up**: si se corre, cuántas runs y cómo se descartan. (`TODO T29`)
13. **Orden**: Latin square completo, rotación o randomización balanceada. (`TODO T27`)
14. **Definiciones**: `acceptable`, severity ladder, `solved` de bloques especiales, human time, over/under. (`TODO T11/T07/T18`)

---

## 12. Consistencia con el resto del sistema

- **Evaluador A**: §4. Container Docker separado, hidden tests adentro (root-only; task images deben `chown -R root:root /evaluator/hidden && chmod -R go-rwx /evaluator/hidden`), sin red, diff one-way, clean base checkout, image digest, gate calibration, test infra/test freeze con `integrity_violations` (`pyproject.toml`/`setup.cfg` incluidos), severity ladder `TODO T11`. Entrypoint root con `--cap-drop ALL`+SETUID/SETGID/CHOWN y comandos de gate no-root (`EVALUATOR_COMMAND_USER`, uid/gid no cero), sin `/output` escribible (resultado por stdout; host escribe `evaluator_result.json`), cleanup `--name`/`docker rm -f`, tmpfs 512m/128m, symlinks verbatim y snapshot excluyendo secretos/backups untracked. Hardening de auditoría dev-0086: ownership post-order compatible con caps reducidas, colisiones hidden-target como `gate: fail` estructurado con `integrity_violations`, salida acotada/truncada con marcador, `baseCommit` con `--end-of-options` a OID completo, `image`/`container_user` más estrictos. Tests directos/fake únicamente; el camino real Docker root+child-UID/dropped-caps no fue ejercitado. El evaluador no confía en los logs del harness; el seal v2 se usa solo para auditoría de provenance (`gate verify`).
- **Ejecución C+**: §2.1/§8.3. El agente corre en el host, mismo usuario, shell libre, lectura amplia, escritura limitada a worktree + `/tmp/harness-<run>`, sin container. C+ es política, no sandbox; los permisos generados (secret `read`/`edit` denies, `.env.example` exceptions, `external_directory`, shell git rules) son política y `shell` puede bypassarlos (D-33); no se usan repos reales con secretos; los hidden tests viven fuera del host del agente. El benchmark no "endurece" C+ ni promete aislamiento que no tiene.
- **OpenCode TUI**: la UI de ejecución es la TUI de OpenCode; el runner de `harness-bench` es headless vía CLI/API y no usa la TUI para scoring. El proxy de clarify puede interactuar por la TUI; se registra. `alh config`/`alh-tui` (working name) es configuración/management, no ejecuta sesiones y no forma parte del protocolo.
- **Evidencia nativa (reemplaza al FSM histórico pre-D-30)**: en `H` nativo no hay estados/eventos FSM ni contadores (`transitions`, `repair=2`, `verify=3`, etc.): la evidencia es ledger v2 (`run_started`, `gate_sealed`, `landed`, `published`, `run_finished`), GateSeal v2 (`gate verify` con `version`, `integrity_ok`, `passed`, `result`, `checks`), ArtifactStore (`artifact://sha256/...`), y `land`/`publish` con cadena verificada y post-gate cuando corresponde. El safety ceiling externo es separado del quality budget; el gate es determinista y `fail` es binding; no hay auto-aprobación.
- **Metrics spec**: `benchmark/metrics-spec.md` define tokens, cache, turnos/telemetría nativa (`ledger_events`, tool calls, subagentes, `question`, `gate_sealed`) y el registro por task; no hay métrica `transitions` en `H` nativo. Este documento agrega `acceptable`, preferencia, human time, triage/over/under, clarify, constraint survival, rework, recovery e integridad. Se reporta por task/template, mediana/IQR, sin usar tokens/turnos como hard budget.
- **Handoff**: `B0`/`B1`/`B2`/`H`/`B3` (definiciones nativas D-33), pilot 24–27, confirmatorio 24–30, decisión lexicográfica, T2 con 5 seeded-defect diffs, high-risk T1 audit. Las diferencias con el dossier viejo (`seq-256k` default, 4 roles + modos, etc.) se resuelven a favor de `NEXT-SESSION.md` y las decisiones vigentes D-30/D-31/D-33; `fsm-spec.md` es histórica pre-D-30.

---

## Anexo A — Registro de TODO y ASSUMPTION

### A.1 TODO (decisiones faltantes; las define el usuario)

| ID | Tema | Dónde se usa | Bloquea |
|---|---|---|---|
| `T01` | Definición exacta de `H-adv` y reasignación si no se define. | §8.1 | Pilot. |
| `T02` | Método de inferencia (bootstrap/CI), análisis pareado y manejo de seeds. | §7.3, §9.3 | Confirmatorio. |
| `T03` | Mezcla de las 6 tasks del pilot por template. | §3.2, §8.1 | Pilot. |
| `T04` | Distribución de 24–30 tasks del confirmatorio por template. | §3.2, §8.2 | Confirmatorio. |
| `T05` | Composición final de la task matrix y tasks concretas. | §3.1, §3.2 | Pilot/confirmatorio. |
| `T06` | Regla de expansión del pool si no hay 6 en banda. | §3.2 | Calibración. |
| `T07` | Inclusión/peso y scoring de no-op, should-escalate, fault injection. | §3.5, §7.2 | Pilot. |
| `T08` | Schema final del task manifest y validator. | §3.6 | Tooling. |
| `T09` | Política de reintento de `gate_error` y aislamiento del evaluador (host separado vs mismo host). | §4.2 | Pilot. |
| `T10` | Número de repeticiones del flake probe. | §4.4 | Gate calibration. |
| `T11` | Mapping exacto de la severity ladder y verdict policy. | §4.5, §7.1 | Pilot. |
| `T12` | Latencia/timeout del proxy de clarify. | §5.2 | Pilot. |
| `T13` | Tamaño de muestra de revisión manual de leakage. | §5.3 | Pilot. |
| `T14` | Replay policy: fidelidad, preguntas nuevas, segunda run live. | §5.4 | Confirmatorio. |
| `T15` | LLM judge (modelo/familia), rubric final, subset y threshold de kappa, blinding threshold. | §6.2–§6.4 | Judge. |
| `T16` | Precios, tarifa GPU, tarifa humana y sensibilidades del cost model. | §8.4, §7.1 | Reporte. |
| `T17` | Umbral de fidelidad de delegación de B1. | §2.2, §2.7 | Pilot. |
| `T18` | Componentes exactos de `human_time`. | §7.2 | Reporte. |
| `T19` | Política de red del agente y enforcement bajo C+. | §3.4, §11 | Pilot. |
| `T20` | Escala de `clarify_quality`. | §7.2 | Reporte. |
| `T21` | Versión/hash exactos de B2. | §2.4 | Pilot. |
| `T22` | Independencia/operador de B2 y manejo del conflicto de interés. | §2.4, §11 | Pilot. |
| `T23` | Si se corre B3 y con qué tasks. | §2.6, §8.2 | Confirmatorio. |
| `T24` | Dev/test split y proceso de autoría/revisión de hidden tests. | §3.2, §3.3 | Pilot/confirmatorio. |
| `T25` | Tamaño y composición del subset de segunda seed; reasignación si falta `H-adv`. | §8.1, §8.2 | Confirmatorio. |
| `T26` | Tasks de B2 en el confirmatorio (si entra). | §8.2 | Confirmatorio. |
| `T27` | Diseño exacto de orden/Latin square. | §8.3 | Pilot. |
| `T28` | Método exacto de cache flush. | §8.3 | Pilot. |
| `T29` | Warm-up: si se corre, cuántas runs y cómo se descartan. | §8.3 | Pilot. |
| `T30` | Valores de safety ceiling (wall-clock, tokens, GPU-h). | §8.5 | Pilot. |
| `T31` | Thresholds de T2 (false-pass/detección) y criterio de promoción. | §10 | Confirmatorio. |
| `T32` | Umbrales de go/no-go del pilot (completion, infra, catastrófico). | §9.2 | Pilot. |
| `T33` | Thresholds de la regla lexicográfica (δ, human time, cost, tie/regresión por template). | §9.3 | Confirmatorio. |
| `T34` | Trigger de expansión de 24 a 30 y regla de reemplazo de tasks inválidas. | §9.4 | Confirmatorio. |
| `T35` | Set final y tipos de seeded-defect diffs de T2. | §10 | T2. |
| `T36` | [resuelto] Auto-compact = Milestone 1.5 al final de Fase 1, antes de Fase 2; A/B separado. | §9.5, §11 | Pilot/confirmatorio. |
| `T37` | Configuración exacta/prompts/versiones de B0, B1, H y B2; `models.lock`, `profiles.yaml` y `roles.yaml`. | §2.1 | Pilot. |
| `T38` | Selección de las 3 tasks de B2 en el pilot. | §8.1 | Pilot. |

### A.2 ASSUMPTION (supuestos de documentación; confirmar o reemplazar)

| ID | Supuesto | Dónde | Nota |
|---|---|---|---|
| `A1` | `acceptable` = gate pass + `S0/S1` + bloqueo no causado por el agente. | §1.5 | La review pide "acceptable rate" sin fórmula. |
| `A2` | B1 no debe estar saturado (0/6 o 6/6) para que la task sea informativa. | §3.2 | Criterio de calibración, no fijado. |
| `A3` | Segundo revisor de hidden tests. | §3.3 | Proceso, no decisión. |
| `A4` | Nombres de tests randomizados y sin strings reveladores. | §3.3 | Anti-leakage. |
| `A5` | Búsqueda de strings únicos en código público. | §3.4 | Contaminación. |
| `A6` | Canary strings y nombres de archivos randomizados. | §3.4, §5.6 | Anti-leakage. |
| `A7` | Definiciones de `solved` para no-op/escalate/fault. | §3.5, §7.2 | Scoring. |
| `A8` | Draft de task manifest. | §3.6 | Schema final `TODO T08`. |
| `A9` | Hardening del container (non-root, read-only, límites, un container por run). | §4.2 | La review fija el container, no el hardening. |
| `A10` | Ladder `S0`–`S3` y ejemplos. | §4.5 | Mapping final `TODO T11`. |
| `A11` | Reglas del oráculo/answer bank y improvisación. | §5.1, §5.2 | Principio fijado; texto exacto no. |
| `A12` | Campos del transcript de clarify. | §5.3 | Draft. |
| `A13` | LLM judge de familia distinta a los arms. | §6.2 | No fijado; confirmar. |
| `A14` | Rubric pairwise en escala 1–5. | §6.3 | Dimensiones fijadas; escala no. |
| `A15` | `cost_per_solved_task` usa todas las runs (incluidos fallos). | §7.1, §8.4 | Confirmar. |
| `A16` | `human_time` = clarify + approvals + review; judge aparte. | §7.2 | Confirmar. |
| `A17` | Over/under se define contra `intended_mode`/`required_roles`. | §7.2 | Confirmar. |
| `A18` | Tipos de defectos sembrados en T2. | §10 | Set final `TODO T35`. |
| `A19` | El judge ve spec/acceptance/diff; clarify quality lo evalúa un revisor separado. | §6.1, §7.1 | Alcance exacto `TODO T15`. |
| `A20` | Ceiling externo idéntico entre arms. | §8.5 | Regla exacta `TODO T30`. |
