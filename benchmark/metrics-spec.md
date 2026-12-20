# Benchmark metrics — tokens and turns

Objetivo: medir el costo real de cada tarea sin convertirlo en un budget. La calidad/gates deciden; tokens y turnos se reportan para comparar harnesses y detectar desperdicio.

> **Vigencia (2026-12-19, D-30/D-33):** el harness nativo `H` no tiene FSM,
> driver externo, replay ni contador de transiciones. La telemetría de turnos
> se deriva de eventos/tool calls de OpenCode y de la evidencia nativa `alh`
> (ledger v2, `gate verify`, artifacts). La métrica histórica `transitions` del
> FSM pre-D-30 se reemplaza por `ledger_events` y contadores de etapa
> derivados de eventos nativos.

## 1. Definiciones

### Tokens

| Campo | Definición |
|---|---|
| `input` | Tokens de prompt no cacheados (miss). |
| `cached_read` | Tokens leídos desde cache de prompt. |
| `cached_write` | Tokens escritos a cache, si el provider lo reporta (Anthropic/OpenAI); 0 si no. |
| `output` | Tokens generados por el modelo. |
| `reasoning` | Tokens de reasoning, si el provider los reporta separados. |
| `total` | `input + cached_read + cached_write + output + reasoning` (no sumar doble). |
| `cache_hit_ratio` | `cached_read / (input + cached_read)`, 0 si el denominador es 0. |

Normalización por provider:

- **DeepSeek / OpenAI-compatible:** `prompt_cache_hit_tokens` → `cached_read`; `prompt_cache_miss_tokens` → `input`; `completion_tokens` → `output`.
- **Anthropic:** `cache_read_input_tokens` → `cached_read`; `cache_creation_input_tokens` → `cached_write`; input restante → `input`.
- **Strata local:** del log `prompt N = R reused + C read` → `cached_read = R`; `input = C`; `output` del bloque `generated`. Si no hay log, usar usage del response.

### Turnos

| Campo | Definición |
|---|---|
| `model_steps` | Mensajes assistant / llamadas al modelo, incluidos los del Orchestrator y workers (derivables de `session.step.ended`/subsesiones de OpenCode). |
| `orchestrator_steps` | Steps del Orchestrator remoto. |
| `worker_steps` | Steps de los workers locales. |
| `tool_calls` | Llamadas a tools, por rol. |
| `subagent_spawns` | Subagentes lanzados (en `H` nativo, invocaciones a `alh-builder`/`alh-verifier`/`alh-researcher`/`alh-architect`). |
| `gate_runs` | Ejecuciones del gate determinista (en `H` nativo, eventos `gate_sealed`). |
| `repair_cycles` | Ciclos de reparación: ronda con gate/verifier fallido seguida de corrección del builder, derivados de evidencia/eventos/tool calls nativos (no hay estado FSM `REPAIR` en el `H` nativo). |
| `human_interactions` | Preguntas de clarify (tool nativa `question` en `H`), approvals, respuestas humanas. |
| `ledger_events` | Eventos de ledger v2 registrados en la run (`run_started`, `gate_sealed`, `landed`, `published`, `run_finished`); evidencia determinística de `H` nativo. |

No confundir “turno” con “tool call” ni con “evento de evidencia”. Reportar los tres. No hay transiciones FSM en el `H` nativo (D-30/D-33): los contadores de etapa (`plan`, `build`, `gate`, `verify`, `land`, `publish`, `repair`) se derivan de forma documentada de eventos/tool calls nativos y evidencia `alh` (`gate run/verify`, `land`, `publish`), no de un contador de transiciones. Si se reportan métricas de un harness histórico, marcar `transitions` como histórica y no sumarla a `H` nativo.

## 2. Registro por tarea

