import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { ConversationCorruptError, ConversationLog } from "../src/orchestrator/conversation";
import { buildSeed, type SeedInput } from "../src/orchestrator/seed";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "harness-orch-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function seedInput(overrides: Partial<SeedInput> = {}): SeedInput {
  return {
    charter: "You are the Orchestrator. Decide the next action.",
    goal: "Fix the login bug",
    constraints: ["Do not touch docs/", "Keep the public API stable"],
    repo: {
      base_commit: "abc123def456",
      branch: "feature/login-fix",
      worktree: "/tmp/worktrees/login-fix",
    },
    spec_ref: "artifact://sha256/feedface",
    constraint_epoch: 2,
    ...overrides,
  };
}

function conversationFile(runDir: string): string {
  return path.join(runDir, "conversation.jsonl");
}

function writeConversation(runDir: string, lines: string[]): void {
  mkdirSync(runDir, { recursive: true });
  writeFileSync(conversationFile(runDir), `${lines.join("\n")}\n`);
}

function expectCorrupt(runDir: string, expectedLine: number): void {
  let thrown: unknown;
  try {
    ConversationLog.open(runDir);
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(ConversationCorruptError);
  expect((thrown as ConversationCorruptError).line).toBe(expectedLine);
}

describe("buildSeed", () => {
  test("A1: returns exactly two messages and is byte-deterministic", () => {
    const first = buildSeed(seedInput());
    const second = buildSeed(seedInput());

    expect(first).toHaveLength(2);
    expect(first.map((message) => message.role)).toEqual(["system", "user"]);
    expect(second).toEqual(first);
    expect(second[0]!.content).toBe(first[0]!.content);
    expect(second[1]!.content).toBe(first[1]!.content);
  });

  test("A1: input object key order does not matter", () => {
    const ordered = seedInput();
    const reordered: SeedInput = {
      constraint_epoch: ordered.constraint_epoch,
      spec_ref: ordered.spec_ref,
      repo: {
        worktree: ordered.repo.worktree,
        branch: ordered.repo.branch,
        base_commit: ordered.repo.base_commit,
      },
      constraints: ordered.constraints,
      goal: ordered.goal,
      charter: ordered.charter,
    };

    expect(buildSeed(reordered)).toEqual(buildSeed(ordered));
  });

  test("system message starts with the version header and keeps the charter", () => {
    const charter = "Charter line one.\nCharter line two with unicode: ñ.";
    const [, user] = buildSeed(seedInput({ charter }));
    const [system] = buildSeed(seedInput({ charter }));

    expect(system!.role).toBe("system");
    expect(system!.content.startsWith("harness/orchestrator-seed/v1\n")).toBe(true);
    expect(system!.content).toBe(`harness/orchestrator-seed/v1\n${charter}`);
    expect(system!.content).toContain(charter);
    expect(user!.role).toBe("user");
  });

  test("A2: user content is canonical JSON with fixed key order and all inputs", () => {
    const input = seedInput();
    const [, user] = buildSeed(input);

    const parsed = JSON.parse(user!.content) as Record<string, unknown>;
    expect(Object.keys(parsed)).toEqual([
      "seed_version",
      "goal",
      "constraints",
      "repo",
      "spec_ref",
      "constraint_epoch",
    ]);
    expect(parsed["seed_version"]).toBe(1);
    expect(parsed["goal"]).toBe(input.goal);
    expect(parsed["constraints"]).toEqual([...input.constraints]);
    expect(parsed["spec_ref"]).toBe(input.spec_ref);
    expect(parsed["constraint_epoch"]).toBe(input.constraint_epoch);

    const repo = parsed["repo"] as Record<string, unknown>;
    expect(Object.keys(repo)).toEqual(["base_commit", "branch", "worktree"]);
    expect(repo).toEqual({
      base_commit: input.repo.base_commit,
      branch: input.repo.branch,
      worktree: input.repo.worktree,
    });

    expect(user!.content).toBe(JSON.stringify(parsed));
  });

  test("A2: seed has no timestamp, run id, or dynamic counters", () => {
    const input = seedInput();
    const [system, user] = buildSeed(input);
    const combined = `${system!.content}\n${user!.content}`;

    expect(combined).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
    expect(combined).not.toContain("run_id");
    expect(combined).not.toContain("run-17");
    expect(combined).not.toContain("timestamp");
    const parsed = JSON.parse(user!.content) as Record<string, unknown>;
    expect(parsed["ts"]).toBeUndefined();
  });

  test("A3: a different constraint produces a different seed", () => {
    const base = seedInput();
    const changed = seedInput({
      constraints: ["Do not touch docs/", "Keep the public API unstable"],
    });

    const [, baseUser] = buildSeed(base);
    const [, changedUser] = buildSeed(changed);
    expect(changedUser!.content).not.toBe(baseUser!.content);
  });

  test("A3: changing any other seed field changes the user content", () => {
    const baseUser = buildSeed(seedInput())[1]!.content;
    const variants: SeedInput[] = [
      seedInput({ charter: "Different charter" }),
      seedInput({ goal: "Different goal" }),
      seedInput({ spec_ref: "artifact://sha256/other" }),
      seedInput({ constraint_epoch: 3 }),
      seedInput({
        repo: { base_commit: "other", branch: "feature/login-fix", worktree: "/tmp/wt" },
      }),
    ];

    for (const variant of variants) {
      const [system, user] = buildSeed(variant);
      if (variant.charter !== seedInput().charter) {
        expect(system!.content).not.toBe(
          buildSeed(seedInput())[0]!.content,
        );
      } else {
        expect(user!.content).not.toBe(baseUser);
      }
    }
  });
});

describe("ConversationLog", () => {
  test("missing conversation file opens as an empty log", () => {
    const runDir = tempDir();
    const log = ConversationLog.open(runDir);

    expect(log.all()).toEqual([]);
    expect(log.messages()).toEqual([]);
    expect(log.hasPendingUser()).toBe(false);
  });

  test("A4: append/reopen preserves seq continuity and message order", () => {
    const runDir = tempDir();
    const log = ConversationLog.open(runDir);

    const system = log.append({
      role: "system",
      kind: "seed",
      content: "harness/orchestrator-seed/v1\nCharter",
    });
    const seedUser = log.append({
      role: "user",
      kind: "seed",
      content: '{"seed_version":1}',
    });
    const event = log.append({
      role: "user",
      kind: "event",
      content: "Gate failed; decide the repair.",
      ref: "ledger:4",
    });
    const decision = log.append({
      role: "assistant",
      kind: "decision",
      content: '{"kind":"repair"}',
      ref: "artifact://sha256/abcd",
    });

    expect([system.seq, seedUser.seq, event.seq, decision.seq]).toEqual([0, 1, 2, 3]);
    expect(system.ts).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(event.ref).toBe("ledger:4");
    expect(decision.ref).toBe("artifact://sha256/abcd");

    const raw = readFileSync(conversationFile(runDir), "utf8");
    expect(raw.endsWith("\n")).toBe(true);
    const lines = raw.trimEnd().split("\n");
    expect(lines).toHaveLength(4);
    expect(lines.map((line) => (JSON.parse(line) as { seq: number }).seq)).toEqual([0, 1, 2, 3]);

    const reopened = ConversationLog.open(runDir);
    expect(reopened.all()).toEqual(log.all());
    expect(reopened.all().map((entry) => entry.seq)).toEqual([0, 1, 2, 3]);

    const next = reopened.append({
      role: "user",
      kind: "event",
      content: "Another event",
    });
    expect(next.seq).toBe(4);
    expect(ConversationLog.open(runDir).all()).toHaveLength(5);
  });

  test("messages() maps entries to role/content in order", () => {
    const runDir = tempDir();
    const log = ConversationLog.open(runDir);
    log.append({ role: "system", kind: "seed", content: "sys" });
    log.append({ role: "user", kind: "seed", content: "seed-user" });
    log.append({ role: "user", kind: "event", content: "evt", ref: "r" });
    log.append({ role: "assistant", kind: "decision", content: "dec", ref: "a" });

    expect(log.messages()).toEqual([
      { role: "system", content: "sys" },
      { role: "user", content: "seed-user" },
      { role: "user", content: "evt" },
      { role: "assistant", content: "dec" },
    ]);
  });

  test("A5: hasPendingUser is true after an event and false after a decision", () => {
    const runDir = tempDir();
    const log = ConversationLog.open(runDir);

    expect(log.hasPendingUser()).toBe(false);
    log.append({ role: "system", kind: "seed", content: "sys" });
    log.append({ role: "user", kind: "seed", content: "seed" });
    expect(log.hasPendingUser()).toBe(true);

    log.append({ role: "user", kind: "event", content: "next" });
    expect(log.hasPendingUser()).toBe(true);

    log.append({ role: "assistant", kind: "decision", content: "decide" });
    expect(log.hasPendingUser()).toBe(false);

    const reopened = ConversationLog.open(runDir);
    expect(reopened.hasPendingUser()).toBe(false);
  });

  test("append rejects an invalid role/kind pairing without writing", () => {
    const runDir = tempDir();
    const log = ConversationLog.open(runDir);
    log.append({ role: "system", kind: "seed", content: "sys" });

    const before = readFileSync(conversationFile(runDir), "utf8");
    expect(() =>
      log.append({ role: "assistant", kind: "event", content: "bad" }),
    ).toThrow();
    expect(() =>
      log.append({ role: "system", kind: "decision", content: "bad" }),
    ).toThrow();
    expect(() =>
      log.append({ role: "assistant", kind: "seed", content: "bad" }),
    ).toThrow();

    expect(log.all()).toHaveLength(1);
    expect(readFileSync(conversationFile(runDir), "utf8")).toBe(before);
  });

  test("optional ref is omitted from disk when absent", () => {
    const runDir = tempDir();
    const log = ConversationLog.open(runDir);
    const entry = log.append({ role: "system", kind: "seed", content: "sys" });

    expect("ref" in entry).toBe(false);
    const onDisk = JSON.parse(
      readFileSync(conversationFile(runDir), "utf8").trim(),
    ) as Record<string, unknown>;
    expect("ref" in onDisk).toBe(false);
  });

  test("A6: corrupt JSON line reports the 1-based line number", () => {
    const runDir = tempDir();
    writeConversation(runDir, [
      JSON.stringify({ seq: 0, ts: "2026-01-01T00:00:00.000Z", role: "system", kind: "seed", content: "s" }),
      "{not json",
    ]);

    expectCorrupt(runDir, 2);
  });

  test("A6: seq gap reports the line number of the offending line", () => {
    const runDir = tempDir();
    writeConversation(runDir, [
      JSON.stringify({ seq: 0, ts: "2026-01-01T00:00:00.000Z", role: "system", kind: "seed", content: "s" }),
      JSON.stringify({ seq: 2, ts: "2026-01-01T00:00:01.000Z", role: "user", kind: "event", content: "u" }),
    ]);

    expectCorrupt(runDir, 2);
  });

  test("A6: log must start at seq 0", () => {
    const runDir = tempDir();
    writeConversation(runDir, [
      JSON.stringify({ seq: 1, ts: "2026-01-01T00:00:00.000Z", role: "system", kind: "seed", content: "s" }),
    ]);

    expectCorrupt(runDir, 1);
  });

  test("A6: invalid role/kind pairing on disk reports the line number", () => {
    const runDir = tempDir();
    writeConversation(runDir, [
      JSON.stringify({ seq: 0, ts: "2026-01-01T00:00:00.000Z", role: "system", kind: "seed", content: "s" }),
      JSON.stringify({ seq: 1, ts: "2026-01-01T00:00:01.000Z", role: "assistant", kind: "event", content: "u" }),
    ]);

    expectCorrupt(runDir, 2);
  });

  test("A6: invalid field shapes report the line number", () => {
    const valid = { seq: 0, ts: "2026-01-01T00:00:00.000Z", role: "system", kind: "seed", content: "s" };
    const cases: Array<{ line: string; lineNo: number }> = [
      { line: JSON.stringify([]), lineNo: 1 },
      { line: JSON.stringify({ ...valid, role: "tool" }), lineNo: 1 },
      { line: JSON.stringify({ ...valid, kind: "note" }), lineNo: 1 },
      { line: JSON.stringify({ ...valid, ts: "" }), lineNo: 1 },
      { line: JSON.stringify({ ...valid, content: 42 }), lineNo: 1 },
      { line: JSON.stringify({ ...valid, ref: 42 }), lineNo: 1 },
      { line: JSON.stringify({ ...valid, seq: "0" }), lineNo: 1 },
    ];

    for (const { line, lineNo } of cases) {
      const runDir = tempDir();
      writeConversation(runDir, [line]);
      expectCorrupt(runDir, lineNo);
    }
  });

  test("A6: blank line in the middle reports its line number", () => {
    const runDir = tempDir();
    writeConversation(runDir, [
      JSON.stringify({ seq: 0, ts: "2026-01-01T00:00:00.000Z", role: "system", kind: "seed", content: "s" }),
      "",
      JSON.stringify({ seq: 1, ts: "2026-01-01T00:00:01.000Z", role: "user", kind: "event", content: "u" }),
    ]);

    expectCorrupt(runDir, 2);
  });
});
