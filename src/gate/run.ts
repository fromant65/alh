import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import * as path from "node:path";
import { envHash, sealGate, type GateSealV2 } from "./seal";
import { gitTreeHash, listTreeBlobs, lockfilesHash, pinGateTree, testFilesHash } from "./tree";

export type GateOutcome = "pass" | "fail" | "invalid";

export interface RunGateResult {
  outcome: GateOutcome;
  seal: GateSealV2 | null;
  reason?: string;
}

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Safe base environment names passed to a gate child when present. */
export const BASE_ENV_ALLOWLIST = [
  "PATH",
  "HOME",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "TZ",
  "CI",
  "NODE_ENV",
  "BUN_ENV",
] as const;

/** Non-secret toolchain variables passed by default when present. */
export const CURATED_TOOLCHAIN_ENV_ALLOWLIST = [
  "GOPATH",
  "GOMODCACHE",
  "GOCACHE",
  "GOROOT",
  "GOENV",
  "GOTOOLCHAIN",
  "GOFLAGS",
  "CARGO_HOME",
  "RUSTUP_HOME",
  "RUSTUP_TOOLCHAIN",
  "CARGO_TARGET_DIR",
  "RUSTFLAGS",
  "VIRTUAL_ENV",
  "CONDA_PREFIX",
  "CONDA_DEFAULT_ENV",
  "PYTHONPATH",
  "PYTHONHOME",
  "JAVA_HOME",
  "MAVEN_HOME",
  "M2_HOME",
  "GRADLE_HOME",
  "GRADLE_USER_HOME",
  "DOTNET_ROOT",
] as const;

export function isValidEnvName(name: string): boolean {
  return ENV_NAME_RE.test(name);
}

/** Parse a comma-separated allow-by-name list, rejecting invalid names. */
export function parseEnvAllowList(raw: string, source = "env allowlist"): string[] {
  if (raw.trim().length === 0) return [];
  const names = raw.split(",").map((part) => part.trim());
  for (const name of names) {
    if (!ENV_NAME_RE.test(name)) {
      throw new Error(`${source}: invalid environment variable name ${JSON.stringify(name)}`);
    }
  }
  return names;
}

/** Resolve effective env names: base + curated + extras that are present. */
export function resolveEnvAllowlist(options: {
  extraAllow?: readonly string[];
  env?: NodeJS.ProcessEnv;
} = {}): string[] {
  const env = options.env ?? process.env;
  const extra = options.extraAllow ?? [];
  for (const name of extra) {
    if (!ENV_NAME_RE.test(name)) {
      throw new Error(`invalid environment variable name ${JSON.stringify(name)}`);
    }
  }
  const names = new Set<string>([
    ...BASE_ENV_ALLOWLIST,
    ...CURATED_TOOLCHAIN_ENV_ALLOWLIST,
    ...extra,
  ]);
  return [...names].filter((name) => env[name] !== undefined).sort();
}

export function collectEnvValues(
  names: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const name of [...names].sort()) {
    const value = env[name];
    if (value !== undefined) values[name] = value;
  }
  return values;
}

function normalizeAllowInput(
  input: readonly string[] | string | undefined,
  source: string,
): string[] {
  if (input === undefined) return [];
  if (typeof input === "string") return parseEnvAllowList(input, source);
  const names: string[] = [];
  for (const name of input) {
    if (!ENV_NAME_RE.test(name)) {
      throw new Error(`${source}: invalid environment variable name ${JSON.stringify(name)}`);
    }
    names.push(name);
  }
  return names;
}

function resolveExtraEnvNames(
  inputAllow: readonly string[] | string | undefined,
  aliasAllow: readonly string[] | string | undefined,
  env: NodeJS.ProcessEnv,
): string[] {
  const names: string[] = [
    ...normalizeAllowInput(inputAllow, "allow-env"),
    ...normalizeAllowInput(aliasAllow, "allow-env"),
  ];
  const envAllowRaw = env["ALH_GATE_ENV_ALLOW"];
  if (envAllowRaw !== undefined) {
    names.push(...parseEnvAllowList(envAllowRaw, "ALH_GATE_ENV_ALLOW"));
  }
  return names;
}

function executableVersion(executable: string, args: readonly string[]): string {
  const result = spawnSync(executable, [...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 10_000,
  });
  if (result.error !== undefined && result.error !== null) return "missing";
  const stdout = (result.stdout ?? "").trim();
  const stderr = (result.stderr ?? "").trim();
  const output = [stdout, stderr].filter((part) => part.length > 0).join("\n");
  if (output.length > 0) return output;
  return result.status === 0 ? "" : `exit:${String(result.status)}`;
}

