# Next session — alh handoff

Fecha: 2026-12-19

Leer primero este documento. Después: `docs/OPEN-DECISIONS.md` (en especial
D-30/D-31/D-32), `README.md`, `core/README.md` y `dev/README.md`. Para la rama
de configuración/management: `docs/tui-spec.md`. `docs/driver-design.md`,
`docs/fsm-spec.md` y `docs/runtime-spec.md` son referencias históricas
pre-D-30 (el driver/FSM/Go/adapter/brief están retirados) y no describen el
camino actual. Evidencia del smoke nativo:
`dev/probes/0046-native-alh-smoke.md`.

---

## 1. Qué estamos construyendo

Dos ramas separadas y el benchmark aparte:

1. **Ejecución nativa (`alh`)** — agentes OpenCode nativos: `alh-orchestrator`
   primario visible y cuatro subagentes ocultos (`alh-builder`,
   `alh-verifier`, `alh-researcher`, `alh-architect`), con prompts en
   `core/opencode/*.md`; más la CLI determinística de ejecución `alh`
   (`ledger`, `gate`, `artifact`, `land`, `publish`, `runs`, `log`,
   `status`) que produce y verifica evidencia. OpenCode aporta la sesión y la
   UI de ejecución.
2. **Configuración/management (`alh config ...` / TUI)** — instalador
   de agentes en OpenCode (`src/config/opencode-install.ts`, comando
   `alh config install-open-code`) más la CLI de configuración externa
   (dev-0047, `b40f4b3`: `config roles|models|providers`, `validate`,
   `set-role`, `set-model`, `set-provider-enabled`) y la TUI interactiva
   `alh config tui [--core <dir>]` (dev-0049, `dd22b93`; edición de Models
   con selectores sin texto libre desde dev-0052, `0e414e0`), que convive
   con la CLI. El registro actual incluye provider `llama` + modelo
   `llama/muse-glimmer-1.5` (dev-0050, `60b58c8`). Según `docs/tui-spec.md`
   (draft, con su registro de TODO intacto) quedan pendientes doctor/health,
   `models.lock`, override provenance, refresh de catálogo, apply
   multi-archivo/locks/CAS, credenciales, edición de compaction/perfiles,
   límites de charters/skills/permissions y una app separada `alh-tui`. Nunca
   ejecuta sesiones ni toca run state; editar `core/roles.yaml` no cambia el
   modelo de los agentes nativos instalados `alh-*` (omiten
   `model`/`steps`/`variant` y heredan el modelo de la sesión).
3. **Benchmark/evaluador** — separado de ambas ramas:
   `benchmark/evaluator/` (Evaluator A draft; todavía sin build/run real con
   Docker; T08/T09/T10/T11/T30 siguen draft), `docs/benchmark-protocol.md`,
   `benchmark/metrics-spec.md`.

Retirado en dev-0043 (`843d707`): driver externo, FSM, Orchestrator Go,
adapter, brief/handoff JSON externos.

---

## 2. Arquitectura y comandos actuales

### 2.1 Agentes e instalador (D-30/D-31)

- Config V2 `agents` con exactamente cinco agentes `alh-*`:
  - `alh-orchestrator`: `mode: primary`, visible. Permisos ordenados:
    `question * allow`, `edit * deny`, `subagent * deny`, luego allow de
    `subagent` para `alh-builder`, `alh-verifier`, `alh-researcher`,
    `alh-architect`.
  - `alh-builder`: `mode: subagent`, `hidden: true`; `question * deny`,
    `subagent * deny`.
  - `alh-verifier` y `alh-researcher`: `mode: subagent`, `hidden: true`;
    `question * deny`, `edit * deny`, `subagent * deny`.
  - `alh-architect`: `mode: subagent`, `hidden: true`; `question * deny`,
    `edit * deny`, `shell * deny`, `subagent * deny`.
- Sin `model`/`steps`/`variant`: los agentes heredan el modelo de la sesión.
- Prompts: `core/opencode/{orchestrator,builder,verifier,researcher,architect}.md`.
  El orquestador usa `question` para decisiones genuinas y `subagent` con
  allowlist, no edita archivos, documenta las herramientas opcionales
  `alh ledger/gate/artifact/land/publish`, no hace commit/push salvo pedido
  explícito del usuario y no hace land/publish salvo pedido explícito. El
  verifier es read-only y usa `alh gate verify` para re-derivar evidencia
  sellada.
