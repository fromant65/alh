import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import * as path from "node:path";

export interface LockOwner {
  pid: number;
  ticket: number; // monotonic ms timestamp + counter
  acquired_at: string;
}

export class LockTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LockTimeoutError";
  }
}

let lastTicket = 0;

/** Monotonic millisecond timestamp with a collision counter in the low digits. */
function nextTicket(): number {
  lastTicket = Math.max(Date.now() * 1000, lastTicket + 1);
  return lastTicket;
}

function isErrno(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as NodeJS.ErrnoException).code === code
  );
}

/** A dead pid is reclaimable; EPERM still means the pid exists. */
function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function sleepSync(ms: number): void {
  if (ms <= 0) return;
  const bun = (globalThis as { Bun?: { sleepSync?: (ms: number) => void } }).Bun;
  if (typeof bun?.sleepSync === "function") {
    bun.sleepSync(ms);
    return;
  }
  // Sync fallback: Atomics.wait on a throwaway shared int.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function isLockOwner(value: unknown): value is LockOwner {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.pid === "number" &&
    Number.isInteger(record.pid) &&
    record.pid > 0 &&
    typeof record.ticket === "number" &&
    Number.isFinite(record.ticket) &&
    typeof record.acquired_at === "string"
  );
}

type OwnerSnapshot =
  | { readonly kind: "missing" }
  | { readonly kind: "present"; readonly raw: string; readonly owner: LockOwner | null };

interface DirIdentity {
  readonly dev: number;
  readonly ino: number;
  readonly mtimeMs: number;
}

interface LockSnapshot {
  readonly dir: DirIdentity;
  readonly owner: OwnerSnapshot;
}

function readOwnerSnapshot(ownerPath: string): OwnerSnapshot {
  let raw: string;
  try {
    raw = readFileSync(ownerPath, "utf8");
  } catch (error) {
    if (isErrno(error, "ENOENT")) return { kind: "missing" };
    return { kind: "present", raw: "", owner: null };
  }
  try {
    const value: unknown = JSON.parse(raw);
    return { kind: "present", raw, owner: isLockOwner(value) ? value : null };
  } catch {
    return { kind: "present", raw, owner: null };
  }
}

function readDirIdentity(lockDir: string): DirIdentity | null {
  try {
    const stats = statSync(lockDir);
    if (!stats.isDirectory()) return null;
    return { dev: stats.dev, ino: stats.ino, mtimeMs: stats.mtimeMs };
  } catch {
    return null;
  }
}

function sameDirIdentity(a: DirIdentity, b: DirIdentity): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.mtimeMs === b.mtimeMs;
}

function readLockSnapshot(lockDir: string, ownerPath: string): LockSnapshot | null {
  const before = readDirIdentity(lockDir);
  if (before === null) return null;
  const owner = readOwnerSnapshot(ownerPath);
  const after = readDirIdentity(lockDir);
  if (after === null || !sameDirIdentity(before, after)) return null;
  return { dir: after, owner };
}

function dirSnapshotExpired(dir: DirIdentity, ttlMs: number): boolean {
  return Date.now() - dir.mtimeMs > ttlMs;
}

function snapshotIsStale(snapshot: LockSnapshot, ttlMs: number): boolean {
  const ownerSnapshot = snapshot.owner;
  if (ownerSnapshot.kind === "present" && ownerSnapshot.owner !== null) {
    const owner = ownerSnapshot.owner;
    if (!isPidAlive(owner.pid)) return true;
    const acquiredMs = Date.parse(owner.acquired_at);
    if (!Number.isFinite(acquiredMs)) return dirSnapshotExpired(snapshot.dir, ttlMs);
    return Date.now() - acquiredMs > ttlMs;
  }
  // Missing/malformed owner (e.g. crash between mkdir and owner write): wait
  // until the directory itself outlives the TTL before reclaiming.
  return dirSnapshotExpired(snapshot.dir, ttlMs);
}

interface TicketEntry {
  readonly name: string;
  readonly ticket: number;
  readonly pid: number;
}

function parseTicketEntry(entry: string): TicketEntry | null {
  if (!entry.endsWith(".ticket")) return null;
  const base = entry.slice(0, -".ticket".length);
  const dash = base.lastIndexOf("-");
  if (dash <= 0) return null;
  const ticket = Number(base.slice(0, dash));
  const pid = Number(base.slice(dash + 1));
  if (!Number.isFinite(ticket) || !Number.isInteger(pid)) return null;
  return { name: entry, ticket, pid };
}

/** Remove queue tickets left behind by dead processes. Live tickets stay. */
function cleanDeadTickets(queueDir: string): void {
  let entries: string[];
  try {
    entries = readdirSync(queueDir);
  } catch {
    return;
  }
  for (const entry of entries) {
    const parsed = parseTicketEntry(entry);
    if (parsed === null) continue;
    if (isPidAlive(parsed.pid)) continue;
    try {
      rmSync(path.join(queueDir, parsed.name), { force: true });
    } catch {
      // Best-effort cleanup; a leftover dead ticket is ignored by liveness checks.
    }
  }
}

function hasEarlierLiveTicket(
  queueDir: string,
  myTicket: number,
  myPid: number,
): boolean {
  let entries: string[];
  try {
    entries = readdirSync(queueDir);
  } catch {
    return false;
  }
  for (const entry of entries) {
    const parsed = parseTicketEntry(entry);
    if (parsed === null) continue;
    const earlier =
      parsed.ticket < myTicket ||
      (parsed.ticket === myTicket && parsed.pid < myPid);
    if (earlier && isPidAlive(parsed.pid)) return true;
  }
  return false;
}

