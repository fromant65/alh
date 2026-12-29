# Next session — alh handoff

Fecha: 2026-12-29

Leer primero este documento. Después: `docs/OPEN-DECISIONS.md` (en especial
D-30/D-31/D-32/D-33/D-34/D-35), `README.md`, `core/README.md` y `dev/README.md`. Para la
rama de configuración/management: `docs/tui-spec.md`. `docs/driver-design.md`,
`docs/fsm-spec.md` y `docs/runtime-spec.md` son referencias históricas
pre-D-30 (el driver/FSM/Go/adapter/brief están retirados) y no describen el
camino actual. Evidencia del smoke nativo:
`dev/probes/0046-native-alh-smoke.md` (previo a la remediación de auditoría
dev-0054..dev-0063).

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
   (dev-0047, con validación cruzada/fallbacks vacíos/backups `list`/`restore`
   desde dev-0058/dev-0059) y la TUI interactiva `alh config tui [--core
   <dir>]` (dev-0049; selectores sin texto libre desde dev-0052; robustez
   CAS/señales/parser/windowing/render desde dev-0061), que convive con la
   CLI. Perfiles de harness `sequential`/`parallel` configurables y
   seleccionables al cargar/provisionar (dev-0075..dev-0078, D-35):
   `core/profiles.yaml` guarda `active` y modelos por rol (10 roles) de cada
   perfil; la TUI tiene pantalla Profiles y la CLI `config profiles` /
   `set-profile` / `set-profile-model`; elegir perfil no carga modelos. El
   registro actual incluye provider `llama` + modelo
   `llama/muse-glimmer-1.5` (dev-0050, `60b58c8`). Según `docs/tui-spec.md`
   (draft, con su registro de TODO intacto) quedan pendientes doctor/health,
   `models.lock`, override provenance, refresh de catálogo, apply
   multi-archivo/locks/CAS, credenciales, edición de compaction/perfiles,
   límites de charters/skills/permissions y una app separada `alh-tui`; un
   override de tests por proyecto para el gate queda como trabajo futuro.
   `default_agent` sigue siendo `gentle-orchestrator` por decisión del
   usuario. Editar `core/roles.yaml` no reescribe agentes ya instalados: el
   modelo proyectado se actualiza al re-ejecutar `install-open-code`.
3. **Benchmark/evaluador** — separado de ambas ramas:
   `benchmark/evaluator/` (Evaluator A draft con endurecimiento C-02:
   baseline de integridad de tests/infra, protección de hidden sources,
   comandos de gate como usuario no-root, resultado por stdout sin montar
   `/output`, limpieza de contenedor por timeout, tmpfs acotadas, copia con
   symlinks verbatim y exclusiones de secretos/backups en el snapshot; tests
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
  tocó); `default_agent` sigue `gentle-orchestrator` (ver §2.3).