- Instalador: `src/config/opencode-install.ts` (`buildAlhAgents`,
  `installAlhOpenCodeConfig`), invocado por
  `alh config install-open-code [--config <path>] [--core <dir>] [--dry-run] [--no-backup]`;
  target default `~/.config/opencode/opencode.json`, core default `core`.
  Merge idempotente: preserva todas las demás claves top-level y agentes
  existentes, elimina las entradas legacy gestionadas `harness-*` si están,
  nunca cambia `default_agent`, hace backup de los bytes originales a
  `opencode.json.bak-pre-alh-<timestamp>` por default y escribe atómicamente.
- Primer slice de CLI de configuración (`src/config/{management,validation,diff,args}.ts`,
  `src/cli/config.ts`; todos aceptan `--core <dir>`/`--core=<dir>`, default
  `core`, con expansión de `~` inicial):
  - Lectura read-only: `alh config roles|models|providers [--core <dir>]` →
    JSON `{coreDir, path, document}` con el YAML parseado tal cual (sin
    normalización).
  - Validación: `alh config validate [--core <dir>]` → JSON
    `{ok, coreDir, files:{roles,models,providers}, findings}`; findings
    `{severity:"error"|"warning", code, file, message, path?}`; exit 0 cuando
    la validación completa aunque `ok:false`. Chequea legibilidad/YAML
    parseado/root mapping/`version:1`; shape de roles, id único, tier
    `lead|review|exec`, `active` booleano, `model_ref` no vacío existente en
    models, y conteo de activos dentro de `active_min..active_max` cuando son
    numéricos; shape de models, id único, provider existente, `fallbacks`
    como array de ids existentes únicos y no-self, `compaction` string no
    vacío; providers como map/objetos y `enabled` booleano. No exige
    facts/limits/capabilities/cost/override provenance, no chequea
    charters/schemas/policies/permissions, no hace probes de red ni toca
    `models.lock`.
  - Edición limitada: `alh config set-role <role-id> [--model <model_ref>]
    [--tier lead|review|exec] [--active true|false] [--dry-run] [--no-backup]`
    actualiza solo `model_ref`, `tier` y/o `active` declarados, conserva
    `model_ref_source` y el resto de campos/comentarios, exige al menos una
    mutación y valida que el modelo candidato exista; `alh config set-model
    <model-id> [--compaction <value>] [--fallbacks <id,id,...>] [--dry-run]
    [--no-backup]` actualiza `compaction` no vacío y/o reemplaza `fallbacks`
    ordenados (ids existentes, sin self ni duplicados) sin tocar
    facts/limits/cost/override provenance (TODO-15/16 abiertos);
    `alh config set-provider-enabled <provider-id> --enabled true|false
    [--dry-run] [--no-backup]` actualiza solo `enabled`; habilitar un provider
    cloud devuelve warning no bloqueante `provider.cloud_egress` (egress
    cloud/fuera del host, policy `allowed_with_warning`, sin redacción
    automática) y nunca guarda/imprime credenciales.
  - Mecánica de mutaciones: dry-run y aplicado devuelven JSON
    `{changed, file, dryRun, diff, beforeSha256, afterSha256, backupPath?,
    warnings?}` (campos opcionales ausentes si no aplican); diff unificado con
    LCS determinista (`--- a/<basename>` / `+++ b/<basename>`, 3 líneas de
    contexto); edición quirúrgica por rangos de nodo sobre el texto original
    preserva bytes/espaciado/comentarios/orden no tocados; candidato
    re-parseado y cross-validado antes de escribir; candidato inválido →
    error a stderr exit 1 sin write/backup; escritura atómica temp+rename
    preservando modo original y verificada por sha256; backup por default a
    `<file>.bak-pre-alh-<timestamp UTC compacto>` (p. ej.
    `20261219T175401Z`), `--no-backup` lo omite; nunca escribe fuera de
    `--core`; valores pedidos iguales a los actuales → `changed:false`,
    `diff:""`, hashes idénticos, sin write/backup. Los comandos config no
    ejecutan sesiones ni tocan ledger/gate/artifacts/landing; editar
    `core/roles.yaml` no cambia el modelo de los agentes nativos `alh-*`.
  - TUI de configuración (dev-0049, `dd22b93`; selectores de Models desde
    dev-0052, `0e414e0`): `alh config tui [--core <dir>]`
    convive con la CLI (no la reemplaza; los comandos CLI siguen para
    scripts/agentes). Requiere TTY (`stdin.isTTY && stdout.isTTY`); sin TTY
    falla con `config tui requires an interactive terminal (TTY)` exit 1 sin
    salida de escape. UI full-screen en terminal con raw mode + alternate
    screen y renderer ANSI puro, sin dependencias nuevas ni modelos
    locales/red. Pantallas: Home (core dir, resumen de validación, menú
    Roles/Models/Providers/Validate), Roles list + Role edit (picker de
    modelos existentes, ciclo de tier `lead`/`review`/`exec`, toggle active),
    Models list + Model edit (sin inputs de texto libre: filas `Compaction:
    <value>`, `Fallbacks: <joined o (none)>` y `Preview & apply`; footer
    `UP/DOWN move  ENTER choose/apply  ESC cancel  q quit  Ctrl-C exit`),
    Providers list + Provider edit (toggle `enabled`; warning de egress cloud
    al habilitar un provider cloud), Preview compartido (diff unificado,
    scroll, warnings) y Validate (findings). En Model edit, Compaction abre un
    picker de opción única: opciones derivadas de `policies/profiles.yaml` si
    existe y parsea (`unprofiled` primero, luego claves de perfil
    seleccionables en orden del archivo —entradas objeto, sin `kind:
    external_manual`, sin `selectable: false`; el core actual da `unprofiled`,
    `1m`, `p4-256k` y excluye `seq-256k`—), fusionadas con valores
    `compaction` no vacíos distintos de los modelos cargados y el valor staged
    actual si falta, deduplicadas, con `(current)` en el valor actual; si
    falta `policies/profiles.yaml` cae a valores de modelos + `unprofiled`.
    Teclas: UP/DOWN o j/k mueven, Enter selecciona en staged, Esc cancela sin
    cambiar, q/Ctrl-C salen; no hay tipeo. Fallbacks abre una checklist
    ordenada multi-select con todos los modelos en orden configurado excepto
    el actual (self nunca aparece): marcadores `[ ] <id>` no seleccionado y
    `[<n>] <id>` seleccionado con posición 1-based en el orden staged, lista
    marcada inicial = fallbacks staged actuales; UP/DOWN o j/k mueven, Space
    (`char: ` / `SPACE`) alterna (quita y renumerda preservando orden, o
    agrega al final), Enter acepta la lista staged, Esc descarta los toggles y
    vuelve sin cambio, q/Ctrl-C salen; selección vacía se puede aceptar en
    staged pero Preview & apply luego muestra el error existente de
    validación de `setModel` (`--fallbacks requires at least one model id`) al
    editar sin write/backup. Ediciones staged: solo se escriben tras Preview +
    confirmación explícita `y`; `n`/Esc cancela; tras aplicar recarga + estado
    con backup path; q/Ctrl-C sale; Esc vuelve; resize re-render; estado de
    terminal/cursor/raw mode restaurado en `finally` en todos los caminos
    (incluidos errores/Ctrl-C). Reutiliza `src/config/{management,validation,
    diff}.ts` (misma validación de candidato, edición quirúrgica YAML con
    preservación de bytes/comentarios/orden, diff, backup
    `.bak-pre-alh-<ts>`, escritura atómica preservando modo); código en
    `src/config/tui/{input,renderer,app,runner,index}.ts`, dispatch + check
    no-TTY en `src/cli/config.ts`, línea de ayuda en `src/cli/usage.ts`; 24
    tests en `tests/config-tui.test.ts` al cierre de dev-0049 (parser, flujos
    de app, candidato inválido, cleanup de runner fake-TTY, CLI no-TTY, help).
    Smoke PTY manual de dev-0049: alternate screen enter/leave, exit 0, Home
    `Roles (10)`, `Models (6)`, `Providers (4)`, `Validation: ok (0 findings)`,
    navegación Home → Roles list → builder → Edit builder y el picker incluye
    `llama/muse-glimmer-1.5`. Smoke PTY manual posterior de dev-0052: exit 0,
    alternate screen enter/leave, picker Compaction mostró `unprofiled
    (current)`, `1m`, `p4-256k` y no `seq-256k`; checklist Fallbacks mostró
    marcadores `[1]`/`[2]`, todos los modelos no-self incluido
    `llama/muse-glimmer-1.5` y self ausente; Home mostró `Roles (10)`,
    `Models (6)`, `Providers (4)` y validación ok.

