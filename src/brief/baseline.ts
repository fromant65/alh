import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import * as path from "node:path";
import { environmentHash, runGate } from "../gate/run";

export interface BaselineFailure {
  command: string;
  note?: string;
}

export interface BaselineResult {
  version: 1;
  base_commit: string;
  command_id: string;
  command: string;
  env_hash: string;
  result: "pass" | "fail" | "invalid";
  failures: BaselineFailure[];
  created_at: string;
  log_path: string;
  seal_path: string;
}

export class BaselineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BaselineError";
  }
}

function sha256Hex(data: string): string {
  return createHash("sha256").update(data).digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function headOf(worktree: string): string {
  try {
    return execFileSync("git", ["-C", worktree, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new BaselineError(`could not resolve HEAD in ${worktree}: ${message}`);
  }
}

function baselineCacheKey(input: {
  baseCommit: string;
  commandId: string;
  command: string[];
  envHashValue: string;
}): string {
  return sha256Hex(
    JSON.stringify({
      base_commit: input.baseCommit,
      command_id: input.commandId,
      command: input.command,
      env_hash: input.envHashValue,
    }),
  );
}

function readCache(
  cachePath: string,
  expected: {
    baseCommit: string;
    commandId: string;
    command: string;
    envHashValue: string;
  },
): BaselineResult | null {
  if (!existsSync(cachePath)) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(cachePath, "utf8"));
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (parsed.version !== 1) return null;
  if (parsed.base_commit !== expected.baseCommit) return null;
  if (parsed.command_id !== expected.commandId) return null;
  if (parsed.command !== expected.command) return null;
  if (parsed.env_hash !== expected.envHashValue) return null;
  if (parsed.result !== "pass" && parsed.result !== "fail") return null;

  return parsed as unknown as BaselineResult;
}

function writeJsonAtomic(file: string, value: unknown): void {
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true });
  const temp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);

  let fd: number | undefined;
  try {
    fd = openSync(temp, "w");
    writeSync(fd, `${JSON.stringify(value, null, 2)}\n`);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(temp, file);
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // best effort close
      }
    }
    rmSync(temp, { force: true });
    throw error;
  }
}

export function runBaseline(input: {
  worktree: string;
  baseCommit: string;
  command: string[];
  commandId: string;
  storeRoot: string;
  timeoutMs?: number;
}): BaselineResult {
  const head = headOf(input.worktree);
  if (head !== input.baseCommit) {
    throw new BaselineError(
      `base commit mismatch: expected ${input.baseCommit}, found ${head}`,
    );
  }

  const envHashValue = environmentHash(input.worktree);
  const displayCommand = input.command.join(" ");
  const key = baselineCacheKey({
    baseCommit: input.baseCommit,
    commandId: input.commandId,
    command: input.command,
    envHashValue,
  });
  const baselineDir = path.join(input.storeRoot, "baseline");
  const cachePath = path.join(baselineDir, `${key}.json`);
  const logPath = path.join(baselineDir, `${key}.log`);
  const sealPath = path.join(baselineDir, `${key}.seal.json`);

  const cached = readCache(cachePath, {
    baseCommit: input.baseCommit,
    commandId: input.commandId,
    command: displayCommand,
    envHashValue,
  });
  if (cached !== null) return cached;

  const gateInput: Parameters<typeof runGate>[0] = {
    worktree: input.worktree,
    command: input.command,
    commandId: input.commandId,
    logPath,
    sealPath,
  };
  if (input.timeoutMs !== undefined) gateInput.timeoutMs = input.timeoutMs;
  const gate = runGate(gateInput);

  const result: BaselineResult = {
    version: 1,
    base_commit: input.baseCommit,
    command_id: input.commandId,
    command: displayCommand,
    env_hash: envHashValue,
    result: gate.outcome,
    failures:
      gate.outcome === "fail"
        ? [{ command: displayCommand, note: "baseline gate failed" }]
        : [],
    created_at: new Date().toISOString(),
    log_path: logPath,
    seal_path: sealPath,
  };

  if (gate.outcome !== "invalid") {
    writeJsonAtomic(cachePath, result);
  }
  return result;
}
