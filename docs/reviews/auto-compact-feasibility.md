# Auto-compact con continuación automática — viabilidad

Fecha: 2026-12-12  
Stack local: OpenCode 2.3.0, `@opencode/plugin` 2.0.4, Strata Qwen4-35B-A3B, orquestador DeepSeek.

## Veredicto

**Factible, pero no plugin-only en el stack actual.** La arquitectura recomendada es **híbrida**: un **driver externo** del harness (FSM, ledger, artifacts, guards, recuperación) que usa la API HTTP/CLI de OpenCode para compactar y encolar el handoff; opcionalmente un plugin para medir el contexto exacto con el hook `context`.

| Capacidad | Rating | Motivo |
|---|---|---|
| Disparar compact manual al 25% | High | `POST /api/session/{id}/compact` funciona; el manual ignora el umbral automático. |
| Detectar que el summary terminó | High | `session.compaction.ended` es durable e incluye `text`. |
| Continuar con handoff | High con protocolo end-turn; Medium mid-turn | No hay primitiva atómica “compact + nuevo turno”; el orden por inbox funciona. |
| Medir ocupación exacta en 2.3.0 | Medium | No existe `/context/usage` local; usar `session.step.ended` + `session.context`. |
| Compactar con subagentes activos | Medium | El parent no espera ni incluye su estado; hay que orquestarlo. |
| Plugin-only | Low | El SDK 2.0.4 no expone `ctx.session.compact` ni `experimental.idle`. |
| Crash-safe / idempotente | High con ledger externo; Medium plugin-only | IDs idempotentes + log durable + replay. |

## Mecánica relevante

- El auto-compact nativo ocurre a **~85%** de la ventana efectiva (`buffer 15%`, mínimo 16k), no al 25%.
- `keep.tokens` default 15k; para orquestación conviene 24k–32k.
- Manual compact: `POST /api/session/{id}/compact` con `id` y `delivery`; la respuesta confirma admisión, no summary terminado.
- El summary reemplaza la conversación vieja y conserva los últimos `keep.tokens`; los mensajes viejos siguen almacenados.
- El summary lo genera el session model (DeepSeek) salvo `agents.compaction.model`.
- Eventos durables: `session.compaction.started/ended/failed`; `session.execution.*`; `session.step.ended`; `session.inbox.*`.
- `session.wait` espera idle, no el summary. `experimental.idle` se saltea en compact manual control-only.
- En 2.3.0 no hay `/context/usage` ni snapshot de subagentes en el summary; están en docs/dev posteriores.

## Secuencia recomendada

```text
1. El orquestador escribe artifacts + handoff.md + manifest.json.
2. El driver encola:
   - compact(id=C, delivery="steer")
   - prompt(id=H, text=handoff, delivery="queue")
3. El orquestador termina el turno.
4. OpenCode compacta en el boundary.
5. Al terminar el summary, el prompt queue H arranca un turno nuevo.
6. El nuevo turno ve summary + keep.tokens + handoff.
```

El `queue` es clave: si el compact se atiende mid-turn, el handoff no se entrega hasta que el turno actual termine. El `steer` del compact prioriza el control sobre los reports de children.

## Subagentes durante el compact

- Los children siguen vivos; el parent no los espera ni los incluye en el summary en 2.3.0.
- Sus reports llegan como synthetic steer; si llegan durante el compact, se entregan después.
- Un report viejo puede despertar al parent después del handoff y duplicar trabajo.
- **MVP:** si hay cualquier child running, no compactar. `AWAIT_CHILDREN` con timeout, `child-refs.json`, y reconciliación por `sessionID`/artifact. Fase 2: compactar con children activos y reconciliar.

## FSM propuesta

```text
RUNNING
  → COMPACT_CANDIDATE   (occupancy >= 25% + checkpoint seguro)
  → AWAIT_CHILDREN      (children running)
  → COMPACT_REQUESTED   (compact admitido)
  → COMPACTING          (started)
  → COMPACTED           (ended + summary verificado)
  → HANDOFF_QUEUED      (prompt admitido)
  → RESUMING            (handoff entregado)
  → RUNNING
  → COMPACT_FAILED
```