- CLI de configuración (`src/config/{management,validation,diff,backups,
  restore,atomic,args,opencode-install}.ts`, `src/cli/config.ts`; todos los
  comandos con `--core` aceptan `--core <dir>`/`--core=<dir>`, default `core`,
  con expansión de `~` inicial):
  - Lectura read-only: `alh config roles|models|providers|profiles [--core
    <dir>]` → JSON `{coreDir, path, document}` con el YAML parseado tal cual
    (sin normalización).
  - Validación: `alh config validate [--core <dir>]` → JSON
    `{ok, coreDir, files:{roles,models,providers,profiles}, findings}`; findings
    `{severity:"error"|"warning", code, file, message, path?}`; exit 0 cuando
    la validación completa aunque `ok:false`. Chequea legibilidad/YAML
    parseado/root mapping/`version:1`; shape de roles, id único, tier
    `lead|review|exec`, `active` booleano, `model_ref` no vacío existente en
    models, y conteo de activos dentro de `active_min..active_max` cuando son
    numéricos; `catalog.active_default` refs a roles existentes; warning
    `roles.disabled_provider` si un rol activo usa un modelo de provider
    deshabilitado; shape de models, id único, provider existente, `fallbacks`
    como array (vacío `[]` es válido) de ids existentes, non-self y únicos,
    warning no bloqueante `model.cloud_fallback_egress` si un modelo
    local/internal lista un fallback cloud/external, y `compaction` string no
    vacío validado contra los valores seleccionables de `policies/profiles.yaml`
    cuando ese archivo existe y parsea (hoy: `unprofiled`, `1m`, `p4-256k`;
    `seq-256k` excluido); providers como map/objetos, `enabled` booleano y
    refs de `defaults.tier_provider` a providers existentes. No exige
    facts/limits/capabilities/cost/override provenance, no chequea
    charters/schemas/policies/permissions, no hace probes de red ni toca
    `models.lock`. Además valida `profiles.yaml`: `profiles` con `sequential`
    y `parallel` obligatorios, `active` válido, `models` por rol con refs a
    roles/modelos existentes (los 10 roles del catálogo), path relativo seguro
    y archivo no vacío de `orchestrator_prompt_addendum` bajo `opencode/`, y
    compatibilidad del perfil de inferencia local derivado del campo `profile`
    de `models.yaml` (rechaza mezclar `1m`/`p4-256k` en un perfil y perfiles
    derivados no seleccionables/inexistentes en `policies/profiles.yaml`).
  - Edición limitada: `alh config set-role <role-id> [--model <model_ref>]
    [--tier lead|review|exec] [--active true|false] [--dry-run] [--no-backup]`
    actualiza solo `model_ref`, `tier` y/o `active` declarados, conserva
    `model_ref_source` y el resto de campos/comentarios, exige al menos una
    mutación y valida que el modelo candidato exista; `alh config set-model
    <model-id> [--compaction <value>] [--fallbacks <id,id,...>]
    [--clear-fallbacks] [--dry-run] [--no-backup]` actualiza `compaction` no
    vacío y/o reemplaza `fallbacks` ordenados (ids existentes, sin self ni
    duplicados; `fallbacks: []` es válido y seteable vía `--fallbacks ""` o
    `--clear-fallbacks`; `--fallbacks` acepta CSV; no se combinan
    `--clear-fallbacks` y `--fallbacks`) sin tocar facts/limits/cost/override
    provenance (TODO-15/16 abiertos); `alh config set-provider-enabled
    <provider-id> --enabled true|false [--dry-run] [--no-backup]` actualiza
    solo `enabled`; habilitar un provider cloud devuelve warning no
    bloqueante `provider.cloud_egress` (egress cloud/fuera del host, policy
    `allowed_with_warning`, sin redacción automática) y nunca guarda/imprime
    credenciales; `alh config set-profile <sequential|parallel> [--core <dir>]
    [--dry-run] [--no-backup]` cambia `active`; `alh config set-profile-model
    <sequential|parallel> <role-id> --model <model_ref> [...]` actualiza el
    `model_ref` de un rol en ese perfil (10 roles del catálogo; fallback a
    `roles.yaml`), ambos con validación de candidato, CAS, backup externo y
    escritura atómica.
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
    reemplazarlo, verificada por sha256; backups por default al store externo
    `$XDG_STATE_HOME/alh/backups` (default `~/.local/state/alh/backups`),
    agrupados por target canónico, ids collision-safe
    `<timestamp>-<random>`, `.bak` + sidecar `.json` con target/bytes/sha256/
    mode/createdAt, preservando bytes/mode originales; `--no-backup` lo omite;
    nunca escribe fuera de `--core`; valores pedidos iguales a los actuales →
    `changed:false`, `diff:""`, hashes idénticos, sin write/backup (pero
    validado). Flags duplicados se rechazan; se aceptan `--flag=value` y
    valores que empiezan con `--` mediante lookahead salvo que sean otra
    opción conocida o el terminador; subcomando desconocido de `config` o
    `config backups` → usage a stderr exit 2. Los comandos config no ejecutan
    sesiones ni tocan ledger/gate/artifacts/landing; editar `core/roles.yaml`
    no reescribe los agentes ya instalados (se reproyecta al reinstalar
    `install-open-code`).
  - Backups: `alh config backups list [--core <dir>] [--all]` lista JSON
    `{backupRoot, backups}` (solo targets core por default; `--all` incluye
    installer/OpenCode); `alh config backups restore <id> [--core <dir>] |
    [--config <path>] [--dry-run] [--no-backup]` restaura desde el store
    externo; valida el candidato (cross-validation semántica para core; JSON
    objeto válido para config OpenCode), muestra diff unificado en core y en
    JSON suprime contenido/diff; crea safety backup de los bytes actuales
    salvo `--no-backup`; preserva/restaura modo o recrea el target faltante
    con el modo del registro; rechaza ids inválidos/traversal, metadata
    corrupta, mismatch de scope y targets inexistentes/corruptos antes de
    mutar.
  - TUI de configuración (dev-0049, `dd22b93`; selectores dev-0052,
    `0e414e0`; robustez dev-0061, `73caedc`): `alh config tui [--core <dir>]`
    convive con la CLI (no la reemplaza). Requiere TTY (`stdin.isTTY &&
    stdout.isTTY`); sin TTY falla con `config tui requires an interactive
    terminal (TTY)` exit 1 sin salida de escape. UI full-screen con raw mode +
    alternate screen y renderer ANSI puro, sin dependencias nuevas ni modelos
    locales/red. Renderer sanitiza controles/ESC en header/body/status/footer
    y mide anchos de celdas (CJK/emoji wide, combining marks) para truncar/
    envolver sin salirse de columnas/filas. Pantallas: Home (core dir,
    resumen de validación, menú Roles/Models/Profiles/Providers/Validate),
    Profiles list + Profile edit (secuencial/paralelo con `(active)` y
    `local_inference` derivado; Set active y un model picker por cada uno de
    los 10 roles; Preview/CAS/backup/atómico solo sobre `core/profiles.yaml`;
    aviso de `alh config install-open-code` + sesión nueva y recarga local
    manual; nunca escribe config OpenCode ni carga modelos), Roles list +
    Role edit (picker de modelos existentes, ciclo de tier `lead`/`review`/
    `exec`, toggle active), Models list + Model edit (sin inputs de texto
    libre: filas `Compaction: <value>`, `Fallbacks: <joined o (none)>` y
    `Preview & apply`), Providers list + Provider edit (toggle `enabled`;
    warning de egress cloud al habilitar un provider cloud), Preview
    compartido (diff unificado, scroll, warnings), Validate (findings) y
    pantalla Error (Error → Validate → ESC vuelve a Error; Home → Validate →
    ESC vuelve a Home). En Model edit, Compaction abre un picker de opción
    única: `compactionOptions` siempre incluye `unprofiled` primero; si
    `policies/profiles.yaml` existe y parsea suma claves de perfil
    seleccionables en orden del archivo —entradas objeto, sin `kind:
    external_manual`, sin `selectable: false`; el core actual da `unprofiled`,
    `1m`, `p4-256k` y excluye `seq-256k`—, fusionadas con valores
    `compaction` no vacíos distintos de los modelos cargados y el valor staged
    actual si falta, deduplicadas, con `(current)` en el valor actual; si
    falta `policies/profiles.yaml` cae a `unprofiled` + valores de modelos.
    Fallbacks abre una checklist ordenada multi-select con todos los modelos
    en orden configurado excepto el actual (self nunca aparece): marcadores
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
    incompletas entre chunks con timeout de 25ms para ESC solo; Home/Edit
    hacen windowing en terminales chicas manteniendo visible la fila
    seleccionada; un `tier` inválido almacenado se muestra crudo y no se
    reescribe al editar otros campos (solo cicla a válido si el usuario lo
    pide). Estado de terminal/cursor/raw mode se restaura en `finally` en
    todos los caminos. El smoke PTY manual de dev-0049/dev-0052 cubrió
    navegación y pickers; la robustez nueva está cubierta por tests de app/
    fake-stream (`tests/tui-robustness.test.ts`), no por un PTY automatizado
    exhaustivo.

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
  - `config install-open-code`, `config roles|models|providers`, `config
    validate`, `config set-role`, `config set-model`,
    `config set-provider-enabled`, `config backups list|restore`, `config tui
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
  exit 0 si la validación termina aunque `ok:false`; las mutaciones inválidas
  fallan por stderr/exit 1 antes de escribir o backupear.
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
  entran al hash y no se heredan secretos. Sella v2 (o `invalid` si el árbol
  cambia, hay timeout/señal/error de spawn, sin sello si no pudo pinnear),
  guarda log (kind `log`) y seal (kind `evidence`) en ArtifactStore con
  productor `alh-gate`, y agrega `gate_sealed` con `seal_ref`/`log_ref`.
- `gate verify` re-deriva `tree`, `test_files`, `env`, `cache_key`, `log` y
  `pinned` desde seal+log+worktree; devuelve `{valid, version, integrity_ok,
  passed, result, checks}`; `valid` es true solo si `integrity_ok` (todos los
  checks, incluido `pinned`) y `result === "pass"`. Los sellos v1 legacy se
  pueden inspeccionar pero devuelven `valid:false`, `legacy:true`, y son
  rechazados por `land`/`publish`.
- `land` valida el sello v2 pass contra árbol pinneado, hashes, ArtifactStore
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
  mantiene el lock para operaciones largas. Sin FSM, replay ni driver.
- ArtifactStore: content-addressed `artifact://sha256/<hex>` + sidecar;
  `stat()` verifica tamaño y hash del blob contra ref/sidecar; `putBytes()`
  verifica un blob existente en lugar de aceptar corrupción; escritura
  temp+fsync+rename+fsync de dir. CLI `artifact stat`/`get`/`put` reportan
  JSON y fallan en refs corruptas.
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
  `core/roles.yaml` (CLI/TUI) y volver a correr `alh config install-open-code`.
  El backup previo quedó en el store externo; el backup viejo
  `~/.config/opencode/opencode.json.bak-pre-alh-20261219T175401Z` se conservó.

