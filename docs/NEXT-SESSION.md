# Next session — alh handoff

Fecha: 2026-12-29

Leer primero este documento. Después: `docs/OPEN-DECISIONS.md` (en especial
D-30/D-31/D-32/D-33/D-34/D-35/D-36/D-37/D-38/D-39/D-40), `README.md`, `core/README.md` y `dev/README.md`. Para la
rama de configuración/management: `docs/tui-spec.md`. `docs/driver-design.md`,
`docs/fsm-spec.md` y `docs/runtime-spec.md` son referencias históricas
pre-D-30 (el driver/FSM/Go/adapter/brief están retirados) y no describen el
camino actual. Evidencia del smoke nativo:
`dev/probes/0046-native-alh-smoke.md` (previo a la remediación de auditoría
dev-0054..dev-0063 y a la remediación final dev-0086..dev-0093).

**Plan aprobado ejecutado (2026-12-29):** el plan §9 (perfiles `deep`/`batch`,
`prompt_addenda` por rol y metodología batch) se implementó en dev-0094
`ab5e724`, dev-0095 `2e7fb6b`, dev-0096 `c2bdb3e` y se cerró documentalmente en
dev-0097 (D-38; commit pendiente al redactar). **§9 se conserva como registro
del plan ejecutado.** El default versionado es `core/profiles.yaml` con
`active: deep`; el checkout principal local se migró preservando `active: batch`
y sus modelos (y luego se le agregó `multi-session`; ver D-40 abajo). No hubo
instalación real de `~/.config/opencode/opencode.json` después de D-35..D-38
(tampoco tras D-40).

**Re-auditoría (2026-12-29, dev-0098, D-39):** el veredicto `fail/reparar`
sobre `71803b3..5b9894c` encontró un blocker real de concurrencia en
`ProjectLock` (race de reclamo/release que corrompió el ledger en una corrida
concurrente) más 2 minors y 1 nit; dev-0098 los corrige (identidad de
directorio/owner y prioridad de ticket de cola en el lock, mensaje
`expected deep, batch` para `active` inválido —extendido luego por D-40 a
`expected deep, batch, multi-session`—, contención canónica de symlinks
en `prompt_addenda` y preservación de modo en `refresh-catalog.py`) con tests
nuevos. Verificación histórica de dev-0098: 592 tests / 0 fallos / 9075 expect
calls (superado por la suite actual de 602/9323/23 tras D-40); D-39 en
`docs/OPEN-DECISIONS.md` y `dev/tasks/0098-reaudit-fixes.md`.

**Plan aprobado ejecutado (2026-12-29, D-40):** el plan §10 (tercer perfil
`multi-session`: sesiones OpenCode independientes sobre proyectos distintos
compartiendo el engine local `p4-256k`, trabajo secuencial dentro de cada
sesión, pensado para concurrencia del desarrollador y no throughput) se
implementó en dev-0099 `f2d304b` (`feat(config): add multi-session harness
profile`) y dev-0100 `154ac6e` (`feat(agents): add multi-session orchestrator
addendum`), y se cierra documentalmente en dev-0101 (D-40; docs-only, commit
pendiente al redactar). **§10 se conserva como registro del plan ejecutado.**
Verificación final: 602 tests / 0 fallos / 9323 expect calls / 23 archivos;
typecheck limpio; schema validate 7 valid / 5 invalid / 0 unexpected / 12
total; `config validate --core core` `ok:true` con 0 findings; instalador
verificado con target temporal para `active: multi-session`. El checkout
principal local migró `core/profiles.yaml` agregando `multi-session` y
preservando `active: batch`; `core/models.yaml` local quedó intacto (sha256
`a34b770407892a2d3ff440cc9f8dd48532181c3167561a81baef6a5b404d17d4`). No hubo
instalación real de `~/.config/opencode/opencode.json` después de D-35..D-40;
sigue requiriendo confirmación explícita del operador, `install-open-code`,
sesión nueva y recarga manual del modelo local.

---

## 1. Qué estamos construyendo

Dos ramas separadas y el benchmark aparte:

1. **Ejecución nativa (`alh`)** — agentes OpenCode nativos: `alh-orchestrator`
   primario visible y cuatro subagentes ocultos (`alh-builder`,
   `alh-verifier`, `alh-researcher`, `alh-architect`), con prompts en
   `core/opencode/*.md`; el instalador proyecta el modelo del perfil activo
   de `core/profiles.yaml` (fallback `model_ref` de la rol homónima de
   `core/roles.yaml`) al `model` de cada agente (fail-closed; sin
   `steps`/`variant`), appendea cada `prompt_addenda` del perfil activo solo al
   agente `alh-*` homónimo (`deep` sin addenda; `batch` cuatro; `multi-session`
   solo el addendum de orquestador) y emite reglas
   V2 de permisos endurecidas. Los addenda batch aportan la metodología de
   lotes (investigación única + briefs quirúrgicos, tareas 256k con tests,
   paths disjuntos con fallback serial, tests focalizados en builders, un solo
   gate completo al cierre, verifier integrado con mapa tarea→archivos +
   sello/log y fix puntual ante fallo); `multi-session` usa workers `p4-256k`
   como `batch`, sin addenda batch, con un único addendum de orquestador que
   impone trabajo estrictamente secuencial intra-sesión, slots compartidos
   entre sesiones/proyectos distintos y cadencia base de checks; sin FSM/estado
   nuevo. Más la CLI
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
   con la CLI. Perfiles de harness `deep`/`batch`/`multi-session` configurables y
   seleccionables al cargar/provisionar (dev-0075..dev-0079, D-35; renombrados
   y extendidos con `prompt_addenda` por rol y metodología batch en
   dev-0094..dev-0097, D-38; tercer perfil `multi-session` en
   dev-0099..dev-0101, D-40): `core/profiles.yaml` guarda `active` (default
   versionado `deep`; local `batch` migrado preservando modelos y con
   `multi-session` agregado) y modelos por rol (10 roles) de cada perfil, más
   `prompt_addenda` opcional (mapa solo de los 5 agentes instalados, paths bajo
   `opencode/`, archivos existentes/legibles/no vacíos; `deep` sin addenda,
   `batch` con 4, `multi-session` con 1 solo de orquestador); la TUI tiene
   pantalla Profiles (`Profiles (3)`, lista `deep`/`batch`/`multi-session`,
   edita `active`/modelos, sin editar addenda) y la CLI `config profiles` /
   `set-profile <deep|batch|multi-session>` /
   `set-profile-model <deep|batch|multi-session>`; elegir perfil no carga
   modelos. El campo legacy `orchestrator_prompt_addendum` y los IDs viejos se
   rechazan explícitamente; la validación informa `expected deep, batch,
   multi-session` para `active` inválido/legacy, y CLI/management/instalador
   listan `deep, batch, or multi-session`. `multi-session` es global para la
   config de OpenCode (no hay selección por sesión/proyecto ni convivencia con
   `deep` 1M en la misma GPU); no cuenta ni limita 4 sesiones ni valida
   aislamiento de proyectos (convención operativa), recomienda 2–3 sesiones
   activas dejando el 4.º slot como headroom, exige proyectos/worktrees
   distintos entre sesiones y no agrega FSM/estado/locks/scheduler.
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
   `llama/muse-glimmer-1.5` (dev-0050, `f95da66`). Según `docs/tui-spec.md`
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
   **Cierre deep/batch (dev-0094..dev-0097, D-38):** rename `sequential`→`deep`
   y `parallel`→`batch` sin aliases; `prompt_addenda` por rol reemplaza el
   campo legacy con validación estricta de claves/paths/archivos; addenda batch
   cortos y alineación mínima de `orchestrator.md`/`builder.md`; TUI sin campo
   addendum; sin FSM/estado nuevo. El checkout principal local migró
   `core/profiles.yaml` preservando `active: batch` y modelos (solo esa línea
   difiere del default versionado `deep`); `core/models.yaml` local quedó
   intacto. Detalle en D-38 y §9.
   **Cierre multi-session (dev-0099..dev-0101, D-40):** tercer perfil fijo
   `multi-session` con el mismo mapeo de modelos que `batch` (workers
   `strata/strata-qwen4-256k-p4`; `orchestrator`/`architect`/verifiers cloud →
   `opencode-go/deepseek-v4.1-flash`), sin addenda batch y con solo
   `prompt_addenda.orchestrator: opencode/profiles/multi-session-orchestrator.md`.
   `deep`/`batch` sin cambios; IDs `sequential`/`parallel` y campo legacy siguen
   rechazados; TUI muestra `Profiles (3)`. Hallazgos del informe local
   Qwen4/Strata (2026-12-29): la config original `p4-256k` (4 slots, 256k,
   spec 3, `--mtp on`, `--batch-mtp off`, `--kv-resident 32768`, expert cache
   auto, prefill 4096, vram reserve 512, vision on, effort high) es óptima
   (~180 t/s ponderado; solo MTP mediano ~197–223 t/s; 2 concurrentes
   ~148–150 t/s agregados / ~74–75 por sesión; 3 concurrentes ~189–190 t/s
   agregados / ~63 por sesión; 4 slots sintético pico ~222 t/s pero ~55–70 por
   sesión; `--batch-mtp` cuesta 10–20% con K≥2; `--kv-resident 32768` es el
   default correcto y no libera RAM pinned; 3@324k ~3–5% throughput por +26%
   contexto no adoptado; 2@512k descartado por thrashing de cache en K=3). El
   perfil es para concurrencia del desarrollador, no throughput; engine flags
   sin cambios. Detalle en D-40 y §10.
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

Retirado en dev-0043 (`205de63`): driver externo, FSM, Orchestrator Go,
adapter, brief/handoff JSON externos.

---

## 2. Arquitectura y comandos actuales

### 2.1 Agentes e instalador (D-30/D-31/D-33/D-34/D-35/D-38/D-40)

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
  (`deep` default versionado; perfiles fijos `deep`/`batch`/`multi-session`;
  `models` por rol para los 10 roles, fallback al
  `model_ref` de la rol homónima de `core/roles.yaml`). `multi-session` usa el
  mismo mapeo que `batch` (workers `builder`, `verifier`, `researcher`,
  `builder-cleanup`, `builder-test-author` → `strata/strata-qwen4-256k-p4`;
  `orchestrator`, `architect`, `verifier-structural`, `verifier-security`,
  `verifier-plan-review` → `opencode-go/deepseek-v4.1-flash`). Los IDs viejos
  `sequential`/`parallel` se rechazan sin aliases; la validación informa
  `expected deep, batch, multi-session` para `active` inválido/legacy y
  CLI/management/instalador listan `deep, batch, or multi-session`. El
  instalador falla cerrado
  si `roles.yaml` o `profiles.yaml` faltan/están inválidos, hay roles
  duplicados/faltantes, `model_ref` vacío, perfil activo inválido, campo legacy
  `orchestrator_prompt_addendum`, o `prompt_addenda` con clave/path/archivo
  inválido. `prompt_addenda` es un mapa opcional rol→ruta relativa bajo
  `opencode/` restringido a los 5 agentes instalados (`orchestrator`,
  `builder`, `verifier`, `researcher`, `architect`); roles del catálogo sin
  agente instalado se rechazan; paths absolutos/`..`/NUL/backslash/trailing
  slash/`opencode/` mismo/directorios se rechazan; el archivo debe existir,
  ser regular legible y no estar vacío. Cada addendum se appendea solo al
  `system` de su agente `alh-*` homónimo: `deep` no declara addenda; `batch`
  declara 4 (`batch-orchestrator.md`, `batch-builder.md`, `batch-verifier.md`,
  `batch-researcher.md`; `architect` queda sin addendum); `multi-session`
  declara 1 solo de orquestador
  (`multi-session-orchestrator.md`). El perfil se elige
  al cargar/provisionar, nunca por tarea; es global para la config de OpenCode
  (no hay selección por sesión/proyecto).
