import { execFileSync, spawnSync, type SpawnSyncOptions } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import * as path from "node:path";
import { envHash, sealGate, sha256File, type GateSeal } from "./seal";
import { gitTreeHash, pinGateTree, testFilesHash } from "./tree";

export type GateOutcome = "pass" | "fail" | "invalid";

export interface RunGateResult {
  outcome: GateOutcome;
  seal: GateSeal | null;
  reason?: string;
}

/** Only these variables may influence a gate result; everything else is ignored. */
const ENV_ALLOWLIST = ["NODE_ENV", "BUN_ENV", "CI", "TZ"] as const;

const LOCKFILES = [
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
] as const;

function gitVersion(): string {
  try {
    return execFileSync("git", ["--version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "unknown";
  }
}

function lockfileHash(worktree: string): string {
  for (const name of LOCKFILES) {
    const file = path.join(worktree, name);
    if (existsSync(file)) return sha256File(file);
  }
  return "none";
}

export function environmentHash(worktree: string): string {
  const env: Record<string, string> = {};
  for (const key of ENV_ALLOWLIST) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return envHash({
    bunVersion: Bun.version,
    gitVersion: gitVersion(),
    lockfileSha256: lockfileHash(worktree),
    env,
  });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Truncate the log, run the command with stdout+stderr redirected to it. */
function runCommand(
  command: readonly string[],
  cwd: string,
  logPath: string,
  timeoutMs: number | undefined,
) {
  mkdirSync(path.dirname(logPath), { recursive: true });
  const logFd = openSync(logPath, "w");
  try {
    const options: SpawnSyncOptions = {
      cwd,
      stdio: ["ignore", logFd, logFd],
      killSignal: "SIGKILL",
    };
    if (timeoutMs !== undefined) options.timeout = timeoutMs;
    return spawnSync(command[0]!, command.slice(1), options);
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
}): RunGateResult {
  if (input.command[0] === undefined) throw new Error("runGate: command must not be empty");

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
  const envHashBefore = environmentHash(input.worktree);

  const spawned = runCommand(
    input.command,
    input.cwd ?? input.worktree,
    input.logPath,
    input.timeoutMs,
  );

  const seal = (outcome: GateOutcome, reason?: string): RunGateResult => {
    const sealed = sealGate({
      sealPath: input.sealPath,
      commandId: input.commandId,
      treeHash: treeBefore,
      testFilesHash: testsBefore,
      envHash: envHashBefore,
      logPath: input.logPath,
      result: outcome,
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

  const spawnError = spawned.error as NodeJS.ErrnoException | undefined;
  if (spawnError !== undefined) {
    if (spawnError.code === "ETIMEDOUT") {
      const limit = input.timeoutMs === undefined ? "" : ` after ${input.timeoutMs}ms`;
      return seal("invalid", `command timed out${limit}`);
    }
    return seal("invalid", `spawn failed: ${spawnError.message}`);
  }

  return spawned.status === 0 ? seal("pass") : seal("fail");
}