### 2.4 Providers y models configurados (2026-12-19)

- Registro actual en el core del repo (worktree limpio): `alh config providers`
  lista 4 providers (orden `opencode-go`, `strata`, `deepseek`, `llama`) y
  `alh config models` lista 6 models; `alh config validate` sobre el core da
  `ok:true`, findings `[]`.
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
  seleccionable por CLI y por el model picker de la TUI. Ningún modelo local
  fue cargado/llamado durante la configuración; qwen4 quedó intacto.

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
  TUI/CLI y proyección al instalador). D-09 (pilot del benchmark) y D-10
  (auto-compact, milestone 1.5) siguen abiertas en P1.
- **Históricas / retiradas por D-30/D-31:** D-03, D-06, D-12..D-14,
  D-18..D-29 (driver/FSM/Go/adapter/brief y protocolos asociados). El detalle
  está en `docs/OPEN-DECISIONS.md`; no reescribir su historia.

---

## 4. Estado completado (hasta dev-0079)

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
- Gate de perfiles (`dev-0078`): **466 tests pasan, 0 fallan** (`bun test`, 19 archivos, 6934 expect calls), `bun run typecheck` limpio, `python3 core/schemas/validate.py` pasa con fallback builtin-subset; `alh config install-open-code --dry-run --core core` real `changed:false` (read-only, sin write/backup).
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
  protección hidden, stdout y limpieza de timeout; no hubo build/run real con
  Docker.

