import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";

export interface GateSealV1 {
  version: 1;
  command_id: string;
  tree_hash: string;
  test_files_hash: string;
  env_hash: string;
  cache_key: string;
  log_sha256: string;
  result: "pass" | "fail" | "invalid";
  created_at: string;
}

export interface GateSealV2 {
  version: 2;
  command_id: string;
  command: string[];
  exit_code: number | null;
  signal: string | null;
  started_at: string;
  ended_at: string;
  created_at: string;
  tree_hash: string;
  test_files_hash: string;
  env_hash: string;
  cache_key: string;
  log_sha256: string;
  result: "pass" | "fail" | "invalid";
  env_allow: string[];
}

export type GateSeal = GateSealV1 | GateSealV2;

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const TREE_HASH_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sealStringField(
  raw: Record<string, unknown>,
  key: string,
  source: string,
): string {
  const value = raw[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${source}: '${key}' must be a non-empty string`);
  }
  return value;
}

function sealTimestampField(
  raw: Record<string, unknown>,
  key: string,
  source: string,
): { value: string; time: number } {
  const value = raw[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${source}: '${key}' must be a valid timestamp string`);
  }
  const time = Date.parse(value);
  if (Number.isNaN(time)) {
    throw new Error(`${source}: '${key}' must be a valid ISO/date-parseable timestamp`);
  }
  return { value, time };
}

function sealHashField(
  raw: Record<string, unknown>,
  key: string,
  source: string,
  pattern: RegExp,
): string {
  const value = raw[key];
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new Error(`${source}: '${key}' must be a valid lowercase hex hash`);
  }
  return value;
}

function sealResultField(raw: Record<string, unknown>, source: string): GateSeal["result"] {
  const result = raw["result"];
  if (result !== "pass" && result !== "fail" && result !== "invalid") {
    throw new Error(`${source}: 'result' must be one of: pass, fail, invalid`);
  }
  return result;
}

function parseGateSealV1(record: Record<string, unknown>, source: string): GateSealV1 {
  const command_id = sealStringField(record, "command_id", source);
  const tree_hash = sealStringField(record, "tree_hash", source);
  const test_files_hash = sealStringField(record, "test_files_hash", source);
  const env_hash = sealStringField(record, "env_hash", source);
  const cache_key = sealStringField(record, "cache_key", source);
  const log_sha256 = sealStringField(record, "log_sha256", source);
  const result = sealResultField(record, source);
  const created_at = sealTimestampField(record, "created_at", source).value;
  return {
    version: 1,
    command_id,
    tree_hash,
    test_files_hash,
    env_hash,
    cache_key,
    log_sha256,
    result,
    created_at,
  };
}

function parseGateSealV2(record: Record<string, unknown>, source: string): GateSealV2 {
  const command_id = sealStringField(record, "command_id", source);

  const commandRaw = record["command"];
  const commandError = `${source}: 'command' must be a non-empty array of strings whose first element is non-empty`;
  if (!Array.isArray(commandRaw) || commandRaw.length === 0) {
    throw new Error(commandError);
  }
  const command: string[] = [];
  for (let index = 0; index < commandRaw.length; index += 1) {
    const arg = commandRaw[index];
    if (typeof arg !== "string" || (index === 0 && arg.length === 0)) {
      throw new Error(commandError);
    }
    command.push(arg);
  }

  const exitCodeRaw = record["exit_code"];
  if (
    exitCodeRaw !== null &&
    (typeof exitCodeRaw !== "number" ||
      !Number.isInteger(exitCodeRaw) ||
      exitCodeRaw < 0)
  ) {
    throw new Error(`${source}: 'exit_code' must be an integer >= 0 or null`);
  }

  const signalRaw = record["signal"];
  if (
    signalRaw !== null &&
    (typeof signalRaw !== "string" || signalRaw.length === 0)
  ) {
    throw new Error(`${source}: 'signal' must be a non-empty string or null`);
  }

  const started = sealTimestampField(record, "started_at", source);
  const ended = sealTimestampField(record, "ended_at", source);
  if (ended.time < started.time) {
    throw new Error(`${source}: 'ended_at' must not precede 'started_at'`);
  }
  const created_at = sealTimestampField(record, "created_at", source).value;

  const tree_hash = sealHashField(record, "tree_hash", source, TREE_HASH_RE);
  const test_files_hash = sealHashField(record, "test_files_hash", source, SHA256_RE);
  const env_hash = sealHashField(record, "env_hash", source, SHA256_RE);
  const cache_key = sealHashField(record, "cache_key", source, SHA256_RE);
  const log_sha256 = sealHashField(record, "log_sha256", source, SHA256_RE);

  const result = sealResultField(record, source);

  const envAllowRaw = record["env_allow"];
  if (!Array.isArray(envAllowRaw)) {
    throw new Error(`${source}: 'env_allow' must be an array of environment variable names`);
  }
  const env_allow: string[] = [];
  const seen = new Set<string>();
  for (const name of envAllowRaw) {
    if (typeof name !== "string" || !ENV_NAME_RE.test(name)) {
      throw new Error(
        `${source}: 'env_allow' entries must be valid environment variable names`,
      );
    }
    if (seen.has(name)) {
      throw new Error(`${source}: 'env_allow' must not contain duplicate names`);
    }
    seen.add(name);
    env_allow.push(name);
  }
  const sortedEnvAllow = [...env_allow].sort();
  if (env_allow.some((name, index) => name !== sortedEnvAllow[index])) {
    throw new Error(`${source}: 'env_allow' must be sorted`);
  }

  return {
    version: 2,
    command_id,
    command,
    exit_code: exitCodeRaw,
    signal: signalRaw,
    started_at: started.value,
    ended_at: ended.value,
    created_at,
    tree_hash,
    test_files_hash,
    env_hash,
    cache_key,
    log_sha256,
    result,
    env_allow,
  };
}