### 2.2 CLI de ejecución y ledger v2

- Package/bin `alh`, entry `src/cli.ts` (`bun src/cli.ts ...`):
  - `ledger start --run <id> --goal <text>` / `ledger finish --run <id> --outcome done|failed|aborted`
  - `gate run --run <id> --command-id <id> [--task <id>] [--timeout-ms <ms>] -- <argv...>`
  - `gate verify --seal <path> --log <path>`
  - `artifact put|stat|get`
  - `land`, `publish --to <branch> --commit <landedCommit>`
  - `runs`, `log`, `status`
  - `config install-open-code`
  - `config roles|models|providers`, `config validate`, `config set-role`,
    `config set-model`, `config set-provider-enabled`
  - `config tui [--core <dir>]` (interactiva; requiere TTY)
- Los comandos nativos imprimen JSON en stdout y salen 0 cuando el comando se
  completa (el resultado de dominio va dentro del JSON); errores de uso o de
  runtime van a stderr con exit 1; comando desconocido exit 2. En
  `config validate`, exit 0 si la validación termina aunque `ok:false`; las
  mutaciones inválidas fallan por stderr/exit 1 antes de escribir o backupear.
- `gate run`, `land` y `publish` requieren run activo (`run_started` primero,
  sin `run_finished`).
