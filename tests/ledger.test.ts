import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import {
  GATE_RESULTS,
  LEDGER_EVENT_TYPES,
  LEDGER_VERSION,
  PUBLISH_METHODS,
  RUN_OUTCOMES,
  type NewEvent,
} from "../src/ledger/events";
import { LedgerCorruptError, RunLog, parseEventLine, readEvents } from "../src/ledger/log";
import { NotAGitRepoError, runLogPath, storeRoot } from "../src/store/paths";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "alh-test-"));
  tempDirs.push(dir);
  return dir;
}

function tempRepo(): string {
  const dir = tempDir();
  execFileSync("git", ["init", "-q"], { cwd: dir });
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const TS = "2026-01-01T00:00:00.000Z";

function baseRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v: 2,
    seq: 0,
    ts: TS,
    run_id: "run-1",
    ...overrides,
  };
}

function expectParseCorrupt(line: string, lineNo = 2): LedgerCorruptError {
  let caught: unknown;
  try {
    parseEventLine(line, lineNo);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(LedgerCorruptError);
  const error = caught as LedgerCorruptError;
  expect(error.line).toBe(lineNo);
  expect(error.message).toContain(`line ${lineNo}`);
  return error;
}

function expectReadCorrupt(file: string, line: number): LedgerCorruptError {
  let caught: unknown;
  try {
    readEvents(file);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(LedgerCorruptError);
  const error = caught as LedgerCorruptError;
  expect(error.line).toBe(line);
  expect(error.message).toContain(`line ${line}`);
  return error;
}

describe("store paths", () => {
  test("store lives under the git common dir", () => {
    const repo = tempRepo();
    expect(storeRoot(repo)).toBe(path.join(path.resolve(repo, ".git"), "alh"));
  });

  test("rejects a non-git directory", () => {
    expect(() => storeRoot(tempDir())).toThrow(NotAGitRepoError);
  });

  test("rejects path traversal in run ids", () => {
    expect(() => runLogPath("/tmp/alh-root", "../escape")).toThrow(/invalid run_id/);
  });
});

describe("ledger v2 schema", () => {
  test("exports the native v2 version, event types and enums", () => {
    expect(LEDGER_VERSION).toBe(2);
    expect([...LEDGER_EVENT_TYPES]).toEqual([
      "run_started",
      "gate_sealed",
      "landed",
      "published",
      "run_finished",
    ]);
    expect([...GATE_RESULTS]).toEqual(["pass", "fail", "invalid"]);
    expect([...RUN_OUTCOMES]).toEqual(["done", "failed", "aborted"]);
    expect([...PUBLISH_METHODS]).toEqual(["update-ref", "ff-merge", "merge"]);
  });
});

describe("RunLog", () => {
  test("appends all five event types with a v2 envelope and round-trips", () => {
    const repo = tempRepo();
    const log = RunLog.open(storeRoot(repo), "run-1");
    const appended = [
      log.append({ type: "run_started", goal: "ship native ledger" }),
      log.append({
        type: "gate_sealed",
        task_id: "T-1",
        command_id: "gate.dev",
        tree_hash: "tree-abc",
        result: "pass",
        seal_ref: "artifact://seal",
        log_ref: "artifact://log",
      }),
      log.append({
        type: "landed",
        task_id: "T-1",
        base_commit: "base123",
        tree_hash: "tree-abc",
        landed_commit: "landed123",
        integration_ref: "refs/heads/integration",
      }),
      log.append({
        type: "published",
        target_branch: "main",
        landed_commit: "landed123",
        published_commit: "published123",
        method: "ff-merge",
      }),
      log.append({ type: "run_finished", outcome: "done" }),
    ];

    expect(appended.map((event) => event.type)).toEqual([...LEDGER_EVENT_TYPES]);
    expect(appended.map((event) => event.seq)).toEqual([0, 1, 2, 3, 4]);
    for (const event of appended) {
      expect(event.v).toBe(2);
      expect(event.run_id).toBe("run-1");
      expect(event.ts).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(new Date(event.ts).toISOString()).toBe(event.ts);
    }
    expect(log.all()).toEqual(appended);
    expect(log.nextSeq).toBe(5);
    expect(readEvents(log.file)).toEqual(appended);

    const raw = readFileSync(log.file, "utf8");
    expect(raw.endsWith("\n")).toBe(true);
    const lines = raw.slice(0, -1).split("\n");
    expect(lines).toHaveLength(5);
    for (const line of lines) {
      expect(() => JSON.parse(line)).not.toThrow();
    }
  });

  test("reopening an existing log validates it and continues seq", () => {
    const repo = tempRepo();
    const first = RunLog.open(storeRoot(repo), "run-1");
    first.append({ type: "run_started", goal: "g" });
    first.append({ type: "gate_sealed", command_id: "c", tree_hash: "t", result: "fail" });

    const reopened = RunLog.open(storeRoot(repo), "run-1");
    expect(reopened.all()).toEqual(first.all());
    expect(reopened.nextSeq).toBe(2);

    const next = reopened.append({ type: "run_finished", outcome: "aborted" });
    expect(next.seq).toBe(2);
    expect(readEvents(reopened.file).map((event) => event.seq)).toEqual([0, 1, 2]);
  });

  test("rejects a corrupt existing log on open", () => {
    const repo = tempRepo();
    const log = RunLog.open(storeRoot(repo), "run-1");
    log.append({ type: "run_started", goal: "g" });
    appendFileSync(log.file, "{not json}\n");

    expect(() => RunLog.open(storeRoot(repo), "run-1")).toThrow(LedgerCorruptError);
  });

  test("validates before writing and never appends an invalid event", () => {
    const repo = tempRepo();
    const log = RunLog.open(storeRoot(repo), "run-1");

    expect(() => log.append({ type: "run_started", goal: "" })).toThrow(LedgerCorruptError);
    expect(() =>
      log.append({
        type: "gate_sealed",
        command_id: "c",
        tree_hash: "t",
        result: "bogus",
      } as unknown as NewEvent),
    ).toThrow(LedgerCorruptError);

    expect(log.all()).toEqual([]);
    expect(log.nextSeq).toBe(0);
    expect(existsSync(log.file)).toBe(false);
  });

  test("enforces lifecycle transitions and never writes a rejected event", () => {
    const repo = tempRepo();
    const root = storeRoot(repo);
    const log = RunLog.open(root, "run-1");

    expect(() =>
      log.append({
        type: "gate_sealed",
        command_id: "c",
        tree_hash: "t",
        result: "pass",
      }),
    ).toThrow(/run_started|not been started/i);
    expect(log.all()).toEqual([]);
    expect(existsSync(log.file)).toBe(false);

    log.append({ type: "run_started", goal: "g" });
    expect(() => log.append({ type: "run_started", goal: "again" })).toThrow(
      /already started|started/i,
    );
    expect(readEvents(log.file).map((event) => event.type)).toEqual(["run_started"]);

    log.append({ type: "run_finished", outcome: "done" });
    expect(() =>
      log.append({
        type: "gate_sealed",
        command_id: "c",
        tree_hash: "t",
        result: "pass",
      }),
    ).toThrow(/finished/i);
    expect(() => log.append({ type: "run_finished", outcome: "failed" })).toThrow(/finished/i);
    expect(readEvents(log.file).map((event) => event.type)).toEqual([
      "run_started",
      "run_finished",
    ]);
  });

  test("two stale snapshots append sequentially with fresh seqs", () => {
    const repo = tempRepo();
    const root = storeRoot(repo);
    const a = RunLog.open(root, "run-1");
    const b = RunLog.open(root, "run-1");

    const first = a.append({ type: "run_started", goal: "g" });
    const second = b.append({
      type: "gate_sealed",
      command_id: "c",
      tree_hash: "t",
      result: "pass",
    });

    expect([first.seq, second.seq]).toEqual([0, 1]);
    expect(b.all().map((event) => event.seq)).toEqual([0, 1]);
    expect(readEvents(b.file, "run-1").map((event) => event.seq)).toEqual([0, 1]);
  });

  test("open rejects a ledger whose events belong to another run", () => {
    const repo = tempRepo();
    const root = storeRoot(repo);
    const file = runLogPath(root, "run-2");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(
      file,
      `${JSON.stringify(baseRecord({ run_id: "run-1", type: "run_started", goal: "g" }))}\n`,
    );

    let caught: unknown;
    try {
      RunLog.open(root, "run-2");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(LedgerCorruptError);
    expect((caught as LedgerCorruptError).message).toMatch(/run_id/);
  });
});

describe("readEvents", () => {
  test("missing and empty files read as empty ledgers", () => {
    const dir = tempDir();
    expect(readEvents(path.join(dir, "missing.jsonl"))).toEqual([]);
    const empty = path.join(dir, "empty.jsonl");
    writeFileSync(empty, "");
    expect(readEvents(empty)).toEqual([]);
  });

  test("accepts a trailing final newline", () => {
    const dir = tempDir();
    const file = path.join(dir, "events.jsonl");
    const lines = [
      JSON.stringify(baseRecord({ type: "run_started", goal: "g" })),
      JSON.stringify(baseRecord({ seq: 1, type: "run_finished", outcome: "done" })),
    ];

    writeFileSync(file, `${lines.join("\n")}\n`);
    expect(readEvents(file).map((event) => event.type)).toEqual(["run_started", "run_finished"]);

    writeFileSync(file, lines.join("\n"));
    expect(readEvents(file)).toHaveLength(2);
  });

  test("rejects an interior blank line with its line number", () => {
    const dir = tempDir();
    const file = path.join(dir, "events.jsonl");
    const lines = [
      JSON.stringify(baseRecord({ type: "run_started", goal: "g" })),
      "",
      JSON.stringify(baseRecord({ seq: 2, type: "run_finished", outcome: "done" })),
    ];
    writeFileSync(file, `${lines.join("\n")}\n`);

    expect(expectReadCorrupt(file, 2).message).toMatch(/blank/i);
  });

  test("rejects seq mismatch and out-of-order events with the line number", () => {
    const dir = tempDir();
    const file = path.join(dir, "events.jsonl");

    writeFileSync(
      file,
      `${JSON.stringify(baseRecord({ seq: 1, type: "run_started", goal: "g" }))}\n`,
    );
    expect(expectReadCorrupt(file, 1).message).toMatch(/seq/);

    writeFileSync(
      file,
      `${[
        JSON.stringify(baseRecord({ type: "run_started", goal: "g" })),
        JSON.stringify(baseRecord({ seq: 2, type: "run_finished", outcome: "done" })),
      ].join("\n")}\n`,
    );
    expect(expectReadCorrupt(file, 2).message).toMatch(/seq/);

    writeFileSync(
      file,
      `${[
        JSON.stringify(baseRecord({ type: "run_started", goal: "g" })),
        JSON.stringify(baseRecord({ seq: 0, type: "run_finished", outcome: "done" })),
      ].join("\n")}\n`,
    );
    expect(expectReadCorrupt(file, 2).message).toMatch(/seq/);
  });

  test("rejects a mixed run_id even without an expected id", () => {
    const dir = tempDir();
    const file = path.join(dir, "events.jsonl");
    writeFileSync(
      file,
      `${[
        JSON.stringify(baseRecord({ type: "run_started", goal: "g" })),
        JSON.stringify(
          baseRecord({ seq: 1, run_id: "run-2", type: "run_finished", outcome: "done" }),
        ),
      ].join("\n")}\n`,
    );

    expect(expectReadCorrupt(file, 2).message).toMatch(/run_id/);
  });

  test("rejects a run_id mismatch against an expected id", () => {
    const dir = tempDir();
    const file = path.join(dir, "events.jsonl");
    writeFileSync(
      file,
      `${JSON.stringify(baseRecord({ type: "run_started", goal: "g" }))}\n`,
    );

    let caught: unknown;
    try {
      readEvents(file, "run-2");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(LedgerCorruptError);
    expect((caught as LedgerCorruptError).line).toBe(1);
    expect((caught as LedgerCorruptError).message).toMatch(/run_id/);
  });
});

describe("parseEventLine", () => {
  test("parses every valid native v2 event payload", () => {
    const samples: Array<Record<string, unknown>> = [
      baseRecord({ type: "run_started", goal: "g" }),
      baseRecord({ type: "gate_sealed", command_id: "c", tree_hash: "t", result: "pass" }),
      baseRecord({
        type: "gate_sealed",
        task_id: "T-1",
        command_id: "c",
        tree_hash: "t",
        result: "invalid",
        seal_ref: "s",
        log_ref: "l",
      }),
      baseRecord({
        type: "landed",
        task_id: "T-1",
        base_commit: "b",
        tree_hash: "t",
        landed_commit: "l",
        integration_ref: "i",
      }),
      baseRecord({
        type: "published",
        target_branch: "main",
        landed_commit: "l",
        published_commit: "p",
        method: "update-ref",
      }),
      baseRecord({ type: "run_finished", outcome: "done" }),
    ];
    for (const sample of samples) {
      expect(parseEventLine(JSON.stringify(sample), 3)).toMatchObject(sample);
    }

    for (const result of GATE_RESULTS) {
      expect(
        parseEventLine(
          JSON.stringify(
            baseRecord({ type: "gate_sealed", command_id: "c", tree_hash: "t", result }),
          ),
          1,
        ),
      ).toMatchObject({ result });
    }
    for (const outcome of RUN_OUTCOMES) {
      expect(
        parseEventLine(JSON.stringify(baseRecord({ type: "run_finished", outcome })), 1),
      ).toMatchObject({ outcome });
    }
    for (const method of PUBLISH_METHODS) {
      expect(
        parseEventLine(
          JSON.stringify(
            baseRecord({
              type: "published",
              target_branch: "main",
              landed_commit: "l",
              published_commit: "p",
              method,
            }),
          ),
          1,
        ),
      ).toMatchObject({ method });
    }
  });

  test("rejects malformed JSON, non-objects, wrong version and unknown type", () => {
    expect(expectParseCorrupt("{not json}").message).toMatch(/JSON/);
    expect(expectParseCorrupt("{not json}", 7).line).toBe(7);

    for (const nonObject of [[], "string", 42, null]) {
      expectParseCorrupt(JSON.stringify(nonObject));
    }

    const v1 = expectParseCorrupt(
      JSON.stringify(baseRecord({ v: 1, type: "run_started", goal: "g" })),
    );
    expect(v1.message).toMatch(/v/);
    expect(v1.message).toContain("2");
    expectParseCorrupt(JSON.stringify(baseRecord({ v: 3, type: "run_started", goal: "g" })));
    expectParseCorrupt(JSON.stringify(baseRecord({ v: "2", type: "run_started", goal: "g" })));

    expect(
      expectParseCorrupt(JSON.stringify(baseRecord({ type: "bogus" }))).message,
    ).toMatch(/unknown event type/);
    for (const type of [42, null, ""]) {
      expectParseCorrupt(JSON.stringify(baseRecord({ type })));
    }
    expectParseCorrupt(
      JSON.stringify({ seq: 0, ts: TS, run_id: "run-1", type: "run_started", goal: "g" }),
    );
  });

  test("rejects invalid envelope fields", () => {
    for (const seq of [-1, 1.5, "0", null, undefined]) {
      expectParseCorrupt(JSON.stringify(baseRecord({ type: "run_started", goal: "g", seq })));
    }
    for (const ts of ["", 42, null, undefined]) {
      expectParseCorrupt(JSON.stringify(baseRecord({ type: "run_started", goal: "g", ts })));
    }
    for (const runId of ["", 42, null, undefined]) {
      expectParseCorrupt(
        JSON.stringify(baseRecord({ type: "run_started", goal: "g", run_id: runId })),
      );
    }
  });

  test("rejects timestamps that are not parseable dates", () => {
    for (const ts of ["not-a-timestamp", "2026-13-40T00:00:00.000Z"]) {
      const error = expectParseCorrupt(
        JSON.stringify(baseRecord({ type: "run_started", goal: "g", ts })),
      );
      expect(error.message).toMatch(/ts|timestamp/i);
    }
  });

  test("rejects missing or empty required fields for every event type", () => {
    const requiredByType: Record<
      string,
      { sample: Record<string, unknown>; required: string[] }
    > = {
      run_started: {
        sample: { type: "run_started", goal: "g" },
        required: ["goal"],
      },
      gate_sealed: {
        sample: { type: "gate_sealed", command_id: "c", tree_hash: "t", result: "pass" },
        required: ["command_id", "tree_hash", "result"],
      },
      landed: {
        sample: {
          type: "landed",
          task_id: "T-1",
          base_commit: "b",
          tree_hash: "t",
          landed_commit: "l",
          integration_ref: "i",
        },
        required: ["task_id", "base_commit", "tree_hash", "landed_commit", "integration_ref"],
      },
      published: {
        sample: {
          type: "published",
          target_branch: "main",
          landed_commit: "l",
          published_commit: "p",
          method: "merge",
        },
        required: ["target_branch", "landed_commit", "published_commit", "method"],
      },
      run_finished: {
        sample: { type: "run_finished", outcome: "done" },
        required: ["outcome"],
      },
    };

    for (const { sample, required } of Object.values(requiredByType)) {
      for (const field of required) {
        const rest: Record<string, unknown> = { ...sample };
        delete rest[field];
        expect(expectParseCorrupt(JSON.stringify(baseRecord(rest))).message).toContain(field);
        expect(
          expectParseCorrupt(JSON.stringify(baseRecord({ ...sample, [field]: "" }))).message,
        ).toContain(field);
        expect(
          expectParseCorrupt(JSON.stringify(baseRecord({ ...sample, [field]: 42 }))).message,
        ).toContain(field);
      }
    }
  });

  test("rejects unknown enum values", () => {
    for (const result of ["ok", "passes", 42, null]) {
      const error = expectParseCorrupt(
        JSON.stringify(
          baseRecord({ type: "gate_sealed", command_id: "c", tree_hash: "t", result }),
        ),
      );
      expect(error.message).toContain("result");
    }
    for (const outcome of ["ok", 42, null]) {
      const error = expectParseCorrupt(JSON.stringify(baseRecord({ type: "run_finished", outcome })));
      expect(error.message).toContain("outcome");
    }
    for (const method of ["rebase", 42, null]) {
      const error = expectParseCorrupt(
        JSON.stringify(
          baseRecord({
            type: "published",
            target_branch: "main",
            landed_commit: "l",
            published_commit: "p",
            method,
          }),
        ),
      );
      expect(error.message).toContain("method");
    }
  });

  test("validates optional gate_sealed fields when present", () => {
    const sample = {
      type: "gate_sealed",
      command_id: "c",
      tree_hash: "t",
      result: "pass",
    };
    const badCases: Array<readonly [string, unknown]> = [
      ["task_id", 42],
      ["task_id", ""],
      ["task_id", null],
      ["seal_ref", 42],
      ["seal_ref", ""],
      ["seal_ref", null],
      ["log_ref", 42],
      ["log_ref", ""],
      ["log_ref", null],
    ];
    for (const [field, bad] of badCases) {
      const error = expectParseCorrupt(JSON.stringify(baseRecord({ ...sample, [field]: bad })));
      expect(error.message).toContain(field);
    }

    expect(
      parseEventLine(
        JSON.stringify(
          baseRecord({
            ...sample,
            task_id: "T-1",
            seal_ref: "seal",
            log_ref: "log",
          }),
        ),
        1,
      ),
    ).toMatchObject({ task_id: "T-1", seal_ref: "seal", log_ref: "log" });
  });

  test("validates and round-trips optional post-gate refs on landed and published events", () => {
    const landedSample = baseRecord({
      type: "landed",
      task_id: "T-1",
      base_commit: "b",
      tree_hash: "t",
      landed_commit: "l",
      integration_ref: "i",
      post_gate_seal_ref: "artifact://sha256/seal",
      post_gate_log_ref: "artifact://sha256/log",
    });
    const publishedSample = baseRecord({
      type: "published",
      target_branch: "main",
      landed_commit: "l",
      published_commit: "p",
      method: "merge",
      post_gate_seal_ref: "artifact://sha256/seal2",
      post_gate_log_ref: "artifact://sha256/log2",
    });
    expect(parseEventLine(JSON.stringify(landedSample), 1)).toMatchObject(landedSample);
    expect(parseEventLine(JSON.stringify(publishedSample), 1)).toMatchObject(publishedSample);

    const landedBase = {
      type: "landed",
      task_id: "T-1",
      base_commit: "b",
      tree_hash: "t",
      landed_commit: "l",
      integration_ref: "i",
    };
    const publishedBase = {
      type: "published",
      target_branch: "main",
      landed_commit: "l",
      published_commit: "p",
      method: "merge",
    };
    const fields = ["post_gate_seal_ref", "post_gate_log_ref"] as const;
    for (const field of fields) {
      for (const sample of [landedBase, publishedBase]) {
        for (const bad of [42, null, ""]) {
          const error = expectParseCorrupt(
            JSON.stringify(baseRecord({ ...sample, [field]: bad })),
          );
          expect(error.message).toContain(field);
        }
      }
    }

    const repo = tempRepo();
    const log = RunLog.open(storeRoot(repo), "run-1");
    log.append({ type: "run_started", goal: "g" });
    const landed = log.append({
      type: "landed",
      task_id: "T-1",
      base_commit: "b",
      tree_hash: "t",
      landed_commit: "l",
      integration_ref: "i",
      post_gate_seal_ref: "seal-ref",
      post_gate_log_ref: "log-ref",
    });
    const published = log.append({
      type: "published",
      target_branch: "main",
      landed_commit: "l",
      published_commit: "p",
      method: "merge",
      post_gate_seal_ref: "seal-ref-2",
      post_gate_log_ref: "log-ref-2",
    });
    expect(log.all().slice(1)).toEqual([landed, published]);
    expect(readEvents(log.file)).toEqual([...log.all()]);
  });
});
