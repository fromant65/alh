# Policies

Políticas core-neutral del harness. No importan OpenCode ni ningún runtime. Consolidan decisiones ya tomadas en `docs/NEXT-SESSION.md`, `docs/fsm-spec.md`, `core/README.md`, `core/schemas/*` y `core/charters/*`.

## Archivos

| Archivo | Alcance | Estados FSM |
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
- Los archivos no crean estados, eventos ni transiciones. El FSM sigue siendo la autoridad.

## Precedencia

1. `docs/NEXT-SESSION.md` y `docs/fsm-spec.md` ganan sobre cualquier documento viejo.
2. `core/schemas/*` define los contratos; una política no puede contradecir un schema.
3. `core/charters/*` define al worker; el catálogo (`roles.yaml`) define tier, modelo, triggers y permisos.
4. `core/models.yaml` es la fuente de hechos por modelo; `models.lock` es generado.

Resolución de modelo: `constraints > role > tier > default`.

Precedencia de terminación: `safety > risk > no_progress > same_signature > counters > success`.

## Decisiones cerradas

- Providers: `opencode-go` (lead/review cloud), `strata` (exec local), `deepseek` directo opcional.
- Datos de modelos cloud (D-07): catálogo vivo + snapshot pinneado; si un campo no se conoce queda `unknown` y los guards que lo necesiten fallan cerrado; sin defaults inventados.
- Base roles: Orchestrator, Builder, Verifier, Researcher. Architect condicional.
- `cleanup` es modo de Builder; `structural`/`security` son modos de Verifier@lead.
- Direct solo para riesgo low/medium; high → VERIFY/T1; critical → ESCALATE.
- C+ es política, no sandbox.
- Landing con lock/queue por proyecto y gate cache por `tree_hash`.
- 1M parallel 1 por default; P4 256k parallel 4; MTP en ambos.
- Compactación custom al 25% en perfiles 1M/P4; native 85% como backstop; sin children. Los modelos cloud sin perfil quedan con custom driver deshabilitado.

## Abiertos

Los `TODO` están marcados en cada archivo. Los principales:

- Duración y comportamiento `medium` del timeout de `AWAIT_USER` (`clarify.yaml`).
- `summary_model` concreto, `min_growth_tokens` y `cooldown_s` (`compaction.yaml`).
- Perfil de compactación para modelos cloud 1M: `unprofiled` hasta definir trigger/keep (`compaction.yaml`).
- Risk floor de los triggers de hard constraint; riesgo desconocido; lowering (`risk.yaml`).
- Retry de `COMPACT_FAILED` (`auto-compact.yaml`).
- `models.lock` generado desde catálogo/snapshot; refresh con `scripts/refresh-catalog.py` (`models.yaml`).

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
