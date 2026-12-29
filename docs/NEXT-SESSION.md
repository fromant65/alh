# Next session — alh handoff

Fecha: 2026-12-29

Leer primero este documento. Después: `docs/OPEN-DECISIONS.md` (en especial
D-30/D-31/D-32/D-33/D-34/D-35/D-36/D-37), `README.md`, `core/README.md` y `dev/README.md`. Para la
rama de configuración/management: `docs/tui-spec.md`. `docs/driver-design.md`,
`docs/fsm-spec.md` y `docs/runtime-spec.md` son referencias históricas
pre-D-30 (el driver/FSM/Go/adapter/brief están retirados) y no describen el
camino actual. Evidencia del smoke nativo:
`dev/probes/0046-native-alh-smoke.md` (previo a la remediación de auditoría
dev-0054..dev-0063 y a la remediación final dev-0086..dev-0093).

---

## 1. Qué estamos construyendo

Dos ramas separadas y el benchmark aparte:

1. **Ejecución nativa (`alh`)** — agentes OpenCode nativos: `alh-orchestrator`
   primario visible y cuatro subagentes ocultos (`alh-builder`,
   `alh-verifier`, `alh-researcher`, `alh-architect`), con prompts en
   `core/opencode/*.md`; el instalador proyecta el modelo del perfil activo
   de `core/profiles.yaml` (fallback `model_ref` de la rol homónima de
   `core/roles.yaml`) al `model` de cada agente (fail-closed; sin
   `steps`/`variant`), appendea el addendum de orquestador del perfil paralelo
   y emite reglas V2 de permisos endurecidas. Más la CLI
   determinística de ejecución `alh` (`ledger`, `gate`, `artifact`, `land`,
   `publish`, `runs`, `log`, `status`) que produce y verifica evidencia
   (ledger v2 con lock por run, GateSeal v2, artifacts verificados,
   land/publish encadenados). OpenCode aporta la sesión y la UI de ejecución.
2. **Configuración/management (`alh config ...` / TUI)** — instalador de
   agentes en OpenCode (`src/config/opencode-install.ts`, comando
   `alh config install-open-code`) con parseo JSONC, proyección de modelos
   de rol/perfil (`core/profiles.yaml`), permisos y backups externos; CLI de
   configuración externa
   (dev-0047, con validación estructural/fallbacks vacíos/backups
   `list`/`restore` desde dev-0058/dev-0059) y la TUI interactiva `alh config
   tui [--core <dir>]` (dev-0049; selectores sin texto libre desde dev-0052;
   robustez CAS/señales/parser/windowing/render desde dev-0061; hardening de
   OSC/escapes acotados/Roles desde dev-0089), que convive
   con la CLI. Perfiles de harness `sequential`/`parallel` configurables y
   seleccionables al cargar/provisionar (dev-0075..dev-0079, D-35):
   `core/profiles.yaml` guarda `active` y modelos por rol (10 roles) de cada
   perfil; la TUI tiene pantalla Profiles y la CLI `config profiles` /
   `set-profile` / `set-profile-model`; elegir perfil no carga modelos.
   **Roles TUI read-only (dev-0080, D-36; audit dev-0089):** la pantalla Roles es
   estrictamente informativa (perfil activo de `core/profiles.yaml`, modelo
   efectivo por los 10 roles `profile models[role] ?? roles.yaml model_ref`,
   tier/active y `purpose`; tier faltante/vacío muestra `(none)`, nunca un
   `lead` fabricado, e inválido queda crudo; cabecera de perfil acotada para
   mantener visible el rol seleccionado); no hay edición de roles, model picker, ciclo de
   tier, toggle active, edición staged ni previews de roles en la TUI; la
   gestión de roles sigue por CLI (`config roles`, `set-role`) y
   `core/roles.yaml` sigue siendo catálogo/metadatos y fallback. **Model
   discovery opción A (dev-0081..dev-0084, D-36):** cache generado
   `<coreDir>/models.lock` JSON v1 ignorado (repo `core/models.lock` en
   `.gitignore`, no versionado; `core/models.yaml` sigue siendo fuente de
   overrides/hechos/curación); estados `missing`/`ok`/`stale` (7 días, basado
   en `fetched_at` de providers)/`corrupt`/`unreadable` informativos (nunca
   finding ni error de TUI); modelos discovered-only de providers enabled en
   un lock válido son seleccionables en Profiles y refs válidas sin
   autoescribir overrides; precedencia por campo override > lock
   provider_catalog/snapshot > legacy configured > unknown; el merge conserva
   las entradas configuradas (incluidas las de providers disabled/unknown) y
   excluye solo discovered-only de providers deshabilitados/desconocidos;
   `config resolved-models` read-only;
   `config refresh-models [--core <dir>] [--dry-run]` explícito con escritura
   atómica, sin load/unload/inferencia, providers disabled skip sin
   requests/env, errores sanitizados, lock previo preservado ante error y
   exit 0 con `ok:false` ante errores de provider. Adaptadores: `opencode-go`
   CLI `opencode models` + catálogo público (`discovery.catalog` en
   `providers.yaml` con fallback al snapshot pineado); `strata` direct-only
   (`discovery.direct_only: true`, solo `direct_urls` :8080, nunca proxy/
   `base_url` :8090, `/props`, `/metrics` ni load; observaciones físicas
   separadas, sin alias sintetizados); `llama` `/v1/models` sleeping mapeando
   solo status/`n_ctx`>0/vision observados (nunca `/props`); `deepseek`
   disabled skip sin env, enabled lee `auth.key_env` en memoria y sanitiza
   `auth_missing`/`auth_failed`. La TUI es cache-only al abrir/navegar (sin
   red/CLI/modelos): Models muestra estado del lock, modelos merged con
   `[override]`/`[discovered]`/`[override+discovered]`, detalle read-only de
   discovered-only y acción confirmada `Refresh models from providers`;
   Fallbacks y el picker de Profiles incluyen discovered-only marcados;
   Providers muestra estado/timestamps/errores/observaciones por provider,
   acción `Check providers` y aviso error-styled
   `CLOUD PROVIDER ERROR <id>: ...` para cloud enabled con error/partial/auth
   failure (skipped/disabled cloud no es error; errores locales distintos).
   Validación sin warnings de combinación (`roles.disabled_provider`,
   `model.cloud_fallback_egress`, `profiles.incompatible_local_profiles`,
   `profiles.unknown_inference_profile` removidos; sin warnings de
   lock/provider; `provider.cloud_egress` de `set-provider-enabled` se
   mantiene). El registro actual incluye provider `llama` + modelo
   `llama/muse-glimmer-1.5` (dev-0050, `60b58c8`). Según `docs/tui-spec.md`
   (draft, registro actualizado) quedan pendientes doctor/health/preflight
   (`TODO-TUI-02`, PV-1/PV-3), schemas completos (`TODO-15`), formato/
   provenance de override fechado, apply multi-archivo/locks/CAS/GC/crash
   recuperación (`TODO-TUI-04`), coordinación con sesiones activas
   (`TODO-TUI-05`), credenciales (`TODO-TUI-08`), edición de compaction/
   perfiles locales y launcher/restart (`TODO-57`..`TODO-63`), límites de
   charters/skills/permissions (`TODO-TUI-09`) y una app separada `alh-tui`;
   un override de tests por proyecto para el gate queda como trabajo futuro.
   `models.lock` y el refresh explícito de catálogo ya shipped (D-36); lock
   ignorado ⇒ un clone limpio necesita `alh config refresh-models` o
   overrides en `models.yaml` para modelos discovered-only, y no se corrieron
   probes reales de modelos/providers (tests con dependencias inyectadas/
   fake). `default_agent` sigue siendo `gentle-orchestrator` por decisión del
   usuario. Editar `core/roles.yaml` no reescribe agentes ya instalados: el
   modelo proyectado se actualiza al re-ejecutar `install-open-code`.
   **Auditoría final (dev-0086..dev-0093, D-37):** se corrigieron B-1,
   M-1..M-8, m-1..m-15 y n-1..n-9 (n-3 residual aceptado): ownership
   post-order del evaluador bajo caps reducidas, colisiones hidden-target
   estructuradas, salida de comandos acotada/truncada, validación estricta de
   `baseCommit`/imagen/`container_user`; gate en process group detached con
   SIGKILL, `baseCommit` de landing a OID completo, validaciones de sellos/
   ledger/artifacts; restore JSONC, validación URL/snapshot de catálogo, modo
   inicial restrictivo de temporales, backups sin subcomando exit 2;
   OSC/escapes acotados y Roles `(none)`/cap; tests de instalador/backups
   desacoplados de `core/`; `scripts/refresh-catalog.py` atómico y validator
   con preflight de todos los schemas y `$`→`\Z`; limpieza de código muerto.
   Sin nuevos probes reales, instalación real ni Docker real; `default_agent`
   sigue `gentle-orchestrator`; los archivos locales del usuario no se
   tocaron. Detalle en D-37 y §4.
3. **Benchmark/evaluador** — separado de ambas ramas:
   `benchmark/evaluator/` (Evaluator A draft con endurecimiento C-02:
   baseline de integridad de tests/infra, protección de hidden sources,
   comandos de gate como usuario no-root, resultado por stdout sin montar
   `/output`, limpieza de contenedor por timeout, tmpfs acotadas, copia con
   symlinks verbatim y exclusiones de secretos/backups en el snapshot; más
   hardening de auditoría dev-0086: ownership post-order compatible con caps
   reducidas, colisiones hidden-target como `gate: fail` estructurado con
   `integrity_violations`, salida acotada/truncada por stream y total,
   `baseCommit`/imagen/`container_user` más estrictos, `pyproject.toml`/
   `setup.cfg` como test-infra; tests
   directos/fake solamente, todavía sin build/run real con Docker;
   T08/T09/T10/T11/T30 siguen draft), `docs/benchmark-protocol.md` (brazos
   nativos H/B1/B0/B2/B3 post-D-30), `benchmark/metrics-spec.md`.

Retirado en dev-0043 (`843d707`): driver externo, FSM, Orchestrator Go,
adapter, brief/handoff JSON externos.

---

## 2. Arquitectura y comandos actuales

### 2.1 Agentes e instalador (D-30/D-31/D-33/D-34/D-35)

- Config V2 `agents` con exactamente cinco agentes `alh-*`:
  - `alh-orchestrator`: `mode: primary`, visible; `model` proyectado del rol
    `orchestrator`; permisos ordenados: `question * allow`, `subagent * deny`
    + allow de `subagent` para `alh-builder`, `alh-verifier`,
    `alh-researcher`, `alh-architect`, denies de `read`/`edit` de secretos con
    excepción `read *.env.example allow`, `external_directory * ask` + denies
    de raíces sensibles, `shell git push * deny`, `shell git commit * allow`,
    `edit * deny`.
  - `alh-builder`: `mode: subagent`, `hidden: true`; `model` proyectado del
    rol `builder`; `question * deny`, `subagent * deny`, denies de
    `read`/`edit` de secretos con excepciones `read` y `edit` de
    `*.env.example`, `external_directory * ask` + denies, `shell git commit *`
    y `shell git push *` deny; es el único writer.
  - `alh-verifier` y `alh-researcher`: `mode: subagent`, `hidden: true`;
    `model` proyectado de su rol homónima; `question * deny`, `subagent *
    deny`, denies de `read`/`edit` de secretos (solo `read *.env.example`
    allow), `external_directory * ask` + denies, `shell git commit/push` deny,
    `edit * deny`.
  - `alh-architect`: `mode: subagent`, `hidden: true`; `model` proyectado del
    rol `architect`; mismas reglas de secreto/external_directory/shell git,
    `shell * deny` y `edit * deny`.
