import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { runGate } from "../src/gate/run";
import {
  gateCacheKey,
  parseGateSeal,
  readGateSeal,
  sealGate,
  type GateSeal,
  type GateSealV2,
} from "../src/gate/seal";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "alh-gate-seal-v2-"));
  tempDirs.push(dir);
  return dir;
}

function tempRepo(): string {
  const dir = tempDir();
  execFileSync("git", ["init", "-q"], { cwd: dir, stdio: "ignore" });
  return dir;
}

function writeFile(dir: string, rel: string, content: string): string {
  const file = path.join(dir, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}

function requireV2(seal: GateSeal | null): GateSealV2 {
  if (seal === null) throw new Error("expected a seal, got null");
  if (seal.version !== 2) throw new Error(`expected v2 seal, got v${String(seal.version)}`);
  return seal;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

const TREE_HASH = "a".repeat(40);
const HASH_A = "b".repeat(64);
const HASH_B = "c".repeat(64);
const HASH_C = "d".repeat(64);

function validV2(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 2,
    command_id: "test.unit",
    command: ["bun", "test"],
    exit_code: 0,
    signal: null,
    started_at: "2026-01-01T00:00:00.000Z",
    ended_at: "2026-01-01T00:00:02.000Z",
    created_at: "2026-01-01T00:00:02.000Z",
    tree_hash: TREE_HASH,
    test_files_hash: HASH_A,
    env_hash: HASH_B,
    cache_key: HASH_C,
    log_sha256: HASH_A,
    result: "pass",
    env_allow: ["CI", "PATH"],
    ...overrides,
  };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("parseGateSeal v2", () => {
  test("accepts a well-formed v2 seal and preserves metadata", () => {
    const parsed = parseGateSeal(validV2(), "test seal");
    expect(parsed.version).toBe(2);
    if (parsed.version !== 2) throw new Error("expected v2");
    expect(parsed).toEqual(validV2() as unknown as GateSealV2);
  });

  test("accepts null exit_code/signal, a signal, and an empty env_allow", () => {
    const failed = parseGateSeal(
      validV2({ result: "fail", exit_code: 7, signal: null, env_allow: [] }),
    );
    expect(failed.result).toBe("fail");
    if (failed.version !== 2) throw new Error("expected v2");
    expect(failed.exit_code).toBe(7);
    expect(failed.signal).toBeNull();
    expect(failed.env_allow).toEqual([]);

    const killed = parseGateSeal(
      validV2({ result: "invalid", exit_code: null, signal: "SIGTERM" }),
    );
    if (killed.version !== 2) throw new Error("expected v2");
    expect(killed.exit_code).toBeNull();
    expect(killed.signal).toBe("SIGTERM");
  });

  test("accepts 64-hex git tree ids", () => {
    const parsed = parseGateSeal(validV2({ tree_hash: "f".repeat(64) }));
    if (parsed.version !== 2) throw new Error("expected v2");
    expect(parsed.tree_hash).toBe("f".repeat(64));
  });

  test("accepts empty trailing command arguments", () => {
    const parsed = parseGateSeal(
      validV2({ command: ["python3", "-c", ""] }),
      "test seal",
    );
    if (parsed.version !== 2) throw new Error("expected v2");
    expect(parsed.command).toEqual(["python3", "-c", ""]);
  });

  test("accepts v1 legacy seals for read-only inspection", () => {
    const v1: GateSeal = {
      version: 1,
      command_id: "legacy.unit",
      tree_hash: TREE_HASH,
      test_files_hash: HASH_A,
      env_hash: HASH_B,
      cache_key: HASH_C,
      log_sha256: HASH_A,
      result: "pass",
      created_at: "2025-12-01T00:00:00.000Z",
    };
    const parsed = parseGateSeal(v1);
    expect(parsed.version).toBe(1);
    expect(parsed).toEqual(v1);
  });

  const invalidV2Cases: Array<[string, Record<string, unknown>]> = [
    ["unknown version 3", { version: 3 }],
    ["string version", { version: "2" }],
    ["missing version", { version: undefined }],
    ["empty command_id", { command_id: "" }],
    ["non-string command_id", { command_id: 4 }],
    ["missing command", { command: undefined }],
    ["empty command", { command: [] }],
    ["command with empty program", { command: [""] }],
    ["command with non-string arg", { command: ["sh", 1] }],
    ["command with non-string trailing arg", { command: ["sh", "-c", 1] }],
    ["negative exit_code", { exit_code: -1 }],
    ["fractional exit_code", { exit_code: 1.5 }],
    ["string exit_code", { exit_code: "0" }],
    ["empty signal", { signal: "" }],
    ["non-string signal", { signal: 9 }],
    ["invalid started_at", { started_at: "not a timestamp" }],
    ["invalid ended_at", { ended_at: "nope" }],
    ["invalid created_at", { created_at: "" }],
    [
      "ended_at before started_at",
      {
        started_at: "2026-01-01T00:00:02.000Z",
        ended_at: "2026-01-01T00:00:01.000Z",
      },
    ],
    ["uppercase tree_hash", { tree_hash: "A".repeat(40) }],
    ["short tree_hash", { tree_hash: "a".repeat(39) }],
    ["long tree_hash", { tree_hash: "a".repeat(41) }],
    ["non-hex tree_hash", { tree_hash: "g".repeat(40) }],
    ["uppercase test_files_hash", { test_files_hash: "A".repeat(64) }],
    ["short test_files_hash", { test_files_hash: "a".repeat(63) }],
    ["non-hex test_files_hash", { test_files_hash: "z".repeat(64) }],
    ["short env_hash", { env_hash: "a".repeat(63) }],
    ["uppercase env_hash", { env_hash: "A".repeat(64) }],
    ["short cache_key", { cache_key: "a".repeat(63) }],
    ["non-hex cache_key", { cache_key: "z".repeat(64) }],
    ["short log_sha256", { log_sha256: "a".repeat(63) }],
    ["uppercase log_sha256", { log_sha256: "A".repeat(64) }],
    ["invalid result", { result: "ok" }],
    ["non-array env_allow", { env_allow: "PATH" }],
    ["env_allow invalid leading digit", { env_allow: ["1BAD"] }],
    ["env_allow invalid hyphen", { env_allow: ["BAD-NAME"] }],
    ["env_allow empty name", { env_allow: [""] }],
    ["env_allow duplicate names", { env_allow: ["CI", "CI"] }],
    ["env_allow unsorted names", { env_allow: ["PATH", "CI"] }],
  ];

  test.each(invalidV2Cases)("rejects malformed v2 seal: %s", (_label, overrides) => {
    expect(() => parseGateSeal(validV2(overrides), "invalid test seal")).toThrow(
      /invalid test seal/,
    );
  });

  test("rejects malformed v1 legacy seals", () => {
    const v1 = {
      version: 1,
      command_id: "legacy.unit",
      tree_hash: TREE_HASH,
      test_files_hash: HASH_A,
      env_hash: HASH_B,
      cache_key: HASH_C,
      log_sha256: HASH_A,
      result: "pass",
      created_at: "2025-12-01T00:00:00.000Z",
    };
    expect(() => parseGateSeal({ ...v1, log_sha256: undefined }, "legacy seal")).toThrow(
      /legacy seal/,
    );
    expect(() => parseGateSeal({ ...v1, result: "ok" }, "legacy seal")).toThrow(/legacy seal/);
    expect(() => parseGateSeal({ ...v1, created_at: "nope" }, "legacy seal")).toThrow(
      /legacy seal/,
    );
  });
});

describe("readGateSeal", () => {
  test("reads valid v2 seals and rejects malformed files", () => {
    const dir = tempDir();
    const validPath = writeFile(dir, "seal.json", `${JSON.stringify(validV2(), null, 2)}\n`);
    const parsed = readGateSeal(validPath);
    expect(parsed.version).toBe(2);

    const badJson = writeFile(dir, "bad.json", "{not-json");
    expect(() => readGateSeal(badJson)).toThrow(/invalid seal JSON/);

    expect(() => readGateSeal(path.join(dir, "missing.json"))).toThrow(
      /could not read seal/,
    );
  });
});

describe("sealGate v2", () => {
  test("writes only v2 seals with full metadata and sorted env_allow", () => {
    const dir = tempDir();
    const logPath = writeFile(dir, "logs/unit.log", "all green\n");
    const sealPath = path.join(dir, "seals", "unit.json");

    const seal = sealGate({
      sealPath,
      commandId: "test.unit",
      command: ["bun", "test", "--", "tests/unit.test.ts"],
      treeHash: TREE_HASH,
      testFilesHash: HASH_A,
      envHash: HASH_B,
      logPath,
      result: "pass",
      exitCode: 0,
      signal: null,
      startedAt: "2026-01-01T00:00:00.000Z",
      endedAt: "2026-01-01T00:00:02.000Z",
      envAllow: ["TZ", "CI", "TZ"],
    });

    expect(seal).toMatchObject({
      version: 2,
      command_id: "test.unit",
      command: ["bun", "test", "--", "tests/unit.test.ts"],
      exit_code: 0,
      signal: null,
      started_at: "2026-01-01T00:00:00.000Z",
      ended_at: "2026-01-01T00:00:02.000Z",
      tree_hash: TREE_HASH,
      test_files_hash: HASH_A,
      env_hash: HASH_B,
      cache_key: gateCacheKey({
        treeHash: TREE_HASH,
        testFilesHash: HASH_A,
        commandId: "test.unit",
        envHash: HASH_B,
      }),
      log_sha256: sha256("all green\n"),
      result: "pass",
      env_allow: ["CI", "TZ"],
    });
    expect(seal.version).toBe(2);
    if (seal.version !== 2) throw new Error("expected v2");
    expect(seal.env_allow).toEqual(["CI", "TZ"]);

    const text = readFileSync(sealPath, "utf8");
    expect(text.endsWith("\n")).toBe(true);
    expect(text).toContain("\n  ");
    expect(JSON.parse(text) as unknown).toEqual(seal);
    expect(parseGateSeal(JSON.parse(text))).toEqual(seal);
    expect(Number.isNaN(Date.parse(seal.created_at))).toBe(false);
  });

  test("seals and reads a command with empty trailing arguments", () => {
    const dir = tempDir();
    const logPath = writeFile(dir, "logs/empty-arg.log", "empty arg ok\n");
    const sealPath = path.join(dir, "seals", "empty-arg.json");

    const seal = sealGate({
      sealPath,
      commandId: "test.empty-arg",
      command: ["python3", "-c", ""],
      treeHash: TREE_HASH,
      testFilesHash: HASH_A,
      envHash: HASH_B,
      logPath,
      result: "pass",
      exitCode: 0,
      signal: null,
      startedAt: "2026-01-01T00:00:00.000Z",
      endedAt: "2026-01-01T00:00:01.000Z",
      envAllow: ["PATH"],
    });

    expect(seal.command).toEqual(["python3", "-c", ""]);
    expect(readGateSeal(sealPath)).toEqual(seal);
    expect(parseGateSeal(JSON.parse(readFileSync(sealPath, "utf8")))).toEqual(seal);
  });

  test("rejects invalid env_allow names and metadata when sealing", () => {
    const dir = tempDir();
    const logPath = writeFile(dir, "logs/unit.log", "log\n");
    const sealPath = path.join(dir, "seal.json");
    const base = {
      sealPath,
      commandId: "test.unit",
      command: ["true"],
      treeHash: TREE_HASH,
      testFilesHash: HASH_A,
      envHash: HASH_B,
      logPath,
      result: "pass" as const,
      exitCode: 0,
      signal: null,
      startedAt: "2026-01-01T00:00:00.000Z",
      endedAt: "2026-01-01T00:00:01.000Z",
      envAllow: ["PATH"],
    };
    expect(() => sealGate({ ...base, envAllow: ["BAD-NAME"] })).toThrow(/seal/);
    expect(() =>
      sealGate({
        ...base,
        startedAt: "2026-01-01T00:00:02.000Z",
        endedAt: "2026-01-01T00:00:01.000Z",
      }),
    ).toThrow(/seal/);
  });
});

describe("runGate v2 metadata", () => {
  function run(repo: string, command: string[], timeoutMs?: number) {
    const outDir = tempDir();
    const logPath = path.join(outDir, "logs", "gate.log");
    const sealPath = path.join(outDir, "seals", "gate.json");
    const result = runGate({
      worktree: repo,
      command,
      commandId: "test.unit",
      logPath,
      sealPath,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
    return { result, logPath, sealPath };
  }

  test("records command, exit_code, signal, timestamps, and env_allow on pass", () => {
    const repo = tempRepo();
    writeFile(repo, "src/app.ts", "app\n");
    const command = ["sh", "-c", "echo gate-ok"];
    const { result, logPath } = run(repo, command);
    const seal = requireV2(result.seal);

    expect(result.outcome).toBe("pass");
    expect(seal.version).toBe(2);
    expect(seal.command).toEqual(command);
    expect(seal.exit_code).toBe(0);
    expect(seal.signal).toBeNull();
    expect(seal.result).toBe("pass");
    expect(Number.isNaN(Date.parse(seal.started_at))).toBe(false);
    expect(Number.isNaN(Date.parse(seal.ended_at))).toBe(false);
    expect(Date.parse(seal.ended_at)).toBeGreaterThanOrEqual(Date.parse(seal.started_at));
    expect(Number.isNaN(Date.parse(seal.created_at))).toBe(false);
    expect(seal.env_allow).toEqual([...seal.env_allow].sort());
    expect(new Set(seal.env_allow).size).toBe(seal.env_allow.length);
    for (const name of seal.env_allow) {
      expect(name).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/);
    }
    if (process.env.PATH !== undefined) expect(seal.env_allow).toContain("PATH");
    expect(readFileSync(logPath, "utf8")).toContain("gate-ok");
  });

  test("records the non-zero exit_code on fail", () => {
    const repo = tempRepo();
    writeFile(repo, "src/app.ts", "app\n");
    const command = ["sh", "-c", "echo boom; exit 7"];
    const { result } = run(repo, command);
    const seal = requireV2(result.seal);

    expect(result.outcome).toBe("fail");
    expect(result.reason).toBeUndefined();
    expect(seal.result).toBe("fail");
    expect(seal.command).toEqual(command);
    expect(seal.exit_code).toBe(7);
    expect(seal.signal).toBeNull();
  });

  test("records timeout as invalid with exit_code null and optional signal", () => {
    const repo = tempRepo();
    writeFile(repo, "src/app.ts", "app\n");
    const command = ["sh", "-c", "exec sleep 5"];
    const { result } = run(repo, command, 150);
    const seal = requireV2(result.seal);

    expect(result.outcome).toBe("invalid");
    expect(result.reason).toMatch(/timed out/i);
    expect(seal.result).toBe("invalid");
    expect(seal.command).toEqual(command);
    expect(seal.exit_code).toBeNull();
    expect(seal.signal === null || /^SIG[A-Z0-9]+$/.test(seal.signal)).toBe(true);
  });

  test("records spawn errors as invalid with exit_code null and signal null", () => {
    const repo = tempRepo();
    writeFile(repo, "src/app.ts", "app\n");
    const command = ["/definitely/not/a/binary-alh-gate-v2"];
    const { result } = run(repo, command);
    const seal = requireV2(result.seal);

    expect(result.outcome).toBe("invalid");
    expect(result.reason).toMatch(/spawn failed/i);
    expect(seal.result).toBe("invalid");
    expect(seal.command).toEqual(command);
    expect(seal.exit_code).toBeNull();
    expect(seal.signal).toBeNull();
  });

  test("records external signal termination as invalid mentioning the signal", () => {
    const repo = tempRepo();
    writeFile(repo, "src/app.ts", "app\n");
    const command = ["sh", "-c", "kill -TERM $$"];
    const { result } = run(repo, command);
    const seal = requireV2(result.seal);

    expect(result.outcome).toBe("invalid");
    expect(result.reason).toMatch(/signal/i);
    expect(result.reason).toContain("SIGTERM");
    expect(seal.result).toBe("invalid");
    expect(seal.command).toEqual(command);
    expect(seal.exit_code).toBeNull();
    expect(seal.signal).toBe("SIGTERM");
  });

  test("records exit_code 0 while marking a tree-changing run invalid", () => {
    const repo = tempRepo();
    writeFile(repo, "src/app.ts", "app\n");
    const command = ["sh", "-c", "echo dirty >> src/app.ts; exit 0"];
    const { result } = run(repo, command);
    const seal = requireV2(result.seal);

    expect(result.outcome).toBe("invalid");
    expect(result.reason).toMatch(/tree changed/i);
    expect(seal.result).toBe("invalid");
    expect(seal.command).toEqual(command);
    expect(seal.exit_code).toBe(0);
    expect(seal.signal).toBeNull();
  });
});