function reclaimStaleLock(
  lockDir: string,
  snapshot: LockSnapshot,
  ticket: number,
): boolean {
  // Re-check the directory identity immediately before moving it: the stale
  // lock may have been released and replaced while we inspected it.
  const currentDir = readDirIdentity(lockDir);
  if (currentDir === null) return true;
  if (!sameDirIdentity(currentDir, snapshot.dir)) return false;

  const tomb = `${lockDir}.reclaim-${process.pid}-${ticket}`;
  try {
    renameSync(lockDir, tomb);
  } catch (error) {
    if (isErrno(error, "ENOENT")) return true;
    return false;
  }

  const movedDir = readDirIdentity(tomb);
  const movedOwner = readOwnerSnapshot(path.join(tomb, "owner.json"));
  const same =
    movedDir !== null &&
    sameDirIdentity(movedDir, snapshot.dir) &&
    (snapshot.owner.kind === "missing"
      ? movedOwner.kind === "missing"
      : movedOwner.kind === "present" && movedOwner.raw === snapshot.owner.raw);
  if (!same) {
    // A fresh lock replaced the stale one between our check and rename;
    // restore it rather than deleting a live owner's lock.
    try {
      renameSync(tomb, lockDir);
    } catch {
      // Leave the tombstone in place rather than delete a possibly live lock.
    }
    return false;
  }

  rmSync(tomb, { recursive: true, force: true });
  return true;
}

export class ProjectLock {
  private constructor(
    private readonly lockDir: string,
    readonly owner: LockOwner,
    private readonly dirIdentity: DirIdentity,
  ) {}

  static acquire(input: {
    lockDir: string;
    timeoutMs?: number;
    pollMs?: number;
    ttlMs?: number;
  }): ProjectLock {
    const lockDir = input.lockDir;
    const timeoutMs = input.timeoutMs ?? 30_000;
    const pollMs = input.pollMs ?? 50;
    const ttlMs = input.ttlMs ?? 3_600_000;
    const ownerPath = path.join(lockDir, "owner.json");
    const queueDir = `${lockDir}.queue`;
    const ticket = nextTicket();
    const owner: LockOwner = {
      pid: process.pid,
      ticket,
      acquired_at: new Date().toISOString(),
    };
    const ticketPath = path.join(queueDir, `${ticket}-${process.pid}.ticket`);

    mkdirSync(queueDir, { recursive: true });
    writeFileSync(ticketPath, `${JSON.stringify(owner)}\n`);

    const deadline = Date.now() + timeoutMs;
    try {
      for (;;) {
        cleanDeadTickets(queueDir);
        if (!existsSync(lockDir)) {
          if (!hasEarlierLiveTicket(queueDir, ticket, process.pid)) {
            let created = false;
            try {
              mkdirSync(lockDir);
              created = true;
            } catch (error) {
              if (!isErrno(error, "EEXIST")) throw error;
            }
            if (created) {
              try {
                writeFileSync(ownerPath, `${JSON.stringify(owner)}\n`, { flag: "wx" });
              } catch (error) {
                rmSync(lockDir, { recursive: true, force: true });
                throw error;
              }
              const dirIdentity = readDirIdentity(lockDir);
              if (dirIdentity === null) {
                rmSync(lockDir, { recursive: true, force: true });
                throw new Error(`Failed to stat acquired lock directory: ${lockDir}`);
              }
              return new ProjectLock(lockDir, owner, dirIdentity);
            }
          }
        } else {
          const snapshot = readLockSnapshot(lockDir, ownerPath);
          if (
            snapshot !== null &&
            !hasEarlierLiveTicket(queueDir, ticket, process.pid) &&
            snapshotIsStale(snapshot, ttlMs)
          ) {
            if (reclaimStaleLock(lockDir, snapshot, ticket)) continue;
          }
        }

        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw new LockTimeoutError(
            `timed out after ${timeoutMs}ms waiting for lock ${lockDir}`,
          );
        }
        sleepSync(Math.min(pollMs, remaining));
      }
    } finally {
      rmSync(ticketPath, { force: true });
    }
  }

  release(): void {
    const currentDir = readDirIdentity(this.lockDir);
    if (currentDir === null || !sameDirIdentity(currentDir, this.dirIdentity)) {
      // Our lock was already removed/replaced; never move a successor's lock.
      return;
    }

    const tomb = `${this.lockDir}.release-${process.pid}-${this.owner.ticket}-${randomBytes(4).toString("hex")}`;
    try {
      renameSync(this.lockDir, tomb);
    } catch (error) {
      if (isErrno(error, "ENOENT")) return;
      throw error;
    }

    const moved = readOwnerSnapshot(path.join(tomb, "owner.json"));
    const mine =
      moved.kind === "present" &&
      moved.owner !== null &&
      moved.owner.pid === this.owner.pid &&
      moved.owner.ticket === this.owner.ticket;
    if (mine) {
      rmSync(tomb, { recursive: true, force: true });
      return;
    }

    // The directory belonged to another owner by the time we moved it. Try to
    // put it back only if the canonical path is still absent, and never delete
    // a lock we cannot prove was ours.
    if (!existsSync(this.lockDir)) {
      try {
        renameSync(tomb, this.lockDir);
      } catch {
        // Leave the tombstone in place rather than delete a possibly live lock.
      }
    }
  }
}
