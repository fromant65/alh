import { randomUUID } from "node:crypto";
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import * as path from "node:path";

export function canonicalTargetPath(targetPath: string): string {
  try {
    return realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

export function fsyncDirectory(directory: string): void {
  const fd = openSync(directory, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function tempPathFor(filePath: string): string {
  return path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`,
  );
}

function writeTempFile(tempPath: string, bytes: Buffer, mode: number | undefined): void {
  let fd: number | undefined;
  try {
    fd = openSync(tempPath, "wx", mode !== undefined ? mode & 0o600 : 0o666);
    writeFileSync(fd, bytes);
    if (mode !== undefined) {
      fchmodSync(fd, mode & 0o7777);
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Preserve the original write failure.
      }
    }
    throw error;
  }
}

export interface AtomicWriteOptions {
  mode?: number;
  createParent?: boolean;
}

export function writeFileAtomic(
  filePath: string,
  bytes: Buffer,
  options: AtomicWriteOptions = {},
): void {
  const directory = path.dirname(filePath);
  if (options.createParent === true) {
    mkdirSync(directory, { recursive: true });
  }
  const tempPath = tempPathFor(filePath);
  try {
    writeTempFile(tempPath, bytes, options.mode);
    renameSync(tempPath, filePath);
    fsyncDirectory(directory);
  } catch (error) {
    try {
      unlinkSync(tempPath);
    } catch {
      // Temp file may not have been created; preserve the original error.
    }
    throw error;
  }
}

export function writeExclusiveFileAtomic(
  filePath: string,
  bytes: Buffer,
  mode: number,
): void {
  const directory = path.dirname(filePath);
  const tempPath = tempPathFor(filePath);
  try {
    writeTempFile(tempPath, bytes, mode);
    linkSync(tempPath, filePath);
    fsyncDirectory(directory);
  } finally {
    try {
      unlinkSync(tempPath);
    } catch {
      // Temp file may not have been created; preserve any original error.
    }
  }
}
