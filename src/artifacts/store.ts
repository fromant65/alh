import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import * as path from "node:path";

export type ArtifactKind =
  | "diff"
  | "file"
  | "report"
  | "log"
  | "screenshot"
  | "design"
  | "evidence";

const ARTIFACT_KINDS: readonly ArtifactKind[] = [
  "diff",
  "file",
  "report",
  "log",
  "screenshot",
  "design",
  "evidence",
];

const DEFAULT_MEDIA_TYPE = "application/octet-stream";
const SHA256_HEX = /^[a-f0-9]{64}$/;
const ARTIFACT_REF = /^artifact:\/\/sha256\/([a-f0-9]{64})$/;

export interface ArtifactMetaInput {
  kind: ArtifactKind;
  producer: string;
  media_type?: string;
  run_id?: string;
  task_id?: string;
}

export interface ArtifactStat extends ArtifactMetaInput {
  version: 1;
  sha256: string;
  bytes: number;
  created_at: string;
  path: string;
  ref: string;
}

export class ArtifactNotFoundError extends Error {
  constructor(ref: string) {
    super(`artifact not found: ${ref}`);
    this.name = "ArtifactNotFoundError";
  }
}

export class ArtifactCorruptError extends Error {
  constructor(ref: string, detail = "content hash mismatch") {
    super(`artifact corrupt: ${ref} (${detail})`);
    this.name = "ArtifactCorruptError";
  }
}

export function artifactRef(sha256: string): string {
  if (typeof sha256 !== "string" || !SHA256_HEX.test(sha256)) {
    throw new Error(`invalid sha256: ${JSON.stringify(sha256)}`);
  }
  return `artifact://sha256/${sha256}`;
}

