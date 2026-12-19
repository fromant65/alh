import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { LockTimeoutError, ProjectLock, type LockOwner } from "../src/landing/lock";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "harness-landing-lock-"));
  tempDirs.push(dir);
  return dir;
}

function deadPid(): number {
  const child = spawnSync("sh", ["-c", "exit 0"]);
  if (typeof child.pid !== "number") throw new Error("could not get a child pid");
  try {
    process.kill(child.pid, 0);
    throw new Error(`pid ${child.pid} is still alive`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
  return child.pid;
}

function writeOwner(lockDir: string, owner: LockOwner): void {
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(path.join(lockDir, "owner.json"), JSON.stringify(owner));
}

function readOwner(lockDir: string): LockOwner {
  return JSON.parse(readFileSync(path.join(lockDir, "owner.json"), "utf8")) as LockOwner;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("ProjectLock", () => {
  test("acquires atomically and releases its own lock", () => {
    const dir = tempDir();
    const lockDir = path.join(dir, "locks", "proj");

    const lock = ProjectLock.acquire({ lockDir });

    expect(existsSync(lockDir)).toBe(true);
    expect(lock.owner.pid).toBe(process.pid);
    expect(Number.isFinite(lock.owner.ticket)).toBe(true);
    expect(Number.isNaN(Date.parse(lock.owner.acquired_at))).toBe(false);
    expect(readOwner(lockDir)).toEqual(lock.owner);
    expect(readdirSync(`${lockDir}.queue`)).toEqual([]);

    lock.release();

    expect(existsSync(lockDir)).toBe(false);

    const next = ProjectLock.acquire({ lockDir });
    expect(next.owner.ticket).toBeGreaterThan(lock.owner.ticket);
    next.release();
    expect(existsSync(lockDir)).toBe(false);
  });

  test("times out when a live owner holds the lock", () => {
    const dir = tempDir();
    const lockDir = path.join(dir, "locks", "proj");
    const holder = ProjectLock.acquire({ lockDir });
    const started = Date.now();

    expect(() => ProjectLock.acquire({ lockDir, timeoutMs: 120, pollMs: 10 })).toThrow(
      LockTimeoutError,
    );
    expect(Date.now() - started).toBeGreaterThanOrEqual(80);

    expect(readOwner(lockDir)).toEqual(holder.owner);
    expect(readdirSync(`${lockDir}.queue`)).toEqual([]);

    holder.release();
    const next = ProjectLock.acquire({ lockDir, timeoutMs: 500 });
    next.release();
  });

  test("reclaims a lock whose owner pid is dead", () => {
    const dir = tempDir();
    const lockDir = path.join(dir, "locks", "proj");
    const dead = deadPid();
    writeOwner(lockDir, { pid: dead, ticket: 1, acquired_at: new Date().toISOString() });

    const lock = ProjectLock.acquire({ lockDir, timeoutMs: 500 });

    expect(lock.owner.pid).toBe(process.pid);
    expect(readOwner(lockDir)).toEqual(lock.owner);
    lock.release();
    expect(existsSync(lockDir)).toBe(false);
  });

  test("reclaims a lock whose TTL expired even when the owner pid is alive", () => {
    const dir = tempDir();
    const lockDir = path.join(dir, "locks", "proj");
    writeOwner(lockDir, {
      pid: process.pid,
      ticket: 1,
      acquired_at: new Date(Date.now() - 5_000).toISOString(),
    });

    const lock = ProjectLock.acquire({ lockDir, timeoutMs: 500, ttlMs: 1_000 });

    expect(lock.owner.pid).toBe(process.pid);
    expect(lock.owner.ticket).toBeGreaterThan(1);
    expect(readOwner(lockDir)).toEqual(lock.owner);
    lock.release();
    expect(existsSync(lockDir)).toBe(false);
  });

  test("waits for an earlier live ticket until it is removed", () => {
    const dir = tempDir();
    const lockDir = path.join(dir, "locks", "proj");
    const queueDir = `${lockDir}.queue`;
    mkdirSync(queueDir, { recursive: true });
    const earlier = path.join(queueDir, `1-${process.pid}.ticket`);
    writeFileSync(earlier, "earlier\n");

    expect(() => ProjectLock.acquire({ lockDir, timeoutMs: 100, pollMs: 10 })).toThrow(
      LockTimeoutError,
    );
    expect(existsSync(lockDir)).toBe(false);
    expect(readdirSync(queueDir)).toEqual([path.basename(earlier)]);

    rmSync(earlier);
    const lock = ProjectLock.acquire({ lockDir, timeoutMs: 500, pollMs: 10 });
    expect(lock.owner.ticket).toBeGreaterThan(1);
    lock.release();
    expect(existsSync(lockDir)).toBe(false);
  });

  test("ignores and removes an earlier ticket whose pid is dead", () => {
    const dir = tempDir();
    const lockDir = path.join(dir, "locks", "proj");
    const queueDir = `${lockDir}.queue`;
    mkdirSync(queueDir, { recursive: true });
    const deadTicket = path.join(queueDir, `1-${deadPid()}.ticket`);
    writeFileSync(deadTicket, "dead\n");

    const lock = ProjectLock.acquire({ lockDir, timeoutMs: 200, pollMs: 10 });

    expect(lock.owner.pid).toBe(process.pid);
    expect(existsSync(deadTicket)).toBe(false);
    expect(readdirSync(queueDir)).toEqual([]);
    lock.release();
    expect(existsSync(lockDir)).toBe(false);
  });

  test("release does not remove another owner's lock", () => {
    const dir = tempDir();
    const lockDir = path.join(dir, "locks", "proj");
    const lock = ProjectLock.acquire({ lockDir });
    const other: LockOwner = {
      pid: lock.owner.pid + 1,
      ticket: lock.owner.ticket + 1,
      acquired_at: new Date().toISOString(),
    };
    writeFileSync(path.join(lockDir, "owner.json"), JSON.stringify(other));

    lock.release();

    expect(existsSync(lockDir)).toBe(true);
    expect(readOwner(lockDir)).toEqual(other);
  });

  test("release does not remove a newer owner's lock at the same path", () => {
    const dir = tempDir();
    const lockDir = path.join(dir, "locks", "proj");
    const stale = ProjectLock.acquire({ lockDir });
    rmSync(lockDir, { recursive: true, force: true });
    const fresh = ProjectLock.acquire({ lockDir, timeoutMs: 300, pollMs: 10 });
    expect(fresh.owner.ticket).toBeGreaterThan(stale.owner.ticket);

    stale.release();

    expect(existsSync(lockDir)).toBe(true);
    expect(readOwner(lockDir)).toEqual(fresh.owner);
    expect(
      readdirSync(path.dirname(lockDir)).filter((entry) => entry.includes(".release-")),
    ).toEqual([]);
    fresh.release();
    expect(existsSync(lockDir)).toBe(false);
  });

  test("release with a missing lock directory is safe", () => {
    const dir = tempDir();
    const lockDir = path.join(dir, "locks", "proj");
    const lock = ProjectLock.acquire({ lockDir });
    rmSync(lockDir, { recursive: true, force: true });

    expect(() => lock.release()).not.toThrow();
    expect(existsSync(lockDir)).toBe(false);
  });

  test("normal release leaves no tombstone directories behind", () => {
    const dir = tempDir();
    const lockDir = path.join(dir, "locks", "proj");
    const lock = ProjectLock.acquire({ lockDir });

    lock.release();

    expect(existsSync(lockDir)).toBe(false);
    expect(
      readdirSync(path.dirname(lockDir)).filter(
        (entry) => entry.includes(".release-") || entry.includes(".reclaim-"),
      ),
    ).toEqual([]);
  });

  test("landing lock module re-exports the shared implementation", async () => {
    const store = await import("../src/store/lock");
    const landing = await import("../src/landing/lock");
    expect(typeof store.ProjectLock).toBe("function");
    expect(landing.ProjectLock).toBe(store.ProjectLock);
    expect(landing.LockTimeoutError).toBe(store.LockTimeoutError);
  });
});
