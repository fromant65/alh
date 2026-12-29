import { afterEach, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { LockTimeoutError, ProjectLock } from "../src/landing/lock";
import { RunLog, readEvents } from "../src/ledger/log";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "alh-ledger-concurrency-"));
  tempDirs.push(dir);
  return dir;
}

function runLockDir(store: string, runId: string): string {
  return path.join(store, "locks", "runs", `${runId}.lock`);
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

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("RunLog exclusive section", () => {
  test("holds the run lock, permits locked.append, and releases on return", () => {
    const store = tempDir();
    const log = RunLog.open(store, "run-1");
    const lockDir = runLockDir(store, "run-1");

    const result = log.withExclusive((locked) => {
      expect(() =>
        ProjectLock.acquire({ lockDir, timeoutMs: 80, pollMs: 10 }),
      ).toThrow(LockTimeoutError);
      const started = locked.append({ type: "run_started", goal: "g" });
      expect(started.seq).toBe(0);
      const sealed = locked.append({
        type: "gate_sealed",
        command_id: "c",
        tree_hash: "t",
        result: "pass",
      });
      expect(sealed.seq).toBe(1);
      expect(() =>
        ProjectLock.acquire({ lockDir, timeoutMs: 60, pollMs: 10 }),
      ).toThrow(LockTimeoutError);
      return "done";
    });

    expect(result).toBe("done");
    expect(readEvents(log.file, "run-1").map((event) => event.seq)).toEqual([0, 1]);

    const probe = ProjectLock.acquire({ lockDir, timeoutMs: 300, pollMs: 10 });
    probe.release();
  });

  test("nested withExclusive on the locked log works without reacquiring", () => {
    const store = tempDir();
    const log = RunLog.open(store, "run-1");

    const result = log.withExclusive((locked) =>
      locked.withExclusive((inner) => {
        inner.append({ type: "run_started", goal: "g" });
        return "nested";
      }),
    );

    expect(result).toBe("nested");
    expect(readEvents(log.file, "run-1").map((event) => event.type)).toEqual([
      "run_started",
    ]);
  });

  test("releases the run lock when the callback throws", () => {
    const store = tempDir();
    const log = RunLog.open(store, "run-1");
    const lockDir = runLockDir(store, "run-1");

    expect(() =>
      log.withExclusive(() => {
        throw new Error("boom");
      }),
    ).toThrow("boom");

    const probe = ProjectLock.acquire({ lockDir, timeoutMs: 300, pollMs: 10 });
    probe.release();
  });
});

describe("RunLog concurrent processes", () => {
  test("concurrent child processes append a valid serialized ledger", async () => {
    const store = tempDir();
    const initial = RunLog.open(store, "run-1");
    initial.append({ type: "run_started", goal: "concurrent" });

    const logModule = path.resolve(import.meta.dir, "..", "src", "ledger", "log.ts");
    const workerScript = path.join(store, "append-worker.ts");
    writeFileSync(
      workerScript,
      [
        `import { RunLog } from ${JSON.stringify(logModule)};`,
        `const store = process.env.ALH_TEST_STORE!;`,
        `const runId = process.env.ALH_TEST_RUN!;`,
        `const worker = process.env.ALH_TEST_WORKER!;`,
        `const count = Number(process.env.ALH_TEST_COUNT);`,
        `const log = RunLog.open(store, runId);`,
        `for (let i = 0; i < count; i += 1) {`,
        `  log.append({ type: "gate_sealed", command_id: worker + "-" + i, tree_hash: "t", result: "pass" });`,
        `}`,
        ``,
      ].join("\n"),
    );

    const workerCount = 5;
    const perWorker = 2;
    const results = await Promise.all(
      Array.from({ length: workerCount }, (_, index) => {
        return new Promise<{ code: number | null; stderr: string }>((resolve) => {
          const child = spawn(process.execPath, [workerScript], {
            env: {
              ...process.env,
              ALH_TEST_STORE: store,
              ALH_TEST_RUN: "run-1",
              ALH_TEST_WORKER: `worker-${index}`,
              ALH_TEST_COUNT: String(perWorker),
            },
            stdio: ["ignore", "ignore", "pipe"],
          });
          let stderr = "";
          child.stderr.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
          });
          child.on("close", (code) => resolve({ code, stderr }));
        });
      }),
    );

    for (const result of results) {
      expect(result.stderr).toBe("");
      expect(result.code).toBe(0);
    }

    const events = readEvents(initial.file, "run-1");
    expect(events).toHaveLength(1 + workerCount * perWorker);
    expect(events.map((event) => event.seq)).toEqual(
      Array.from({ length: events.length }, (_, index) => index),
    );
    const commandIds = events
      .filter((event) => event.type === "gate_sealed")
      .map((event) => event.command_id);
    expect(new Set(commandIds).size).toBe(workerCount * perWorker);
  });

  test("concurrent child processes reclaiming a stale lock keep the ledger serialized", async () => {
    const store = tempDir();
    const initial = RunLog.open(store, "run-1");
    initial.append({ type: "run_started", goal: "stale-reclaim" });

    const lockDir = runLockDir(store, "run-1");
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(
      path.join(lockDir, "owner.json"),
      JSON.stringify({ pid: deadPid(), ticket: 1, acquired_at: new Date().toISOString() }),
    );

    const logModule = path.resolve(import.meta.dir, "..", "src", "ledger", "log.ts");
    const workerScript = path.join(store, "append-worker-stale.ts");
    writeFileSync(
      workerScript,
      [
        `import { RunLog } from ${JSON.stringify(logModule)};`,
        `const store = process.env.ALH_TEST_STORE!;`,
        `const runId = process.env.ALH_TEST_RUN!;`,
        `const worker = process.env.ALH_TEST_WORKER!;`,
        `const count = Number(process.env.ALH_TEST_COUNT);`,
        `const log = RunLog.open(store, runId);`,
        `for (let i = 0; i < count; i += 1) {`,
        `  log.append({ type: "gate_sealed", command_id: worker + "-" + i, tree_hash: "t", result: "pass" });`,
        `}`,
        ``,
      ].join("\n"),
    );

    const workerCount = 6;
    const perWorker = 2;
    const results = await Promise.all(
      Array.from({ length: workerCount }, (_, index) => {
        return new Promise<{ code: number | null; stderr: string }>((resolve) => {
          const child = spawn(process.execPath, [workerScript], {
            env: {
              ...process.env,
              ALH_TEST_STORE: store,
              ALH_TEST_RUN: "run-1",
              ALH_TEST_WORKER: `worker-${index}`,
              ALH_TEST_COUNT: String(perWorker),
            },
            stdio: ["ignore", "ignore", "pipe"],
          });
          let stderr = "";
          child.stderr.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
          });
          child.on("close", (code) => resolve({ code, stderr }));
        });
      }),
    );

    for (const result of results) {
      expect(result.stderr).toBe("");
      expect(result.code).toBe(0);
    }

    const events = readEvents(initial.file, "run-1");
    expect(events).toHaveLength(1 + workerCount * perWorker);
    expect(events.map((event) => event.seq)).toEqual(
      Array.from({ length: events.length }, (_, index) => index),
    );
  });
});
