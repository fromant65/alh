import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import { canonicalTargetPath, writeExclusiveFileAtomic } from "./atomic";

export interface BackupRecord {
  id: string;
  targetPath: string;
  backupPath: string;
  metadataPath: string;
  createdAt: string;
  bytes: number;
  sha256: string;
  mode: number;
}

export interface CreateBackupInput {
  targetPath: string;
  bytes: Buffer | Uint8Array | string;
  mode: number;
  timestamp?: string;
  backupRoot?: string;
}

export interface ListBackupsOptions {
  backupRoot?: string;
  targetPaths?: readonly string[];
}

interface BackupMetadata {
  version: 1;
  id: string;
  targetPath: string;
  backupPath: string;
  createdAt: string;
  bytes: number;
  sha256: string;
  mode: number;
}

const ID_PATTERN = /^[A-Za-z0-9._-]+$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function resolveBackupRoot(env: NodeJS.ProcessEnv = process.env): string {
  const xdgStateHome = env.XDG_STATE_HOME;
  if (typeof xdgStateHome === "string" && xdgStateHome.length > 0) {
    return path.resolve(xdgStateHome, "alh", "backups");
  }
  const home =
    typeof env.HOME === "string" && env.HOME.length > 0 ? env.HOME : homedir();
  return path.resolve(home, ".local", "state", "alh", "backups");
}

function compactTimestamp(now: Date = new Date()): string {
  return now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function sanitizeIdPart(value: string): string {
  const safe = value
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .replace(/\.{2,}/g, ".");
  if (safe.length === 0) return compactTimestamp();
  return safe;
}

function normalizeMode(mode: number): number {
  if (typeof mode !== "number" || !Number.isInteger(mode) || mode < 0) {
    throw new Error("invalid backup mode: expected a non-negative integer");
  }
  return mode & 0o7777;
}

function normalizeBytes(bytes: Buffer | Uint8Array | string): Buffer {
  if (Buffer.isBuffer(bytes)) return Buffer.from(bytes);
  if (typeof bytes === "string") return Buffer.from(bytes, "utf8");
  return Buffer.from(bytes);
}

function targetDirectoryName(targetPath: string): string {
  const rawBase = path.basename(targetPath) || "target";
  const safeBase =
    rawBase.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 64) || "target";
  const targetHash = createHash("sha256")
    .update(targetPath)
    .digest("hex")
    .slice(0, 12);
  return `${safeBase}-${targetHash}`;
}

function isEexist(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "EEXIST"
  );
}

function validateBackupId(id: string): void {
  if (typeof id !== "string" || id.length === 0) {
    throw new Error("invalid backup id");
  }
  if (
    id.includes("\0") ||
    id.includes("/") ||
    id.includes("\\") ||
    id.includes("..") ||
    id === "." ||
    path.isAbsolute(id) ||
    !ID_PATTERN.test(id)
  ) {
    throw new Error(`invalid backup id: ${JSON.stringify(id)}`);
  }
}

function resolveSidecarBackupPath(
  backupRoot: string,
  relativePath: unknown,
  id: string,
): string {
  if (
    typeof relativePath !== "string" ||
    relativePath.length === 0 ||
    relativePath.includes("\0") ||
    relativePath.includes("\\") ||
    path.isAbsolute(relativePath)
  ) {
    throw new Error(`invalid backup metadata for ${id}: malformed backupPath`);
  }
  const parts = relativePath.split("/");
  if (parts.some((part) => part.length === 0 || part === "." || part === "..")) {
    throw new Error(`invalid backup metadata for ${id}: malformed backupPath`);
  }
  const resolved = path.resolve(backupRoot, relativePath);
  const fromRoot = path.relative(backupRoot, resolved);
  if (
    fromRoot.length === 0 ||
    fromRoot.startsWith("..") ||
    path.isAbsolute(fromRoot)
  ) {
    throw new Error(`invalid backup metadata for ${id}: malformed backupPath`);
  }
  return resolved;
}

function findMetadataPath(backupRoot: string, id: string): string {
  let entries: string[];
  try {
    entries = readdirSync(backupRoot);
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: unknown }).code === "ENOENT"
    ) {
      throw new Error(`backup not found: ${id}`);
    }
    throw error;
  }
  for (const entry of entries) {
    const candidate = path.join(backupRoot, entry, `${id}.json`);
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`backup not found: ${id}`);
}