- `gate run` sella, guarda el log (artifact kind `log`) y el seal (kind
  `evidence`) con productor `alh-gate`, y agrega `gate_sealed`. `gate verify`
  re-deriva `tree_hash`, `test_files_hash`, `env_hash`, `cache_key` y hashes
  del log desde seal+log+worktree.
- `land`/`publish` registran eventos `landed`/`published`.
- Ledger v2 (`v: 2`, validado estrictamente en `src/ledger/log.ts`): eventos
  `run_started`, `gate_sealed`, `landed`, `published`, `run_finished`. Sin
  FSM, replay ni driver.
- Store: `<git-common-dir>/alh`. Gate refs `refs/alh/gates/<tree>`; branch de
  integración `alh/integration`; landing refs `refs/alh/landing/<task>`;
  worktrees en `ALH_WORKTREE_ROOT` o `$XDG_STATE_HOME/alh/worktrees` (default
  `~/.local/state/alh/worktrees`).

### 2.3 Estado de la config global (aplicado 2026-12-19)

- `alh config install-open-code` dry-run: `changed: true`; ejecución real con
  backup en
  `~/.config/opencode/opencode.json.bak-pre-alh-20261219T175401Z`.
- `agents` v2 contiene exactamente los cinco `alh-*`; el mapa legacy `agent`
  conserva 14 entradas; `default_agent` sigue siendo `gentle-orchestrator`
  (decisión del usuario: dejarlo así por ahora); los viejos `harness-*`
  fueron eliminados.
- `opencode debug agents --standalone` verificó los cinco con modos/flags
  ocultos esperados y los agentes existentes (`build`, `plan`, `gentleman`,
  `gentle-orchestrator`, `gentle-ai-worker`) presentes.
- Dry-run idempotente posterior: `changed: false`.

### 2.4 Providers y models configurados (2026-12-19)