function detectToolchains(worktree: string, treeHash: string): Record<string, string> {
  const bases = listTreeBlobs(worktree, treeHash).map((entry) =>
    path.posix.basename(entry.path),
  );
  const toolchains: Record<string, string> = {
    bun: Bun.version,
    git: executableVersion("git", ["--version"]),
  };

  const hasGo = bases.some(
    (base) => base === "go.mod" || base === "go.sum" || base.endsWith(".go"),
  );
  if (hasGo) toolchains["go"] = executableVersion("go", ["version"]);

  const hasRust = bases.some(
    (base) => base === "Cargo.toml" || base === "Cargo.lock" || base.endsWith(".rs"),
  );
  if (hasRust) toolchains["rust"] = executableVersion("rustc", ["--version"]);

  const hasPython = bases.some(
    (base) =>
      base.endsWith(".py") ||
      base === "pyproject.toml" ||
      base === "Pipfile" ||
      base === "requirements" ||
      /^requirements.*\.txt$/.test(base) ||
      base === "uv.lock" ||
      base === "poetry.lock" ||
      base === "Pipfile.lock",
  );
  if (hasPython) toolchains["python"] = executableVersion("python3", ["--version"]);

  const hasJsTs = bases.some(
    (base) =>
      base === "package.json" ||
      /\.(?:[cm]?js|jsx|ts|tsx)$/.test(base) ||
      base === "bun.lock" ||
      base === "bun.lockb" ||
      base === "package-lock.json" ||
      base === "pnpm-lock.yaml" ||
      base === "yarn.lock" ||
      base === "deno.json" ||
      base === "deno.jsonc" ||
      base === "deno.lock",
  );
  if (hasJsTs) toolchains["node"] = executableVersion("node", ["--version"]);

  const hasJava = bases.some(
    (base) =>
      base === "pom.xml" ||
      base === "build.gradle" ||
      base === "build.gradle.kts" ||
      base.endsWith(".java"),
  );
  if (hasJava) toolchains["java"] = executableVersion("java", ["-version"]);

  return toolchains;
}