- Prompts: `core/opencode/{orchestrator,builder,verifier,researcher,architect}.md`
  más los addenda batch cortos en `core/opencode/profiles/batch-*.md`
  (orchestrator/builder/verifier/researcher) y el addendum
  `core/opencode/profiles/multi-session-orchestrator.md` (`deep` usa solo los
  prompts base; `multi-session` solo agrega el addendum de orquestador a
  `alh-orchestrator`).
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
  docs afectados cuando corresponde. **Alineación D-38:** los prompts base de
  orquestador y builder ahora delegan la cadencia/alcance de checks al perfil/
  addendum activo (el orquestador sigue los checks base si no hay addendum
  batch; el builder corre tests focalizados + checks requeridos por padre/
  perfil, sin exigir suite completa cuando batch la difiere al cierre); se
  preservaron las secciones de seguridad/tool selection/context/docs/evidencia.
  Los addenda batch agregan: investigación única + briefs quirúrgicos con
  contexto mínimo; tareas que entran en 256k con cambio+tests juntos y 2–3
  arreglos chicos sobre los mismos archivos agrupados; lotes solo con paths
  disjuntos y fallback serial para 1–2 cambios/solapamiento/estado/dependencia;
  builders con solo tests focalizados (segundos) y typecheck barato ignorando
  errores fuera de ámbito, sin suite completa; gate completo único por lote al
  cierre tras revisar diffs combinados; verifier integrado con mapa
  tarea→archivos + sello/log del gate, revisión de contradicciones entre
  workers y docs; ante fallo del gate un fix puntual, no rehacer el lote;
  researcher devuelve paquete listo para briefs (archivos/líneas, firmas,
  tests/contratos, restricciones, tests nuevos, dudas). **Addendum
  multi-session (D-40):** se appendea solo al `system` de `alh-orchestrator`
  con precedencia sobre las reglas base de delegación/paralelismo: trabajo
  estrictamente secuencial dentro de la sesión (máximo un subagente/agente
  local activo, nunca builders/agentes locales en paralelo intra-sesión);
  otras sesiones/proyectos comparten los mismos 4 slots `p4-256k` sin asumir
  capacidad exclusiva, manteniendo tareas acotadas y terminando
  verificación/gate antes de seguir; solo proyectos/worktrees distintos entre
  sesiones (nunca dos sesiones sobre el mismo working tree); cadencia base de
  checks (sin gate único por lote batch). No hay enforcement de 4 sesiones ni
  de aislamiento de proyectos, ni FSM/estado/locks/scheduler nuevos; se
  recomiendan 2–3 sesiones activas (4.º slot como headroom). Sin FSM/estado nuevo.