/** Strict: only `artifact://sha256/<64 lowercase hex>`, nothing else. */
export function parseArtifactRef(ref: string): string {
  if (typeof ref !== "string") {
    throw new Error(`invalid artifact ref: ${JSON.stringify(ref)}`);
  }
  const match = ARTIFACT_REF.exec(ref);
  if (match === null) {
    throw new Error(`invalid artifact ref: ${JSON.stringify(ref)}`);
  }
  return match[1]!;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isArtifactKind(value: unknown): value is ArtifactKind {
  return typeof value === "string" && (ARTIFACT_KINDS as readonly string[]).includes(value);
}

function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function encode(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function validateMeta(meta: ArtifactMetaInput): void {
  if (!isArtifactKind(meta.kind)) {
    throw new Error(`invalid artifact kind: ${String(meta.kind)}`);
  }
  if (typeof meta.producer !== "string" || meta.producer.length === 0) {
    throw new Error("artifact producer must be a non-empty string");
  }
  if (
    meta.media_type !== undefined &&
    (typeof meta.media_type !== "string" || meta.media_type.length === 0)
  ) {
    throw new Error("artifact media_type must be a non-empty string");
  }
  if (
    meta.run_id !== undefined &&
    (typeof meta.run_id !== "string" || meta.run_id.length === 0)
  ) {
    throw new Error("artifact run_id must be a non-empty string");
  }
  if (
    meta.task_id !== undefined &&
    (typeof meta.task_id !== "string" || meta.task_id.length === 0)
  ) {
    throw new Error("artifact task_id must be a non-empty string");
  }
}

interface Sidecar {
  version: 1;
  sha256: string;
  bytes: number;
  kind: ArtifactKind;
  media_type: string;
  created_at: string;
  producer: string;
  run_id?: string;
  task_id?: string;
}

function buildSidecar(hex: string, bytes: number, meta: ArtifactMetaInput): Sidecar {
  const sidecar: Sidecar = {
    version: 1,
    sha256: hex,
    bytes,
    kind: meta.kind,
    media_type: meta.media_type ?? DEFAULT_MEDIA_TYPE,
    created_at: new Date().toISOString(),
    producer: meta.producer,
  };
  if (meta.run_id !== undefined) sidecar.run_id = meta.run_id;
  if (meta.task_id !== undefined) sidecar.task_id = meta.task_id;
  return sidecar;
}

function corrupt(ref: string, detail: string): never {
  throw new ArtifactCorruptError(ref, detail);
}

/** Validate a sidecar read from disk. Never trusts its contents. */
function parseSidecar(text: string, ref: string, expectedHex: string): Sidecar {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    corrupt(ref, "sidecar is not valid JSON");
  }
  if (!isRecord(raw)) corrupt(ref, "sidecar is not an object");

  if (raw["version"] !== 1) corrupt(ref, "sidecar version must be 1");
  if (raw["sha256"] !== expectedHex) corrupt(ref, "sidecar sha256 does not match the ref");

  const bytes = raw["bytes"];
  if (typeof bytes !== "number" || !Number.isInteger(bytes) || bytes < 0) {
    corrupt(ref, "sidecar bytes must be an integer >= 0");
  }

  const kind = raw["kind"];
  if (!isArtifactKind(kind)) corrupt(ref, "sidecar kind is invalid");

  const mediaType = raw["media_type"];
  if (typeof mediaType !== "string" || mediaType.length === 0) {
    corrupt(ref, "sidecar media_type is invalid");
  }

  const createdAt = raw["created_at"];
  if (
    typeof createdAt !== "string" ||
    createdAt.length === 0 ||
    Number.isNaN(Date.parse(createdAt))
  ) {
    corrupt(ref, "sidecar created_at is invalid");
  }

  const producer = raw["producer"];
  if (typeof producer !== "string" || producer.length === 0) {
    corrupt(ref, "sidecar producer is invalid");
  }

  const sidecar: Sidecar = {
    version: 1,
    sha256: expectedHex,
    bytes,
    kind,
    media_type: mediaType,
    created_at: createdAt,
    producer,
  };

  const runId = raw["run_id"];
  if (runId !== undefined) {
    if (typeof runId !== "string" || runId.length === 0) {
      corrupt(ref, "sidecar run_id is invalid");
    }
    sidecar.run_id = runId;
  }

  const taskId = raw["task_id"];
  if (taskId !== undefined) {
    if (typeof taskId !== "string" || taskId.length === 0) {
      corrupt(ref, "sidecar task_id is invalid");
    }
    sidecar.task_id = taskId;
  }

  return sidecar;
}

function toStat(sidecar: Sidecar, blobPath: string): ArtifactStat {
  const stat: ArtifactStat = {
    version: 1,
    sha256: sidecar.sha256,
    bytes: sidecar.bytes,
    kind: sidecar.kind,
    media_type: sidecar.media_type,
    created_at: sidecar.created_at,
    producer: sidecar.producer,
    path: blobPath,
    ref: artifactRef(sidecar.sha256),
  };
  if (sidecar.run_id !== undefined) stat.run_id = sidecar.run_id;
  if (sidecar.task_id !== undefined) stat.task_id = sidecar.task_id;
  return stat;
}

function fsyncDir(dir: string): void {
  const fd = openSync(dir, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function tempPath(target: string): string {
  const dir = path.dirname(target);
  mkdirSync(dir, { recursive: true });
  return path.join(
    dir,
    `.${path.basename(target)}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`,
  );
}

function writeTemp(tmp: string, data: Uint8Array): void {
  const fd = openSync(tmp, "wx", 0o666);
  try {
    writeFileSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Temp file in the target directory, fsync, rename, fsync the directory. */
function atomicWrite(target: string, data: Uint8Array): void {
  const tmp = tempPath(target);
  try {
    writeTemp(tmp, data);
    renameSync(tmp, target);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      // Best-effort cleanup; the file may never have been created.
    }
    throw error;
  }
  fsyncDir(path.dirname(target));
}

/** Like atomicWrite, but an existing target always wins (hard-link create is
 *  atomic), so an immutable sidecar cannot be replaced by a concurrent put. */
function atomicWriteIfAbsent(target: string, data: Uint8Array): boolean {
  const tmp = tempPath(target);
  let created = false;
  try {
    writeTemp(tmp, data);
    try {
      linkSync(tmp, target);
      created = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  } finally {
    try {
      unlinkSync(tmp);
    } catch {
      // The target is durable; a stale temp would only be cosmetic.
    }
  }
  if (created) fsyncDir(path.dirname(target));
  return created;
}

export class ArtifactStore {
  readonly #artifactsDir: string;

  private constructor(storeRoot: string) {
    this.#artifactsDir = path.join(path.resolve(storeRoot), "artifacts", "sha256");
  }

  static open(storeRoot: string): ArtifactStore {
    const store = new ArtifactStore(storeRoot);
    mkdirSync(store.#artifactsDir, { recursive: true });
    return store;
  }

  putBytes(bytes: Uint8Array, meta: ArtifactMetaInput): ArtifactStat {
    validateMeta(meta);
    const data = Uint8Array.from(bytes);
    const hex = sha256Hex(data);
    const blob = this.#blobPath(hex);
    const sidecar = `${blob}.json`;

    if (!existsSync(blob)) {
      atomicWrite(blob, data);
    } else if (sha256Hex(readFileSync(blob)) !== hex) {
      throw new ArtifactCorruptError(artifactRef(hex), "existing blob content hash mismatch");
    }
    // First writer wins: a concurrent/earlier run keeps its producer metadata.
    if (!existsSync(sidecar)) {
      const json = JSON.stringify(buildSidecar(hex, data.byteLength, meta), null, 2);
      atomicWriteIfAbsent(sidecar, encode(`${json}\n`));
    }

    return this.stat(artifactRef(hex));
  }

  putFile(file: string, meta: ArtifactMetaInput): ArtifactStat {
    return this.putBytes(readFileSync(file), meta);
  }

  stat(ref: string): ArtifactStat {
    const hex = parseArtifactRef(ref);
    const blob = this.#blobPath(hex);
    const sidecarPath = `${blob}.json`;
    if (!existsSync(blob) || !existsSync(sidecarPath)) {
      throw new ArtifactNotFoundError(ref);
    }
    const sidecar = parseSidecar(readFileSync(sidecarPath, "utf8"), ref, hex);
    let data: Buffer;
    try {
      data = readFileSync(blob);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new ArtifactNotFoundError(ref);
      }
      throw error;
    }
    if (data.byteLength !== sidecar.bytes) {
      corrupt(ref, "blob size mismatch");
    }
    if (sha256Hex(data) !== hex || sidecar.sha256 !== hex) {
      corrupt(ref, "content hash mismatch");
    }
    return toStat(sidecar, blob);
  }

  get(ref: string): Uint8Array {
    const hex = parseArtifactRef(ref);
    const blob = this.#blobPath(hex);

    let data: Buffer;
    try {
      data = readFileSync(blob);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new ArtifactNotFoundError(ref);
      }
      throw error;
    }

    if (sha256Hex(data) !== hex) {
      throw new ArtifactCorruptError(ref);
    }
    return new Uint8Array(data);
  }

  has(ref: string): boolean {
    let hex: string;
    try {
      hex = parseArtifactRef(ref);
    } catch {
      return false;
    }
    const blob = this.#blobPath(hex);
    return existsSync(blob) && existsSync(`${blob}.json`);
  }

  #blobPath(hex: string): string {
    return path.join(this.#artifactsDir, hex.slice(0, 2), hex);
  }
}