- Las raíces sensibles de `external_directory` son `~/.ssh/*`,
  `~/.config/opencode/*`, `~/.aws/*`, `~/.gnupg/*` y
  `~/.local/state/alh/backups/*`. Los denies de secretos cubren `*.env*`
  (menos `.env.example`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa`/
  `id_ed25519`, `.ssh`, `.config/opencode`, `.aws`, `.gnupg`,
  `.git-credentials`, `.netrc`, `.npmrc`, `.pypirc`. C+ es política, no
  sandbox: `shell` corre con autoridad del host y puede bypassar reglas
  `read`/`edit`; no presentar los permisos como frontera de seguridad.
- Sin `steps`/`variant`: no hay proyección de `steps` (TODO-19 abierto). El
  `model` se proyecta desde el perfil activo de `core/profiles.yaml`
  (`sequential` default; `models` por rol para los 10 roles, fallback al
  `model_ref` de la rol homónima de `core/roles.yaml`); el instalador falla
  cerrado si `roles.yaml` o `profiles.yaml` faltan/están inválidos, hay roles
  duplicados/faltantes, `model_ref` vacío, perfil activo inválido o addendum
  con ruta/archivo inválido. El perfil `parallel` appendea
  `core/opencode/profiles/parallel-orchestrator.md` al `system` del
  orquestador (tareas más atómicas, contexto acotado por slot, handoffs que
  resetean contexto); `sequential` no lo incluye. El perfil se elige al
  cargar/provisionar, nunca por tarea.
- Prompts: `core/opencode/{orchestrator,builder,verifier,researcher,architect}.md`
  (más el addendum opcional `core/opencode/profiles/parallel-orchestrator.md`).
  Todos incluyen guía de input no confiable/anti prompt-injection, secretos,
  autoridad del shell y una sección de **tool selection** orientada a calidad
  (elegir herramientas/evidencia disponibles según categoría/riesgo de la
  tarea, optimizar calidad y no costo/tokens, pedir permiso antes de instalar
  tools/MCPs extra; proceso de juicio, no receta fija). El orquestador además
  aplica **context discipline** (salidas de `shell` acotadas/filtradas,
  `git diff --stat`/scoped, refs/JSON compactos de `alh gate run` sin volcar
  logs, sin saltear checks esenciales), usa `question` para decisiones
  genuinas, inspecciona `git status --porcelain`, `git diff --stat`, `git diff`
  acotado y `git rev-parse HEAD` tras el builder, usa `subagent` con allowlist
  y permite paralelismo seguro (read-only concurrentes independientes;
  builders concurrentes sólo para tareas independientes con allowed paths
  disjuntos, sin estado/recursos compartidos ni dependencias, si no
  serializa; un writer por archivo/path), y cierra documentación tras la
  verificación (campo `docs` del handoff del builder: `updated`/`not required`
  con motivo; verifica docs afectados sin inventar decisiones). No edita
  archivos y pide aprobación por `question` antes de re-ejecutar `alh gate
  run --allow-env <NAME>` (nombre solamente, nunca valor/secreto). No hace
  commit/push salvo pedido explícito del usuario y no hace land/publish salvo
  pedido explícito. El builder reporta `docs` en el handoff, el verifier es
  read-only y usa `alh gate verify` para re-derivar evidencia sellada y revisa
  docs afectados cuando corresponde.
- Instalador: `src/config/opencode-install.ts` (`buildAlhAgents`,
  `installAlhOpenCodeConfig`), invocado por
  `alh config install-open-code [--config <path>] [--core <dir>] [--dry-run]
  [--no-backup]`; target default `~/.config/opencode/opencode.json`, core
  default repo `core`. Parsea JSONC existente (comentarios/trailing commas vía
  `Bun.JSONC.parse`; reescribir normaliza a JSON pretty y no preserva
  comentarios). Merge idempotente: preserva demás claves top-level y agentes
  existentes, elimina entradas legacy gestionadas `harness-*` si están, nunca
  cambia `default_agent`. Requiere `core/profiles.yaml` válido y resuelve el
  modelo de cada agente desde el perfil activo (fallback a `roles.yaml`);
  appendea el addendum del orquestador si el perfil activo lo define. Backup
  de los bytes originales en el store externo (`$XDG_STATE_HOME/alh/backups`,
  default `~/.local/state/alh/backups`; `--no-backup` lo omite) y escritura
  atómica (temp + fsync + rename + dir fsync) preservando modo y symlink
  target. La config global real `~/.config/opencode/opencode.json` fue
  reaplicada el 2026-12-20 (modelos proyectados y permisos) y el 2026-12-28
  (prompts dev-0065..dev-0068; backup externo y dry-run posterior
  `changed:false`). El 2026-12-29, tras dev-0075..dev-0078, el dry-run
  read-only con el seed `sequential` da `changed:false` (la config real no se
  tocó). **No se ejecutó una instalación real después de D-35/D-36** (ese
  dry-run fue previo a los cambios de auditoría); cambiar perfil activo,
  modelos, roles o prompts sigue requiriendo `install-open-code` en sesión
  nueva con confirmación explícita. `default_agent` sigue `gentle-orchestrator`
  (ver §2.3).
- CLI de configuración (`src/config/{management,validation,diff,backups,
  restore,atomic,args,opencode-install,models-lock,model-discovery}.ts`,
  `src/cli/config.ts`; todos los comandos con `--core` aceptan `--core
  <dir>`/`--core=<dir>`, default `core`, con expansión de `~` inicial):
  - Lectura read-only: `alh config roles|models|providers|profiles [--core
    <dir>]` → JSON `{coreDir, path, document}` con el YAML parseado tal cual
    (sin normalización); `alh config resolved-models [--core <dir>]` → JSON
    read-only `{coreDir, lock:{path,status,info,exists,valid,stale,
    generatedAt?,fetchedAt?,ageMs?,staleAfterMs?,error?}, models:[...],
    providers?}` con la vista fusionada configured+discovered y provenance
    (`models` sigue siendo solo el YAML crudo; sin red ni escrituras).
  - Refresh explícito: `alh config refresh-models [--core <dir>] [--dry-run]`
    → JSON `{ok, coreDir, lockPath, changed, dryRun, generatedAt, providers,
    counts}`; es la única vía de discovery (nunca la llaman validate,
    resolved-models ni la apertura/navegación de la TUI). Disabled providers
    `skipped` sin requests/env; `ok:false` y exit 0 ante errores/partial de
    providers (errores de uso/IO/parse exit 1); `--dry-run` sondea sin
    escribir; lock `{version:1, generated_at, providers:{...}}` en
    `<coreDir>/models.lock` (repo `core/models.lock` ignorado en `.gitignore`)
    con escritura atómica sin backup y `changed` por comparación de bytes;
    errores sanitizados/acotados sin secretos, headers, bodies crudos ni paths
    absolutos; en error de provider se preservan `models`/`fetched_at`/
    observaciones previas y se actualiza `last_attempt_at`/errores; sin lock
    previo los models quedan vacíos. Validación de catálogo (dev-0088):
    `discovery.catalog.url` debe ser HTTP/HTTPS sin credenciales embebidas y
    `discovery.catalog.snapshot` debe quedar confinado dentro de `coreDir`
    (sin paths absolutos, NUL, traversal ni escape por symlink); valores
    inválidos se omiten de metadata y producen errores sanitizados, con
    fallback de snapshot aún funcional. Adaptadores: `opencode-go` CLI
    `opencode models` (argv sin shell, timeout ~10s mata hijos, filtro
    `opencode-go/`, dedupe/orden) + catálogo público `discovery.catalog.url`
    (GET sin auth ~10s) con hechos observados `source: provider_catalog` y
    fallback al snapshot pineado `catalog/go.catalog.json` (`source: snapshot`,
    `status: partial`, info de catálogo; si ambos fallan quedan los models CLI
    sin facts y catálogo `unavailable`); `strata` con
    `discovery.direct_only: true` usa solo `direct_urls` (:8080), nunca
    `base_url`/origin proxy :8090, `/props`, `/metrics` ni load, y guarda los
    IDs de `/v1/models` como `observations` físicas del engine (lock `models`
    vacío, sin aliases sintetizados; runtime observado solo se adjunta a
    overrides configurados con `provider_model_id` coincidente); `llama` hace
    GET de `/v1/models` aunque esté sleeping y mapea solo IDs, `status.value`
    a `runtime.status` del lock, `meta.n_ctx`>0 a `limits.context` y
    modalidades de imagen a `capabilities.vision: true` (`source:
    provider_catalog`; tools/json/reasoning/output/cost ausentes, nunca
    `/props`); `deepseek` disabled skip sin leer env ni requests; enabled lee
    `auth.key_env` (default configurado `DEEPSEEK_API_KEY`), missing/empty →
    `auth_missing` sanitizado sin request, presente → header `Authorization:
    Bearer` solo en memoria, 401/403 → `auth_failed` sanitizado, resto
    sanitizado; IDs OpenAI listan como `deepseek/<id>` con facts unknown. El
    snapshot pineado `core/catalog/go.catalog.json` se actualiza por separado
    con `scripts/refresh-catalog.py` (escritura atómica UTF-8 temp+fsync+
    replace; `--check` rechaza snapshot ilegible/corrupto/no-objeto con exit
    1); `refresh-models` no reescribe el snapshot.
  - Validación: `alh config validate [--core <dir>]` → JSON
    `{ok, coreDir, files:{roles,models,providers,profiles}, findings}`; findings
    `{severity:"error"|"warning", code, file, message, path?}`; exit 0 cuando
    la validación completa aunque `ok:false`. Chequea legibilidad/YAML
    parseado/root mapping/`version:1`; shape de roles, id único, tier
    `lead|review|exec`, `active` booleano, `model_ref` no vacío existente en
    models o en IDs discovered-only de un lock válido de providers enabled, y
    conteo de activos dentro de `active_min..active_max` cuando son numéricos;
    `catalog.active_default` refs a roles existentes; shape de models, id
    único, provider existente, `fallbacks` como array (vacío `[]` es válido)
    de ids existentes (configured o discovered-only válidos), non-self y
    únicos, y `compaction` string no vacío validado contra los valores
    seleccionables de `policies/profiles.yaml` cuando ese archivo existe y
    parsea (hoy: `unprofiled`, `1m`, `p4-256k`; `seq-256k` excluido);
    providers como map/objetos, `enabled` booleano y refs de
    `defaults.tier_provider` a providers existentes. Además valida
    `profiles.yaml`: `profiles` con `sequential` y `parallel` obligatorios,
    `active` válido, `models` por rol con refs a roles/modelos existentes (los
    10 roles del catálogo; refs discovered-only válidas si el lock válido es de
    provider enabled), path relativo seguro (rechaza trailing slash) y archivo
    no vacío de `orchestrator_prompt_addendum` bajo `opencode/`. Se removieron los
    warnings/errores de combinación `roles.disabled_provider`,
    `model.cloud_fallback_egress`, `profiles.incompatible_local_profiles` y
    `profiles.unknown_inference_profile`; no se agregaron warnings de
    lock/providers y el estado del lock (`missing`/`ok`/`stale` 7 días/`corrupt`/
    `unreadable`) nunca es finding (un lock missing/corrupt se ignora y las
    refs discovered-only fallan como unknown; facts de lock stale siguen
    usables). Mismo merge de refs aplica a validación de candidatos de
    mutación y de restore. No exige facts/limits/capabilities/cost/override
    provenance, no chequea charters/schemas/policies/permissions y no hace
    probes de red.
  - Edición limitada: `alh config set-role <role-id> [--model <model_ref>]
    [--tier lead|review|exec] [--active true|false] [--dry-run] [--no-backup]`
    actualiza solo `model_ref`, `tier` y/o `active` declarados (CLI; la TUI
    Roles es read-only), conserva `model_ref_source` y el resto de
    campos/comentarios, exige al menos una mutación y valida que el modelo
    candidato exista en `models.yaml` o como discovered-only en un lock válido
    de provider enabled; `alh config set-model <model-id> [--compaction
    <value>] [--fallbacks <id,id,...>] [--clear-fallbacks] [--dry-run]
    [--no-backup]` actualiza `compaction` no vacío y/o reemplaza `fallbacks`
    ordenados (ids existentes configured/discovered-only válidos, sin self ni
    duplicados; `fallbacks: []` es válido y seteable vía `--fallbacks ""` o
    `--clear-fallbacks`; `--fallbacks` acepta CSV; no se combinan
    `--clear-fallbacks` y `--fallbacks`) sin tocar facts/limits/cost/override
    provenance (formato fechado/override provenance sigue abierto; el formato
    del lock se resolvió en D-36); `alh config set-provider-enabled
    <provider-id> --enabled true|false [--dry-run] [--no-backup]` actualiza
    solo `enabled`; habilitar un provider cloud devuelve el warning de
    mutación no bloqueante `provider.cloud_egress` (egress cloud/fuera del
    host, policy `allowed_with_warning`, sin redacción automática) y nunca
    guarda/imprime credenciales; `alh config set-profile <sequential|parallel>
    [--core <dir>] [--dry-run] [--no-backup]` cambia `active`; `alh config
    set-profile-model <sequential|parallel> <role-id> --model <model_ref>
    [...]` actualiza el `model_ref` de un rol en ese perfil (10 roles del
    catálogo; fallback a `roles.yaml`; acepta refs discovered-only válidas),
    ambos con validación de candidato, CAS, backup externo y escritura atómica.
  - Mecánica de mutaciones: dry-run y aplicado devuelven JSON
    `{changed, file, dryRun, diff, beforeSha256, afterSha256, backupPath?,
    warnings?}` (campos opcionales ausentes si no aplican); diff unificado con
    LCS determinista (`--- a/<basename>` / `+++ b/<basename>`, 3 líneas de
    contexto, normaliza CRLF sin CR crudo); edición quirúrgica por rangos de
    nodo sobre el texto original preserva bytes/espaciado/comentarios/orden/
    newlines no tocados, incluso en mappings dentro de secuencias; candidato
    re-parseado y cross-validado antes de escribir; una mutación no-op también
    valida y falla si la config está rota; candidato inválido → error a
    stderr exit 1 sin write/backup; escritura atómica temp+fsync+rename+dir
    fsync preservando modo original y resolviendo symlink target sin
    reemplazarlo, verificada por sha256; los temporales se abren con modo
    inicial restrictivo (`mode & 0o600`) antes de aplicar el modo final exacto
    (dev-0088); backups por default al store externo
    `$XDG_STATE_HOME/alh/backups` (default `~/.local/state/alh/backups`),
    agrupados por target canónico, ids collision-safe
    `<timestamp>-<random>`, `.bak` + sidecar `.json` con target/bytes/sha256/
    mode/createdAt, preservando bytes/mode originales; `--no-backup` lo omite;
    nunca escribe fuera de `--core`; valores pedidos iguales a los actuales →
    `changed:false`, `diff:""`, hashes idénticos, sin write/backup (pero
    validado). Flags duplicados se rechazan; se aceptan `--flag=value` y
    valores que empiezan con `--` mediante lookahead salvo que sean otra
    opción conocida o el terminador; subcomando desconocido de `config` o
    `config backups`, o `config backups` sin subcomando → usage a stderr exit
    2. Los comandos config no ejecutan
    sesiones ni tocan ledger/gate/artifacts/landing; editar `core/roles.yaml`
    no reescribe los agentes ya instalados (se reproyecta al reinstalar
    `install-open-code`).
  - Backups: `alh config backups list [--core <dir>] [--all]` lista JSON
    `{backupRoot, backups}` (solo targets core por default; `--all` incluye
    installer/OpenCode); `alh config backups restore <id> [--core <dir>] |
    [--config <path>] [--dry-run] [--no-backup]` restaura desde el store
    externo; valida el candidato (cross-validation semántica para core;
    objeto JSON/JSONC válido vía `Bun.JSONC.parse` para config OpenCode,
    restaurando bytes exactos —dev-0088/M-3—), muestra diff unificado en core y en
    JSON suprime contenido/diff; crea safety backup de los bytes actuales
    salvo `--no-backup`; preserva/restaura modo o recrea el target faltante
    con el modo del registro; rechaza ids inválidos/traversal, metadata
    corrupta, mismatch de scope y targets inexistentes/corruptos antes de
    mutar.
  - TUI de configuración (dev-0049, `dd22b93`; selectores dev-0052,
    `0e414e0`; robustez dev-0061, `73caedc`; Roles read-only dev-0080,
    `bccca58`; cache/provenance/refresh dev-0084, `7c2022d`; audit hardening
    dev-0089): `alh config tui
    [--core <dir>]` convive con la CLI (no la reemplaza). Requiere TTY
    (`stdin.isTTY && stdout.isTTY`); sin TTY falla con `config tui requires an
    interactive terminal (TTY)` exit 1 sin salida de escape. UI full-screen
    con raw mode + alternate screen y renderer ANSI puro, sin dependencias
    nuevas; abrir/navegar es cache-only (sin red, CLI de providers ni
    modelos); solo las acciones explícitas confirmadas de refresh consultan
    providers. Renderer sanitiza controles/ESC en header/body/status/footer y
    mide anchos de celdas (CJK/emoji wide, combining marks) para truncar/
    envolver sin salirse de columnas/filas. Pantallas: Home (core dir,
    resumen de validación, menú Roles/Models/Profiles/Providers/Validate),
    Roles (read-only informativo: `Active profile: <raw>`/`unknown`, por cada
    uno de los 10 roles `id tier=... active=... effective_model=...` con
    `profile models[role] ?? role.model_ref` y línea `purpose:`; tier
    faltante/vacío muestra `(none)`, nunca `lead` fabricado, e inválido queda
    crudo; cabecera de perfil acotada para dejar fila al rol seleccionado con
    >=2 filas de cuerpo; perfil activo inválido/missing se muestra
    crudo/unknown sin crash y los findings quedan en Validate; Enter/otras
    teclas no editan ni escriben; footer `Read-only
    UP/DOWN/j/k move ESC back q quit Ctrl-C exit`), Models list + Model edit
    (sin inputs de texto libre: línea `models.lock: <status> — <info>`,
    modelos configurados en orden de archivo (incluidos los de providers
    disabled/unknown) + discovered-only de providers enabled en lock válido con
    marcadores `[override]`/`[discovered]`/`[override+discovered]`, filas
    `Compaction: <value>`, `Fallbacks: <joined o (none)>` y `Preview & apply`,
    más acción seleccionable `Refresh models from providers`; discovered-only
    abre detalle read-only con origin, provider, locality/data_class,
    compaction/fallbacks `(unset)`, facts/provenance/unknown/runtime y hint de
    refresh; solo configured edita), Profiles list + Profile edit (secuencial/
    paralelo con `(active)` y `local_inference` derivado; Set active y un
    model picker por cada uno de los 10 roles sobre la lista fusionada
    (configurados, incluidos providers disabled/unknown, + discovered-only de
    providers enabled en lock válido) con discovered-only marcados
    `[discovered]`, que se stagea/aplica vía
    `setProfile` sin escribir overrides; Preview/CAS/backup/atómico solo sobre
    `core/profiles.yaml`; aviso de `alh config install-open-code` + sesión
    nueva y recarga local manual; nunca escribe config OpenCode ni carga
    modelos), Providers list + Provider edit (estado de config y discovery por
    provider: `discovery_status` `ok|partial|error|skipped|unknown`, source,
    `fetched_at`, `last_attempt_at`, models, errores sanitizados,
    observaciones; toggle `enabled`; warning de egress cloud al habilitar;
    acción seleccionable `Check providers`; enabled cloud
    `opencode-go`/`deepseek` con error/partial/auth failure muestran banner
    error-styled `CLOUD PROVIDER ERROR <id>: ...` y eco en status de refresh;
    skipped/disabled cloud no es error; errores locales no llevan label
    cloud), Preview compartido (diff unificado, scroll, warnings), Validate
    (findings) y pantalla Error (Error → Validate → ESC vuelve a Error; Home →
    Validate → ESC vuelve a Home). Refresh/Check abren confirmación explícita
    (`y` confirma, `n`/Esc cancela) que explica que se consultarán providers
    enabled y se actualizará `core/models.lock` sin cargar/descargar/ejecutar
    modelos; usan `refreshModels` inyectable (default importado) vía
    `CreateConfigTuiOptions.refreshModels`/runner; mientras está pendiente el
    status muestra `Refreshing models...` y las teclas salvo `q`/Ctrl-C se
    ignoran (ambas salen);
    al completar recarga datos y muestra resumen (`Models refreshed: ok=...
    partial=... error=... skipped=... models=... errors=... changed=...`,
    con eco de `CLOUD PROVIDER ERROR` si aplica), y rechazo/resultado inválido
    muestra status de error sin afectar restore/exit. En Model edit,
    Compaction abre un picker de opción única: `compactionOptions` siempre
    incluye `unprofiled` primero; si `policies/profiles.yaml` existe y parsea
    suma claves de perfil seleccionables en orden del archivo —entradas
    objeto, sin `kind: external_manual`, sin `selectable: false`; el core
    actual da `unprofiled`, `1m`, `p4-256k` y excluye `seq-256k`—, fusionadas
    con valores `compaction` no vacíos distintos de los modelos cargados y el
    valor staged actual si falta, deduplicadas, con `(current)` en el valor
    actual; si falta `policies/profiles.yaml` cae a `unprofiled` + valores de
    modelos. Fallbacks abre una checklist ordenada multi-select con todos los
    modelos fusionados (configurados en orden de archivo, incluidos providers
    disabled/unknown, + discovered-only de providers enabled en lock válido)
    excepto el actual (self nunca aparece; discovered-only marcados
    `[discovered]`): marcadores
    `[ ] <id>` y `[<n>] <id>` 1-based en el orden staged, lista inicial =
    fallbacks staged actuales; UP/DOWN o j/k mueven, Space (`char: ` / `SPACE`)
    alterna (quita y renumera preservando orden, o agrega al final), Enter
    acepta, Esc descarta, q/Ctrl-C salen. Una selección vacía es válida y se
    aplica limpiamente (sin error de validación). Teclas generales: ↑/↓ o j/k
    mueven, Enter selecciona/acepta, Esc vuelve/cancela, `q`/Ctrl-C salen.
    Ediciones staged: solo se envían campos cambiados en preview/apply; se
    escribe solo tras Preview + confirmación explícita `y`; `n`/Esc cancela;
    tras aplicar recarga + estado con backup path (externo). El preview usa
    compare-and-swap (`expectedBeforeSha256`): si el archivo cambió desde el
    preview, el apply se rechaza con error claro sin write/backup y se limpia
    el preview. SIGINT/SIGTERM/SIGHUP restauran terminal/cursor/raw mode y
    limpian listeners; el parser ESC con estado bufferea secuencias
    incompletas entre chunks con timeout de 25ms para ESC solo, acota el
    pendiente (secuencias incompletas gigantes se descartan) y reporta
    ESC/CSI/SSO/OSC pendientes vía `hasPendingEscape()`; un OSC sin terminar
    aborta ante C0 distinto de BEL/ESC sin consumir el byte (Ctrl-C se
    entrega) y permite seguir parseando; Home/Roles/Edit hacen windowing en
    terminales chicas manteniendo visible la fila seleccionada; un `tier`
    faltante/vacío muestra `(none)` (nunca `lead` fabricado) y uno inválido se
    muestra crudo en la lista Roles read-only (sin control de ciclo). Estado de terminal/cursor/raw mode
    se restaura en `finally` en todos los caminos. El smoke PTY manual de
    dev-0049/dev-0052 cubrió navegación y pickers; la robustez nueva y la TUI
    de roles/cache/refresh están cubiertas por tests de app/fake-stream
    (`tests/config-tui.test.ts`, `tests/tui-robustness.test.ts`), no por un
    PTY automatizado exhaustivo.

### 2.2 CLI de ejecución y ledger v2

- Package/bin `alh`, entry `src/cli.ts` (`bun src/cli.ts ...`):
  - `ledger start --run <id> --goal <text>` / `ledger finish --run <id>
    --outcome done|failed|aborted`
  - `gate run --run <id> --command-id <id> [--task <id>] [--timeout-ms <ms>]
    [--allow-env <name[,name...]>] -- <argv...>`
  - `gate verify --seal <path> --log <path>`
  - `artifact put|stat|get`
  - `land --run <id> --task <id> --base <commit> --seal <path> --message
    <text> [--post-gate-command <cmd> --post-gate-command-id <id>
    [--post-gate-timeout-ms <ms>]]`
  - `publish --run <id> --to <branch> --commit <landedCommit>
    [--post-gate-command <cmd> --post-gate-command-id <id>
    [--post-gate-timeout-ms <ms>]]`
  - `runs`, `log`, `status`
  - `config install-open-code`, `config
    roles|models|providers|profiles|resolved-models`, `config refresh-models
    [--core <dir>] [--dry-run]`, `config validate`, `config set-role`,
    `config set-model`, `config set-provider-enabled`, `config set-profile`,
    `config set-profile-model`, `config backups list|restore`, `config tui
    [--core <dir>]` (interactiva; requiere TTY).
- Los comandos nativos imprimen JSON en stdout y salen 0 cuando el comando se
  completa (el resultado de dominio va dentro del JSON); errores de uso o de
  runtime van a stderr con exit 1; comando/subcomando desconocido exit 2 con
  usage (incluye `config` y `config backups`). Flags duplicados se rechazan;
  `--flag=value` y valores que empiezan con `--` (vía lookahead, si no son
  opción conocida/terminador) se aceptan. `USAGE` documenta todos los flags
  reales (artifact put `--run/--task/--media-type`, land/publish
  `--post-gate-*`, etc.). `alh log --run <id>` falla claro si la run no existe
  o el ledger está corrupto y valida antes de imprimir. En `config validate`,
  exit 0 si la validación termina aunque `ok:false`; en `config refresh-models`,
  exit 0 aunque `ok:false` por errores/partial de providers (errores de uso/IO/
  parse exit 1 sin JSON stdout); las mutaciones inválidas fallan por
  stderr/exit 1 antes de escribir o backupear.
- `gate run`, `land` y `publish` requieren run activo (`run_started` primero,
  sin `run_finished`) y toman el lock de run durante side-effect + append.
- `gate run`: pinnea el árbol en `refs/alh/gates/<tree>`, hashea
  `tree_hash` (git tree id, 40/64 hex), `test_files_hash` multi-lenguaje
  (dirs `tests`/`test`/`__tests__`/`spec` y patrones JS/TS/Go/Python/Rust/
  Java/Ruby), `env_hash` (toolchains detectados bun/git/go/rust/python/node/
  java según stack + `lockfilesHash` de todos los lockfiles conocidos en raíz
  y anidados + valores de variables permitidas), y `cache_key`; ejecuta el
  comando con entorno hijo filtrado a base (`PATH`, `HOME`, `TMPDIR`, `LANG`,
  `LC_ALL`, `TZ`, `CI`, `NODE_ENV`, `BUN_ENV`) + variables curadas de
  toolchains + `--allow-env`/`ALH_GATE_ENV_ALLOW`; todos los valores pasados
  entran al hash y no se heredan secretos. Ejecuta el comando en un process
  group detached y mata todo el grupo con `SIGKILL` en timeout y en cleanup
  best-effort tras completar (M-1/dev-0087), antes de cerrar log/re-hashear.
  Sella v2 (o `invalid` si el árbol
  cambia, hay timeout/señal/error de spawn, sin sello si no pudo pinnear),
  guarda log (kind `log`) y seal (kind `evidence`) en ArtifactStore con
  productor `alh-gate`, y agrega `gate_sealed` con `seal_ref`/`log_ref`.
  GateSeal v2 permite argumentos finales vacíos en `command` (solo exige
  programa no vacío y strings para el resto, m-1).
- `gate verify` re-deriva `tree`, `test_files`, `env`, `cache_key`, `log` y
  `pinned` desde seal+log+worktree; devuelve `{valid, version, integrity_ok,
  passed, result, checks}`; `valid` es true solo si `integrity_ok` (todos los
  checks, incluido `pinned`) y `result === "pass"`. Los cálculos de
  repositorio/hashes van envueltos en `safeCompute`: árbol faltante devuelve
  JSON estructurado (`valid:false`, `integrity_ok:false`, `actual` vacío) con
  exit 0 (m-2/dev-0087). Los sellos v1 legacy se
  pueden inspeccionar pero devuelven `valid:false`, `legacy:true`, y son
  rechazados por `land`/`publish`.
- `land` valida `baseCommit` antes de lock/worktree (rechaza vacío/no-string/
  leading `-`) y lo resuelve a OID completo 40/64-hex vía `git rev-parse
  --verify --end-of-options <raw>^{commit}` para worktree, parent de
  `commit-tree`, fast-forward y evento `landed` (M-2/dev-0087). Valida el
  sello v2 pass contra árbol pinneado, hashes, ArtifactStore
  (seal/log) y el evento `gate_sealed` pass de la run; exige `taskId` seguro
  (sin path traversal); integra en `alh/integration` (fast-forward o merge con
  post-gate obligatorio si el árbol cambia), actualiza
  `refs/alh/landing/<task>` solo tras éxito, y guarda logs/seals únicos de
  post-gate en ArtifactStore registrando `post_gate_seal_ref`/
  `post_gate_log_ref` opcionales en `landed`. Rollback en conflicto/fallo.
- `publish` exige que el commit esté registrado como `landed` en la run, que
  su árbol coincida y esté pinneado, evidencia/seal válidos (gate o post-gate)
  y que el commit sea alcanzable desde `alh/integration` (también verificado
  en la librería `publish()`); publica por `update-ref` CAS, `ff-merge` en
  worktree limpio o merge en worktree descartable con post-gate obligatorio y
  registra `published` con refs de post-gate; nunca force/rewrite/reset.
- Ledger v2 (`v: 2`, validado estrictamente en `src/ledger/log.ts`): eventos
  `run_started`, `gate_sealed`, `landed`, `published`, `run_finished`; cada
  append toma lock por run, re-lee el ledger, impone ciclo de vida
  (`run_started` primero, sin eventos tras `run_finished`), valida
  `run_id`/timestamp, y escribe con O_APPEND + fsync. `RunLog.withExclusive`
  mantiene el lock para operaciones largas. `alh log --run <id>` lee el
  ledger una sola vez y valida/imprime el mismo texto vía `parseEventsText`
  (n-1); un ledger corrupto no filtra bytes crudos. Sin FSM, replay ni driver.
  **Residual n-3:** una carrera angosta de lock de proyecto sin `owner.json`
  falla cerrado con `ENOENT` sin romper exclusión mutua; aceptada sin cambio
  de código (ver `dev/tasks/0087-execution-audit-fixes.md`).
- ArtifactStore: content-addressed `artifact://sha256/<hex>` + sidecar;
  `stat()` verifica tamaño y hash del blob contra ref/sidecar; `putBytes()`
  verifica un blob existente en lugar de aceptar corrupción; escritura
  temp+fsync+rename+fsync de dir. Rechaza `run_id`/`task_id` opcionales vacíos
  en metadata/sidecars y valida `created_at` con `Date.parse` (n-2). CLI
  `artifact stat`/`get`/`put` reportan JSON y fallan en refs corruptas.
- Store: `<git-common-dir>/alh`. Gate refs `refs/alh/gates/<tree>`; branch de
  integración `alh/integration`; landing refs `refs/alh/landing/<task>`;
  worktrees en `ALH_WORKTREE_ROOT` o `$XDG_STATE_HOME/alh/worktrees` (default
  `~/.local/state/alh/worktrees`). `ajv` fue removido de `package.json`/
  lock; `benchmark` está en `tsconfig.json`; `.gitignore` ignora
  `__pycache__/` y `*.pyc` (bytecode trackeado removido).

### 2.3 Estado de la config global (reaplicada 2026-12-20 y 2026-12-28)

- `alh config install-open-code` fue reaplicado sobre
  `~/.config/opencode/opencode.json` el 2026-12-20 con backup externo en
  `~/.local/state/alh/backups/opencode.json-14a489b771aa/20261220T011953Z-8fab44e48e1e.bak`.
  Los cinco agentes `alh-*` tienen `model` proyectado y reglas de permisos
  endurecidas; `default_agent` sigue siendo `gentle-orchestrator` (decisión
  del usuario).
- El 2026-12-28 se reaplicó de nuevo tras mergear dev-0065..dev-0068 con backup
  externo en
  `~/.local/state/alh/backups/opencode.json-14a489b771aa/20261228T234910Z-d2a2277d368e.bak`;
  los cinco agentes ya incluyen los prompts actualizados (tool selection,
  context discipline, cierre documental, paralelismo seguro), y el dry-run
  posterior da `changed:false`. `default_agent` sigue
  `gentle-orchestrator`.
- Modelos fijados por `core/roles.yaml` al momento de aplicar:
  `alh-orchestrator` y `alh-architect` → `opencode-go/deepseek-v4.1-flash`;
  `alh-builder`, `alh-verifier`, `alh-researcher` → `strata/strata-qwen4-1m`.
  Esos roles ya no heredan el modelo de sesión; para cambiarlos hay que editar
  `core/roles.yaml` (CLI `set-role`; la TUI Roles es read-only) o
  `core/profiles.yaml` (CLI `set-profile-model`/TUI Profiles) y volver a correr
  `alh config install-open-code`.
  El backup previo quedó en el store externo; el backup viejo
  `~/.config/opencode/opencode.json.bak-pre-alh-20261219T175401Z` se conservó.
- No se ejecutó una instalación real después de D-35/D-36 ni en la remediación
  dev-0086..dev-0093; el dry-run read-only de 2026-12-29 con
  `core/profiles.yaml` activo `sequential` dio `changed:false` antes de los
  cambios de auditoría. Cualquier cambio posterior de perfil/modelos/roles o
  prompts requiere correr `install-open-code` en sesión nueva con confirmación
  explícita; el perfil activo local puede diferir (ver §5).

### 2.4 Providers y models configurados (2026-12-19)

- Registro actual en el core versionado (worktree limpio): `alh config providers`
  lista 4 providers (orden `opencode-go`, `strata`, `deepseek`, `llama`) y
  `alh config models` lista 6 models; `alh config validate` sobre el core da
  `ok:true`, findings `[]`. `alh config resolved-models` reporta
  `lock.status: "missing"` si el lock no existe (en el commit versionado
  `core/models.lock` está gitignored y no se generó; la auditoría observó un
  `core/models.lock` local ignorado en el checkout del usuario, ver §5; los
  tests ya no dependen de él). Para poblarlo hay que correr explícitamente
  `alh config refresh-models`, que no se ejecutó contra providers reales en
  este cierre. Discovery config en
  `core/providers.yaml`: `opencode-go.discovery.catalog` (`url` pública
  `/inference/go/v1/models`, `snapshot: catalog/go.catalog.json`),
  `strata.discovery.direct_only: true` (solo `direct_urls` :8080 en refresh;
  nunca proxy :8090 ni `/props`/`/metrics`), `llama` HTTP `/v1/models`,
  `deepseek` HTTP `/models` con `auth.key_env: DEEPSEEK_API_KEY` (disabled).
- **Provider `llama` (dev-0050, `60b58c8`):** `type: openai_compatible`,
  enabled, optional false, local/internal; `base_url:
  http://127.0.0.1:9930/v1`; auth `mode: none` con placeholder local y sin
  credenciales almacenadas por `alh`; discovery HTTP en origin
  `http://127.0.0.1:9930`, `models_path: /v1/models`, expone `model_id`,
  `status.value`, `meta.n_ctx` y `architecture.input_modalities`. Router
  llama.cpp con autoload: `muse-glimmer-1.5` está sleeping hasta que se pide;
  GPU-only (`--n-gpu-layers 999`, `--parallel 1`), no cargarlo junto con
  Strata Qwen4 si la RAM está justa. `PV-3` (health/preflight del provider
  `llama`) sigue TODO: `/props` devolvió `n_ctx: 0` mientras sleeping; los
  hechos por modelo salen de `/v1/models`.
- **Modelo `llama/muse-glimmer-1.5`:** provider `llama`,
  `provider_model_id: muse-glimmer-1.5`, `display_name: Muse Glimmer 1.5`,
  `tier_hint: exec`, local/internal; capabilities `{tools: true, vision:
  true, source: override}`, limits `{context: 262144, source: override}`
  (configurado), cost local USD 0 input/output source `local`, compaction
  `unprofiled`, fallbacks `[]`, status `available`. Hechos observados en
  `GET http://127.0.0.1:9930/v1/models` (sleeping): `owned_by llamacpp`,
  source `preset`, input modalities `text/image/video`, output `text`,
  `context_length 1048576` (train), `meta.n_ctx 262144` (configurado),
  `n_ctx_train 1048576`, `n_params 27854794240`, ftype `Q4_K - Small`,
  mmproj presente; tool use observado en probe 0046; `MD-5` RESUELTO.
  `limits.output`, `json` y `reasoning` quedan unknown/ausentes per D-07 (no
  inventados); `MD-1..MD-4` sin cambios.
- `set-role builder --model llama/muse-glimmer-1.5 --dry-run` produce un diff
  limpio de una línea; no se cambió el default de roles. El modelo es
  seleccionable por CLI y por el model picker de la pantalla Profiles de la TUI
  (Roles es read-only). Ningún modelo local fue cargado/llamado durante la
  configuración; qwen4 quedó intacto.

---

## 3. Decisiones

- **Vigentes:** D-30 y D-31 (agentes nativos `alh-*` y split ejecución /
  configuración); D-32 (TUI de configuración + CLI conviven y registro de
  Muse Glimmer); D-33 (remediación de auditoría dev-0054..dev-0063:
  proyección de modelos/permisos, backups externos/list-restore, GateSeal
  v2/cadena de evidencia, entorno filtrado y hashing multi-lenguaje, benchmark
  nativo post-D-30); D-01 (CLI foreground, sin daemon); D-02/D-04/D-05/D-16/
  D-17 adaptados al camino nativo (store, gate/sellado v2, landing/publish
  encadenados, artifacts verificados, ledger v2); D-07 (catálogo de modelos y
  fail closed en `unknown`); D-08 (perfiles/memoria); D-11 (TUI solo
  configuration/management); D-15 (TypeScript + Bun); D-35 (perfiles de
  harness sequential/parallel elegidos al cargar/provisionar, `core/profiles.yaml`,
  TUI/CLI y proyección al instalador); D-36 (cierre dev-0080..dev-0085:
  Roles TUI read-only informativo, descubrimiento de modelos opción A con
  `models.lock` JSON v1 generado/ignorado, discovered-only seleccionables,
  validación estructural sin warnings de combinación, `refresh-models`
  explícito, adaptadores opencode-go/strata/llama/deepseek, TUI cache-only con
  refresh confirmado y avisos `CLOUD PROVIDER ERROR`; reemplaza los warnings
  de combinación de D-33, que se conservan como historia); D-37 (cierre de la
  remediación de auditoría completa dev-0086..dev-0093: B-1, M-1..M-8,
  m-1..m-15 y n-1..n-9 corregidos, n-3 residual aceptado; sin nueva decisión
  de producto y con TODOs abiertos sin cambios). D-09 (pilot del
  benchmark) y D-10 (auto-compact, milestone 1.5) siguen abiertas en P1.
- **Históricas / retiradas por D-30/D-31:** D-03, D-06, D-12..D-14,
  D-18..D-29 (driver/FSM/Go/adapter/brief y protocolos asociados). El detalle
  está en `docs/OPEN-DECISIONS.md`; no reescribir su historia.

---

## 4. Estado completado (hasta dev-0093)

- Migración nativa D-30/D-31 completada en tres commits:
  - `843d707` `refactor: retire legacy driver and adopt native ledger v2` (dev-0043)
  - `9fe42c8` `refactor(alh): rename to alh and move OpenCode installer into config CLI` (dev-0044)
  - `30c4f4c` `feat(cli): add native execution tools for gate, ledger, artifacts, and landing` (dev-0045)
- Slices de configuración previos a auditoría:
  - **dev-0047 (`b40f4b3`)** CLI de configuración externa inicial.
  - **dev-0049 (`dd22b93`)** TUI interactiva `alh config tui`.
  - **dev-0050 (`60b58c8`)** provider `llama` + modelo `llama/muse-glimmer-1.5` (`MD-5` RESUELTO, `PV-3` health TODO).
  - **dev-0052 (`0e414e0`)** TUI Models sin texto libre: pickers de Compaction y checklist de Fallbacks.
- Remediación de auditoría (todos gateados/verificados y ledgers dev `done`):
  - **dev-0054 (`e9adc19`)** `fix(config): harden surgical YAML edits and decouple test fixtures` — edición quirúrgica de mappings en secuencias, comentarios/indentación/newlines, fixtures de tests aislados del `core/` mutable.
  - **dev-0055 (`4073a40`)** `fix(gate): harden seals, verification, and env hashing` — GateSeal v2, `gate verify` estricto (pinned/pass), entorno filtrado base+curado+allow, hashing de tests/lockfiles/toolchains multi-lenguaje.
  - **dev-0056 (`1d194e8`)** `fix(ledger): serialize run writes and harden locks` — lock por run, `withExclusive`, re-read+fsync, ciclo de vida y validación de `run_id`/timestamp; lock de proyecto sin TOCTOU ni tickets muertos.
  - **dev-0057 (`7139405`)** `fix(landing): verify gate evidence chain and landing artifacts` — verificación de sello v2/cadena en land/publish, `taskId` estricto, refs solo tras éxito, post-gate único en ArtifactStore con refs en eventos, lock durante side-effect+append.
  - **dev-0058 (`40ef325`)** `fix(config): allow empty fallbacks and complete validation` — `fallbacks: []` válido/seteable, TUI envía solo campos cambiados, warning `model.cloud_fallback_egress`, validación de compaction/active_default/tier_provider/disabled_provider, no-op valida.
  - **dev-0059 (`7cdc9a1`)** `fix(config): move backups to state store and add restore` — backups en `$XDG_STATE_HOME/alh/backups` con sidecar/ids collision-safe/mode, `config backups list|restore`, escrituras atómicas durables preservando modo/symlink, `.gitignore` legacy.
  - **dev-0060 (`2221c0d`)** `feat(config): project role models and harden agent permissions` — proyección fail-closed de `model_ref` de roles a agentes, permisos V2 (secretos, `.env.example`, `external_directory`, shell git por rol), prompts con input no confiable/inspección git/`--allow-env`.
  - **dev-0061 (`73caedc`)** `fix(tui): harden preview apply, input parsing, signals and rendering` — CAS `expectedBeforeSha256`, señales SIGINT/SIGTERM/SIGHUP, parser ESC con estado/25ms, Error→Validate→ESC, windowing chico, `compactionOptions` con `unprofiled`, tier inválido preservado, sanitización/anchos.
  - **dev-0062 (`3a701fd`)** `fix(evaluator): enforce test integrity, isolate hidden tests, clean up timeouts` — baseline de integridad tests/infra con `integrity_violations`, entrada root + `EVALUATOR_COMMAND_USER` no-root, protección hidden root-only, resultado por stdout sin `/output`, cleanup `--name`/`rm -f`, tmpfs 512m/128m, symlinks verbatim, limpieza de temp no fatal, exclusiones de secretos/backups en snapshot.
  - **dev-0063 (`6729355`)** `fix(cli): polish argument parsing, artifact integrity and cleanup` — subcomandos desconocidos exit 2, flags duplicados rechazados, valores `--*` por lookahead/`--flag=value`, `log` valida/falla en run faltante/corrupta, USAGE completo, ArtifactStore stat/put verifican hash/tamaño, JSONC en instalador, `ajv` fuera, `benchmark` en tsconfig, `.gitignore` pycache/pyc.
- Ajustes del workflow nativo (mergeados a `master`; todos gateados/verificados y ledgers dev `done`):
  - **dev-0065 (`b889c37`)** `feat(agents): add documentation closure to native workflow` — paso de cierre documental en el orquestador tras verificar, campo `docs` en el handoff del builder (`updated`/`not required` con motivo) y chequeo de docs afectados por el verifier sin inventar decisiones.
  - **dev-0066 (`5f0b285`)** `feat(agents): guide quality-oriented tool selection` — guía de proceso de tool selection en los cinco prompts (elegir herramientas/evidencia por categoría/riesgo, calidad sobre costo/tokens, pedir permiso para tools/MCPs extra; sin receta fija).
  - **dev-0067 (`7b72418`)** `feat(agents): bound orchestrator shell context` — context discipline en el orquestador (salidas acotadas/filtradas, diffs scoped, JSON/refs de `alh gate run`, sin saltear checks) y protocolo de medición en `dev/probes/0067-orchestrator-shell-context.md`.
  - **dev-0068 (`5be2acb`)** `feat(agents): allow safe parallel delegation on disjoint paths` — paralelismo seguro (read-only concurrentes independientes; builders concurrentes sólo con tasks independientes, allowed paths disjuntos, sin estado/recursos compartidos ni dependencias; si no, serializar; un writer por archivo/path).
- Perfiles de harness secuencial/paralelo (mergeados a `master` 2026-12-29; todos gateados/verificados y ledgers dev `done`):
  - **dev-0075 (`d5d7e1b`)** `feat(config): add harness profiles schema and validation` — `core/profiles.yaml`, validación cruzada (roles/modelos, inferencia local derivada, addendum), `config profiles`.
  - **dev-0076 (`e03a2db`)** `feat(config): add profile selection and role model edits` — `setProfile` quirúrgico + CLI `set-profile`/`set-profile-model`.
  - **dev-0077 (`7564519`)** `feat(installer): project active harness profile and parallel guidance` — proyección del perfil activo, fallback a roles, addendum `parallel-orchestrator.md`.
  - **dev-0078 (`dfcc5c2`)** `feat(tui): add profiles screen for active selection and role models` — pantalla Profiles con selectores, derivación local y aviso de provisioning/recarga.
  - **dev-0079** cierre documental (README/NEXT-SESSION/OPEN-DECISIONS D-35/tui-spec).
- Roles info y descubrimiento de modelos (rama `feat/roles-info-model-discovery`; commits `bccca58`..`7c2022d`; cierre documental D-36 en dev-0085):
  - **dev-0080 (`bccca58`)** `feat(tui): make roles tab read-only informational` — pantalla Roles TUI estrictamente read-only informativa (perfil activo de `core/profiles.yaml`, modelo efectivo por los 10 roles `profile models[role] ?? role.model_ref`, tier/active y `purpose`; perfil activo faltante/inválido crudo/unknown sin crash); eliminados editor de rol, model picker, ciclo de tier, toggle active, ediciones staged y previews de rol; CLI `config roles`/`set-role` permanecen.
  - **dev-0081 (`e1b7619`)** `feat(config): add models lock registry and validation merge` — `src/config/models-lock.ts` (lectura de estados `missing`/`ok`/`stale` 7d/`corrupt`/`unreadable` solo informativos, lock JSON v1 en `<coreDir>/models.lock`, resolución/merge configured+discovered-only con precedencia override > lock provider_catalog/snapshot > legacy configured > unknown, discovered-only de providers disabled/unknown excluidos y configurados conservados), `alh config resolved-models` read-only, refs discovered-only válidas en validate/mutaciones/restore, removidos warnings/errores de combinación (`roles.disabled_provider`, `model.cloud_fallback_egress`, `profiles.incompatible_local_profiles`, `profiles.unknown_inference_profile`), `core/models.lock` agregado a `.gitignore`.
  - **dev-0082 (`9972bcf`)** `feat(config): add explicit model discovery and refresh-models` — `src/config/model-discovery.ts` + CLI `alh config refresh-models [--core <dir>] [--dry-run]` (explícito; escritura atómica sin backup; sin load/unload/inferencia; disabled skip sin requests/env; errores sanitizados/acotados; preserva lock previo en error; exit 0 con `ok:false`); adaptador `opencode-go` (CLI `opencode models` sin shell + catálogo público con fallback snapshot `catalog/go.catalog.json`, `discovery.catalog` en `core/providers.yaml`).
  - **dev-0083 (`869ec1c`)** `feat(config): add HTTP provider discovery adapters` — adaptadores HTTP `strata` direct-only (`discovery.direct_only: true`, solo `direct_urls` :8080, nunca proxy :8090/`/props`/`/metrics`/load; observaciones físicas separadas sin alias), `llama` `/v1/models` sleeping (solo IDs/status/`n_ctx`>0/vision observados, nunca `/props`), `deepseek` (disabled skip sin env; enabled `auth.key_env` en memoria, `auth_missing`/`auth_failed` sanitizados, 401/403), dispatch genérico provider-method; tests HTTP con fetch/env/clock/timeouts inyectados.
  - **dev-0084 (`7c2022d`)** `feat(tui): show merged model cache and provider checks` — TUI cache-only en open/navegación (sin red/CLI/modelos), Models con línea `models.lock: <status> — <info>`, modelos merged con `[override]`/`[discovered]`/`[override+discovered]`, detalle read-only de discovered-only con facts/provenance/unknown/runtime, Fallbacks y picker de Profiles con discovered-only marcados, acciones confirmadas `Refresh models from providers`/`Check providers` con `refreshModels` inyectable/pending/reload/status, Providers con discovery status/timestamps/errores/observaciones y banner error-styled `CLOUD PROVIDER ERROR <id>: ...` para cloud enabled con error/partial/auth failure (skipped/disabled cloud no es error; errores locales distintos), sin texto libre y con restore de terminal/runner preservado.
  - **dev-0085** cierre documental D-36 (README/NEXT-SESSION/OPEN-DECISIONS/tui-spec; sin hash al redactar, se commitea aparte).
- Remediación de auditoría final (rama `fix/audit-remediation`; cada slice verificó `bun test`, `bun run typecheck` y `python3 core/schemas/validate.py`):
  - **dev-0086 (`d9b2a8f`)** `fix(evaluator): harden ownership, limits, and data validation` — B-1 ownership post-order bajo caps reducidas, colisiones hidden-target estructuradas con `integrity_violations`, salida acotada/truncada por stream y total con marcador, `baseCommit` con leading `-` rechazado/`--end-of-options` a OID completo, `image` leading `-` rechazado, `container_user` uid 0 o gid 0 rechazado, `pyproject.toml`/`setup.cfg` test-infra (m-9..m-11, m-14 evaluador, n-8).
  - **dev-0087 (`b77c936`)** `fix(execution): harden gate timeout, landing base, and artifact validation` — M-1 process group detached + SIGKILL, M-2 baseCommit validado/resuelto a OID antes de side effects, m-1 args finales vacíos en GateSeal v2, m-2 `gate verify` con `safeCompute`, n-1 `log` lee una vez, n-2 sidecars/metadata vacíos y fecha inválidos rechazados, n-4 `messageOf` compartido; n-3 evaluado y aceptado residual.
  - **dev-0088 (`e3c6c4f`)** `fix(config): harden restore, discovery validation, and CLI wiring` — M-3 restore JSONC `Bun.JSONC.parse`, M-4 URL de catálogo HTTP(S) sin credenciales y snapshot confinado a core, m-3 modo inicial restrictivo de temporales atómicos, m-4 `config backups` sin subcomando exit 2, m-5 addendum trailing slash rechazado, m-6 `runConfigTui` retornado/awaiteado, n-5 normalización simplificada, n-6 `models.lock` symlink canónico.
  - **dev-0089 (`cf28c9b`)** `fix(tui): abort unterminated OSC and keep role info visible` — M-5 OSC aborta en C0 sin consumir Ctrl-C y escapes incompletos acotados/reportados, m-7 cabecera de Roles acotada para mantener rol visible, m-8 tier ausente/vacío `(none)` (no `lead`).
  - **dev-0090 (`568fa59`)** `test: decouple installer tests from mutable core config` — M-6 fixtures temporales de instalador/backups con copia de `core/opencode/`, sin leer `core/` mutable.
  - **dev-0091 (`defe5a1`)** `fix(scripts): make catalog refresh atomic and tighten schema validation` — M-7 `refresh-catalog.py` atómico UTF-8 con `--check` seguro, m-13 `$`→`\Z` en fallback, n-9 preflight de todos los schemas (incluido `decisions.v1.json`) en ambos caminos y limpieza de bullets read-only en charters.
  - **dev-0092 (`ee8242c`)** `refactor: remove unused exports and redundant helpers` — m-15 limpieza de exports/helpers sin uso.
  - **dev-0093** cierre documental M-8/m-14 (este slice; sin cambios de código; commit pendiente al redactar).
- Gate de perfiles (`dev-0078`, histórico): **466 tests pasan, 0 fallan** (`bun test`, 19 archivos, 6934 expect calls), `bun run typecheck` limpio, `python3 core/schemas/validate.py` pasa con fallback builtin-subset; `alh config install-open-code --dry-run --core core` real `changed:false` (read-only, sin write/backup).
- Gate de cierre de roles/discovery (`dev-0085`, histórico): **541 tests pasan, 0 fallan** (`bun test`, 23 archivos, 8338 expect calls), `bun run typecheck` limpio, `python3 core/schemas/validate.py` pasa con fallback builtin-subset (`jsonschema` ausente; 7 valid, 5 invalid, 12 total); `alh config validate --core core` da `ok:true` findings `[]`; `alh config resolved-models --core core` reporta lock `missing` (informativo, archivo ignorado/no generado).
- **Gate final de remediación (`dev-0086..dev-0093`, árbol final):** **577 tests pasan, 0 fallan** (`bun test`, 23 archivos, 8801 expect calls), `bun run typecheck` limpio, `python3 core/schemas/validate.py` 7 valid / 5 invalid / 0 unexpected / 12 total (fallback builtin-subset, `jsonschema` ausente), `git diff --check` limpio. No se corrieron Docker real, probes reales de providers/modelos/red ni `install-open-code` real; no se cargó ningún modelo local/pesado.
- Gate de la remediación (`6729355`): **441 tests pasan, 0 fallan** (`bun test`, 19 archivos, 6255 expect calls), `bun run typecheck` limpio, `python3 core/schemas/validate.py` pasa con fallback builtin-subset.
- Gate de los ajustes de workflow (`dev-0068` / `5be2acb`; mismo resultado en 0065..0068): **445 tests pasan, 0 fallan** (`bun test`, 19 archivos, 6360 expect calls), `bun run typecheck` limpio (incluye `src`, `tests`, `benchmark`), `python3 core/schemas/validate.py` pasa con fallback builtin-subset (módulo Python `jsonschema` ausente).
- Config global reaplicada el 2026-12-20 con proyección de modelos/permisos y el 2026-12-28 con los prompts dev-0065..dev-0068 (ver §2.3); dry-run posterior `changed:false`.
- **Smoke nativo real pasado** el 2026-12-19 (ver
  `dev/probes/0046-native-alh-smoke.md`), previo a la remediación:
  `opencode run --standalone --agent alh-orchestrator --model
  llama/muse-glimmer-1.5` creó `hello.txt` (6 bytes, `hello\n`) vía subagente
  `alh-builder`, sin commit; 16 eventos JSONL, exit 0, sesión padre
  `ses_d708f0d24ffevHdMIyv8zvOUHX`, builder
  `ses_d708e4e23ffei77821yMQ0pqSg`, telemetría 14578/975/0 tokens, costo 0,
  ~24.2 s. No ejercitó clarify/`question`, `land`/`publish` ni invocación
  directa de la CLI `alh` por el orquestador (usó read/shell; CLI cubierta por
  tests). Tampoco fue corrido de nuevo tras dev-0060/0061/0063/0068.
- Evaluator A: tests directos/fake cubren snapshot, apply, integridad,
  protección hidden, stdout y limpieza de timeout; el hardening de auditoría
  dev-0086 (ownership post-order bajo caps reducidas, colisiones
  hidden-target estructuradas, salida acotada/truncada, validaciones
  estrictas de `baseCommit`/imagen/`container_user`, `pyproject.toml`/
  `setup.cfg` como test-infra) también está cubierto por tests directos/fake;
  no hubo build/run real con Docker ni se ejercitó el camino root +
  dropped-caps/hidden-perms real.

---

## 5. Entorno local

- Proyecto: `~/dev/local_harness` es repo git desde 2026-12-14
  (el rename opcional del directorio local sigue siendo decisión del usuario;
  el path de trabajo actual es este). Bun y TypeScript locales (devDeps);
  store en `.git/alh/`.
- **Estado local observado por la auditoría (no modificado por dev-0086..dev-0093):** en el checkout principal del usuario `core/profiles.yaml` puede estar con `active: parallel` (los commits versionados mantienen `active: sequential`), `core/models.yaml` está dirty con cambios de Muse y existe `core/models.lock` local (ignorado por `.gitignore`). No se tocaron esos archivos; los tests de instalador/backups fueron desacoplados de `core/` mutable (dev-0090) y usan fixtures temporales, y esta rama no depende de esos valores locales.
- OpenCode CLI 2.3.0; `@opencode/plugin` 2.0.4; `opencode debug agents
  --standalone` disponible.
- Modelo usado en los smokes recientes: `llama/muse-glimmer-1.5` (provider
  `llama`, GPU-only), un worker a la vez. Ahora está en el registro de
  `core/models.yaml` con provider `llama` en `core/providers.yaml`; en
  dev-0050 no se cargó ningún modelo local. La TUI `alh config tui` requiere
  TTY.
- Memoria local (cuidado, no cargar de más): Strata local 127.0.0.1:8080
  directo / 8090 proxy autoload; 30.5 GB RAM, la restricción real es RAM
  pinned para KV (int8 streaming): 1M = 10.31 GiB; P4 256k = 4 × 2.58 GiB =
  10.32 GiB; expert arena 16.25 GiB en RAM (no entra con ~10.7 disponibles →
  mmap); VRAM slot sessions 0.77 GiB/slot (4 = 3.08 GiB), MTP 0.93, reserve
  512 MiB; `1M` con `parallel > 1` prohibido; `seq-256k` no es un perfil del
  harness.
- Cuentas: auth de OpenCode Go almacenada; Gemini API key almacenada; la key
  de Go vive en variables de fish y nunca se imprime. Docker 29.10.1 y bwrap
  disponibles; no Podman. Python `jsonschema` ausente (el validator de
  schemas usa fallback builtin-subset).
- Benchmark: Docker real del evaluador A aún no construido/ejecutado; solo
  tests directos con runner fake y llamadas directas al entrypoint. El
  hardening de auditoría dev-0086 (ownership post-order bajo caps reducidas,
  hidden-target collisions estructuradas, output acotado, validaciones de
  entrada) no reemplaza la validación real root/dropped-caps pendiente.

---

## 6. Pendientes (próxima sesión)

1. **Instalador real (última aplicación 2026-12-20 y 2026-12-28):** `~/.config/opencode/opencode.json`
   ya tiene los modelos proyectados de roles, las reglas de permisos y los
   prompts dev-0065..dev-0068; ver §2.3. El dry-run posterior a
   dev-0075..dev-0078 (2026-12-29) con `core/profiles.yaml` activo `sequential`
   dio `changed:false` (no se escribió la config real), pero fue **antes** de
   los cambios de auditoría y **no se ejecutó una instalación real después de
   D-35/D-36**. Si se cambia `core/profiles.yaml` (perfil activo/modelos),
   `core/roles.yaml` o los prompts, hay que volver a correr `alh config
   install-open-code` en sesión nueva y con confirmación explícita para tocar
   la config real; la recarga del modelo local es manual. `default_agent`
   sigue siendo `gentle-orchestrator` (decisión del usuario, no cambiar sin
   pedido).
2. **CLI/TUI de configuración/management** según `docs/tui-spec.md`: **Roles
   TUI read-only informativo (dev-0080) y descubrimiento de modelos opción A
   (dev-0081..dev-0084, D-36) ya implementados**, más hardening de auditoría
   dev-0086..dev-0092 (D-37) sin resolver TODOs de producto: `models.lock` es
   cache JSON v1 generado/ignorado (`core/models.lock` en `.gitignore`; no
   versionado; puede existir localmente en el checkout del usuario, ver §5),
   `alh config resolved-models` es la vista read-only y `alh config
   refresh-models [--core <dir>] [--dry-run]` es el refresh explícito; refs
   discovered-only de providers enabled en un lock válido son
   seleccionables/validas sin autoescribir overrides. Siguen
   pendientes doctor/health/preflight (`TODO-TUI-02`, PV-1/PV-3; el flow
   explícito de refresh de catálogo `TODO-TUI-07` ya shipped), formato/
   provenance de override fechado, schemas completos (`TODO-15`), diff/apply
   multi-archivo con transacciones/locks/CAS/GC/crash recovery (`TODO-TUI-04`,
   backups externos `list`/`restore` ya shipped como operación 8), coordinación
   con sesiones activas (`TODO-TUI-05`), credenciales (`TODO-TUI-08`), límites
   de edición de charters/skills/permissions (`TODO-TUI-09`), edición de
   políticas de compaction/perfiles locales y launcher/restart/preflight local
   (`TODO-57`..`TODO-63`; los perfiles de harness ya viven en
   `core/profiles.yaml`), target/ownership (`TODO-TUI-03`), app separada
   `alh-tui` y TUI polish/dashboards. Override de tests por proyecto para el
   gate: trabajo futuro sin formato decidido. No se corrieron probes reales de
   providers/modelos/red ni `install-open-code` real; el snapshot
   `core/catalog/go.catalog.json` se actualiza por separado con
   `scripts/refresh-catalog.py` atómico, no por `refresh-models`. Registro de
   TODO abierto; no inventar decisiones ni resolverlo en docs.
3. **Evaluator A real:** validar en Docker/CI real el entrypoint root +
   `--cap-drop`/SETUID/SETGID/CHOWN, comando de gate como
   `EVALUATOR_COMMAND_USER` no-root (uid/gid no cero), protección `chown -R
   root:root /evaluator/hidden && chmod -R go-rwx /evaluator/hidden` en task
   images, stdout result y cleanup de timeout (TODO T08/T09/T10/T11/T30 siguen
   draft; hoy tests directos/fake solamente). El hardening dev-0086 (ownership
   post-order compatible con caps reducidas, colisiones hidden-target como
   `gate: fail` estructurado con `integrity_violations`, output acotado con
   marcador, `baseCommit`/imagen/`container_user` estrictos, `pyproject.toml`/
   `setup.cfg` como test-infra) está cubierto por tests directos/fake pero el
   camino real root + dropped-caps sigue pendiente.
4. **Decisiones de producto del benchmark:** D-09 (pilot) sigue abierta;
   `H-adv` sigue TODO; brazos nativos H/B1/B0/B2/B3 definidos en
   `docs/benchmark-protocol.md`; D-10 auto-compact / milestone 1.5 abierto
   (cache hit nativo 2.8% en compaction vs 97.2% en steps; alinear variant/
   model antes de optimizar). `H-adv`/ablaciones futuras.
5. **Follow-ups del smoke nativo:** flujo clarify/`question`, orquestador
   invocando herramientas CLI `alh` directamente, `land`/`publish`
   end-to-end, y re-smoke tras los cambios de permisos/proyección.
6. **Rename opcional del directorio local** del repo: queda a decisión del
   usuario (hoy `~/dev/local_harness`).
7. **Ajustes de workflow nativo (dev-0065..dev-0068):** implementados, gateados, **mergeados a `master` y reaplicados a la config global real el 2026-12-28**; queda pendiente el **re-smoke en sesión nueva** y la medición real de contexto/calidad:
   - cierre documental explícito (campo `docs` del builder + verificación de docs afectados; no inventar decisiones);
   - tool selection orientado a calidad en los cinco prompts (proceso de juicio, no receta fija; permiso para tools/MCPs extra);
   - context discipline del orquestador para acotar salidas de `shell` (protocolo de medición en `dev/probes/0067-orchestrator-shell-context.md`; medición real antes/después pendiente de sesiones nuevas con los prompts ya instalados);
   - paralelismo seguro con allowed paths disjuntos (un writer por archivo/path; serializar ante solapamiento/estado compartido/duda).
8. **Perfiles de harness secuencial/paralelo (implementados 2026-12-29, D-35; dev-0075..dev-0079):** `core/profiles.yaml` define `active` (`sequential` default) y perfiles fijos `sequential`/`parallel` con `models` rol→`model_ref` para los 10 roles (fallback a `roles.yaml`); `orchestrator_prompt_addendum` opcional apunta bajo `opencode/` (solo `parallel` usa `core/opencode/profiles/parallel-orchestrator.md` para empujar tareas más atómicas). La relación con `core/policies/profiles.yaml` sigue derivándose en la TUI del campo `profile` de los modelos locales para mostrar `local_inference`, sin duplicar hechos de memoria; D-36 (dev-0081) removió los errores/warnings de validación por combinación (`profiles.incompatible_local_profiles`, `profiles.unknown_inference_profile`), por lo que un perfil puede mezclar perfiles locales en config y la carga/recarga queda a cargo del operador. `alh config install-open-code` exige `profiles.yaml` válido, proyecta el perfil activo a los cinco `alh-*` y appendea el addendum solo si está definido; dry-run real 2026-12-29 `changed:false` (sin write real; previo a la auditoría; no hubo instalación real posterior). `alh config tui` agrega Home → Profiles (lista con `(active)` y `local_inference` derivado; Profile edit con Set active y model picker por cada rol usando la lista fusionada (configurados, incluidos providers disabled/unknown, + discovered-only de providers enabled en lock válido) con `[discovered]`; Preview/CAS/backup/atómico solo sobre `core/profiles.yaml`; aviso de `install-open-code` + sesión nueva + recarga local manual) y la CLI suma `config profiles`, `set-profile`, `set-profile-model`. Histórico de la decisión/investigación: el cambio 1M↔p4-256k usa archivos locales sin descarga de red pero hace stop/restart y recarga de memoria (~73-80 s medido para 1M; p4 no medido); `~/.local/state/strata/launch/ud-iq4_xs-256k.json` contenía config custom SC117 (2026-12-26), verificar antes de usar p4 oficial. No hay switch dinámico por tarea; el perfil sigue siendo al cargar y el proveedor local debe estar cargado con el perfil correspondiente por el operador.
9. **Residuales de roles info + model discovery (implementados 2026-12-29, D-36; dev-0080..dev-0085; hardening dev-0088..dev-0091):** Roles TUI read-only informativo y descubrimiento opción A (`models.lock` JSON v1 generado/ignorado, `resolved-models`, `refresh-models` explícito, adaptadores opencode-go/strata/llama/deepseek, TUI cache-only con Models/Providers/refresh confirmado y avisos `CLOUD PROVIDER ERROR`). Pendientes asociados: no se corrieron probes reales de modelos/providers (la verificación usa CLI/fetch/env/clock/timeouts inyectados o fake; en el commit versionado `core/models.lock` no está, aunque la auditoría observó uno local ignorado en el checkout del usuario, ver §5); un clone limpio necesita correr `alh config refresh-models` o cargar overrides en `core/models.yaml` para usar modelos discovered-only; el snapshot pineado `core/catalog/go.catalog.json` no se reescribe automáticamente en refresh (solo fallback de lectura; `scripts/refresh-catalog.py` es un refresh atómico separado); la política de refresh automático/TTL y el formato fechado de override/provenance siguen abiertos (`TODO-15`/`TODO-TUI-07` parcial), igual que doctor/health (`TODO-TUI-02`, PV-1/PV-3) y launcher/restart de inferencia local (`TODO-57`..`TODO-63`).
10. **Residual aceptado de auditoría (n-3):** la carrera angosta de lock de proyecto sin `owner.json` falla cerrado con `ENOENT` y no rompe exclusión mutua; se aceptó sin cambio de código y está documentada en `dev/tasks/0087-execution-audit-fixes.md`. No requiere decisión de producto.

---

## 7. Archivos

- `README.md` — overview actual, comandos y mapa de ramas.
- `docs/OPEN-DECISIONS.md` — decisiones (D-30/D-31/D-32/D-33/D-34/D-35/D-36/D-37
  actuales; historia previa).
- `docs/NEXT-SESSION.md` — este handoff.
- `docs/tui-spec.md` — spec draft de la rama de configuración/management
  (`alh-tui` / `alh config`, TUI MVP + roles read-only + model discovery
  shipped + hardening dev-0086..dev-0092/D-37, registro TODO/ASSUMPTION actualizado).
- `docs/driver-design.md`, `docs/fsm-spec.md`, `docs/runtime-spec.md` —
  históricos pre-D-30 con banner de estado.
- `core/opencode/*.md` — prompts nativos de agentes (input no confiable,
  tool selection orientado a calidad, context discipline del orquestador,
  cierre documental, paralelismo seguro, inspección git/`--allow-env`);
  `core/opencode/profiles/parallel-orchestrator.md` — addendum de atomicidad
  para el perfil paralelo.
- `core/profiles.yaml` — perfiles de harness `sequential`/`parallel`, perfil
  activo y modelos por rol (10 roles); fallback a `core/roles.yaml`.
- `src/config/profiles.ts` — ids/validación de perfiles y path del addendum.
- `src/config/opencode-install.ts` — instalador V2 idempotente con JSONC,
  proyección de modelos del perfil activo y addendum, permisos endurecidos,
  backup externo y escritura atómica durable.
- `src/config/{management,validation,diff,args}.ts` — CLI de config:
  lectura/validación estructural (refs configured + discovered-only de lock
  válido; sin warnings de combinación ni de lock), edición quirúrgica YAML,
  diff unificado LCS.
- `src/config/models-lock.ts` — lector del cache `<coreDir>/models.lock`
  (JSON v1; estados `missing`/`ok`/`stale` 7d/`corrupt`/`unreadable`
  informativos), serializador y resolver puro configured+discovered con
  precedencia por campo y provenance; actualización atómica resuelve symlink
  por `canonicalTargetPath` (audit dev-0088/n-6) y exports muertos limpiados
  (dev-0092).
- `src/config/model-discovery.ts` — refresh explícito `refresh-models` con
  escritura atómica, sanitización de errores, validación de
  `discovery.catalog.url`/snapshot path (audit dev-0088/M-4) y adaptadores
  `opencode-go` (CLI + catálogo/snapshot), `strata` direct-only (observaciones
  físicas), `llama` (`/v1/models` sleeping) y `deepseek` (env auth en memoria);
  exports muertos limpiados (dev-0092).
- `src/config/{backups,restore,atomic}.ts` — store externo de backups
  (`$XDG_STATE_HOME/alh/backups`), listado/restore validado (restore `--config`
  JSON/JSONC vía `Bun.JSONC.parse`, bytes exactos; dev-0088/M-3) y escrituras
  atómicas durables preservando modo/symlink con modo inicial restrictivo de
  temporales (`mode & 0o600`; dev-0088/m-3).
- `src/config/tui/{input,renderer,app,runner,index}.ts` — TUI de config
  interactiva (`alh config tui`): raw mode/alternate screen, parser ESC con
  estado y límites/abort de OSC (dev-0089; ver `input.ts`), renderer ANSI
  seguro, CAS de preview, señales, windowing en Home/Roles/Edit; Roles
  read-only con tier faltante `(none)` y cabecera acotada (dev-0089), Models/
  Providers con cache merged + refresh confirmado inyectable (pending ignora
  teclas salvo `q`/Ctrl-C, ambas salen).
- `core/models.lock` — cache generado JSON v1 de discovery (ignorado vía
  `core/models.lock` en `.gitignore`; no versionado; ausente en este worktree,
  pero puede existir localmente ignorado en el checkout del usuario, ver §5).
- `src/cli.ts`, `src/cli/*.ts` — CLI de ejecución + comando `config`
  (`src/cli/config.ts`, `src/cli/usage.ts`), incluido dispatch/check TTY de
  `config tui` y backups.
- `src/ledger/`, `src/gate/`, `src/artifacts/`, `src/landing/`, `src/store/` —
  ledger v2 con lock/fsync/ciclo de vida, gate/seal v2 + env/hashing
  (process group detached/SIGKILL y args finales vacíos; dev-0087), artifacts
  verificados (metadata/sidecar/`created_at` validados), landing/publish
  encadenados (`baseCommit` a OID completo antes de side effects), store.
- `core/schemas/*`, `core/charters/*` (referencia legacy), `core/*.yaml`
  (incluye provider `llama` en `core/providers.yaml` y modelo
  `llama/muse-glimmer-1.5` en `core/models.yaml` con notas `PV-3`/`MD-5`;
  `core/providers.yaml` suma `opencode-go.discovery.catalog` con url/snapshot
  y `strata.discovery.direct_only: true`), `core/policies/*`,
  `core/catalog/go.catalog.json`, `core/schemas/validate.py` (preflight de
  todos los schemas y `$`→`\Z` en fallback; dev-0091). `scripts/refresh-catalog.py`
  — refresh atómico UTF-8 del snapshot con `--check` seguro (dev-0091/M-7).
- `benchmark/evaluator/README.md`, `benchmark/evaluator/{snapshot,run}.ts`,
  `benchmark/evaluator/container/{evaluate.ts,Dockerfile}` — Evaluator A
  draft con endurecimiento C-02 y hardening de auditoría dev-0086 (ownership
  post-order bajo caps reducidas, hidden-target collisions estructuradas,
  output acotado/truncado con marcador, validaciones estrictas de
  `baseCommit`/imagen/`container_user`, `pyproject.toml`/`setup.cfg`
  test-infra); `benchmark/metrics-spec.md`;
  `docs/benchmark-protocol.md` (brazos nativos post-D-30).
- `dev/README.md` — flujo de dogfooding nativo; `dev/tasks/` incluye
  `0086-evaluator-audit-fixes.md`..`0092-dead-code-cleanup.md` y
  `0093-docs-audit-closure.md`; `dev/probes/0046-native-alh-smoke.md`;
  `dev/probes/0067-orchestrator-shell-context.md`.
- `tests/` — 577 tests en 23 archivos (8801 expect calls; incluye
  `tests/config-cli.test.ts`, `tests/config-tui.test.ts`,
  `tests/config-backups.test.ts`, `tests/config-validation.test.ts`,
  `tests/config-yaml-edge.test.ts`, `tests/models-lock.test.ts`,
  `tests/model-discovery.test.ts`, `tests/model-discovery-http.test.ts`,
  `tests/config-refresh-models.test.ts`, `tests/tui-robustness.test.ts`,
  `tests/opencode-install.test.ts`, `tests/gate-seal-v2.test.ts`,
  `tests/gate-env.test.ts`, `tests/ledger-concurrency.test.ts`,
  `tests/landing-chain.test.ts`, `tests/evaluator.test.ts`,
  `tests/cli-native.test.ts`).

---

## 8. Riesgos y decisiones abiertas

- C+ no es boundary de seguridad: el shell es libre y los permisos son
  política, no sandbox; aunque los agentes generados ahora incluyen denies de
  `read`/`edit` de secretos, `external_directory` y reglas shell de git,
  `shell` corre con autoridad del host y puede bypassar las reglas
  `read`/`edit`. Repo real/secretos requieren cuidado B/A. Nunca imprimir keys
  ni commitear secretos.
- **Instalador real aplicado el 2026-12-20 y 2026-12-28:** `~/.config/opencode/opencode.json`
  tiene los modelos proyectados (`alh-orchestrator`/`alh-architect` →
  deepseek; builder/verifier/researcher → Strata local), permisos y prompts
  dev-0065..dev-0068; backup externo por cada aplicación y dry-run posterior
  `changed:false`. **No se ejecutó una instalación real después de D-35/D-36
  ni en la auditoría**; el dry-run de 2026-12-29 (seed sequential) fue previo
  a los cambios de auditoría. Si se editan perfiles, roles o prompts, hay que
  reinstalar en sesión nueva con confirmación explícita y recargar el modelo
  local manualmente; ojo con los defaults que apuntan a modelos locales
  (Strata 1m/p4-256k) y con la RAM si se usan.
- **Residual de auditoría (dev-0086..dev-0093):** el evaluador real en Docker
  sigue sin verificarse, sobre todo el camino root + `--cap-drop ALL` +
  SETUID/SETGID/CHOWN con ownership post-order y hidden-source permissions
  (tests directos/fake solamente); la TUI/parser OSC/escapes acotados está
  cubierta por tests de app/parser, no por PTY automatizado exhaustivo ni
  todas las variantes de teclado/SO; n-3 (lock sin `owner.json`) falla cerrado
  con `ENOENT` sin romper exclusión mutua y queda aceptado. No se modificaron
  los archivos locales del usuario ni se cargó ningún modelo local/pesado; no
  hubo probes reales de red/providers/modelos ni `install-open-code` real.
- **Medición de context discipline pendiente:** el protocolo quedó en
  `dev/probes/0067-orchestrator-shell-context.md`; los prompts nuevos ya están
  instalados, pero la comparación real antes/después (share de salidas `shell`
  en contexto y calidad: gate/verifier/repairs) requiere abrir sesiones nuevas
  comparables. El paralelismo seguro de builders sólo aplica con allowed paths
  disjuntos, sin estado/recursos compartidos ni dependencias; ante duda,
  serializar.
- El smoke nativo (previo a la remediación) no cubrió clarify/`question`,
  land/publish ni invocación directa de la CLI `alh` por el orquestador; la
  CLI está cubierta por tests. Hace falta re-smoke tras dev-0060/0061/0063,
  dev-0065..dev-0068 y la remediación final dev-0086..dev-0093.
- Modelo GPU-only: correr un worker a la vez; cuidado con memoria local.
- Benchmark: muestra chica, no rankear con 6 tareas/1 seed; juez
  independiente; oráculo de clarify; brazo H nativo sin driver/FSM/contadores
  (fidelidad por evidencia nativa observable); evaluador Docker aún sin
  ejercitar en real; D-09/D-10 y `H-adv` abiertos.
- Auto-compact: cache hit nativo 2.8%; D-10 y milestone 1.5 abiertos.
- La rama de configuración/TUI tiene TODO abiertos; no inventar decisiones ni
  resolverlos en docs. La validación sigue siendo subset estructural (no valida
  facts/limits/capabilities/cost, charters/schemas/policies/permissions, ni
  consistencia/frescura del lock como finding; sin probes de red). `models.lock`
  es cache generado e ignorado (`core/models.lock` en `.gitignore`), no
  versionado: un clone limpio no lo tiene y las refs discovered-only fallan
  como unknown hasta correr `alh config refresh-models` o cargar overrides en
  `core/models.yaml` (el checkout local del usuario puede tener un
  `core/models.lock` ignorado; ver §5). En este cierre no se corrieron probes
  reales de providers/modelos (los tests usan CLI/fetch/env/clock/timeouts
  inyectados o fake); el refresh no carga/descarga modelos ni reescribe
  `core/catalog/go.catalog.json` (se actualiza por separado con
  `scripts/refresh-catalog.py` atómico). El override de tests por proyecto
  para el gate es futuro. Editar `roles.yaml`/`profiles.yaml` no reescribe
  agentes instalados hasta reinstalar `install-open-code`.
- TUI requiere TTY; sin TTY falla exit 1 sin escape. La edición de Models usa
  solo selectores; preview aplica con CAS sobre `beforeSha256` y rechaza
  archivos cambiados sin write/backup; señales/parser/windowing/render se
  cubren por tests de app/fake-stream y smokes PTY manuales limitados, no por
  PTY automatizado exhaustivo. Roles es read-only (no hay ciclo de tier ni
  edición de roles en la TUI); tier faltante/vacío muestra `(none)` (nunca
  `lead`) y un tier inválido almacenado se muestra crudo en la lista. Pending
  refresh ignora teclas salvo `q`/Ctrl-C; OSC/escapes incompletos se
  abortan/acotan (dev-0089) y están cubiertos por tests de app/parser, no por
  todas las variantes de teclado/SO. Abrir/navegar la TUI es cache-only; solo
  `Refresh models from providers`/`Check providers` confirmados ejecutan
  discovery (inyectable).
- Limitaciones aceptadas del gate: el timeout corre en process group detached
  y mata el grupo con `SIGKILL` antes de cerrar log/re-hashear (M-1, corregido
  en dev-0087), sellando `invalid`; `sealGate` aún escribe el JSON con write
  plano (no temp+rename+fsync); los gate refs se acumulan por árbol sin
  eviction (futuro `alh gc`); el GC/retención de backups sigue abierto
  (`TODO-TUI-04`).
- Provider `llama` tiene health/preflight `PV-3` TODO (`/props` devolvió
  `n_ctx: 0` sleeping; hechos por modelo desde `/v1/models`); en
  `llama/muse-glimmer-1.5`, `limits.output`, `json` y `reasoning` quedan
  unknown/ausentes y fallan cerrado donde se requieran (D-07). En dev-0050 no
  se cargó/llamó ningún modelo local; GPU-only, un worker a la vez.
- `python3 core/schemas/validate.py` valida con fallback builtin-subset porque
  el módulo Python `jsonschema` no está instalado (no aplica `format` ni
  keywords no soportados); ambos caminos preflight-parsean todos los schemas
  (incluido `decisions.v1.json`) y el fallback traduce `$`→`\Z` (dev-0091);
  instalar `jsonschema` para validación completa.