Guards: solo autónomo; ≥25%; growth desde el último compact; cooldown; no task end; no critical section; no pending question/permission; no compact in flight; handoff validado. El “buen momento” es un milestone verificado, no cualquier 25%.

## Costo

- Compactar al 25% de 1M ≈ 262k tokens de input para el summary; 25% de 256k ≈ 65k.
- El summary puede reusar prompt cache; el post-compact es un cache miss y paga prefill.
- Break-even: `steps_restantes * ahorro_por_step > costo_summary + costo_prefill_post_compact`.
- Medir; no asumir que compactar temprano es más barato.

## Cache: hallazgo crítico

- El compact nativo está diseñado para mandar la conversación completa + summary prompt y reusar el prefijo. En este deployment **no lo está logrando**: 70 compactions completadas con **2,8% weighted cache hit**, contra **97,2%** en 57.833 steps normales (DB local).
- Causas probables, en orden: (1) el compact no conserva el `#variant` del modelo; (2) snapshot de tools/system distinto en el boundary; (3) gateway `opencode-go`; (4) history/preview distinto. La causa exacta no está probada.
- **No hagas A** (mandar la conversación como turno normal y después compactar): contamina historial/summary/tail, puede llamar tools y disparar auto-compact. **No hagas D** (pre-warm): write + read > write; solo mejora TTFT.
- Fix recomendado, en orden: (1) alinear `agents.compaction.model` al mismo modelo+variant de la sesión (ej. `opencode-go/deepseek-v4.1-flash#max`) y medir `cache.read / (input + cache.read)`; (2) si sigue bajo, usar `POST /api/session/{id}/generate` con el prompt de summary y aplicar el resultado con el hook `session.compaction` (checkpoint nativo, sin mutar historial); (3) mantener native compact como fallback.
- Compactar en un break natural con cache caliente (<5 min desde el último turno), no después de un idle largo. Si el cache está frío, el miss es inevitable; no pre-warmees.
- El hit bajo cambia el cálculo de costo/latencia del 25%: a 250k tokens puede ser ~USD 0,0375 por ciclo en Flash off-peak, o ~35 s de prefill en Strata. La política puede seguir justificada por calidad/frescura, pero no por costo hasta arreglar el hit.

## MVP

1. External driver con `opencode api`/client; no depender del plugin SDK 2.0.4.
2. Occupancy con `session.step.ended` + `session.context`; `window = min(limit.input, limit.context)`.
3. Política: ≥25%, growth, cooldown, boundary, sin children, sin preguntas/critical section.
4. Artifacts + handoff schema; `compact` + `prompt queue`; terminar turno.
5. Esperar `session.compaction.ended` o `failed`; verificar `text` y entrega del handoff.
6. Crash recovery con log durable (`/api/experimental/session/{id}/log`), IDs idempotentes, ledger `COMPACTING/COMPACTED/HANDOFF_QUEUED`.
7. `keep.tokens` 24k; `compaction.auto` como backstop al 85%; no `buffer:"75%"`.
8. Tests: orden compact→handoff, compact mid-turn, child report durante compact, crash después del compact, retry idempotente, modelo remoto.

## Open questions

- Versión exacta que agrega `/context/usage` y `ctx.session.compact` al plugin SDK; compatibilidad.
- Estabilidad del orden compact→queue en 2.3.x/2.4.x.
- Race de child reports durante el summary.
- DeepSeek vs Qwen local para el summary.
- Detección confiable de “task end” y “critical section” desde el FSM/ledger.
- Cómo asegurar que el modelo termine el turno después de la tool call de handoff sin `interrupt`.

## Fuentes

- Compaction: https://opencode.ai/v2/docs/compaction/
- Plugins/server: https://opencode.ai/v2/docs/build/plugins/server
- API/events: https://opencode.ai/v2/docs/api
- OpenAPI: https://opencode.ai/docs/openapi.json
- Source v2.3.0: `packages/core/src/session/compaction.ts`, `runner/llm.ts`, `inbox.ts`, `session.ts`, `execution/subagent-report.ts`, `subagent-completion.ts`, `tool/plugin/subagent.ts`.
- Local: `~/.opencode/bin/opencode` (2.3.0), `~/.config/opencode/node_modules/@opencode/plugin/package.json` (2.0.4).