/** Strictly validate a decoded seal object. Never trusts fields from disk. */
export function parseGateSeal(raw: unknown, source = "gate seal"): GateSeal {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`${source} must be a JSON object`);
  }
  const record = raw as Record<string, unknown>;
  const version = record["version"];
  if (version === 1) return parseGateSealV1(record, source);
  if (version === 2) return parseGateSealV2(record, source);
  throw new Error(`${source}: 'version' must be 1 or 2`);
}

/** Read and strictly parse a seal file with clear error messages. */
export function readGateSeal(file: string): GateSeal {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    throw new Error(`could not read seal ${file}: ${messageOf(error)}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`invalid seal JSON in ${file}: ${messageOf(error)}`);
  }
  return parseGateSeal(raw, `invalid seal ${file}`);
}

export function sha256File(file: string): string {
  return sha256Hex(readFileSync(file));
}

export interface EnvHashParts {
  toolchains?: Record<string, string>;
  lockfiles?: Record<string, string>;
  env: Record<string, string>;
  /** Legacy single-field inputs retained for compatibility. */
  bunVersion?: string;
  gitVersion?: string;
  lockfileSha256?: string;
}

function sortedStringRecord(
  record: Record<string, string | undefined>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const key of Object.keys(record).sort()) {
    const value = record[key];
    if (value !== undefined) result[key] = value;
  }
  return result;
}

/** Toolchain + lockfile + allowlisted env, serialized with sorted keys. */
export function envHash(parts: EnvHashParts): string {
  const toolchains: Record<string, string | undefined> = {};
  if (parts.bunVersion !== undefined) toolchains["bun"] = parts.bunVersion;
  if (parts.gitVersion !== undefined) toolchains["git"] = parts.gitVersion;
  Object.assign(toolchains, parts.toolchains ?? {});

  const lockfiles: Record<string, string | undefined> = {};
  if (parts.lockfileSha256 !== undefined) lockfiles["legacy"] = parts.lockfileSha256;
  Object.assign(lockfiles, parts.lockfiles ?? {});

  return sha256Hex(
    JSON.stringify({
      toolchains: sortedStringRecord(toolchains),
      lockfiles: sortedStringRecord(lockfiles),
      env: sortedStringRecord(parts.env),
    }),
  );
}

export function gateCacheKey(parts: {
  treeHash: string;
  testFilesHash: string;
  commandId: string;
  envHash: string;
}): string {
  return sha256Hex(
    [parts.treeHash, parts.testFilesHash, parts.commandId, parts.envHash].join("\0"),
  );
}

/** Audit-only v2 seal: the Verifier must re-derive the hashes before trusting it. */
export function sealGate(input: {
  sealPath: string;
  commandId: string;
  command: readonly string[];
  treeHash: string;
  testFilesHash: string;
  envHash: string;
  logPath: string;
  result: "pass" | "fail" | "invalid";
  exitCode: number | null;
  signal: string | null;
  startedAt: string;
  endedAt: string;
  envAllow: readonly string[];
  createdAt?: string;
}): GateSealV2 {
  const envAllow = [...new Set(input.envAllow)].sort();
  const seal: GateSealV2 = {
    version: 2,
    command_id: input.commandId,
    command: [...input.command],
    exit_code: input.exitCode,
    signal: input.signal,
    started_at: input.startedAt,
    ended_at: input.endedAt,
    created_at: input.createdAt ?? new Date().toISOString(),
    tree_hash: input.treeHash,
    test_files_hash: input.testFilesHash,
    env_hash: input.envHash,
    cache_key: gateCacheKey({
      treeHash: input.treeHash,
      testFilesHash: input.testFilesHash,
      commandId: input.commandId,
      envHash: input.envHash,
    }),
    log_sha256: sha256File(input.logPath),
    result: input.result,
    env_allow: envAllow,
  };

  const validated = parseGateSeal(seal, "gate seal");
  if (validated.version !== 2) throw new Error("gate seal: expected version 2");

  mkdirSync(path.dirname(input.sealPath), { recursive: true });
  writeFileSync(input.sealPath, `${JSON.stringify(validated, null, 2)}\n`);
  return validated;
}