---

## 5. Entorno local

- Proyecto: `~/dev/local_harness` es repo git desde 2026-12-14
  (el rename opcional del directorio local sigue siendo decisión del usuario;
  el path de trabajo actual es este). Bun y TypeScript locales (devDeps);
  store en `.git/alh/`.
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
  tests directos con runner fake y llamadas directas al entrypoint.

---

## 6. Pendientes (próxima sesión)

1. **Instalador real (aplicado 2026-12-20 y 2026-12-28):** `~/.config/opencode/opencode.json`
   ya tiene los `model_ref` de `core/roles.yaml`, las reglas de permisos y los
   prompts dev-0065..dev-0068; ver §2.3. Dry-run posterior a dev-0075..dev-0078
   (2026-12-29) con `core/profiles.yaml` activo `sequential`: `changed:false`
   (no se escribió la config real). Si se cambia `roles.yaml`, `profiles.yaml`
   (perfil activo/modelos) o los prompts, hay que volver a correr `alh config
   install-open-code` en sesión nueva y con confirmación para tocar la config
   real. `default_agent` sigue siendo `gentle-orchestrator` (decisión del
   usuario, no cambiar sin pedido).
2. **CLI/TUI de configuración/management** según `docs/tui-spec.md`: siguen
   pendientes doctor/health/preflight (`TODO-TUI-02`/`TODO-TUI-07`,
   PV-1/PV-3), `models.lock` (`TODO-16`), override provenance, refresh de
   catálogo, schemas completos (`TODO-15`), diff/apply multi-archivo con
   transacciones/locks/CAS/crash recovery y GC de backups (`TODO-TUI-04`,
   backups externos `list`/`restore` ya shipped como operación 8),
   coordinación con sesiones activas (`TODO-TUI-05`), credenciales
   (`TODO-TUI-08`), límites de edición de charters/skills/permissions
   (`TODO-TUI-09`), edición de políticas de compaction/perfiles locales (los
   perfiles de harness ya viven en `core/profiles.yaml`),
   target/ownership (`TODO-TUI-03`), app separada `alh-tui` y TUI polish/
   dashboards. Override de tests por proyecto para el gate: trabajo futuro sin
   formato decidido. Registro de TODO abierto; no inventar decisiones ni
   resolverlo en docs.