- Registro actual: `alh config providers` lista 4 providers (orden
  `opencode-go`, `strata`, `deepseek`, `llama`) y `alh config models` lista 6
  models; `alh config validate` sobre el core real devuelve `ok:true`,
  findings `[]`.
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
  Muse Glimmer); D-01 (CLI foreground, sin daemon); D-02/D-04/D-05/D-16/D-17
  adaptados al camino nativo (store, gate/sellado, landing, artifacts,
  ledger v2); D-07 (catálogo de modelos y fail closed en `unknown`); D-08
  (perfiles/memoria); D-11 (TUI solo configuration/management); D-15
  (TypeScript + Bun). D-09 (pilot del benchmark) y D-10 (auto-compact,
  milestone 1.5) siguen abiertas en P1.
- **Históricas / retiradas por D-30/D-31:** D-03, D-06, D-12..D-14,
  D-18..D-29 (driver/FSM/Go/adapter/brief y protocolos asociados). El detalle
  está en `docs/OPEN-DECISIONS.md`; no reescribir su historia.

---

## 4. Estado completado (hasta dev-0052)

- Migración nativa D-30/D-31 completada en tres commits:
  - `843d707` `refactor: retire legacy driver and adopt native ledger v2` (dev-0043)
  - `9fe42c8` `refactor(alh): rename to alh and move OpenCode installer into config CLI` (dev-0044)
  - `30c4f4c` `feat(cli): add native execution tools for gate, ledger, artifacts, and landing` (dev-0045)
- Slices de configuración completados:
  - **dev-0047 (`b40f4b3`)** `feat(config): add roles, models, and providers management CLI` — primer slice de CLI de configuración externa (`src/config/{management,validation,diff,args}.ts`, `src/cli/config.ts`, `tests/config-cli.test.ts`). Gate verificado con `alh gate run` + `alh gate verify` (`valid: true`), tree `68dfd9eb45ef172b3a2d53fbf11bd425a5b922ca`; ledger `dev-0047` finished `done`.
  - **dev-0049 (`dd22b93`)** `feat(config): add interactive config TUI` — `alh config tui [--core <dir>]` sobre la misma capa de management/validación/diff; `src/config/tui/{input,renderer,app,runner,index}.ts`, dispatch + check no-TTY en `src/cli/config.ts`, ayuda en `src/cli/usage.ts`, 24 tests en `tests/config-tui.test.ts`. Gate verificado, tree `9b9e2ca54ca63dea3f54db2ff26c6febcfee6339`; ledger `dev-0049` finished `done`.
  - **dev-0050 (`60b58c8`)** `feat(config): add llama muse-glimmer-1.5 model registry entry` — provider `llama` + modelo `llama/muse-glimmer-1.5` en `core/providers.yaml`/`core/models.yaml` con hechos observados (`MD-5` RESUELTO, `PV-3` health TODO), tests actualizados. Gate verificado con `alh gate run` + `alh gate verify` (`valid: true`), tree `916996faec78a0a0501b93b18e94502b934b1895`; ledger `dev-0050` finished `done`.
  - **dev-0052 (`0e414e0`)** `feat(config): replace TUI model text inputs with selectors` — edición de Models en la TUI solo con controles seleccionables y sin inputs de texto libre (`TextEditorState` eliminado; sin flujo de tipeo `Type text`/`BACKSPACE`): picker de opción única para Compaction (opciones de `profiles.yaml`/modelos/valor actual; core actual `unprofiled`/`1m`/`p4-256k`, excluye `seq-256k`; valor actual marcado `(current)`; fallback si falta `profiles.yaml`: valores de modelos + `unprofiled`) y checklist ordenada multi-select para Fallbacks (marcadores `[ ]`/`[<n>]` 1-based, Space alterna/renumera o agrega al final, Enter acepta, Esc cancela, self excluido; selección vacía aceptable en staged pero Preview & apply muestra el error existente de `setModel` `--fallbacks requires at least one model id` sin write/backup). Role model picker, tier cycle, active toggle y provider enabled toggle se mantienen; `src/config/tui/app.ts`, `tests/config-tui.test.ts`. Gate verificado con `alh gate run` + `alh gate verify` (`valid: true`), tree `ccd2e9ab58237f11d7177d1127c4191908ba310a`; ledger `dev-0052` finished `done`. Smoke PTY manual: exit 0, alternate screen enter/leave, picker Compaction mostró `unprofiled (current)`, `1m`, `p4-256k` y no `seq-256k`; checklist Fallbacks mostró `[1]`/`[2]`, todos los modelos no-self incluido `llama/muse-glimmer-1.5`, self ausente; Home mostró Roles (10), Models (6), Providers (4), Validation ok.
