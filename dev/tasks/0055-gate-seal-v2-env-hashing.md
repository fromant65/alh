# Task 0055 — GateSeal v2, strict gate verify, filtered gate environment, multi-language hashing

## Goal

Implement the first half of the audit evidence-chain fixes (finding C-01 for
seal/verify), the gate environment allowlist decision (audit A-04 + resolved
Q5), and the broad default test/lockfile/toolchain hashing decision (audit
M-03 + resolved Q8), plus the signal handling gap (audit B-01 item 5).

Work ONLY in the linked worktree `/tmp/opencode/alh-audit-fixes`
(branch `fix/audit-20261219`). The main worktree's dirty `core/models.yaml`
and backup are user-owned; never touch them.

## Resolved contract from the user

- `GateSeal` bumps to `version: 2` and adds `command` (actual argv), `exit_code`,
  `signal`, `started_at`, `ended_at`; strict parsing/format validation.
- `gate verify` returns `valid: true` only if the seal is intact, pinned, and
  `result === "pass"`; expose `integrity_ok`, `passed`, `result`, `version`,
  and `legacy` where relevant.
- v1 seals are legacy read-only: `gate verify` may inspect them but must
  return `valid: false` and `legacy: true`; land/publish v1 rejection is the
  next slice (still do not let this slice weaken existing behavior).
- Gate child process environment: safe base + curated non-secret toolchain
  variables + explicit allow-by-name (`--allow-env` / `ALH_GATE_ENV_ALLOW`);
  never inherit arbitrary secrets; every passed env value enters `env_hash`.
- Test/lockfile hashing defaults cover common multi-language layouts;
  all present known lockfiles are hashed and detected toolchain versions are
  included in env hashing. (A per-project override file is a follow-up slice;
  do not invent one here.)

## Detailed behavior contract

### 1. GateSeal v2 (`src/gate/seal.ts`)

- `GateSeal` v2 required fields:
  - `version: 2`
  - `command_id`: non-empty string
  - `command`: non-empty array of non-empty strings (actual argv)
  - `exit_code`: integer >= 0 or `null`
  - `signal`: non-empty string or `null`
  - `started_at`, `ended_at`, `created_at`: valid ISO/date-parseable timestamps;
    `ended_at` must not precede `started_at`
  - `tree_hash`: lowercase hex git tree id (40 or 64 chars)
  - `test_files_hash`, `env_hash`, `cache_key`, `log_sha256`: 64 lowercase hex
  - `result`: `"pass" | "fail" | "invalid"`
  - `env_allow`: array of unique valid environment variable names
    (`^[A-Za-z_][A-Za-z0-9_]*$`), sorted by `sealGate` (the names of env vars
    effectively passed to the child and used in `env_hash`)
- `parseGateSeal`/`readGateSeal` strictly validate v2 fields and hash formats.
  They also accept `version: 1` legacy seals (old required field shape) for
  read-only inspection; reject unknown versions and malformed fields.
- `sealGate` writes only v2 seals. Its input must accept the new metadata
  (`command`, `exitCode`, `signal`, `startedAt`, `endedAt`, `envAllow`) and
  output sorted `env_allow`.
- `envHash` must hash deterministic JSON including toolchains, lockfiles and
  sorted env values (see §3). Do not store env values in the seal — only
  `env_hash` and sorted variable names in `env_allow`.

### 2. `runGate` and `gate verify`

- `runGate` records `started_at` immediately before spawn and `ended_at` after
  spawn returns; `command` is the exact argv; `exit_code` is
  `spawned.status ?? null`; `signal` is `spawned.signal ?? null`.
- Outcomes:
  - exit 0 -> `pass` (unless tree changed);
  - non-zero exit code -> `fail` with that `exit_code` recorded;
  - timeout (`ETIMEDOUT`) -> `invalid`, reason mentions timeout, `exit_code:
    null` and signal recorded if present;
  - spawn error -> `invalid`, reason mentions spawn error, `exit_code: null`;
  - terminated by external signal (`status === null`, `signal !== null`, no
    error) -> `invalid` with reason mentioning the signal (do not seal as
    plain `fail` silently);
  - tree changed during command -> `invalid` as before.