3. **Evaluator A real:** validar en Docker/CI real el entrypoint root +
   `--cap-drop`/SETUID/SETGID/CHOWN, comando de gate como
   `EVALUATOR_COMMAND_USER` no-root, protección `chown -R root:root
   /evaluator/hidden && chmod -R go-rwx /evaluator/hidden` en task images,
   stdout result y cleanup de timeout (TODO T08/T09/T10/T11/T30 siguen draft;
   hoy tests directos/fake solamente).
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
8. **Perfiles de harness secuencial/paralelo (implementados 2026-12-29, D-35; dev-0075..dev-0079):** `core/profiles.yaml` define `active` (`sequential` default) y perfiles fijos `sequential`/`parallel` con `models` rol→`model_ref` para los 10 roles (fallback a `roles.yaml`); `orchestrator_prompt_addendum` opcional apunta bajo `opencode/` (solo `parallel` usa `core/opencode/profiles/parallel-orchestrator.md` para empujar tareas más atómicas). La relación con `core/policies/profiles.yaml` es derivada del campo `profile` de los modelos locales: la validación rechaza mezclar `1m`/`p4-256k` en un mismo perfil, sin duplicar hechos de memoria. `alh config install-open-code` exige `profiles.yaml` válido, proyecta el perfil activo a los cinco `alh-*` y appendea el addendum solo si está definido; dry-run real 2026-12-29 `changed:false` (sin write real). `alh config tui` agrega Home → Profiles (lista con `(active)` y `local_inference` derivado; Profile edit con Set active y model picker por cada rol; Preview/CAS/backup/atómico solo sobre `core/profiles.yaml`; aviso de `install-open-code` + sesión nueva + recarga local manual) y la CLI suma `config profiles`, `set-profile`, `set-profile-model`. Histórico de la decisión/investigación: el cambio 1M↔p4-256k usa archivos locales sin descarga de red pero hace stop/restart y recarga de memoria (~73-80 s medido para 1M; p4 no medido); `~/.local/state/strata/launch/ud-iq4_xs-256k.json` contenía config custom SC117 (2026-12-26), verificar antes de usar p4 oficial. No hay switch dinámico por tarea; el perfil sigue siendo al cargar y el proveedor local debe estar cargado con el perfil correspondiente por el operador.

---

## 7. Archivos

- `README.md` — overview actual, comandos y mapa de ramas.
- `docs/OPEN-DECISIONS.md` — decisiones (D-30/D-31/D-32/D-33/D-34/D-35
  actuales; historia previa).
- `docs/NEXT-SESSION.md` — este handoff.
- `docs/tui-spec.md` — spec draft de la rama de configuración/management
  (`alh-tui` / `alh config`, TUI MVP shipped, registro TODO/ASSUMPTION
  intacto).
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
  lectura/validación (cross-checks/warnings), edición quirúrgica YAML, diff
  unificado LCS.
- `src/config/{backups,restore,atomic}.ts` — store externo de backups
  (`$XDG_STATE_HOME/alh/backups`), listado/restore validado y escrituras
  atómicas durables preservando modo/symlink.
- `src/config/tui/{input,renderer,app,runner,index}.ts` — TUI de config
  interactiva (`alh config tui`): raw mode/alternate screen, parser ESC con
  estado, renderer ANSI seguro, CAS de preview, señales, windowing.
- `src/cli.ts`, `src/cli/*.ts` — CLI de ejecución + comando `config`
  (`src/cli/config.ts`, `src/cli/usage.ts`), incluido dispatch/check TTY de
  `config tui` y backups.
- `src/ledger/`, `src/gate/`, `src/artifacts/`, `src/landing/`, `src/store/` —
  ledger v2 con lock/fsync/ciclo de vida, gate/seal v2 + env/hashing, artifacts
  verificados, landing/publish encadenados, store.
- `core/schemas/*`, `core/charters/*` (referencia legacy), `core/*.yaml`
  (incluye provider `llama` en `core/providers.yaml` y modelo
  `llama/muse-glimmer-1.5` en `core/models.yaml` con notas `PV-3`/`MD-5`),
  `core/policies/*`, `core/catalog/go.catalog.json`.