- Gate del último slice: **229 tests pasan** (`bun test`, 11 archivos, 3186 expect calls), `bun run typecheck` limpio, `python3 core/schemas/validate.py` pasa (fallback builtin-subset porque el módulo Python `jsonschema` no está instalado). Dry-runs reales sobre `core/*.yaml` (sin writes/backups) muestran solo el hunk pedido; `config validate` sobre el core real da `ok:true`, findings `[]`; `core/*.yaml` no fue modificado por este slice de docs y conserva solo los cambios de Muse de dev-0050.
- Config global aplicada y verificada (ver §2.3).
- **Smoke nativo real pasado** (2026-12-19; ver
  `dev/probes/0046-native-alh-smoke.md`): `opencode run --standalone --agent
  alh-orchestrator --model llama/muse-glimmer-1.5` creó `hello.txt` (6 bytes,
  `hello\n`) vía subagente `alh-builder`, sin commit; 16 eventos JSONL, exit
  0, sesión padre `ses_d708f0d24ffevHdMIyv8zvOUHX`, builder
  `ses_d708e4e23ffei77821yMQ0pqSg`, telemetría 14578/975/0 tokens, costo 0,
  ~24.2 s.
- No ejercitado en el smoke: flujo clarify/`question`, `land`/`publish`, y el
  orquestador no invocó directamente herramientas CLI `alh` (usó `read`/`shell`;
  la CLI está cubierta por tests).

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
  disponibles; no Podman.
- Benchmark: Docker real del evaluador A aún no construido/ejecutado.

---

## 6. Pendientes (próxima sesión)

1. **CLI/TUI de configuración/management** según `docs/tui-spec.md`:
   CLI shipped en dev-0047 (`roles`/`models`/`providers`, `validate`,
   `set-role`, `set-model`, `set-provider-enabled`) y TUI MVP shipped en
   dev-0049 (`alh config tui`); ambas conviven. La edición de Models con
   selectores quedó shipped en dev-0052 (`0e414e0`): picker de Compaction y
   checklist ordenada de Fallbacks, sin inputs de texto libre. Siguen
   pendientes
   doctor/health/preflight (`TODO-TUI-02`/`TODO-TUI-07`, PV-1/PV-3),
   `models.lock` (`TODO-16`), override provenance, refresh de catálogo,
   schemas completos (`TODO-15`), diff/apply multi-archivo con
   transacciones/locks/CAS/crash recovery (`TODO-TUI-04`), coordinación con
   sesiones activas (`TODO-TUI-05`), credenciales (`TODO-TUI-08`), límites de
   edición de charters/skills/permissions (`TODO-TUI-09`), edición de
   políticas de compaction/perfiles, target/ownership (`TODO-TUI-03`), app
   separada `alh-tui` y TUI polish/dashboards. Registro de TODO abierto; no
   inventar decisiones ni resolverlo en docs.
2. **Evaluator A real**: build/calibración con Docker real (TODO
   T08/T09/T10/T11/T30 siguen draft).
3. **Decisiones de producto del pilot de benchmark**: D-09 sigue abierta.
4. **Milestone 1.5**: auto-compact / D-10 (cache hit nativo medido 2.8% en
   compaction vs 97.2% en steps; alinear variant/model antes de optimizar).
5. **Follow-ups del smoke nativo**: flujo clarify/`question`, orquestador
   invocando herramientas CLI `alh` directamente, `land`/`publish`
   end-to-end.
6. **Rename opcional del directorio local** del repo: queda a decisión del
   usuario (hoy `~/dev/local_harness`).

---

## 7. Archivos

- `README.md` — overview actual, comandos y mapa de ramas.
- `docs/OPEN-DECISIONS.md` — decisiones (D-30/D-31/D-32 actuales; historia previa).
- `docs/NEXT-SESSION.md` — este handoff.
- `docs/tui-spec.md` — spec draft de la rama de configuración/management
  (`alh-tui` / `alh config`, TUI MVP shipped, registro TODO/ASSUMPTION intacto).
