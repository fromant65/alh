# Policies

Políticas core-neutral del harness. No importan OpenCode ni ningún runtime. Consolidan decisiones ya tomadas en `docs/NEXT-SESSION.md`, `docs/fsm-spec.md`, `core/README.md`, `core/schemas/*` y `core/charters/*`.

> **Legacy / post-D-30:** estos YAML se conservan como referencia y como entradas de política pre-D-30. El driver externo y el FSM fueron retirados (D-30/D-31; dev-0043); el harness nativo usa los agentes de `core/opencode/*.md` y la CLI determinística `alh`. Las fuentes autoritativas son `docs/NEXT-SESSION.md` y `docs/OPEN-DECISIONS.md`, que ganan sobre este README y sobre las políticas; estos archivos no crean estados, eventos ni transiciones del FSM y los `TODO`/`ASSUMPTION` existentes siguen pendientes.

## Archivos

| Archivo | Alcance | Estados FSM históricos (pre-D-30) |
|---|---|---|
| `clarify.yaml` | dimensiones, targets, batch, convergencia, timeout, `constraint_epoch` | `CLARIFY`, `AWAIT_USER` |
| `compaction.yaml` | compactación custom, perfiles 1M/P4, guards, backstop nativo | phase 1.5 |
| `risk.yaml` | niveles, elegibilidad de Direct, rutas high/critical, triggers | `TRIAGE`, `VERIFY`, `ESCALATE` |
| `permissions.yaml` | C+, read-only, shell, red, secretos | `BUILD`, `VERIFY`, investigación |
| `landing.yaml` | lock/queue, apply determinista, gate cache, conflictos | `INTEGRATE` |
| `profiles.yaml` | 1M, P4, selector `current`, restart, fallback | `PROFILE`, `PROFILE_SWITCH` |
| `auto-compact.yaml` | milestone 1.5, driver externo, secuencia, cache | phase 1.5 |
| `tool-output.yaml` | caps inline/head/tail, notice, never-truncate, artifact SHA-256 | adapter (pre-modelo) |

## Convenciones

- `version: 1`: versión del contrato de la política.
- `status: draft`: el core todavía no está implementado.
- Identificadores y claves en inglés; prosa y descripciones en español.
- `TODO`: decisión ausente en los docs. No se inventó un valor.
- `ASSUMPTION`: interpretación explícita de algo que los docs no fijan; requiere confirmación.
- Los archivos no crean estados, eventos ni transiciones; el driver/FSM está retirado (D-30/D-31) y estas políticas no definen el flujo nativo actual.

## Precedencia

1. `docs/NEXT-SESSION.md` y `docs/OPEN-DECISIONS.md` ganan sobre cualquier documento viejo; `docs/fsm-spec.md` es referencia histórica pre-D-30.
2. `core/schemas/*` define los contratos; una política no puede contradecir un schema.
3. `core/charters/*` define al worker; el catálogo (`roles.yaml`) define tier, modelo, triggers y permisos.
4. `core/models.yaml` es la fuente de hechos por modelo; `models.lock` es un cache generado e ignorado (D-36), escrito solo por `alh config refresh-models` explícito.

Resolución de modelo: `constraints > role > tier > default`.

Precedencia de terminación: `safety > risk > no_progress > same_signature > counters > success`.

## Decisiones cerradas

- Providers: `opencode-go` (lead/review cloud), `strata` (exec local), `deepseek` directo opcional, `llama` local (`llama/muse-glimmer-1.5`, exec local).
- Datos de modelos cloud (D-07): catálogo vivo + snapshot pinneado; si un campo no se conoce queda `unknown` y los guards que lo necesiten fallan cerrado; sin defaults inventados.
- Base roles: Orchestrator, Builder, Verifier, Researcher. Architect condicional.
- `cleanup` es modo de Builder; `structural`/`security` son modos de Verifier@lead.
- Direct solo para riesgo low/medium; high → VERIFY/T1; critical → ESCALATE.
- C+ es política, no sandbox.
- Landing con lock/queue por proyecto y gate cache por `tree_hash`.
- 1M parallel 1 por default; P4 256k parallel 4; MTP en ambos.
- `p4-256k` es el engine local usado por los perfiles de harness `batch` y `multi-session` (D-38/D-40); la config óptima verificada es la original: 4 slots, 256k, spec 3, `--mtp on`, `--batch-mtp off`, `--kv-resident 32768`, expert cache auto, prefill 4096, vram reserve 512, vision on, effort high (~180 t/s ponderado; 2–3 sesiones concurrentes ~63–75 t/s por sesión; 2–3 sesiones activas recomendadas, 4.º slot headroom; `--batch-mtp` cuesta 10–20% con K≥2; 3@324k no adoptado; 2@512k descartado). `multi-session` es para concurrencia del desarrollador, no throughput; los flags del engine y `core/policies/profiles.yaml` quedan sin cambios.
- Compactación custom al 25% en perfiles 1M/P4; native 85% como backstop; sin children. Los modelos cloud sin perfil quedan con custom driver deshabilitado.
- Perfiles de harness (D-40): `deep`/`batch`/`multi-session` viven en `core/profiles.yaml` (no en este archivo); `multi-session` comparte el engine `p4-256k` con `batch`, sin cambios de flags ni de `core/policies/profiles.yaml`.

## Abiertos

Los `TODO` están marcados en cada archivo. Los principales:

- Duración y comportamiento `medium` del timeout de `AWAIT_USER` (`clarify.yaml`).
- `summary_model` concreto, `min_growth_tokens` y `cooldown_s` (`compaction.yaml`).
- Perfil de compactación para modelos cloud 1M: `unprofiled` hasta definir trigger/keep (`compaction.yaml`).
- Risk floor de los triggers de hard constraint; riesgo desconocido; lowering (`risk.yaml`).
- Retry de `COMPACT_FAILED` (`auto-compact.yaml`).
- Formato/provenance de override fechado y schemas completos (pendientes; `models.lock` ya está resuelto en D-36).

Resueltos (2026-12-29, D-36):

- `core/models.lock` es un cache JSON v1 generado e ignorado (no versionado) que se escribe solo con `alh config refresh-models` explícito (o la acción confirmada de la TUI); `alh config resolved-models` es la vista read-only. `scripts/refresh-catalog.py` es un flujo separado: actualiza atómicamente el snapshot pinneado `core/catalog/go.catalog.json` (escritura UTF-8 temp+fsync+replace; `--check` falla claro con snapshot ilegible/corrupto/no-objeto).

Resueltos (2026-12-14, ver `docs/OPEN-DECISIONS.md`):

- Defaults cloud → catálogo + snapshot (D-07).
- `project_id`, queue y TTL del lock (D-05).
- Mínimos de tarea y VRAM P4 (D-06, D-08).
- Ledger view del Orchestrator → conversación persistente con seed (D-12).
- `DesignDecision` eliminado (D-13).
- `profile_degraded` como annotation (D-14).

## Validación

Con PyYAML:

```bash
python3 -c "import yaml,glob; [yaml.safe_load(open(p)) for p in glob.glob('core/**/*.yaml', recursive=True)]"
```

Si PyYAML no está instalado, usar `js-yaml`:

```bash
node -e "const y=require('js-yaml'),fs=require('fs'); for (const f of process.argv.slice(1)) y.load(fs.readFileSync(f,'utf8'))" core/*.yaml core/policies/*.yaml
```

La validación es sintáctica; no valida todavía referencias cruzadas ni reglas semánticas.