- `gate verify` (`src/cli/gate.ts`):
  - Keep existing hash checks (`tree`, `test_files`, `env`, `cache_key`, `log`)
    and add `pinned` check: `refs/alh/gates/<tree_hash>` exists and points at
    `tree_hash`.
  - Recompute `env_hash` using the seal's `env_allow` variable names from the
    current process environment (so allowed variables affect verification and
    no flag is required on verify). Recompute test hash over the seal tree.
  - For v2 output:
    `{ valid, version: 2, integrity_ok, passed, result, checks }` where
    `integrity_ok` = all checks ok (including pinned) and
    `valid = integrity_ok && result === "pass"`. An authentic seal with
    `result: "fail"` therefore has `integrity_ok: true`, `passed: false`,
    `valid: false`.
  - For v1 legacy output: `legacy: true`, `valid: false`, and best-effort
    `checks`/`integrity_ok`/`passed`/`result`; do not throw on a well-formed v1
    seal, but malformed seals/missing logs still exit 1 via thrown error.
  - `checks` entries keep `{ ok, expected, actual }` shape; `pinned` can use
    expected tree hash and actual pinned ref target (or empty string).
- `gate run` CLI accepts `--allow-env <name[,name...]>` (comma-separated;
  optional). `ALH_GATE_ENV_ALLOW` env var supports the same comma-separated
  list in both CLI and library entry points. Invalid variable names fail
  before running the command with a clear error (CLI exit 1).
- Child process receives ONLY the resolved filtered environment (not
  `process.env` by inheritance); `ALH_GATE_ENV_ALLOW` itself is not passed
  unless explicitly allowed by name.

### 3. Environment allowlist, toolchains, lockfiles (`src/gate/run.ts`, `src/gate/tree.ts`)

- Base always-allowed names (when present in `process.env`):
  `PATH`, `HOME`, `TMPDIR`, `LANG`, `LC_ALL`, `TZ`, `CI`, `NODE_ENV`, `BUN_ENV`.
- Curated non-secret toolchain names also allowed by default when present
  (exclude credential/URL/token vars such as `PIP_INDEX_URL`, `GOPROXY`,
  `NPM_CONFIG_*TOKEN`, `*_KEY`, `*_TOKEN`, `*_SECRET`):
  - Go: `GOPATH`, `GOMODCACHE`, `GOCACHE`, `GOROOT`, `GOENV`, `GOTOOLCHAIN`, `GOFLAGS`
  - Rust: `CARGO_HOME`, `RUSTUP_HOME`, `RUSTUP_TOOLCHAIN`, `CARGO_TARGET_DIR`, `RUSTFLAGS`
  - Python: `VIRTUAL_ENV`, `CONDA_PREFIX`, `CONDA_DEFAULT_ENV`, `PYTHONPATH`, `PYTHONHOME`
  - Java/other: `JAVA_HOME`, `MAVEN_HOME`, `M2_HOME`, `GRADLE_HOME`, `GRADLE_USER_HOME`, `DOTNET_ROOT`
- Extra names come from `--allow-env` / `ALH_GATE_ENV_ALLOW`; dedupe and sort.
  The seal's `env_allow` records the effective names actually passed (base +
  curated + extras that were present in `process.env`), sorted.
- `testFilesHash` default matching over the sealed tree must include common
  layouts, at minimum:
  - any file under `tests/`, `test/`, `__tests__/`, `spec/`
  - suffixes/names: `*.test.ts`, `*.test.tsx`, `*.test.js`, `*.test.jsx`,
    `*.test.mjs`, `*.test.cjs`, `*.spec.ts`, `*.spec.tsx`, `*.spec.js`,
    `*.spec.jsx`, `*.spec.mjs`, `*.spec.cjs`, `*_test.go`, `test_*.py`,
    `*_test.py`, `*_test.rs`, `test_*.rs`, `*Test.java`, `*Tests.java`,
    `*_test.rb`, `*_spec.rb`
  - keep sorting path/blob pairs and SHA-256 canonical format.
