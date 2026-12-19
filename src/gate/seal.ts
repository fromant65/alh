import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";

export interface GateSeal {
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

/** Strictly validate a decoded seal object. Never trusts fields from disk. */
export function parseGateSeal(raw: unknown, source = "gate seal"): GateSeal {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`${source} must be a JSON object`);
  }
  const record = raw as Record<string, unknown>;
  if (record["version"] !== 1) {
    throw new Error(`${source}: 'version' must be 1`);
  }
  const command_id = sealStringField(record, "command_id", source);
  const tree_hash = sealStringField(record, "tree_hash", source);
  const test_files_hash = sealStringField(record, "test_files_hash", source);
  const env_hash = sealStringField(record, "env_hash", source);
  const cache_key = sealStringField(record, "cache_key", source);
  const log_sha256 = sealStringField(record, "log_sha256", source);
  const result = record["result"];
  if (result !== "pass" && result !== "fail" && result !== "invalid") {
    throw new Error(`${source}: 'result' must be one of: pass, fail, invalid`);
  }
  const created_at = sealStringField(record, "created_at", source);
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

/** Toolchain + lockfile + allowlisted env, serialized with sorted env keys. */
export function envHash(parts: {
  bunVersion: string;
  gitVersion: string;
  lockfileSha256: string;
  env: Record<string, string>;
}): string {
  const env: Record<string, string> = {};
  for (const key of Object.keys(parts.env).sort()) {
    const value = parts.env[key];
    if (value !== undefined) env[key] = value;
  }

  return sha256Hex(
    JSON.stringify({
      bunVersion: parts.bunVersion,
      gitVersion: parts.gitVersion,
      lockfileSha256: parts.lockfileSha256,
      env,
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

/** Audit-only seal: the Verifier must re-derive the hashes before trusting it. */
export function sealGate(input: {
  sealPath: string;
  commandId: string;
  treeHash: string;
  testFilesHash: string;
  envHash: string;
  logPath: string;
  result: "pass" | "fail" | "invalid";
}): GateSeal {
  const seal: GateSeal = {
    version: 1,
    command_id: input.commandId,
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
    created_at: new Date().toISOString(),
  };

  mkdirSync(path.dirname(input.sealPath), { recursive: true });
  writeFileSync(input.sealPath, `${JSON.stringify(seal, null, 2)}\n`);
  return seal;
}