```json
{
  "run_id": "R-...",
  "task_id": "T-...",
  "template": "direct|feature|bugfix",
  "role": "builder|verifier|orchestrator|researcher|architect",
  "phase": "plan|build|gate|verify|integrate|repair",
  "outcome": "pass|fail|blocked",
  "tokens": {
    "input": 0,
    "cached_read": 0,
    "cached_write": 0,
    "output": 0,
    "reasoning": 0,
    "total": 0
  },
  "turns": {
    "model_steps": 0,
    "orchestrator_steps": 0,
    "worker_steps": 0,
    "tool_calls": 0,
    "subagent_spawns": 0,
    "gate_runs": 0,
    "repair_cycles": 0,
    "human_interactions": 0,
    "ledger_events": 0
  },
  "cache_hit_ratio": 0.0,
  "wall_clock_s": 0.0,
  "human_time_s": 0.0,
  "cost_usd": 0.0,
  "model_resolution": {},
  "profile": "1m|p4-256k|current",
  "gate_result": "pass|fail|blocked"
}
```

`phase` es una etiqueta de reporte derivada de la evidencia/tool calls nativos (no un estado FSM). `ledger_events` cuenta eventos v2 de la run; los contadores de etapa y `repair_cycles` deben documentar la derivación usada (por ejemplo, `gate_sealed` fail seguido de edición del builder y nuevo `gate_sealed` pass) para que sean reproducibles.

## 3. Dónde medir

- **OpenCode:** `session.usage.recorded`, `session.step.ended`, `SessionStats`; `/api/experimental/session/{id}/context/usage` si la versión lo expone. Para esta máquina (2.3.0) no está; usar `session.step.ended` + `session.context`, y eventos de tool calls/subagentes/`question` para `tool_calls`, `subagent_spawns`, `human_interactions` y `repair_cycles`.
- **Provider:** usage del response (input/cache/output); para DeepSeek, cache hit/miss; para Strata, el log del engine.
- **Evidencia nativa `alh`:** ledger v2 por `run_id`/`task_id` con eventos `run_started`, `gate_sealed`, `landed`, `published`, `run_finished`; `alh gate verify` (`version`, `integrity_ok`, `passed`, `result`, `checks`) para validar sellos v2; ArtifactStore (`artifact://sha256/<hex>`) para logs/seals/post-gate evidence referenciados por `seal_ref`/`log_ref`/`post_gate_*_ref`. `gate_runs` sale de eventos `gate_sealed`; `ledger_events` del conteo de eventos; los contadores de etapa/reparación se derivan de esa evidencia + tool calls nativos. No hay transiciones FSM, replay ni contadores de driver en `H` nativo.
- **Benchmark:** el evaluador externo registra gate result, outcome y cost; no confía en los logs del harness. La evidencia `alh` se usa para provenance/auditoría, no para decidir pass.

## 4. Reporte

- Por tarea, por template (Direct/Feature/Bugfix) y por rol/fase. No agregar todo en un solo número.
- `tokens` separados: input, cached, output; no colapsar en “total”.
- `tokens_per_solved_task`, `turns_per_solved_task`, `cost_per_solved_task`.
- Mediana e IQR; no solo media. Reportar outliers/runaways aparte.
- Comparar a **resultado comparable** (mismo gate/outcome): un harness que gasta 3× tokens para el mismo pass es peor en eficiencia, aunque el pass sea válido.
- No usar tokens/turnos como hard budget; son telemetría. El safety ceiling sigue siendo separado.
- Reportar `cache_hit_ratio` por tarea y por compaction, porque el compact puede cambiar el costo.
- Para el benchmark de producto, reportar también el tiempo humano de clarify/approval.

## 5. Decisiones

- Tokens y turnos no deciden el ganador por sí solos; primero integrity/gates/calidad, después costo/tiempo.
- Un harness puede ganar en calidad y perder en eficiencia; reportar ambos, no esconder el costo.
- Si dos harnesses empatan en gates, el de menor `tokens_per_solved_task`/`turns_per_solved_task` es preferible, pero no a costa de calidad.