- Lockfile hashing must include ALL present known lockfiles in the sealed tree
  (root or nested), sorted by path, e.g. `bun.lock`, `bun.lockb`,
  `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `go.sum`, `Cargo.lock`,
  `uv.lock`, `poetry.lock`, `Pipfile.lock`, `Gemfile.lock`, `composer.lock`,
  `deno.lock`, `packages.lock.json`, `mix.lock`. Canonical content hash must
  change when any lockfile changes; no lockfiles -> deterministic empty hash
  (e.g. sha256 of empty string).
- Toolchain versions in env hash: always include Bun and Git versions; when
  tracked files indicate another stack (e.g. Go `go.mod`/`*.go`,
  Rust `Cargo.toml`/`*.rs`, Python `*.py`/`pyproject.toml`/requirements/
  lockfiles, JS/TS `package.json`/`*.js`/`*.ts`, Java `pom.xml`/`build.gradle`/
  `*.java`), detect the relevant executable version deterministically (for
  example `go version`, `rustc --version`, `python3 --version`, `node --version`,
  `java -version`), handling missing executables deterministically without
  crashing. Tests should use temp fake executables in PATH or injected runner
  so they do not depend on system toolchains.
- `environmentHash(worktree, treeHash, envAllow?)` must be deterministic from
  the tree, lockfile contents, toolchain versions, and the resolved env names
  (allow either a function signature or exported helpers that make this
  testable; update callers).

## Scope (allowed paths)

- `src/gate/seal.ts`
- `src/gate/run.ts`
- `src/gate/tree.ts`
- `src/cli/gate.ts`
- `src/cli/usage.ts` (only if needed to list `--allow-env`)
- `tests/gate.test.ts`
- `tests/cli-native.test.ts`
- optional new focused test file(s) such as `tests/gate-seal-v2.test.ts` or
  `tests/gate-env.test.ts` (within `tests/`)

Do NOT edit `src/cli/landing.ts`, `src/landing/**`, `src/ledger/**`,
`src/config/**`, `core/**`, `docs/**`, `benchmark/**`, package files, or tests
outside the allowed list. Do not implement land/publish seal verification or
project-level test-pattern override here; those are follow-up slices. Do not
add dependencies.

## Required tests (test-first; record observed RED)

Update existing tests and add regression coverage for:
- v2 seal fields/timestamps/command/exit_code/signal/env_allow on pass, fail,
  timeout, spawn error, and signal termination; strict parse rejection of
  malformed v2 fields/hash formats/unknown version; v1 legacy inspection.
- `gate verify` valid pass v2; authentic fail seal (`integrity_ok: true`,
  `passed: false`, `valid: false`); tampered log/tests/env/cache; unpinned tree
  ref (`pinned.ok: false`, valid false); v1 seal returns `legacy: true`,
  `valid: false`; malformed/missing input still errors.
- Env filtering: arbitrary/unlisted vars (including API-key-like names) absent
  from child; base vars available; `--allow-env` / `ALH_GATE_ENV_ALLOW` pass
  allowed vars and change env hash; invalid names rejected; secret values never
  appear in seal/output; verify recomputes env from seal `env_allow`.
- Multi-language `testFilesHash` patterns; all lockfiles hashed and stable;
  toolchain detection changes env hash when detected version changes (fake
  binaries in PATH or injectable runner); no external system tools required.
- Existing gate/CLI-native behavior remains green; update existing assertions
  that expect v1 fields/output keys.

## Constraints

- Work ONLY in `/tmp/opencode/alh-audit-fixes`; never touch the main worktree or
  its dirty config/backup.
- No new dependencies, no network, no local model calls, no secrets printed,
  no commit/stage/push. English artifacts.
- Commands with `export PATH="$HOME/.bun/bin:$PATH"`.

## Acceptance

- A1 v2 seals record full metadata; strict parsing and legacy v1 read-only
  inspection work.
- A2 `gate verify` returns `valid` only for intact+pinned+pass v2; exposes
  `integrity_ok`/`passed`/`result`/`version`/`legacy`; checks include pinned.
- A3 Gate child env is filtered to base+curated+explicit names, values hashed,
  names stored; secrets not inherited; CLI/`ALH_GATE_ENV_ALLOW` allowlist works.
- A4 Default test/lockfile/toolchain hashing is multi-language and
  deterministic; all present lockfiles covered.
- A5 `python3 core/schemas/validate.py`, `bun test`, `bun run typecheck` pass;
  only allowed files changed.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
python3 core/schemas/validate.py
bun test
bun run typecheck
```

## Handoff (return exactly this)

```text
status: completed | partial | blocked
summary: <what changed and why>
files_changed:
  - <path>: <change>
tdd:
  - RED: <observed failing tests/evidence before implementation>
  - GREEN: <observed passing tests/evidence>
validation:
  - bun test: <result>
  - bun run typecheck: <result>
  - python3 core/schemas/validate.py: <result>
risks:
  - <remaining risk or none>
```