- `benchmark/evaluator/README.md`, `benchmark/evaluator/{snapshot,run}.ts`,
  `benchmark/evaluator/container/{evaluate.ts,Dockerfile}` — Evaluator A
  draft con endurecimiento C-02; `benchmark/metrics-spec.md`;
  `docs/benchmark-protocol.md` (brazos nativos post-D-30).
- `dev/README.md` — flujo de dogfooding nativo; `dev/tasks/`;
  `dev/probes/0046-native-alh-smoke.md`;
  `dev/probes/0067-orchestrator-shell-context.md`.
- `tests/` — 445 tests en 19 archivos (incluye `tests/config-cli.test.ts`,
  `tests/config-tui.test.ts`, `tests/config-backups.test.ts`,
  `tests/config-validation.test.ts`, `tests/config-yaml-edge.test.ts`,
  `tests/tui-robustness.test.ts`, `tests/opencode-install.test.ts`,
  `tests/gate-seal-v2.test.ts`, `tests/gate-env.test.ts`,
  `tests/ledger-concurrency.test.ts`, `tests/landing-chain.test.ts`,
  `tests/evaluator.test.ts`, `tests/cli-native.test.ts`).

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
  `changed:false`. Si se editan roles o prompts, hay que reinstalar en sesión
  nueva; ojo con los defaults que apuntan a modelos locales (Strata) y con la
  RAM si se usan.
- **Medición de context discipline pendiente:** el protocolo quedó en
  `dev/probes/0067-orchestrator-shell-context.md`; los prompts nuevos ya están
  instalados, pero la comparación real antes/después (share de salidas `shell`
  en contexto y calidad: gate/verifier/repairs) requiere abrir sesiones nuevas
  comparables. El paralelismo seguro de builders sólo aplica con allowed paths
  disjuntos, sin estado/recursos compartidos ni dependencias; ante duda,
  serializar.
- El smoke nativo (previo a la remediación) no cubrió clarify/`question`,
  land/publish ni invocación directa de la CLI `alh` por el orquestador; la
  CLI está cubierta por tests. Hace falta re-smoke tras dev-0060/0061/0063 y
  dev-0065..dev-0068.
- Modelo GPU-only: correr un worker a la vez; cuidado con memoria local.
- Benchmark: muestra chica, no rankear con 6 tareas/1 seed; juez
  independiente; oráculo de clarify; brazo H nativo sin driver/FSM/contadores
  (fidelidad por evidencia nativa observable); evaluador Docker aún sin
  ejercitar en real; D-09/D-10 y `H-adv` abiertos.
- Auto-compact: cache hit nativo 2.8%; D-10 y milestone 1.5 abiertos.
- La rama de configuración/TUI tiene TODO abiertos; no inventar decisiones ni
  resolverlos en docs. La validación sigue siendo subset (no valida
  facts/limits/capabilities/cost, charters/schemas/policies/permissions ni
  `models.lock`, sin probes de red); el override de tests por proyecto para el
  gate es futuro. Editar `roles.yaml` no reescribe agentes instalados hasta
  reinstalar `install-open-code`.
- TUI requiere TTY; sin TTY falla exit 1 sin escape. La edición de Models usa
  solo selectores; preview aplica con CAS sobre `beforeSha256` y rechaza
  archivos cambiados sin write/backup; señales/parser/windowing/render se
  cubren por tests de app/fake-stream y smokes PTY manuales limitados, no por
  PTY automatizado exhaustivo. El tier inválido almacenado se preserva crudo
  hasta que el usuario lo cicla (la validación puede rechazar guardar).
- Limitaciones aceptadas del gate: timeout con `spawnSync` puede matar solo al
  hijo directo y sella `invalid`; `sealGate` aún escribe el JSON con write
  plano (no temp+rename+fsync); los gate refs se acumulan por árbol sin
  eviction (futuro `alh gc`).
- Provider `llama` tiene health/preflight `PV-3` TODO (`/props` devolvió
  `n_ctx: 0` sleeping; hechos por modelo desde `/v1/models`); en
  `llama/muse-glimmer-1.5`, `limits.output`, `json` y `reasoning` quedan
  unknown/ausentes y fallan cerrado donde se requieran (D-07). En dev-0050 no
  se cargó/llamó ningún modelo local; GPU-only, un worker a la vez.
- `python3 core/schemas/validate.py` valida con fallback builtin-subset porque
  el módulo Python `jsonschema` no está instalado (no aplica `format` ni
  keywords no soportados); instalar `jsonschema` para validación completa.