export function environmentHash(
  worktree: string,
  treeHash: string,
  envAllow?: readonly string[] | string,
): string {
  let envNames: readonly string[];
  if (envAllow === undefined) {
    const envAllowRaw = process.env["ALH_GATE_ENV_ALLOW"];
    const extraAllow =
      envAllowRaw === undefined
        ? []
        : parseEnvAllowList(envAllowRaw, "ALH_GATE_ENV_ALLOW");
    envNames = resolveEnvAllowlist({ extraAllow, env: process.env });
  } else if (typeof envAllow === "string") {
    envNames = parseEnvAllowList(envAllow, "envAllow");
  } else {
    envNames = envAllow;
  }
  for (const name of envNames) {
    if (!ENV_NAME_RE.test(name)) {
      throw new Error(`invalid environment variable name ${JSON.stringify(name)}`);
    }
  }
  const env = collectEnvValues(envNames, process.env);
  return envHash({
    toolchains: detectToolchains(worktree, treeHash),
    lockfiles: { lockfiles: lockfilesHash(worktree, treeHash) },
    env,
  });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const PROCESS_GROUP_WAIT_MS = 2_000;

function sleepSync(ms: number): void {
  if (ms <= 0) return;
  const bun = (globalThis as { Bun?: { sleepSync?: (ms: number) => void } }).Bun;
  if (typeof bun?.sleepSync === "function") {
    bun.sleepSync(ms);
    return;
  }
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function processGroupAlive(pgid: number): boolean {
  if (!Number.isInteger(pgid) || pgid <= 0) return false;
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Kill the detached gate command's process group and wait for it to exit. */
function terminateProcessGroup(pgid: number | undefined): void {
  if (process.platform === "win32") return;
  if (pgid === undefined || !Number.isInteger(pgid) || pgid <= 0) return;
  try {
    process.kill(-pgid, "SIGKILL");
  } catch {
    // ESRCH means the group is already gone; any other error is best-effort.
    return;
  }
  const deadline = Date.now() + PROCESS_GROUP_WAIT_MS;
  while (processGroupAlive(pgid) && Date.now() < deadline) {
    sleepSync(10);
  }
}

/** Truncate the log, run the command with stdout+stderr redirected to it. */
function runCommand(
  command: readonly string[],
  cwd: string,
  logPath: string,
  timeoutMs: number | undefined,
  childEnv: Record<string, string>,
) {
  mkdirSync(path.dirname(logPath), { recursive: true });
  const logFd = openSync(logPath, "w");
  try {
    // Tolerate the missing `detached` field in older Node type definitions;
    // runtime spawnSync supports it and it creates the gate's own group.
    const options: SpawnSyncOptions & { detached: boolean } = {
      cwd,
      env: childEnv,
      stdio: ["ignore", logFd, logFd],
      killSignal: "SIGKILL",
      detached: process.platform !== "win32",
    };
    if (timeoutMs !== undefined) options.timeout = timeoutMs;
    const startedAt = new Date().toISOString();
    const spawned = spawnSync(command[0]!, command.slice(1), options);
    // Timeout only kills the direct child. Kill the detached process group and
    // wait for it so background descendants cannot mutate the log or worktree
    // after the gate returns, even on normal completion.
    terminateProcessGroup(spawned.pid);
    const endedAt = new Date().toISOString();
    return { spawned, startedAt, endedAt };
  } finally {
    closeSync(logFd);
  }
}

/**
 * Pin the before tree, hash it, run the command, hash again, and seal every
 * terminal outcome with the pinned before tree. A tree that moved during the
 * run is never sealed as proof: it is `invalid`. A pin failure is also
 * `invalid` with no seal, because the proof could not be preserved.
 */
export function runGate(input: {
  worktree: string;
  command: string[];
  commandId: string;
  logPath: string;
  sealPath: string;
  cwd?: string;
  timeoutMs?: number;
  allowEnv?: readonly string[] | string;
  envAllow?: readonly string[] | string;
}): RunGateResult {
  if (input.command[0] === undefined) throw new Error("runGate: command must not be empty");

  const extraNames = resolveExtraEnvNames(input.allowEnv, input.envAllow, process.env);
  const envNames = resolveEnvAllowlist({ extraAllow: extraNames, env: process.env });

  const treeBefore = gitTreeHash(input.worktree);
  try {
    pinGateTree(input.worktree, treeBefore);
  } catch (error) {
    // Without a pinned tree the seal proves nothing; claim no pass/fail.
    return {
      outcome: "invalid",
      seal: null,
      reason: `could not pin gate tree: ${messageOf(error)}`,
    };
  }
  const testsBefore = testFilesHash(input.worktree, treeBefore);
  const envHashBefore = environmentHash(input.worktree, treeBefore, envNames);
  const childEnv = collectEnvValues(envNames, process.env);

  const { spawned, startedAt, endedAt } = runCommand(
    input.command,
    input.cwd ?? input.worktree,
    input.logPath,
    input.timeoutMs,
    childEnv,
  );

  const spawnedError = spawned.error as NodeJS.ErrnoException | null | undefined;
  const spawnError =
    spawnedError === undefined || spawnedError === null ? undefined : spawnedError;
  const exitCode = spawnError === undefined ? (spawned.status ?? null) : null;
  const signal = spawned.signal ?? null;

  const seal = (outcome: GateOutcome, reason?: string): RunGateResult => {
    const sealed = sealGate({
      sealPath: input.sealPath,
      commandId: input.commandId,
      command: input.command,
      treeHash: treeBefore,
      testFilesHash: testsBefore,
      envHash: envHashBefore,
      logPath: input.logPath,
      result: outcome,
      exitCode,
      signal,
      startedAt,
      endedAt,
      envAllow: envNames,
    });
    return reason === undefined ? { outcome, seal: sealed } : { outcome, seal: sealed, reason };
  };

  let treeAfter: string;
  try {
    treeAfter = gitTreeHash(input.worktree);
  } catch (error) {
    return seal("invalid", `could not re-hash tree: ${messageOf(error)}`);
  }

  if (treeAfter !== treeBefore) return seal("invalid", "tree changed during the gate command");

  if (spawnError !== undefined) {
    if (spawnError.code === "ETIMEDOUT") {
      const limit = input.timeoutMs === undefined ? "" : ` after ${input.timeoutMs}ms`;
      return seal("invalid", `command timed out${limit}`);
    }
    return seal("invalid", `spawn failed: ${spawnError.message}`);
  }

  if (spawned.status === null) {
    if (signal !== null) {
      return seal("invalid", `command terminated by signal ${signal}`);
    }
    return seal("invalid", "command did not report an exit status");
  }

  return spawned.status === 0 ? seal("pass") : seal("fail");
}