- Instalador: `src/config/opencode-install.ts` (`buildAlhAgents`,
  `installAlhOpenCodeConfig`), invocado por
  `alh config install-open-code [--config <path>] [--core <dir>] [--dry-run]
  [--no-backup]`; target default `~/.config/opencode/opencode.json`, core
  default repo `core`. Parsea JSONC existente (comentarios/trailing commas vía
  `Bun.JSONC.parse`; reescribir normaliza a JSON pretty y no preserva
  comentarios). Merge idempotente: preserva demás claves top-level y agentes
  existentes, elimina entradas legacy gestionadas `harness-*` si están, nunca
  cambia `default_agent`. Requiere `core/profiles.yaml` válido (perfiles
  `deep`, `batch`, `multi-session` obligatorios) y resuelve el
  modelo de cada agente desde el perfil activo (fallback a `roles.yaml`);
  proyecta cada `prompt_addenda` solo al agente `alh-*` homónimo (`deep` sin
  addenda; `batch` 4: orchestrator/builder/verifier/researcher;
  `multi-session` 1: orchestrator) y rechaza
  explícitamente IDs viejos (`expected deep, batch, multi-session` en
  validación; `deep, batch, or multi-session` en instalador/CLI/management),
  campo legacy `orchestrator_prompt_addendum`,
  claves fuera de los 5 agentes instalados, paths inválidos/directorios y
  archivos faltantes/vacíos/no regulares/no legibles. Backup
  de los bytes originales en el store externo (`$XDG_STATE_HOME/alh/backups`,
  default `~/.local/state/alh/backups`; `--no-backup` lo omite) y escritura
  atómica (temp + fsync + rename + dir fsync) preservando modo y symlink
  target. La config global real `~/.config/opencode/opencode.json` fue
  reaplicada el 2026-12-20 (modelos proyectados y permisos) y el 2026-12-28
  (prompts dev-0065..dev-0068; backup externo y dry-run posterior
  `changed:false`). El 2026-12-29, tras dev-0075..dev-0078, el dry-run
  read-only con el seed viejo `sequential` dio `changed:false` (la config real
  no se tocó); fue histórico, antes de la auditoría y de D-38. **No se ejecutó
  una instalación real después de D-35..D-40**; cambiar perfil activo
  (`deep`/`batch`/`multi-session`), modelos, roles, prompts o addenda sigue
  requiriendo `install-open-code` en sesión nueva con confirmación explícita
  (después de D-38/D-40 la config real necesita reinstalación explícita, no
  realizada) y recarga manual del modelo local. `default_agent` sigue
  `gentle-orchestrator` (ver §2.3). La CLI/TUI trabajan sobre el core
  versionado con default `deep` y el checkout local migrado a `active: batch`
  con `multi-session` agregado.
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
    `profiles.yaml`: `profiles` con `deep`, `batch` y `multi-session`
    obligatorios (IDs viejos `sequential`/`parallel` rechazados), `active`
    válido (`expected deep, batch, multi-session` en el error de inválido/
    legacy), `models` por rol con
    refs a roles/modelos existentes (los 10 roles del catálogo; refs
    discovered-only válidas si el lock válido es de provider enabled) y
    `prompt_addenda` opcional como mapa de los 5 agentes instalados
    (`orchestrator`, `builder`, `verifier`, `researcher`, `architect`;
    cualquier otro rol del catálogo sin agente instalado se rechaza) con paths
    relativos bajo `opencode/` (rechaza absolutos, `..`, NUL, backslash,
    trailing slash, `opencode/` mismo y directorios) que resuelven a archivos
    regulares existentes, legibles y no vacíos; el campo legacy
    `orchestrator_prompt_addendum` se rechaza con error que pide migrar a
    `prompt_addenda`. `deep` declara 0 addenda, `batch` 4 y `multi-session` 1
    (`orchestrator`). Se removieron los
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
    guarda/imprime credenciales; `alh config set-profile
    <deep|batch|multi-session> [--core <dir>] [--dry-run] [--no-backup]`
    cambia `active`; `alh config set-profile-model
    <deep|batch|multi-session> <role-id> --model <model_ref>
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
  - TUI de configuración (dev-0049, `fbab9aa`; selectores dev-0052,
    `ba93d2d`; robustez dev-0061, `bbdb909`; Roles read-only dev-0080,
    `1542444`; cache/provenance/refresh dev-0084, `df30cc7`; audit hardening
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
    refresh; solo configured edita), Profiles list + Profile edit
    (`Profiles (3)`: `deep`/`batch`/`multi-session` con `(active)` y
    `local_inference` derivado; Set active y un
    model picker por cada uno de los 10 roles sobre la lista fusionada
    (configurados, incluidos providers disabled/unknown, + discovered-only de
    providers enabled en lock válido) con discovered-only marcados
    `[discovered]`, que se stagea/aplica vía
    `setProfile` sin escribir overrides; Preview/CAS/backup/atómico solo sobre
    `core/profiles.yaml`; edita solo `active`/modelos, sin edición de addenda y
    sin campo `addendum` en la TUI (eliminado en dev-0095/D-38); aviso de
    `alh config install-open-code` + sesión nueva y recarga local manual; nunca
    escribe config OpenCode ni carga modelos), Providers list + Provider edit (estado de config y discovery por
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
  **Ex-residual n-3:** la carrera de lock de proyecto sin `owner.json` fue
  corregida en dev-0098/D-39 (el directorio ausente no se considera expirado;
  el reclamo verifica identidad de directorio/owner y solo el ticket vivo más
  temprano crea/reclama; `release` no mueve un lock sucesor). Ver
  `dev/tasks/0098-reaudit-fixes.md`.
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
- Modelos fijados al momento de la última aplicación real (2026-12-28):
  `alh-orchestrator` y `alh-architect` → `opencode-go/deepseek-v4.1-flash`;
  `alh-builder`, `alh-verifier`, `alh-researcher` → `strata/strata-qwen4-1m`.
  Esos roles ya no heredan el modelo de sesión; para cambiarlos hay que editar
  `core/roles.yaml` (CLI `set-role`; la TUI Roles es read-only) o
  `core/profiles.yaml` (CLI `set-profile-model`/TUI Profiles) y volver a correr
  `alh config install-open-code`. En el core versionado actual el default es
  `active: deep` (1M local para builder/verifier/researcher); `batch` y
  `multi-session` usan los
  modelos p4-256k (ver §2.1/§5). El checkout principal local fue migrado con
  `active: batch` preservando sus modelos y con `multi-session` agregado
  (ver §5).
  El backup previo quedó en el store externo; el backup viejo
  `~/.config/opencode/opencode.json.bak-pre-alh-20261219T175401Z` se conservó.
- No se ejecutó una instalación real después de D-35..D-40; el
  dry-run read-only histórico de 2026-12-29 con `core/profiles.yaml` activo
  `sequential` dio `changed:false` antes de los cambios de auditoría y de
  D-38. Después de D-38/D-40 (`deep`/`batch`/`multi-session`, `prompt_addenda`
  y prompts batch/multi-session) la
  config real requiere `install-open-code` explícito (no realizado) en sesión
  nueva con confirmación explícita y recarga manual del modelo local; el
  perfil activo local puede diferir del versionado (ver §5).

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
- **Provider `llama` (dev-0050, `f95da66`):** `type: openai_compatible`,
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
  harness `sequential`/`parallel` elegidos al cargar/provisionar,
  `core/profiles.yaml`, TUI/CLI y proyección al instalador; historia: D-38
  renombró esos IDs a `deep`/`batch` y reemplazó `orchestrator_prompt_addendum`
  por `prompt_addenda` por rol); D-36 (cierre dev-0080..dev-0085:
  Roles TUI read-only informativo, descubrimiento de modelos opción A con
  `models.lock` JSON v1 generado/ignorado, discovered-only seleccionables,
  validación estructural sin warnings de combinación, `refresh-models`
  explícito, adaptadores opencode-go/strata/llama/deepseek, TUI cache-only con
  refresh confirmado y avisos `CLOUD PROVIDER ERROR`; reemplaza los warnings
  de combinación de D-33, que se conservan como historia); D-37 (cierre de la
  remediación de auditoría completa dev-0086..dev-0093: B-1, M-1..M-8,
  m-1..m-15 y n-1..n-9 corregidos, n-3 residual aceptado; sin nueva decisión
  de producto y con TODOs abiertos sin cambios); D-38 (cierre
  dev-0094..dev-0097: rename `sequential`→`deep` y `parallel`→`batch` sin
  aliases, `prompt_addenda` por rol con validación estricta de claves/paths/
  archivos y rechazo explícito del campo legacy, proyección al agente homónimo,
  addenda batch cortos + alineación mínima de prompts base, TUI sin edición de
  addenda; sin FSM/estado nuevo y con TODOs abiertos sin cambios); D-39
  (remediación de re-auditoría dev-0098: race de `ProjectLock` corregida con
  identidad de directorio/owner y prioridad de ticket, mensaje `expected deep,
  batch` para `active` inválido —extendido a `expected deep, batch,
  multi-session` por D-40—, contención canónica de symlinks en
  `prompt_addenda` y modo preservado en `refresh-catalog.py`; reemplaza el
  residual n-3 de D-37); D-40 (cierre dev-0099..dev-0101: tercer perfil fijo
  `multi-session` con modelos de `batch`, solo addendum de orquestador
  secuencial sobre `p4-256k` compartido entre proyectos/worktrees distintos,
  perfil global sin enforcement de 4 sesiones ni aislamiento de proyectos,
  2–3 sesiones recomendadas, sin FSM/estado/locks/scheduler nuevos y sin
  cambios de `core/models.yaml`/`core/roles.yaml`/`core/policies/profiles.yaml`/
  `core/models.lock`; `deep`/`batch` sin cambios, IDs viejos y campo legacy
  siguen rechazados). D-09 (pilot del
  benchmark) y D-10 (auto-compact, milestone 1.5) siguen abiertas en P1.
- **Históricas / retiradas por D-30/D-31:** D-03, D-06, D-12..D-14,
  D-18..D-29 (driver/FSM/Go/adapter/brief y protocolos asociados). El detalle
  está en `docs/OPEN-DECISIONS.md`; no reescribir su historia.

---

## 4. Estado completado (hasta dev-0101)

- Migración nativa D-30/D-31 completada en tres commits:
  - `205de63` `refactor: retire legacy driver and adopt native ledger v2` (dev-0043)
  - `52ad42e` `refactor(alh): rename to alh and move OpenCode installer into config CLI` (dev-0044)
  - `2f283b8` `feat(cli): add native execution tools for gate, ledger, artifacts, and landing` (dev-0045)
- Slices de configuración previos a auditoría:
  - **dev-0047 (`c782cde`)** CLI de configuración externa inicial.
  - **dev-0049 (`fbab9aa`)** TUI interactiva `alh config tui`.
  - **dev-0050 (`f95da66`)** provider `llama` + modelo `llama/muse-glimmer-1.5` (`MD-5` RESUELTO, `PV-3` health TODO).
  - **dev-0052 (`ba93d2d`)** TUI Models sin texto libre: pickers de Compaction y checklist de Fallbacks.
- Remediación de auditoría (todos gateados/verificados y ledgers dev `done`):
  - **dev-0054 (`d5231df`)** `fix(config): harden surgical YAML edits and decouple test fixtures` — edición quirúrgica de mappings en secuencias, comentarios/indentación/newlines, fixtures de tests aislados del `core/` mutable.
  - **dev-0055 (`743c8da`)** `fix(gate): harden seals, verification, and env hashing` — GateSeal v2, `gate verify` estricto (pinned/pass), entorno filtrado base+curado+allow, hashing de tests/lockfiles/toolchains multi-lenguaje.
  - **dev-0056 (`40f3fa5`)** `fix(ledger): serialize run writes and harden locks` — lock por run, `withExclusive`, re-read+fsync, ciclo de vida y validación de `run_id`/timestamp; lock de proyecto sin TOCTOU ni tickets muertos.
  - **dev-0057 (`922e04c`)** `fix(landing): verify gate evidence chain and landing artifacts` — verificación de sello v2/cadena en land/publish, `taskId` estricto, refs solo tras éxito, post-gate único en ArtifactStore con refs en eventos, lock durante side-effect+append.
  - **dev-0058 (`baf20d8`)** `fix(config): allow empty fallbacks and complete validation` — `fallbacks: []` válido/seteable, TUI envía solo campos cambiados, warning `model.cloud_fallback_egress`, validación de compaction/active_default/tier_provider/disabled_provider, no-op valida.
  - **dev-0059 (`4785069`)** `fix(config): move backups to state store and add restore` — backups en `$XDG_STATE_HOME/alh/backups` con sidecar/ids collision-safe/mode, `config backups list|restore`, escrituras atómicas durables preservando modo/symlink, `.gitignore` legacy.
  - **dev-0060 (`0b16b4c`)** `feat(config): project role models and harden agent permissions` — proyección fail-closed de `model_ref` de roles a agentes, permisos V2 (secretos, `.env.example`, `external_directory`, shell git por rol), prompts con input no confiable/inspección git/`--allow-env`.
  - **dev-0061 (`bbdb909`)** `fix(tui): harden preview apply, input parsing, signals and rendering` — CAS `expectedBeforeSha256`, señales SIGINT/SIGTERM/SIGHUP, parser ESC con estado/25ms, Error→Validate→ESC, windowing chico, `compactionOptions` con `unprofiled`, tier inválido preservado, sanitización/anchos.
  - **dev-0062 (`179e3ad`)** `fix(evaluator): enforce test integrity, isolate hidden tests, clean up timeouts` — baseline de integridad tests/infra con `integrity_violations`, entrada root + `EVALUATOR_COMMAND_USER` no-root, protección hidden root-only, resultado por stdout sin `/output`, cleanup `--name`/`rm -f`, tmpfs 512m/128m, symlinks verbatim, limpieza de temp no fatal, exclusiones de secretos/backups en snapshot.
  - **dev-0063 (`99528c6`)** `fix(cli): polish argument parsing, artifact integrity and cleanup` — subcomandos desconocidos exit 2, flags duplicados rechazados, valores `--*` por lookahead/`--flag=value`, `log` valida/falla en run faltante/corrupta, USAGE completo, ArtifactStore stat/put verifican hash/tamaño, JSONC en instalador, `ajv` fuera, `benchmark` en tsconfig, `.gitignore` pycache/pyc.
- Ajustes del workflow nativo (mergeados a `master`; todos gateados/verificados y ledgers dev `done`):
  - **dev-0065 (`c6a87fd`)** `feat(agents): add documentation closure to native workflow` — paso de cierre documental en el orquestador tras verificar, campo `docs` en el handoff del builder (`updated`/`not required` con motivo) y chequeo de docs afectados por el verifier sin inventar decisiones.
  - **dev-0066 (`5acf106`)** `feat(agents): guide quality-oriented tool selection` — guía de proceso de tool selection en los cinco prompts (elegir herramientas/evidencia por categoría/riesgo, calidad sobre costo/tokens, pedir permiso para tools/MCPs extra; sin receta fija).
  - **dev-0067 (`689ce8e`)** `feat(agents): bound orchestrator shell context` — context discipline en el orquestador (salidas acotadas/filtradas, diffs scoped, JSON/refs de `alh gate run`, sin saltear checks) y protocolo de medición en `dev/probes/0067-orchestrator-shell-context.md`.
  - **dev-0068 (`553ba96`)** `feat(agents): allow safe parallel delegation on disjoint paths` — paralelismo seguro (read-only concurrentes independientes; builders concurrentes sólo con tasks independientes, allowed paths disjuntos, sin estado/recursos compartidos ni dependencias; si no, serializar; un writer por archivo/path).
- Perfiles de harness secuencial/paralelo iniciales (histórico; mergeados a `master` 2026-12-29; luego renombrados a `deep`/`batch` y extendidos por D-38; todos gateados/verificados y ledgers dev `done`):
  - **dev-0075 (`ade9018`)** `feat(config): add harness profiles schema and validation` — `core/profiles.yaml`, validación cruzada (roles/modelos, inferencia local derivada, addendum), `config profiles`.
  - **dev-0076 (`66e67e7`)** `feat(config): add profile selection and role model edits` — `setProfile` quirúrgico + CLI `set-profile`/`set-profile-model`.
  - **dev-0077 (`a0ebb52`)** `feat(installer): project active harness profile and parallel guidance` — proyección del perfil activo, fallback a roles, addendum `parallel-orchestrator.md` (histórico; D-38 renombró el path a `batch-orchestrator.md` y lo reemplazó por `prompt_addenda` por rol con 4 addenda).
  - **dev-0078 (`6ac773d`)** `feat(tui): add profiles screen for active selection and role models` — pantalla Profiles con selectores, derivación local y aviso de provisioning/recarga.
  - **dev-0079** cierre documental (README/NEXT-SESSION/OPEN-DECISIONS D-35/tui-spec).
- Roles info y descubrimiento de modelos (rama `feat/roles-info-model-discovery`; commits `1542444`..`df30cc7`; cierre documental D-36 en dev-0085):
  - **dev-0080 (`1542444`)** `feat(tui): make roles tab read-only informational` — pantalla Roles TUI estrictamente read-only informativa (perfil activo de `core/profiles.yaml`, modelo efectivo por los 10 roles `profile models[role] ?? role.model_ref`, tier/active y `purpose`; perfil activo faltante/inválido crudo/unknown sin crash); eliminados editor de rol, model picker, ciclo de tier, toggle active, ediciones staged y previews de rol; CLI `config roles`/`set-role` permanecen.
  - **dev-0081 (`4131a54`)** `feat(config): add models lock registry and validation merge` — `src/config/models-lock.ts` (lectura de estados `missing`/`ok`/`stale` 7d/`corrupt`/`unreadable` solo informativos, lock JSON v1 en `<coreDir>/models.lock`, resolución/merge configured+discovered-only con precedencia override > lock provider_catalog/snapshot > legacy configured > unknown, discovered-only de providers disabled/unknown excluidos y configurados conservados), `alh config resolved-models` read-only, refs discovered-only válidas en validate/mutaciones/restore, removidos warnings/errores de combinación (`roles.disabled_provider`, `model.cloud_fallback_egress`, `profiles.incompatible_local_profiles`, `profiles.unknown_inference_profile`), `core/models.lock` agregado a `.gitignore`.
  - **dev-0082 (`16b1f23`)** `feat(config): add explicit model discovery and refresh-models` — `src/config/model-discovery.ts` + CLI `alh config refresh-models [--core <dir>] [--dry-run]` (explícito; escritura atómica sin backup; sin load/unload/inferencia; disabled skip sin requests/env; errores sanitizados/acotados; preserva lock previo en error; exit 0 con `ok:false`); adaptador `opencode-go` (CLI `opencode models` sin shell + catálogo público con fallback snapshot `catalog/go.catalog.json`, `discovery.catalog` en `core/providers.yaml`).
  - **dev-0083 (`737f92e`)** `feat(config): add HTTP provider discovery adapters` — adaptadores HTTP `strata` direct-only (`discovery.direct_only: true`, solo `direct_urls` :8080, nunca proxy :8090/`/props`/`/metrics`/load; observaciones físicas separadas sin alias), `llama` `/v1/models` sleeping (solo IDs/status/`n_ctx`>0/vision observados, nunca `/props`), `deepseek` (disabled skip sin env; enabled `auth.key_env` en memoria, `auth_missing`/`auth_failed` sanitizados, 401/403), dispatch genérico provider-method; tests HTTP con fetch/env/clock/timeouts inyectados.
  - **dev-0084 (`df30cc7`)** `feat(tui): show merged model cache and provider checks` — TUI cache-only en open/navegación (sin red/CLI/modelos), Models con línea `models.lock: <status> — <info>`, modelos merged con `[override]`/`[discovered]`/`[override+discovered]`, detalle read-only de discovered-only con facts/provenance/unknown/runtime, Fallbacks y picker de Profiles con discovered-only marcados, acciones confirmadas `Refresh models from providers`/`Check providers` con `refreshModels` inyectable/pending/reload/status, Providers con discovery status/timestamps/errores/observaciones y banner error-styled `CLOUD PROVIDER ERROR <id>: ...` para cloud enabled con error/partial/auth failure (skipped/disabled cloud no es error; errores locales distintos), sin texto libre y con restore de terminal/runner preservado.
  - **dev-0085** cierre documental D-36 (README/NEXT-SESSION/OPEN-DECISIONS/tui-spec; sin hash al redactar, se commitea aparte).
- Remediación de auditoría final (rama `fix/audit-remediation`; cada slice verificó `bun test`, `bun run typecheck` y `python3 core/schemas/validate.py`):
  - **dev-0086 (`d90d954`)** `fix(evaluator): harden ownership, limits, and data validation` — B-1 ownership post-order bajo caps reducidas, colisiones hidden-target estructuradas con `integrity_violations`, salida acotada/truncada por stream y total con marcador, `baseCommit` con leading `-` rechazado/`--end-of-options` a OID completo, `image` leading `-` rechazado, `container_user` uid 0 o gid 0 rechazado, `pyproject.toml`/`setup.cfg` test-infra (m-9..m-11, m-14 evaluador, n-8).
  - **dev-0087 (`5d41ae4`)** `fix(execution): harden gate timeout, landing base, and artifact validation` — M-1 process group detached + SIGKILL, M-2 baseCommit validado/resuelto a OID antes de side effects, m-1 args finales vacíos en GateSeal v2, m-2 `gate verify` con `safeCompute`, n-1 `log` lee una vez, n-2 sidecars/metadata vacíos y fecha inválidos rechazados, n-4 `messageOf` compartido; n-3 evaluado y aceptado residual.
  - **dev-0088 (`f617b45`)** `fix(config): harden restore, discovery validation, and CLI wiring` — M-3 restore JSONC `Bun.JSONC.parse`, M-4 URL de catálogo HTTP(S) sin credenciales y snapshot confinado a core, m-3 modo inicial restrictivo de temporales atómicos, m-4 `config backups` sin subcomando exit 2, m-5 addendum trailing slash rechazado, m-6 `runConfigTui` retornado/awaiteado, n-5 normalización simplificada, n-6 `models.lock` symlink canónico.
  - **dev-0089 (`d85a210`)** `fix(tui): abort unterminated OSC and keep role info visible` — M-5 OSC aborta en C0 sin consumir Ctrl-C y escapes incompletos acotados/reportados, m-7 cabecera de Roles acotada para mantener rol visible, m-8 tier ausente/vacío `(none)` (no `lead`).
  - **dev-0090 (`62fb77a`)** `test: decouple installer tests from mutable core config` — M-6 fixtures temporales de instalador/backups con copia de `core/opencode/`, sin leer `core/` mutable.
  - **dev-0091 (`3e293fe`)** `fix(scripts): make catalog refresh atomic and tighten schema validation` — M-7 `refresh-catalog.py` atómico UTF-8 con `--check` seguro, m-13 `$`→`\Z` en fallback, n-9 preflight de todos los schemas (incluido `decisions.v1.json`) en ambos caminos y limpieza de bullets read-only en charters.
  - **dev-0092 (`fae62e1`)** `refactor: remove unused exports and redundant helpers` — m-15 limpieza de exports/helpers sin uso.
  - **dev-0093** cierre documental M-8/m-14 (histórico; sin cambios de código; luego commiteado en `c76dac3`).
- Perfiles `deep`/`batch` + `prompt_addenda` por rol + metodología batch (dev-0094..dev-0097, D-38; mergeados a `master` 2026-12-29):
  - **dev-0094 (`ab5e724`)** `refactor(config): rename harness profiles to deep and batch` — IDs `deep`/`batch` sin aliases en `profiles.ts`, validación, instalador, management, CLI/usage, TUI, `core/profiles.yaml` (`active: deep`), fixtures y tests; `parallel-orchestrator.md` → `batch-orchestrator.md`; IDs viejos rechazados.
  - **dev-0095 (`2e7fb6b`)** `feat(config): support per-role prompt addenda` — `prompt_addenda` reemplaza `orchestrator_prompt_addendum` (rechazo legacy con hint de migración), claves solo de los 5 agentes instalados (roles del catálogo sin agente rechazados), validación de paths bajo `opencode/` (absoluto/`..`/NUL/backslash/trailing slash/`opencode/`/directorios rechazados) y archivos existentes/regulares legibles/no vacíos; proyección de cada addendum solo al agente homónimo; `deep` sin addenda, `batch` con 4; TUI elimina campo addendum no editado.
  - **dev-0096 (`c2bdb3e`)** `feat(agents): add batch workflow prompt addenda` — 4 addenda cortos (`batch-orchestrator/builder/verifier/researcher.md`) con metodología batch y alineación mínima de `orchestrator.md`/`builder.md` (cadencia/alcance de checks según perfil/addendum, sin contradicción con batch; secciones de seguridad/tool selection/context/docs preservadas); tests de proyección/contenido.
  - **dev-0097** cierre documental + D-38 (docs-only; este slice; commit pendiente al redactar). Brief: `dev/tasks/0097-docs-deep-batch.md`.
- Re-auditoría `ProjectLock` y hardening (dev-0098, D-39; 2026-12-29):
  - **dev-0098** `fix(store): harden project lock and re-audit validation` — corrige la race de exclusión mutua de `ProjectLock` (`lockDirExpired` falso ante directorio ausente, snapshot con identidad de directorio/owner revalidada en reclamo/release, solo el ticket vivo más temprano crea/reclama, desempate por pid), agrega test de reclamo stale concurrente y stress; `validation.ts` informa `(expected deep, batch)` para `active` inválido (histórico; D-40 lo extiende a `expected deep, batch, multi-session`); `prompt_addenda` valida contención canónica de symlinks dentro de `coreDir/opencode/` en validación e instalador; `refresh-catalog.py` preserva modo existente/umask. Brief: `dev/tasks/0098-reaudit-fixes.md`.
- Tercer perfil `multi-session` (dev-0099..dev-0101, D-40; mergeados a `master` 2026-12-29):
  - **dev-0099 (`f2d304b`)** `feat(config): add multi-session harness profile` — `HARNESS_PROFILE_IDS` pasa a `["deep", "batch", "multi-session"]`; validación/instalador/management/CLI/usage aceptan el tercer ID y listan `expected deep, batch, multi-session` / `deep, batch, or multi-session`; `core/profiles.yaml` y fixture agregan `multi-session` con el mapeo de `batch` (sin `prompt_addenda` en este slice); TUI lista 3 perfiles (`Profiles (3)`); tests de selección/modelos/rechazo. Brief: `dev/tasks/0099-multi-session-profile.md`.
  - **dev-0100 (`154ac6e`)** `feat(agents): add multi-session orchestrator addendum` — agrega `core/opencode/profiles/multi-session-orchestrator.md` corto (precedencia, estrictamente secuencial intra-sesión, slots `p4-256k` compartidos, proyectos/worktrees distintos, cadencia base de checks) y `prompt_addenda.orchestrator` en `multi-session`; `core/opencode/orchestrator.md` no requirió cambios; tests de proyección/contención/instalación e idempotencia. Brief: `dev/tasks/0100-multi-session-prompt.md`.
  - **dev-0101** cierre documental + D-40 (docs-only; este slice; commit pendiente al redactar). Brief: `dev/tasks/0101-docs-multi-session.md`.
- Gate de perfiles (`dev-0078`, histórico): **466 tests pasan, 0 fallan** (`bun test`, 19 archivos, 6934 expect calls), `bun run typecheck` limpio, `python3 core/schemas/validate.py` pasa con fallback builtin-subset; `alh config install-open-code --dry-run --core core` real `changed:false` (read-only, sin write/backup).
- Gate de cierre de roles/discovery (`dev-0085`, histórico): **541 tests pasan, 0 fallan** (`bun test`, 23 archivos, 8338 expect calls), `bun run typecheck` limpio, `python3 core/schemas/validate.py` pasa con fallback builtin-subset (`jsonschema` ausente; 7 valid, 5 invalid, 12 total); `alh config validate --core core` da `ok:true` findings `[]`; `alh config resolved-models --core core` reporta lock `missing` (informativo, archivo ignorado/no generado).
- **Gate final de remediación (`dev-0086..dev-0093`, histórico):** **577 tests pasan, 0 fallan** (`bun test`, 23 archivos, 8801 expect calls), `bun run typecheck` limpio, `python3 core/schemas/validate.py` 7 valid / 5 invalid / 0 unexpected / 12 total (fallback builtin-subset, `jsonschema` ausente), `git diff --check` limpio. No se corrieron Docker real, probes reales de providers/modelos/red ni `install-open-code` real; no se cargó ningún modelo local/pesado.
- **Gate final de cierre `deep`/`batch` (`dev-0094..dev-0097`, árbol final antes del cierre documental):** **590 tests pasan, 0 fallan** (`bun test`, 23 archivos, 9057 expect calls), `bun run typecheck` limpio, `python3 core/schemas/validate.py` 7 valid / 5 invalid / 0 unexpected / 12 total (fallback builtin-subset, `jsonschema` ausente), `alh config validate --core core` `ok:true` con 0 findings; `git diff --check` limpio. Dry-run `config install-open-code --dry-run --no-backup --config /tmp/opencode/dev-0097-dryrun.json --core core` reportó `changed:true`/`createdConfig:true` para el target temporal y **no** escribió el archivo. dev-0094/0095/0096 gateados con sellos verificados y ledgers `finished done`. Sin probes reales de providers/modelos/red, sin Docker real y sin `install-open-code` real contra `~/.config/opencode/opencode.json`; la última aplicación real sigue siendo 2026-12-28 (+ dry-run histórico 2026-12-29 con seed `sequential`, `changed:false`). Checkout local migrado preservando `active: batch` y modelos; `core/models.yaml` local intacto; sin recarga de modelos.
- **Gate final de cierre `multi-session` (`dev-0099..dev-0101`, árbol final):** **602 tests pasan, 0 fallan** (`bun test`, 23 archivos, 9323 expect calls), `bun run typecheck` limpio, `python3 core/schemas/validate.py` 7 valid / 5 invalid / 0 unexpected / 12 total (fallback builtin-subset, `jsonschema` ausente), `alh config validate --core core` `ok:true` con 0 findings; `git diff --check` limpio. Instalador verificado sobre copia temporal de `core/` con `active: multi-session`: validación temporal ok, dry-run `changed:true`/`createdConfig:false` sin escribir el target, y escritura real con `--no-backup` en target temporal donde `alh-orchestrator` incluye `Multi-session orchestrator addendum`, los otros cuatro agentes quedan con prompt base, los modelos coinciden con `batch` y `default_agent` se preserva. Sin probes reales de providers/modelos/red, Docker real ni instalación real contra `~/.config/opencode/opencode.json`; checkout local migrado agregando `multi-session` y preservando `active: batch`; `core/models.yaml` local intacto (sha256 `a34b770407892a2d3ff440cc9f8dd48532181c3167561a81baef6a5b404d17d4`).
- Gate de la remediación (`99528c6`): **441 tests pasan, 0 fallan** (`bun test`, 19 archivos, 6255 expect calls), `bun run typecheck` limpio, `python3 core/schemas/validate.py` pasa con fallback builtin-subset.
- Gate de los ajustes de workflow (`dev-0068` / `553ba96`; mismo resultado en 0065..0068): **445 tests pasan, 0 fallan** (`bun test`, 19 archivos, 6360 expect calls), `bun run typecheck` limpio (incluye `src`, `tests`, `benchmark`), `python3 core/schemas/validate.py` pasa con fallback builtin-subset (módulo Python `jsonschema` ausente).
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
- **Estado local (2026-12-29, tras D-40):** en el checkout principal `core/profiles.yaml` fue migrado agregando el bloque `multi-session` y preservando `active: batch` y sus modelos (solo `active: batch` difiere del default versionado `active: deep`); `core/models.yaml` sigue dirty con los cambios de Muse y quedó intacto (sha256 `a34b770407892a2d3ff440cc9f8dd48532181c3167561a81baef6a5b404d17d4`); puede existir `core/models.lock` local ignorado por `.gitignore`. No se tocó `core/models.yaml` ni `core/roles.yaml`/`core/policies/profiles.yaml`/`core/models.lock`, no se cargó ningún modelo local y no hubo instalación real tras D-35..D-40. **Hallazgos locales del engine Qwen4/Strata (informe 2026-12-29):** `p4-256k` original (4 slots, 256k, spec 3, `--mtp on`, `--batch-mtp off`, `--kv-resident 32768`, expert cache auto, prefill 4096, vram reserve 512, vision on, effort high) es la config óptima (~180 t/s ponderado; solo MTP mediano ~197–223 t/s; 2 concurrentes ~148–150 t/s agregados / ~74–75 por sesión; 3 concurrentes ~189–190 t/s agregados / ~63 por sesión; 4 slots sintético pico ~222 t/s pero ~55–70 por sesión; `--batch-mtp` cuesta 10–20% con K≥2; `--kv-resident 32768` es el default correcto, 48k/64k dentro del ruido y 128k claramente peor, sin liberar RAM pinned; 3@324k ~3–5% throughput por +26% contexto no adoptado; 2@512k descartado por thrashing de conversation-cache en K=3). Los flags del engine local no se cambiaron; `multi-session` es para concurrencia del desarrollador, no throughput. Historia: la auditoría previa observó `active: parallel` local y `sequential` versionado; los tests de instalador/backups fueron desacoplados de `core/` mutable (dev-0090) y usan fixtures temporales.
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
   dev-0075..dev-0078 (2026-12-29) con el seed viejo `sequential` activo dio
   `changed:false` (no se escribió la config real), pero fue histórico: **antes**
   de los cambios de auditoría y de D-38; **no se ejecutó una instalación real
   después de D-35..D-40**. Después de D-38/D-40 (`deep`/`batch`/
   `multi-session`, `prompt_addenda` por rol y prompts/addenda batch/
   multi-session) hay que volver a correr
   `alh config install-open-code` en sesión nueva y con confirmación explícita
   para tocar la config real (reinstalación explícita pendiente, no realizada);
   la recarga del modelo local es manual. `default_agent` sigue siendo
   `gentle-orchestrator` (decisión del usuario, no cambiar sin pedido).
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
8. **Perfiles de harness `deep`/`batch`/`multi-session` (D-35/D-38/D-40; dev-0075..dev-0079, dev-0094..dev-0097, dev-0099..dev-0101; implementados/mergeados 2026-12-29):** `core/profiles.yaml` define `active` (`deep` default versionado; checkout local migrado con `active: batch` y modelos preservados, más `multi-session` agregado) y perfiles fijos `deep`/`batch`/`multi-session` con `models` rol→`model_ref` para los 10 roles (fallback a `roles.yaml`); los IDs viejos `sequential`/`parallel` se rechazan sin aliases, la validación lista `expected deep, batch, multi-session` para `active` inválido/legacy y CLI/management/instalador listan `deep, batch, or multi-session`. `prompt_addenda` es un mapa opcional rol→path relativo bajo `opencode/` que reemplaza el campo legacy `orchestrator_prompt_addendum` (rechazado explícitamente con error de migración): solo permite las 5 claves de agentes instalados (`orchestrator`, `builder`, `verifier`, `researcher`, `architect`), rechaza roles del catálogo sin agente instalado, valida paths relativos bajo `opencode/` (rechaza absolutos/`..`/NUL/backslash/trailing slash/`opencode/` mismo/directorios) y exige archivos existentes, regulares legibles y no vacíos. `deep` no declara addenda (prompts base, modelos 1M); `batch` declara 4 (`core/opencode/profiles/batch-{orchestrator,builder,verifier,researcher}.md`) con la metodología batch corta; `architect` sin addendum; `multi-session` declara 1 solo de orquestador (`core/opencode/profiles/multi-session-orchestrator.md`) con trabajo estrictamente secuencial intra-sesión, slots `p4-256k` compartidos entre proyectos/worktrees distintos, cadencia base de checks y sin addenda batch. La relación con `core/policies/profiles.yaml` sigue derivándose en la TUI del campo `profile` de los modelos locales para mostrar `local_inference`, sin duplicar hechos de memoria; D-36 (dev-0081) removió los errores/warnings de validación por combinación (`profiles.incompatible_local_profiles`, `profiles.unknown_inference_profile`); los campos de inferencia local (`parallel: 1/4`, `parallel > 1`) no son nombres de perfil de harness y quedan intactos; `core/policies/profiles.yaml` y el engine local no cambiaron por D-40. `alh config install-open-code` exige `roles.yaml`/`profiles.yaml` válidos, proyecta modelos del perfil activo a los cinco `alh-*` y appendea cada addendum solo a su agente homónimo; dry-run histórico 2026-12-29 con el seed viejo `sequential` dio `changed:false` (sin write real; previo a la auditoría y a D-38/D-40; **no hubo instalación real posterior a D-35..D-40**; la config real necesita reinstall explícito con confirmación + sesión nueva + recarga local manual). `alh config tui` agrega Home → Profiles (`Profiles (3)`, lista `deep`/`batch`/`multi-session` con `(active)` y `local_inference` derivado; Profile edit con Set active y model picker por cada rol usando la lista fusionada (configurados, incluidos providers disabled/unknown, + discovered-only de providers enabled en lock válido) con `[discovered]`; Preview/CAS/backup/atómico solo sobre `core/profiles.yaml`; edita solo `active`/modelos, sin edición de addenda ni campo `addendum`; aviso de `install-open-code` + sesión nueva + recarga local manual) y la CLI suma `config profiles`, `set-profile <deep|batch|multi-session>`, `set-profile-model <deep|batch|multi-session>`. Sin FSM/estado nuevo; prompts base de orquestador/builder alineados para seguir la cadencia/alcance del perfil/addendum activo. Límites de `multi-session`: perfil global para toda la config de OpenCode (sin selección por sesión/proyecto ni convivencia con `deep` 1M en la misma GPU), sin enforcement de 4 sesiones ni validación de aislamiento de proyectos (convención operativa), 2–3 sesiones activas recomendadas con 4.º slot headroom, proyectos/worktrees distintos obligatorios en la práctica (mismo working tree inseguro), sin FSM/estado/locks cross-sesión/scheduler. Histórico de la decisión/investigación: el cambio 1M↔p4-256k usa archivos locales sin descarga de red pero hace stop/restart y recarga de memoria (~73-80 s medido para 1M; p4 no medido); `~/.local/state/strata/launch/ud-iq4_xs-256k.json` contenía config custom SC117 (2026-12-26), verificar antes de usar p4 oficial. No hay switch dinámico por tarea; el perfil sigue siendo al cargar y el proveedor local debe estar cargado con el perfil correspondiente por el operador.
9. **Residuales de roles info + model discovery (implementados 2026-12-29, D-36; dev-0080..dev-0085; hardening dev-0088..dev-0091):** Roles TUI read-only informativo y descubrimiento opción A (`models.lock` JSON v1 generado/ignorado, `resolved-models`, `refresh-models` explícito, adaptadores opencode-go/strata/llama/deepseek, TUI cache-only con Models/Providers/refresh confirmado y avisos `CLOUD PROVIDER ERROR`). Pendientes asociados: no se corrieron probes reales de modelos/providers (la verificación usa CLI/fetch/env/clock/timeouts inyectados o fake; en el commit versionado `core/models.lock` no está, aunque la auditoría observó uno local ignorado en el checkout del usuario, ver §5); un clone limpio necesita correr `alh config refresh-models` o cargar overrides en `core/models.yaml` para usar modelos discovered-only; el snapshot pineado `core/catalog/go.catalog.json` no se reescribe automáticamente en refresh (solo fallback de lectura; `scripts/refresh-catalog.py` es un refresh atómico separado); la política de refresh automático/TTL y el formato fechado de override/provenance siguen abiertos (`TODO-15`/`TODO-TUI-07` parcial), igual que doctor/health (`TODO-TUI-02`, PV-1/PV-3) y launcher/restart de inferencia local (`TODO-57`..`TODO-63`).
10. **Ex-residual aceptado de auditoría (n-3, corregido en dev-0098/D-39):** la carrera de lock de proyecto sin `owner.json` fue corregida con identidad de directorio/owner, prioridad de ticket y release seguro; ver `dev/tasks/0098-reaudit-fixes.md` y D-39. No requiere acción adicional.
11. **Perfiles `deep`/`batch` + `prompt_addenda` por rol + metodología batch (implementados 2026-12-29, D-38; dev-0094..dev-0097):** plan §9 ejecutado/mergeado — dev-0094 `ab5e724` rename sin aliases, dev-0095 `2e7fb6b` `prompt_addenda` con validación estricta/rechazo legacy/proyección por agente, dev-0096 `c2bdb3e` addenda batch cortos + alineación mínima de prompts base, dev-0097 cierre documental/D-38 (commit pendiente al redactar). Verificación final: 590 tests pasan / 0 fallan (9057 expect calls, 23 archivos), typecheck limpio, schema validate 7 valid/5 invalid/0 unexpected/12 total (builtin-subset), `config validate --core core` ok con 0 findings; dry-run sobre target temporal no escribe. Sin probes reales/Docker/instalación real después de D-35..D-38 (requiere confirmación explícita, sesión nueva y recarga manual); `core/profiles.yaml` local migrado con `active: batch` preservando modelos, `core/models.yaml` local intacto; TODOs abiertos sin cambios. Detalle en **§9** y D-38.
12. **Re-auditoría final (dev-0098, D-39; 2026-12-29; histórico, superado en conteo por D-40):** blocker de exclusión mutua de `ProjectLock` corregido y verificado con test concurrente de reclamo stale + 20 corridas de stress; 2 minors (`active` inválido con `expected deep, batch` —luego extendido por D-40 a `expected deep, batch, multi-session`—; `prompt_addenda` con contención canónica de symlinks en validación/instalador) y nit de modo de `refresh-catalog.py` resueltos. Suite histórica al cerrar dev-0098: 592 tests / 0 fallos / 9075 expect calls / 23 archivos; typecheck limpio; schema validate 7/5/0/12; `config validate --core core` ok con 0 findings. Sin probes reales/Docker/instalación real; locales (`core/models.yaml`, `core/profiles.yaml` `active: batch`) intactos. Detalle en D-39 y `dev/tasks/0098-reaudit-fixes.md`.
13. **Tercer perfil `multi-session` (dev-0099..dev-0101, D-40; implementado/mergeado 2026-12-29):** tercer perfil fijo de harness para sesiones independientes sobre proyectos/worktrees distintos con workers `p4-256k` (mismo mapeo que `batch`), sin addenda batch y con solo `multi-session-orchestrator.md` en el orquestador (trabajo estrictamente secuencial intra-sesión, slots compartidos, cadencia base). No es para throughput sino para concurrencia del desarrollador (revisar/decidir mientras otras sesiones avanzan). Límites: perfil global sin selección por sesión/proyecto, sin convivencia con `deep` 1M en la misma GPU, sin enforcement/cuenta de 4 sesiones ni validación de aislamiento de proyectos (convención operativa), 2–3 sesiones recomendadas con 4.º slot headroom, sin FSM/estado/locks/scheduler; `core/models.yaml`/`core/roles.yaml`/`core/policies/profiles.yaml`/`core/models.lock` sin cambios. Verificación final: 602 tests / 0 fallos / 9323 expect calls / 23 archivos; typecheck limpio; schema validate 7/5/0/12; `config validate --core core` ok con 0 findings; instalador con target temporal para `active: multi-session` verificado (solo orquestador con addendum, otros cuatro base-only, modelos de `batch`, `default_agent` preservado). Sin probes reales/Docker/instalación real; checkout local migrado agregando `multi-session` preservando `active: batch`; `core/models.yaml` intacto (sha256 `a34b770407892a2d3ff440cc9f8dd48532181c3167561a81baef6a5b404d17d4`). Detalle, hallazgos del informe de experimentos y límites en **§10** y D-40.

---

## 7. Archivos

- `README.md` — overview actual, comandos y mapa de ramas.
- `docs/OPEN-DECISIONS.md` — decisiones (D-30/D-31/D-32/D-33/D-34/D-35/D-36/D-37/D-38/D-39/D-40
  actuales; historia previa; D-35 conserva nota de nombres reemplazados; D-38
  nota de D-40; D-39 registra la remediación de re-auditoría dev-0098; D-40
  registra el tercer perfil `multi-session`, límites, hallazgos del informe de
  experimentos y verificación dev-0099..dev-0101).
- `docs/NEXT-SESSION.md` — este handoff.
- `docs/tui-spec.md` — spec draft de la rama de configuración/management
  (`alh-tui` / `alh config`, TUI MVP + roles read-only + model discovery
  shipped + hardening dev-0086..dev-0092/D-37 + perfiles deep/batch/
  `prompt_addenda`/metodología batch dev-0094..dev-0097/D-38 + tercer perfil
  `multi-session` dev-0099..dev-0101/D-40, registro
  TODO/ASSUMPTION actualizado).
- `docs/driver-design.md`, `docs/fsm-spec.md`, `docs/runtime-spec.md` —
  históricos pre-D-30 con banner de estado.
- `core/opencode/*.md` — prompts nativos de agentes (input no confiable,
  tool selection orientado a calidad, context discipline del orquestador,
  cierre documental, paralelismo seguro, inspección git/`--allow-env`; base
  `orchestrator.md`/`builder.md` alineados para seguir cadencia/alcance de
  checks del perfil/addendum activo). Addenda batch cortos:
  `core/opencode/profiles/batch-orchestrator.md`, `batch-builder.md`,
  `batch-verifier.md`, `batch-researcher.md` (metodología de lotes; sin FSM) y
  `core/opencode/profiles/multi-session-orchestrator.md` (addendum del
  orquestador para `multi-session`, D-40: secuencial intra-sesión, slots
  compartidos, worktrees distintos, cadencia base).
- `core/profiles.yaml` — perfiles de harness `deep`/`batch`/`multi-session`
  (default `deep`; local migrado `active: batch` con `multi-session` agregado),
  `models` por rol (10 roles, fallback `core/roles.yaml`) y `prompt_addenda`
  opcional por rol (solo 5 agentes instalados, paths bajo `opencode/`; `deep`
  sin addenda, `batch` 4, `multi-session` 1 orquestador).
- `src/config/profiles.ts` — `HARNESS_PROFILE_IDS` `deep`/`batch`/`multi-session`,
  `PROMPT_ADDENDA_ROLE_KEYS` (5 roles instalados), validación de IDs y
  normalización de paths de addenda (rechaza absolutos/`..`/NUL/backslash/
  trailing slash/`opencode/`/escape).
- `src/config/opencode-install.ts` — instalador V2 idempotente con JSONC,
  proyección de modelos del perfil activo y de cada `prompt_addenda` solo a su
  agente homónimo, rechazo de IDs viejos/campo legacy/rutas/archivos inválidos,
  permisos endurecidos, backup externo y escritura atómica durable.
- `src/config/{management,validation,diff,args}.ts` — CLI de config:
  lectura/validación estructural (refs configured + discovered-only de lock
  válido; sin warnings de combinación ni de lock; `profiles.yaml` exige
  `deep`/`batch`/`multi-session`, valida `prompt_addenda` y rechaza
  `orchestrator_prompt_addendum` con hint de migración; `active` inválido
  informa `expected deep, batch, multi-session`), edición quirúrgica YAML,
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
  teclas salvo `q`/Ctrl-C, ambas salen); Profiles (`Profiles (3)`) lista
  `deep`/`batch`/`multi-session` y edita
  solo `active`/modelos, sin editar `prompt_addenda` (`ProfileEntry` sin campo
  addendum, dev-0095).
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
  `0086-evaluator-audit-fixes.md`..`0092-dead-code-cleanup.md`,
  `0093-docs-audit-closure.md`, `0094-profile-rename.md`,
  `0095-prompt-addenda.md`, `0096-batch-prompts.md`,
  `0097-docs-deep-batch.md`, `0098-reaudit-fixes.md`,
  `0099-multi-session-profile.md`, `0100-multi-session-prompt.md` y
  `0101-docs-multi-session.md`;
  `dev/probes/0046-native-alh-smoke.md`;
  `dev/probes/0067-orchestrator-shell-context.md`.
- `tests/` — 602 tests en 23 archivos (9323 expect calls; incluye
  `tests/config-cli.test.ts`, `tests/config-tui.test.ts`,
  `tests/config-backups.test.ts`, `tests/config-validation.test.ts`,
  `tests/config-yaml-edge.test.ts`, `tests/models-lock.test.ts`,
  `tests/model-discovery.test.ts`, `tests/model-discovery-http.test.ts`,
  `tests/config-refresh-models.test.ts`, `tests/tui-robustness.test.ts`,
  `tests/opencode-install.test.ts` (incluye deep/batch/multi-session,
  prompt_addenda, contenido batch y addendum multi-session),
  `tests/gate-seal-v2.test.ts`,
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
  `changed:false`. **No se ejecutó una instalación real después de
  D-35..D-40 ni en la auditoría**; el dry-run de 2026-12-29 con el
  seed viejo `sequential` (`changed:false`) fue histórico, previo a la
  auditoría y a D-38. Después de D-38/D-40 (`deep`/`batch`/`multi-session`,
  `prompt_addenda` y prompts/addenda batch/multi-session) la config real
  necesita reinstalación explícita (no
  realizada), con confirmación explícita, sesión nueva y recarga manual del
  modelo local; ojo con los defaults que apuntan a modelos locales
  (Strata 1m/p4-256k) y con la RAM si se usan. Versión local: `core/profiles.yaml`
  migrado con `active: batch` y modelos preservados más `multi-session`
  agregado (default versionado `deep`); `core/models.yaml` local intacto.
  **Límites de `multi-session` (D-40):** perfil global para la config de
  OpenCode (sin selección por sesión/proyecto ni convivencia con `deep` 1M en
  la misma GPU); el harness no cuenta ni limita 4 sesiones ni valida
  aislamiento de proyectos (convención operativa: 2–3 sesiones activas
  recomendadas, 4.º slot headroom, proyectos/worktrees distintos, nunca dos
  sesiones sobre el mismo working tree); no agrega FSM/estado/locks
  cross-sesión/scheduler. El perfil es para concurrencia del desarrollador, no
  throughput; los flags del engine `p4-256k` quedan sin cambios (hallazgos del
  informe local 2026-12-29 en §5/D-40).
- **Residual de auditoría (dev-0086..dev-0093):** el evaluador real en Docker
  sigue sin verificarse, sobre todo el camino root + `--cap-drop ALL` +
  SETUID/SETGID/CHOWN con ownership post-order y hidden-source permissions
  (tests directos/fake solamente); la TUI/parser OSC/escapes acotados está
  cubierta por tests de app/parser, no por PTY automatizado exhaustivo ni
  todas las variantes de teclado/SO; n-3 (lock sin `owner.json`) fue corregido
  en dev-0098/D-39 (identidad de directorio/owner, prioridad de ticket y
  release seguro, test concurrente de reclamo stale + stress). En dev-0086..dev-0093
  no se modificaron los archivos locales del usuario; en el cierre D-38 se migró
  intencionalmente solo `core/profiles.yaml` local preservando `active: batch` y
  modelos (`core/models.yaml` local quedó intacto); en D-40 se agregó
  `multi-session` preservando `active: batch` y el sha256 de `core/models.yaml`.
  No se cargó ningún modelo
  local/pesado; no hubo probes reales de red/providers/modelos ni
  `install-open-code` real.
- **Medición de context discipline pendiente:** el protocolo quedó en
  `dev/probes/0067-orchestrator-shell-context.md`; los prompts de dev-0065..dev-0068
  están instalados en la config real (2026-12-28), pero los cambios de prompts/
  perfiles de D-38/D-40 (deep/batch/multi-session, addenda batch/multi-session)
  **no** se instalaron aún; la
  comparación real antes/después (share de salidas `shell` en contexto y
  calidad: gate/verifier/repairs) requiere abrir sesiones nuevas comparables.
  El paralelismo seguro de builders sólo aplica con allowed paths disjuntos,
  sin estado/recursos compartidos ni dependencias; ante duda, serializar.
- El smoke nativo (previo a la remediación) no cubrió clarify/`question`,
  land/publish ni invocación directa de la CLI `alh` por el orquestador; la
  CLI está cubierta por tests. Hace falta re-smoke tras dev-0060/0061/0063,
  dev-0065..dev-0068, la remediación final dev-0086..dev-0093 y D-38/D-40
  (dev-0094..dev-0101).
- Modelo GPU-only: en `deep`/`batch` correr un worker por sesión; cuidado con
  memoria local. En `multi-session` cada sesión mantiene un solo subagente
  local activo, pero puede haber 2–3 sesiones (recomendado) compartiendo los 4
  slots `p4-256k` en proyectos/worktrees distintos; no asumir capacidad
  exclusiva ni mezclar `deep` 1M con `p4-256k` en la misma GPU.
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
  para el gate es futuro. Editar `roles.yaml`/`profiles.yaml` (incluido
  `prompt_addenda`) no reescribe agentes instalados hasta reinstalar
  `install-open-code`; el perfil default versionado es `deep` y el checkout
  local quedó con `active: batch` preservando modelos y con `multi-session`
  agregado; la TUI no edita addenda.
- TUI requiere TTY; sin TTY falla exit 1 sin escape. La edición de Models usa
  solo selectores; preview aplica con CAS sobre `beforeSha256` y rechaza
  archivos cambiados sin write/backup; señales/parser/windowing/render se
  cubren por tests de app/fake-stream y smokes PTY manuales limitados, no por
  PTY automatizado exhaustivo. Roles es read-only (no hay ciclo de tier ni
  edición de roles en la TUI); tier faltante/vacío muestra `(none)` (nunca
  `lead`) y un tier inválido almacenado se muestra crudo en la lista. Profiles
  (`Profiles (3)`) lista `deep`/`batch`/`multi-session` y edita solo
  `active`/modelos (sin campo/edición de addenda; el campo `addendum` fue
  eliminado en dev-0095). Pending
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

---

## 9. Plan aprobado (2026-12-29): perfiles `deep`/`batch` (dev-0094..dev-0097)

**Estado:** **plan ejecutado/mergeado (2026-12-29); se conserva como registro.**
dev-0094 `ab5e724`, dev-0095 `2e7fb6b` y dev-0096 `c2bdb3e` están mergeados; el
cierre documental dev-0097/D-38 queda pendiente de commit al redactar. Baseline
del plan: `c76dac3` (D-37). El `core/profiles.yaml` local se migró preservando
`active: batch` y sus modelos; `core/models.yaml` local quedó intacto.
*Nota histórica:* las menciones de dos perfiles (`deep`/`batch`) y mensajes
`deep`/`batch` en §9 describen el estado de dev-0094..dev-0098; D-40 agrega el
tercer perfil `multi-session` y extiende los mensajes a
`expected deep, batch, multi-session` / `deep, batch, or multi-session`.

### 9.1 Confirmaciones del usuario y ajustes cerrados

- **Rename:** `sequential` → **`deep`** y `parallel` → **`batch`** (IDs
  canónicos; sin aliases permanentes; rechazar nombres viejos con error claro).
- **`core/profiles.yaml` local:** OK para migrarlo al mergear preservando la
  elección local `active: parallel` → `active: batch` y sus modelos. El
  versionado queda con default `active: deep`; no tocar `core/models.yaml`.
- **`deep`:** igual que `sequential` hoy: prompts base + modelos 1M, sin
  addendum nuevo por ahora.
- **Sin maquinaria nueva de estado/FSM:** todo vive en prompts/addenda +
  validación/proyección del instalador + `alh gate run`/`alh gate verify`.
- **Ajustes específicos del usuario (obligatorios):**
  1. `prompt_addenda` acepta únicamente las claves de los **5 agentes
     instalados**: `orchestrator`, `builder`, `verifier`, `researcher`,
     `architect`. Cualquier otra clave se rechaza aunque sea un rol del
     catálogo (`builder-cleanup`, `verifier-security`, etc.).
  2. Rechazar explícitamente el campo legacy `orchestrator_prompt_addendum`
     en `validation.ts` con un error claro que indique migrar a
     `prompt_addenda` (no ignorarlo en silencio).
  3. Validar paths de addenda bajo `opencode/`: rechazar directorios
     (`"opencode/"` o paths terminados en `/`), rutas absolutas, `..`, NUL y
     escapes; exigir archivo relativo existente y no vacío.
  4. Los ajustes en `core/opencode/orchestrator.md` y
     `core/opencode/builder.md` deben **eliminar contradicciones directas** con
     batch (no depender solo de un “override” al final del addendum): un
     modelo chico no debe leer “corré siempre los checks completos” al inicio y
     lo contrario al final. El addendum batch igualmente declara precedencia.
  5. Los 4 addenda batch deben ser **cortos y directos** (bullets concretos,
     sin relleno) para no inflar el system prompt en slots de 256k:
     `batch-orchestrator.md`, `batch-builder.md`, `batch-verifier.md`,
     `batch-researcher.md`.
  6. `batch-builder.md` debe decir explícitamente: solo tests focalizados del
     área + typecheck barato si es barato **ignorando errores de tipo en
     archivos fuera de su ámbito**, y **sin** correr la suite completa.
  7. `batch-orchestrator.md` debe decir explícitamente que al invocar
     `alh-verifier` al cierre del lote le pase el resumen
     **tarea → archivos tocados** junto con el **sello/log del gate**.
  8. En Slice 4, verificar el número de decisión correlativo vigente antes de
     escribir `docs/OPEN-DECISIONS.md`: **D-37 ya está usado** por la
     auditoría, así que el siguiente es **D-38** (confirmar al momento de
     escribir por si cambió).

### 9.2 Reglas que deben quedar en batch (contenido de los addenda)

- **Orquestador batch:**
  - investigar una sola vez: si varias tareas comparten entendimiento, un
    `alh-researcher` primero y briefs quirúrgicos con archivos exactos,
    funciones/líneas clave, firmas a respetar, tests a preservar, tests nuevos
    a implementar y criterio de aceptación; cada builder arranca con contexto
    mínimo y no explora el repo por su cuenta;
  - tamaño justo: cada tarea entra cómoda en 256k; incluir cambio + sus propios
    tests en la misma tarea (nunca separar código y tests en workers distintos);
    agrupar 2–3 arreglos muy chicos sobre exactamente los mismos archivos en
    una lista corta para un mismo builder;
  - paralelismo por lotes: agrupar tareas independientes con paths disjuntos y
    sin estado mutable compartido; 1–2 cambios chicos, solapamiento o
    dependencia → correr en serie (batch habilita lotes, no obliga);
  - a cada builder del lote: tests focalizados del área (segundos), sin suite
    completa;
  - cierre de lote: revisar diffs combinados, correr **una sola vez**
    `alh gate run` completo (suite entera + typecheck), luego `alh-verifier`
    sobre el lote integrado pasándole mapa **tarea → archivos** + **sello/log
    del gate**;
  - si el gate falla: identificar qué tarea rompió y despachar **un único fix
    puntual**, no rehacer el lote; luego re-gate/verificación.
- **Builder batch:**
  - TDD: si falta test o se agrega lógica, escribir tests suficientes (RED
    primero, implementación GREEN después);
  - no explorar fuera de alcance: solo archivos indicados y dependencias
    directas inmediatas;
  - chequeo liviano obligatorio: tests focalizados del área + typecheck barato
    ignorando errores de tipo en archivos fuera del ámbito; **nunca** suite
    completa (el gate corre al cierre del lote);
  - handoff corto y estructurado: qué cambió, test focalizado corrido, docs
    updated/not required, dudas o bloqueos.
- **Verifier batch:**
  - verificar el lote integrado contra el sello con `alh gate verify`;
  - revisar contradicciones/interacciones entre cambios de distintos workers;
  - validar documentación afectada; usar el mapa tarea→archivos y el sello/log
    provistos; mantener verdict/findings/handoff existentes.
- **Researcher batch:**
  - devolver un paquete listo para briefs quirúrgicos: archivos/líneas,
    funciones/firmas, tests a preservar/agregar, restricciones y dudas.

### 9.3 Slices

Cada slice se implementa en worktree aislado, delegado a un subagente, con gate
`python3 core/schemas/validate.py && bun test && bun run typecheck` vía
`alh gate run`, commit convencional, verificación de sello `alh gate verify` y
merge; sin probes reales de red/modelos ni `install-open-code` real.

#### dev-0094 — Rename `sequential`/`parallel` → `deep`/`batch` — ✅ COMPLETADO (`ab5e724`, 2026-12-29)

- **Código/CLI/TUI:** `src/config/profiles.ts` (`HARNESS_PROFILE_IDS`,
  `isHarnessProfileId`), `validation.ts`, `opencode-install.ts`,
  `management.ts`, `cli/config.ts`, `cli/usage.ts`; `tui/app.ts` hereda IDs.
  Mensajes de error/usage dicen `deep`/`batch`; rechazar IDs viejos.
- **Config/prompts:** `core/profiles.yaml` versionado (keys y `active: deep`),
  `tests/fixtures/core/profiles.yaml`, renombrar
  `core/opencode/profiles/parallel-orchestrator.md` →
  `batch-orchestrator.md` y actualizar referencia.
- **Tests:** actualizar fixtures/literales de perfiles en
  `tests/opencode-install.test.ts`, `config-cli`, `config-validation`,
  `config-tui`, `config-yaml-edge`, `tui-robustness`; agregar casos de rechazo
  de `sequential`/`parallel` y de IDs nuevos válidos.
- **Cuidado:** no renombrar los campos de inferencia local `parallel: 1/4` de
  `core/policies/profiles.yaml` ni sus fixtures; no tocar aún
  `core/models.yaml`; el `core/profiles.yaml` local del usuario se migra al
  mergear preservando `active: batch` y modelos (aprobado).
- **Aceptación:** ningún ID de perfil harness viejo en código/fixtures/docs
  actuales; `config profiles`/TUI muestran `deep`/`batch`; suite y validator
  verdes.
- **Resultado:** `ab5e724` mergeado con gate aprobado, sello verificado y ledger
  `done`; IDs `sequential`/`parallel` rechazados en código/validación/
  instalador/CLI/management/TUI y solo permanecen como tests de rechazo o
  historia; `core/profiles.yaml` versionado con `active: deep`; los campos de
  inferencia local `parallel: 1/4` de `core/policies/profiles.yaml` quedaron
  intactos; los tests de suite/validator finales verdes (ver cierre dev-0097).

#### dev-0095 — `prompt_addenda` por rol + validación + proyección — ✅ COMPLETADO (`2e7fb6b`, 2026-12-29)

- **Schema/config:** reemplazar `orchestrator_prompt_addendum` por
  `prompt_addenda` (mapa rol→path relativo bajo `opencode/`) en
  `core/profiles.yaml`; `batch` declara los 4 addenda; `deep` no declara
  addenda.
- **Validación (`src/config/validation.ts`):** claves permitidas solo
  `orchestrator`, `builder`, `verifier`, `researcher`, `architect`; rechazar
  cualquier otra (incluidos roles del catálogo sin agente); rechazar legacy
  `orchestrator_prompt_addendum` con mensaje que indique migrar a
  `prompt_addenda`; path validation con las reglas de §9.1.3 (archivo
  existente/non-empty, sin trailing slash/directorios, absolutos, `..`, NUL).
- **Instalador (`src/config/opencode-install.ts`):** leer mapa y appendear
  cada addendum al `system` del agente `alh-*` correspondiente; `deep` queda
  solo con prompt base; fail-closed en claves/archivos inválidos.
- **TUI/CLI:** adaptar `ProfileEntry`/datos si corresponde (el campo
  `addendum` actual es de solo lectura y no se edita); no romper edición de
  modelos/active.
- **Tests:** proyección de `deep` sin addenda y `batch` con cada addendum solo
  en su agente; idempotencia; claves desconocidas/roles de catálogo, legacy
  key, path inválido/directorio/absoluto/`..`/NUL, archivo faltante/vacío;
  actualizar `writeCustomProfiles` y fixtures.
- **Resultado:** `2e7fb6b` mergeado con gate aprobado, sello verificado y ledger
  `done`; `prompt_addenda` implementado con rechazo de claves fuera de los 5
  agentes instalados, rechazo legacy con hint de migración, validación de
  paths/archivos (incluidos backslash/trailing slash/directorios/`opencode/`
  mismo), proyección solo al agente homónimo y tests de todos los casos;
  `ProfileEntry` de la TUI eliminó el campo `addendum` sin editar addenda;
  `deep` sin addenda y `batch` con los 4.

#### dev-0096 — Diseño de prompts batch y compatibilidad con base — ✅ COMPLETADO (`c2bdb3e`, 2026-12-29)

- Crear/renombrar los 4 archivos cortos:
  `core/opencode/profiles/batch-orchestrator.md`,
  `batch-builder.md`, `batch-verifier.md`, `batch-researcher.md` con las
  reglas de §9.2 y los ajustes §9.1.4–7.
- Ajustar **directamente** los prompts base para eliminar contradicciones:
  - `core/opencode/orchestrator.md`: la cadencia de checks (por tarea en deep
    vs un gate al cierre del lote en batch) depende del perfil/addendum; no
    afirmar chequeo completo después de cada builder de forma incondicional.
  - `core/opencode/builder.md`: “tests focalizados + checks requeridos por el
    padre/perfil”; en batch el addendum difiere la suite completa al gate del
    lote; quitar la exigencia incondicional de full checks.
  - Mantener intactas las secciones de seguridad/input no confiable/tool
    selection/context discipline/docs/evidencia; no duplicar reglas base en
    los addenda.
- **Tests:** asserts de proyección y de contenido clave de los 4 addenda +
  base prompts sin contradicción; verificar que `batch-orchestrator` incluye
  research-once/briefs quirúrgicos, tamaño/agrupación, criterio de no
  paralelizar, un solo gate, mapa tarea→archivos + sello/log al verifier, y
  fix puntual; `batch-builder` incluye TDD, alcance, typecheck ignorando
  errores ajenos y no full suite; `batch-verifier` incluye `alh gate verify`,
  contradicciones entre workers y docs; `batch-researcher` incluye paquete
  implementable. Evitar tests excesivamente frágiles por texto literal.
- **Resultado:** `c2bdb3e` mergeado con gate aprobado, sello verificado y ledger
  `done`; los 4 addenda batch cortos escritos con todas las reglas de §9.2 y
  ajustes §9.1.4–7; prompts base de orquestador/builder alineados para seguir
  el perfil/addendum activo sin contradicción (secciones de seguridad/input no
  confiable/tool selection/context/docs/evidencia preservadas); tests de
  proyección/contenido agregados en `tests/opencode-install.test.ts`; sin FSM/
  estado nuevo.

#### dev-0097 — Cierre documental y migración — ✅ COMPLETADO (docs-only; commit pendiente al redactar, 2026-12-29)

- **D-38 y documentación:** se confirmó D-37 como último número y se agregó
  **D-38** en `docs/OPEN-DECISIONS.md` (rename, `prompt_addenda` por rol,
  reglas batch, addenda cortos, sin FSM nuevo; D-35/D-37 con notas históricas
  de nombres/estado local reemplazados por D-38). Se actualizaron
  `README.md`, `docs/NEXT-SESSION.md`, `docs/tui-spec.md`, `dev/README.md`,
  `core/README.md` y `docs/benchmark-protocol.md`; `core/policies/README.md`
  no tenía nombres de perfiles de harness y quedó sin cambios. Se creó
  `dev/tasks/0097-docs-deep-batch.md` (briefs 0094..0096 ya existían); se
  distinguieron referencias históricas de las actuales y se auditó el remanente
  de `sequential`/`parallel-orchestrator`/`orchestrator_prompt_addendum`
  (solo historia/decisión/rechazo legacy/inferencia local/unrelated).
- **Verificación final (árbol final antes del cierre documental):** en worktree
  `bun test` 590 pass / 0 fail / 9057 expect() calls / 23 archivos; `bun run
  typecheck` limpio; `python3 core/schemas/validate.py` 7 valid, 5 invalid, 0
  unexpected, 12 total (builtin-subset, `jsonschema` Python ausente);
  `alh config validate --core core` `ok:true`, 0 findings; dry-run
  `alh config install-open-code --dry-run --no-backup --config
  /tmp/opencode/dev-0097-dryrun.json --core core` reportó `changed:true`/
  `createdConfig:true` para target inexistente y **no escribió** el archivo;
  `git diff --check` limpio. En main se migró `core/profiles.yaml` local
  preservando `active: batch` y sus modelos (solo esa línea difiere del
  versionado `active: deep`) y `core/models.yaml` local quedó intacto (sha256
  `a34b770407892a2d3ff440cc9f8dd48532181c3167561a81baef6a5b404d17d4`).
- **No ejecutado:** sin probes reales de providers/modelos/red, sin Docker
  real y sin instalación real de `~/.config/opencode/opencode.json`; la última
  aplicación real sigue siendo 2026-12-28 (+ dry-run histórico 2026-12-29 con
  seed `sequential`, `changed:false`). D-38 requiere confirmación explícita,
  sesión nueva y recarga manual del modelo local para aplicar `deep`/`batch` y
  los prompts/addenda; `default_agent` sigue `gentle-orchestrator`. TODOs
  abiertos sin cambios.
- **Nota post-cierre (dev-0098/D-39, 2026-12-29):** una re-auditoría encontró
  y dev-0098 corrigió la race de `ProjectLock` (bloqueante), 2 minors y 1 nit;
  ver D-39 y `dev/tasks/0098-reaudit-fixes.md`. Suite histórica al cerrar
  dev-0098 (histórico, superada por D-40): 592 tests / 0 fallos / 9075 expect
  calls / 23 archivos (actual: 602/9323/23).

### 9.4 Archivos afectados (resultado)

- Código: `src/config/{profiles,validation,opencode-install,management}.ts`,
  `src/cli/{config,usage}.ts`, `src/config/tui/app.ts` (eliminó el campo
  addendum).
- Config/prompts: `core/profiles.yaml`,
  `core/opencode/profiles/{batch-orchestrator,batch-builder,batch-verifier,batch-researcher}.md`,
  `core/opencode/{orchestrator,builder}.md`.
- Tests/fixtures: `tests/fixtures/core/profiles.yaml`,
  `tests/opencode-install.test.ts`, `tests/config-cli.test.ts`,
  `tests/config-validation.test.ts`, `tests/config-tui.test.ts`,
  `tests/config-yaml-edge.test.ts`, `tests/tui-robustness.test.ts`.
- Docs: `docs/OPEN-DECISIONS.md`, `docs/NEXT-SESSION.md`, `docs/tui-spec.md`,
  `docs/benchmark-protocol.md`, `README.md`, `dev/README.md`, `core/README.md`,
  `dev/tasks/0094-profile-rename.md`..`0097-docs-deep-batch.md`;
  `core/policies/README.md` sin cambios (solo documenta inferencia local).

---

## 10. Plan ejecutado (2026-12-29): tercer perfil `multi-session` (dev-0099..dev-0101)

**Estado:** **plan ejecutado/mergeado (2026-12-29); se conserva como registro.**
Baseline `2c44431` (dev-0098/D-39). dev-0099 `f2d304b` y dev-0100 `154ac6e`
están mergeados; el cierre documental dev-0101/D-40 es docs-only (commit
pendiente al redactar). El `core/profiles.yaml` versionado conserva
`active: deep`; el checkout principal local se migró agregando
`core/profiles.yaml` `multi-session` y preservando `active: batch` y sus
modelos; `core/models.yaml` local quedó intacto (sha256
`a34b770407892a2d3ff440cc9f8dd48532181c3167561a81baef6a5b404d17d4`). Sin
instalación real de `~/.config/opencode/opencode.json` después de D-35..D-40.

### 10.1 Objetivo y encuadre

Agregar un tercer perfil fijo de harness, **`multi-session`**, para
trabajar en **hasta 4 sesiones OpenCode independientes sobre proyectos
distintos** compartiendo el engine local `p4-256k` (4 slots, 256k), con
trabajo **estrictamente secuencial dentro de cada sesión**.

- **No es un perfil de throughput.** El informe local de experimentos
  (`~/Escritorio/Informe-experimentos-Qwen4-Strata-2026-12-29.md`)
  confirma que la config `p4-256k` original (4 slots, 256k, spec 3, `--mtp on`,
  `--batch-mtp off`, `--kv-resident 32768`, expert cache auto, prefill 4096,
  vram reserve 512, vision on, effort high) es el mejor throughput puro:
  ~180 t/s ponderado; solo MTP mediano ~197–223 t/s; 2 concurrentes
  ~148–150 t/s agregados (~74–75 t/s por sesión); 3 concurrentes ~189–190 t/s
  agregados (~63 t/s por sesión); 4 slots sintético pico ~222 t/s pero ~55–70
  t/s por sesión. `--batch-mtp` cuesta 10–20% con K≥2; `--kv-resident 32768`
  es el default correcto (48k/64k dentro del ruido, 128k claramente peor; no
  libera RAM pinned); 3@324k (~3–5% throughput por +26% contexto) es válido
  pero **no adoptado**; 2@512k se descarta (thrashing de conversation-cache en
  K=3). El valor de este perfil es **paralelizar el tiempo del
  desarrollador** (revisar diffs, responder `question`, decidir próximos pasos
  mientras otra sesión avanza), no multiplicar tokens/s; los flags del engine
  local quedan sin cambios.
- **Semántica de los tres perfiles:**
  - `deep`: igual que hoy — modelos 1M, prompts base, sin addenda; sesión
    única/secuencial.
  - `batch`: igual que hoy — workers `p4-256k` + 4 addenda batch para lotes
    paralelos **dentro** de un proyecto/sesión con gates por lote.
  - `multi-session`: modelos de workers `p4-256k` igual que `batch`, pero
    **sin los addenda batch**; un addendum corto de orquestador impone una
    sola tarea/subagente activo por sesión y advierte que otras sesiones
    comparten los 4 slots y pueden estar en otros proyectos. Cada sesión
    conserva la cadencia base de checks/verificación (no hay gate por lote
    batch).
- **Modelos de `multi-session`:** mismo mapeo que `batch`:
  - `builder`, `verifier`, `researcher`, `builder-cleanup`,
    `builder-test-author` → `strata/strata-qwen4-256k-p4`.
  - `orchestrator`, `architect`, `verifier-structural`,
    `verifier-security`, `verifier-plan-review` →
    `opencode-go/deepseek-v4.1-flash`.
- **Límites explícitos (no se finge enforcement que no existe):**
  - El perfil es **global** para la config de OpenCode (instalador proyecta
    los 5 agentes `alh-*`); no hay selección de perfil por sesión/proyecto ni
    convivencia de `deep` 1M con `p4-256k` en la misma GPU. Para cambiar de
    modo se usa `alh config set-profile ...` + reinstalar/provisionar y abrir
    sesión nueva.
  - El harness **no** cuenta ni limita sesiones globalmente ni valida que los
    proyectos sean distintos; es una convención operativa. El engine
    `p4-256k` tiene 4 slots; con un solo subagente local activo por sesión, 4
    sesiones pueden ocupar los 4 slots (2–3 activas es el punto recomendado;
    el 4.º slot es headroom). Si hay más demanda, el engine encola.
  - Sesiones en el **mismo proyecto/worktree** siguen sin ser seguras para
    escritura concurrente; exigir proyectos o worktrees disjuntos.
  - No se agrega FSM, estado de sesiones, locks cross-sesión ni scheduler; el
    perfil vive en `core/profiles.yaml` + un addendum corto + proyección del
    instalador y la validación/CLI/TUI existentes.

### 10.2 Decisiones y supuestos cerrados (resultado)

1. **Nombre:** `multi-session` como ID canónico de perfil (con guion, sin
   aliases). Alternativas como `sessions`/`session-pool` descartadas. ✅
2. **Addenda:** `multi-session` declara solo
   `prompt_addenda.orchestrator: opencode/profiles/multi-session-orchestrator.md`;
   `builder`/`verifier`/`researcher` usan los prompts base (sin addenda batch).
   `deep` sigue sin addenda; `batch` conserva sus 4. ✅
3. **Contenido del addendum de orquestador (corto, bullets):** ✅ implementado
   en `core/opencode/profiles/multi-session-orchestrator.md`:
   - precedencia sobre las reglas de delegación/paralelismo base en esta sesión;
   - trabajo estrictamente secuencial: como máximo un subagente/agente local
     activo por vez, nunca builders/agentes locales en paralelo dentro de una
     sesión;
   - otras sesiones/proyectos pueden usar los mismos 4 slots `p4-256k`, no
     asumir capacidad exclusiva; mantener tareas acotadas y terminar
     verificación/gate antes de pasar a la siguiente tarea de la sesión;
   - solo proyectos o worktrees distintos entre sesiones; nunca dos sesiones
     sobre el mismo working tree;
   - seguir la cadencia de checks del prompt base (no aplicar el gate único por
     lote de `batch`).
4. **Compatibilidad mínima de prompts base:** no hizo falta ajustar
   `core/opencode/orchestrator.md`; el addendum declara precedencia y los tests
   de prompts/seguridad existentes quedaron intactos. ✅
5. **Validación:** `HARNESS_PROFILE_IDS` quedó en `["deep", "batch",
   "multi-session"]`; `core/profiles.yaml` y el fixture definen los tres
   perfiles obligatorios; mensajes de error/CLI/usage listan los tres IDs
   (`expected deep, batch, multi-session` en validación; `deep, batch, or
   multi-session` en instalador/CLI/management) y los IDs viejos
   `sequential`/`parallel` siguen rechazados. ✅
6. **Default y locales:** el default versionado sigue `active: deep`; el
   `core/profiles.yaml` local se migró agregando `multi-session` y preservando
   `active: batch` y sus modelos; para probar el perfil nuevo se corre
   explícitamente `alh config set-profile multi-session` (y luego
   `install-open-code` + sesión nueva + recarga local manual), sin cambiar el
   `active` local automáticamente. No se tocaron `core/models.yaml`,
   `core/roles.yaml`, `core/policies/profiles.yaml` ni `core/models.lock`. ✅
7. **Decisión:** se confirmó D-39 como última y D-40 libre; **D-40** está en
   `docs/OPEN-DECISIONS.md`. ✅

### 10.3 Slices

Cada slice en worktree aislado (subagente), con gate
`python3 core/schemas/validate.py && bun test && bun run typecheck` vía
`alh gate run`, commit convencional, `gate verify`, ledger `finish done` y
merge fast-forward; sin probes reales de red/modelos/Docker ni
`install-open-code` real contra `~/.config/opencode`.

#### dev-0099 — Perfil `multi-session`: ID, config, validación, CLI/TUI e instalador — ✅ COMPLETADO (`f2d304b`, 2026-12-29)

- `src/config/profiles.ts`: `HARNESS_PROFILE_IDS`/`isHarnessProfileId` con
  `multi-session`; helpers/mensajes si corresponde.
- Errores/usage/CLI/management (`validation.ts`, `opencode-install.ts`,
  `management.ts`, `src/cli/config.ts`, `src/cli/usage.ts`): IDs y mensajes
  esperados con los tres perfiles; `set-profile`/`set-profile-model` aceptan
  `multi-session` y siguen rechazando IDs viejos/desconocidos.
- `core/profiles.yaml`: agregar perfil `multi-session` con el mapeo de
  modelos de `batch` (sin `prompt_addenda` todavía en este slice); `deep` y
  `batch` sin cambios. Mantener default `active: deep`.
- `tests/fixtures/core/profiles.yaml`: agregar el tercer perfil con el mismo
  mapeo (sin addenda).
- Tests: actualizar expectativas de listas/keys/`Profiles (3)`/mensajes en
  `tests/config-cli.test.ts`, `config-validation.test.ts`,
  `config-tui.test.ts`, `config-yaml-edge.test.ts`, `tui-robustness.test.ts`,
  `opencode-install.test.ts` (helper `writeCustomProfiles` y fixtures con 3
  perfiles), añadir casos que validan selección/modelos de `multi-session`
  y rechazo de IDs desconocidos/viejos.
- `dev/tasks/0099-multi-session-profile.md` (brief).
- Aceptación: `config validate --core core` ok; `config profiles`/TUI listan
  los tres; `multi-session` instala modelos p4-256k/cloud igual que
  `batch`; suite/typecheck/validator verdes.
- **Resultado:** `f2d304b` mergeado con gate aprobado, sello verificado y
  ledger `done`; `Profiles (3)` en TUI; `multi-session` seleccionable y con
  mismo mapeo que `batch`; sin `prompt_addenda` en este slice; rechazo de IDs
  viejos/desconocidos y validaciones verdes.

#### dev-0100 — Addendum `multi-session-orchestrator.md` y proyección — ✅ COMPLETADO (`154ac6e`, 2026-12-29)

- Crear `core/opencode/profiles/multi-session-orchestrator.md` corto
  (~60–120 palabras) con las reglas de §10.2.3.
- `core/profiles.yaml`: agregar `prompt_addenda.orchestrator:
  opencode/profiles/multi-session-orchestrator.md` solo a
  `multi-session` (el archivo existe y valida; `deep` sin addenda,
  `batch` conserva los 4).
- Ajuste mínimo de `core/opencode/orchestrator.md` si es necesario para que
  la delegación base reconozca la restricción del perfil sin contradicción
  directa; mantener frases existentes de tests y secciones de seguridad.
- Tests en `tests/opencode-install.test.ts` y `config-validation.test.ts`:
  proyección de `multi-session` solo al orquestador (builder/verifier/
  researcher/architect quedan con prompt base); contenido clave del addendum
  (secuencial/un subagente activo, sin builders paralelos intra-sesión, slots
  compartidos por otras sesiones/proyectos, proyectos/worktrees distintos);
  addendum corto; `batch` y `deep` sin regresiones; validación de path/archivo
  y rechazo legacy siguen aplicando.
- `dev/tasks/0100-multi-session-prompt.md` (brief).
- Aceptación: `buildAlhAgents` con `multi-session` appendea solo el
  addendum de orquestador; tests de proyección/contención y prompts base
  verdes.
- **Resultado:** `154ac6e` mergeado con gate aprobado, sello verificado y
  ledger `done`; addendum corto creado y proyectado solo a `alh-orchestrator`
  (los otros cuatro agentes quedan base-only); `orchestrator.md` base sin
  cambios; tests de proyección/contención/instalación e idempotencia verdes;
  `deep`/`batch` sin regresiones.

#### dev-0101 — Cierre documental, D-40 y verificación final — ✅ COMPLETADO (docs-only; commit pendiente al redactar, 2026-12-29)

- Agregar **D-40** en `docs/OPEN-DECISIONS.md` (verificar D-39 como última y
  D-40 libre): tres perfiles fijos (`deep`/`batch`/`multi-session`),
  semántica y límites de `multi-session` (p4-256k workers, secuencial por
  sesión, hasta 4 slots compartidos entre proyectos, perfil global sin
  enforcement de sesiones/proyectos, 2–3 sesiones recomendadas, sin FSM/locks/
  scheduler nuevos), addendum único de orquestador, sin cambios de
  `core/models.yaml`/`policies/profiles.yaml`, y mapa de commits.
- Actualizar `README.md`, `docs/NEXT-SESSION.md` (pasar §10 a ejecutado,
  actualizar estado actual, perfiles, archivos, pendientes, tests reales y
  riesgos), `docs/tui-spec.md` (lista de 3 perfiles, validación/instalador,
  límites), `dev/README.md`, `core/README.md`, `docs/benchmark-protocol.md`
  donde corresponda. Registrar en §5/D-40 los hallazgos operativos del informe
  de experimentos (p4-256k original óptimo, `batch-mtp` off, `--kv-resident
  32768`, 3@324k alternativa no adoptada, 2–3 sesiones recomendadas) sin
  cambiar la config local del engine. Nota: `core/policies/README.md` solo
  documenta inferencia local y no necesita cambios salvo que se agregue una
  mención de que `p4-256k` es el worker de `batch`/`multi-session`.
- Crear `dev/tasks/0101-docs-multi-session.md`; verificar briefs
  0099..0101 y contar tests reales del árbol final.
- Verificación final en worktree: `bun test`, `bun run typecheck`,
  `python3 core/schemas/validate.py`, `alh config validate --core core`;
  instalador con target temporal y `--dry-run` para una config con
  `active: multi-session` (probar que proyecta addendum solo al
  orquestador y conserva `default_agent`), sin tocar la config real.
- En main al mergear: migrar `core/profiles.yaml` local preservando
  `active: batch` y modelos (agregando el bloque nuevo), no tocar
  `core/models.yaml`; verificar `bun test`, `typecheck`, schema, `config
  validate --core core`, `config profiles` con tres perfiles y que los archivos
  locales siguen intactos (hash de `core/models.yaml`).
- No ejecutar instalación real de `~/.config/opencode/opencode.json` sin
  confirmación explícita; recordar sesión nueva y recarga manual del modelo
  local.
- **Resultado:** docs actualizados (`docs/OPEN-DECISIONS.md` con D-40,
  `docs/NEXT-SESSION.md`, `docs/tui-spec.md`, `docs/benchmark-protocol.md`,
  `README.md`, `core/README.md`, `dev/README.md`,
  `core/policies/README.md`), brief `dev/tasks/0101-docs-multi-session.md`
  presente; verificación final: `bun test` 602 pass / 0 fail / 9323 expect()
  calls / 23 archivos; `bun run typecheck` limpio; `python3
  core/schemas/validate.py` 7 valid / 5 invalid / 0 unexpected / 12 total;
  `bun src/cli.ts config validate --core core` `ok:true`, findings `[]`;
  instalador temporal con `active: multi-session` (`--dry-run` sin escribir,
  escritura real `--no-backup` solo toca `alh-orchestrator` con addendum, otros
  cuatro base-only, modelos de `batch`, `default_agent` preservado); `git diff
  --check` limpio. Sin instalación real ni probes/Docker; checkout local
  preservando `active: batch` y `core/models.yaml` intacto.

### 10.4 Archivos afectados (resultado)

- Código/CLI: `src/config/profiles.ts`, `validation.ts`,
  `opencode-install.ts`, `management.ts`, `src/cli/{config,usage}.ts`.
- Config/prompts: `core/profiles.yaml`,
  `core/opencode/profiles/multi-session-orchestrator.md` (nuevo),
  `tests/fixtures/core/profiles.yaml`; `core/opencode/orchestrator.md` sin
  cambios.
- Tests: `tests/opencode-install.test.ts`, `config-validation.test.ts`,
  `config-cli.test.ts`, `config-tui.test.ts`, `config-yaml-edge.test.ts`.
- Docs: `docs/OPEN-DECISIONS.md`, `docs/NEXT-SESSION.md`, `docs/tui-spec.md`,
  `docs/benchmark-protocol.md`, `README.md`, `core/README.md`,
  `dev/README.md`, `core/policies/README.md`, `dev/tasks/0099..0101*.md`.
- No tocado: `core/models.yaml`, `core/roles.yaml`, `core/policies/profiles.yaml`,
  `core/models.lock`, scripts/evaluador/benchmark, ni la config real de
  OpenCode.

### 10.5 Criterios de aceptación (resultado)

- `deep` y `batch` mantienen exactamente su comportamiento actual; los IDs
  viejos siguen rechazados sin aliases. ✅
- `multi-session` existe como tercer perfil fijo, con modelos p4-256k para
  los roles workers y cloud para orquestador/arquitectura, y un único addendum
  de orquestador que fuerza trabajo secuencial intra-sesión y advierte sobre
  slots compartidos/proyectos distintos. ✅
- `prompt_addenda` del nuevo perfil se proyecta solo al agente homónimo; la
  validación de paths/archivos y el rechazo legacy siguen funcionando. ✅
- CLI/TUI/validación/instalador listan y aceptan los tres perfiles; el default
  versionado sigue `deep`; el `core/profiles.yaml` local preserva `active:
  batch` + modelos y agrega `multi-session`. ✅
- Suite, typecheck, schema validator y `config validate --core core` verdes;
  sin probes reales, Docker ni instalación real. ✅
- Documentado explícitamente que el perfil no garantiza ni cuenta 4 sesiones,
  no aísla proyectos por sí mismo, no convive con `deep` 1M en la misma carga
  local y no agrega FSM/estado/locks cross-sesión. ✅