export function createBackup(input: CreateBackupInput): BackupRecord {
  if (typeof input.targetPath !== "string" || input.targetPath.length === 0) {
    throw new Error("invalid backup target path");
  }
  const backupRoot = path.resolve(input.backupRoot ?? resolveBackupRoot());
  const targetPath = canonicalTargetPath(input.targetPath);
  const bytes = normalizeBytes(input.bytes);
  const mode = normalizeMode(input.mode);
  const contentSha256 = sha256(bytes);
  const createdAt = new Date().toISOString();
  const timestampPart = sanitizeIdPart(
    input.timestamp ?? compactTimestamp(new Date()),
  );
  const targetDir = path.join(backupRoot, targetDirectoryName(targetPath));
  mkdirSync(targetDir, { recursive: true });

  for (let attempt = 0; attempt < 64; attempt += 1) {
    const id = `${timestampPart}-${randomBytes(6).toString("hex")}`;
    const backupPath = path.join(targetDir, `${id}.bak`);
    const metadataPath = path.join(targetDir, `${id}.json`);
    const metadata: BackupMetadata = {
      version: 1,
      id,
      targetPath,
      backupPath: path.relative(backupRoot, backupPath).split(path.sep).join("/"),
      createdAt,
      bytes: bytes.length,
      sha256: contentSha256,
      mode,
    };

    try {
      writeExclusiveFileAtomic(backupPath, bytes, mode);
    } catch (error) {
      if (isEexist(error)) continue;
      throw error;
    }

    try {
      writeExclusiveFileAtomic(
        metadataPath,
        Buffer.from(`${JSON.stringify(metadata, null, 2)}\n`, "utf8"),
        0o600,
      );
    } catch (error) {
      try {
        unlinkSync(backupPath);
      } catch {
        // Preserve the original metadata write failure.
      }
      if (isEexist(error)) continue;
      throw error;
    }

    return {
      id,
      targetPath,
      backupPath,
      metadataPath,
      createdAt,
      bytes: bytes.length,
      sha256: contentSha256,
      mode,
    };
  }

  throw new Error(`could not allocate a unique backup id for ${targetPath}`);
}

export function readBackup(
  id: string,
  options: { backupRoot?: string } = {},
): BackupRecord {
  validateBackupId(id);
  const backupRoot = path.resolve(options.backupRoot ?? resolveBackupRoot());
  const metadataPath = findMetadataPath(backupRoot, id);

  let raw: string;
  try {
    raw = readFileSync(metadataPath, "utf8");
  } catch {
    throw new Error(`invalid backup metadata for ${id}: unreadable metadata`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`invalid backup metadata for ${id}: malformed JSON`);
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`invalid backup metadata for ${id}: malformed root`);
  }
  if (parsed.version !== 1) {
    throw new Error(`invalid backup metadata for ${id}: malformed version`);
  }
  if (typeof parsed.id !== "string" || parsed.id !== id) {
    throw new Error(`invalid backup metadata for ${id}: malformed id`);
  }
  if (
    typeof parsed.targetPath !== "string" ||
    parsed.targetPath.length === 0 ||
    !path.isAbsolute(parsed.targetPath)
  ) {
    throw new Error(`invalid backup metadata for ${id}: malformed targetPath`);
  }
  if (
    typeof parsed.createdAt !== "string" ||
    parsed.createdAt.length === 0 ||
    Number.isNaN(Date.parse(parsed.createdAt))
  ) {
    throw new Error(`invalid backup metadata for ${id}: malformed createdAt`);
  }
  if (
    typeof parsed.bytes !== "number" ||
    !Number.isInteger(parsed.bytes) ||
    parsed.bytes < 0
  ) {
    throw new Error(`invalid backup metadata for ${id}: malformed bytes`);
  }
  if (typeof parsed.sha256 !== "string" || !SHA256_PATTERN.test(parsed.sha256)) {
    throw new Error(`invalid backup metadata for ${id}: malformed sha256`);
  }
  if (
    typeof parsed.mode !== "number" ||
    !Number.isInteger(parsed.mode) ||
    parsed.mode < 0 ||
    parsed.mode > 0o7777
  ) {
    throw new Error(`invalid backup metadata for ${id}: malformed mode`);
  }

  const backupPath =
    parsed.backupPath === undefined
      ? path.join(path.dirname(metadataPath), `${id}.bak`)
      : resolveSidecarBackupPath(backupRoot, parsed.backupPath, id);

  let content: Buffer;
  try {
    content = readFileSync(backupPath);
  } catch {
    throw new Error(`backup file missing for ${id}`);
  }
  if (content.length !== parsed.bytes) {
    throw new Error(`backup metadata mismatch for ${id}: byte length`);
  }
  if (sha256(content) !== parsed.sha256) {
    throw new Error(`backup metadata mismatch for ${id}: sha256`);
  }

  return {
    id,
    targetPath: parsed.targetPath,
    backupPath,
    metadataPath,
    createdAt: parsed.createdAt,
    bytes: parsed.bytes,
    sha256: parsed.sha256,
    mode: parsed.mode,
  };
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function listBackups(options: ListBackupsOptions = {}): BackupRecord[] {
  const backupRoot = path.resolve(options.backupRoot ?? resolveBackupRoot());
  let entries: string[];
  try {
    entries = readdirSync(backupRoot);
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: unknown }).code === "ENOENT"
    ) {
      return [];
    }
    throw error;
  }

  const records: BackupRecord[] = [];
  for (const entry of entries) {
    const targetDir = path.join(backupRoot, entry);
    let files: string[];
    try {
      files = readdirSync(targetDir);
    } catch {
      continue;
    }
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      const id = file.slice(0, -".json".length);
      try {
        records.push(readBackup(id, { backupRoot }));
      } catch {
        continue;
      }
    }
  }

  let filtered = records;
  if (options.targetPaths !== undefined) {
    const wanted = new Set(
      options.targetPaths.map((targetPath) => canonicalTargetPath(targetPath)),
    );
    filtered = records.filter((record) => wanted.has(record.targetPath));
  }

  return [...filtered].sort(
    (left, right) =>
      compareText(left.targetPath, right.targetPath) ||
      compareText(left.createdAt, right.createdAt) ||
      compareText(left.id, right.id),
  );
}