- `docs/driver-design.md`, `docs/fsm-spec.md`, `docs/runtime-spec.md` —
  históricos pre-D-30 con banner de estado.
- `core/opencode/*.md` — prompts nativos de agentes.
- `src/config/opencode-install.ts` — instalador V2 idempotente.
- `src/config/{management,validation,diff,args}.ts` — CLI de config:
  lectura/validación de roles/models/providers, edición quirúrgica YAML,
  diff unificado LCS, backup/escritura atómica.
- `src/config/tui/{input,renderer,app,runner,index}.ts` — TUI de config
  interactiva (`alh config tui`): raw mode/alternate screen, renderer ANSI
  puro, pantallas y flujo staged preview/confirm.
- `src/cli.ts`, `src/cli/*.ts` — CLI de ejecución + comando `config`
  (`src/cli/config.ts`, `src/cli/usage.ts`), incluido dispatch/check TTY de
  `config tui`.
- `src/ledger/`, `src/gate/`, `src/artifacts/`, `src/landing/`, `src/store/` —
  ledger v2, gate/sellado, artifacts, landing/publish, store.
- `core/schemas/*`, `core/charters/*` (referencia legacy), `core/*.yaml`
  (incluye provider `llama` en `core/providers.yaml` y modelo
  `llama/muse-glimmer-1.5` en `core/models.yaml` con notas `PV-3`/`MD-5`),
  `core/policies/*`, `core/catalog/go.catalog.json`.
- `benchmark/evaluator/` — Evaluator A draft; `benchmark/metrics-spec.md`;
  `docs/benchmark-protocol.md`.
- `dev/README.md` — flujo de dogfooding nativo; `dev/tasks/`;
  `dev/probes/0046-native-alh-smoke.md`.
- `tests/` — 229 tests (incluye `tests/config-cli.test.ts` y
  `tests/config-tui.test.ts`).

---

## 8. Riesgos y decisiones abiertas

- C+ no es boundary de seguridad: el shell es libre y los permisos son
  política, no sandbox; repo real/secretos requieren cuidado B/A. Nunca
  imprimir keys ni commitear secretos.
- El smoke nativo no cubrió clarify, land/publish ni invocación directa de
  la CLI `alh` por el orquestador; la CLI está cubierta por tests.
- Modelo GPU-only: correr un worker a la vez; cuidado con memoria local.
- Benchmark: muestra chica, no rankear con 6 tareas/1 seed; juez
  independiente; oráculo de clarify; evaluador Docker aún sin ejercitar.
- Auto-compact: cache hit nativo 2.8%; D-10 y milestone 1.5 abiertos.
- La rama de configuración/TUI tiene TODO abiertos; no inventar decisiones
  ni resolverlos en docs. La CLI, la TUI MVP y los selectores de Models
  (dev-0052) shipped cubren solo el primer slice: no validan
  charters/schemas/policies/permissions, no tocan `models.lock`, override
  provenance ni health, y editar `roles.yaml` no cambia el modelo de los
  agentes nativos `alh-*`.
- TUI requiere TTY (`stdin.isTTY && stdout.isTTY`); sin TTY falla con exit 1
  sin salida de escape. La edición de Models usa solo controles seleccionables
  (picker de Compaction y checklist ordenada de Fallbacks), sin inputs de
  texto libre; las ediciones staged siguen requiriendo Preview + `y` explícito
  y una selección vacía de Fallbacks falla al aplicar con el error existente
  de `setModel` sin write/backup. El smoke PTY manual cubrió navegación Home →
  Roles → builder → Edit builder y, tras dev-0052, el picker de Compaction y
  la checklist de Fallbacks; los flujos interactivos más amplios están
  cubiertos por tests de app/fake-stream, no por un PTY automatizado
  exhaustivo.
- Provider `llama` tiene health/preflight `PV-3` TODO (`/props` devolvió
  `n_ctx: 0` sleeping; hechos por modelo desde `/v1/models`); en
  `llama/muse-glimmer-1.5`, `limits.output`, `json` y `reasoning` quedan
  unknown/ausentes y fallan cerrado donde se requieran (D-07). En dev-0050 no
  se cargó/llamó ningún modelo local; GPU-only, un worker a la vez.
