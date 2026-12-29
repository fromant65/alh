import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { runGate } from "../src/gate/run";
import { envHash, gateCacheKey, sealGate, sha256File } from "../src/gate/seal";
import { gitTreeHash, testFilesHash } from "../src/gate/tree";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "alh-gate-test-"));
  tempDirs.push(dir);
  return dir;
}

function tempRepo(): string {
  const dir = tempDir();
  git(dir, "init", "-q");
  return dir;
}

function writeFile(dir: string, rel: string, content: string): void {
  const file = path.join(dir, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function commitAll(dir: string): void {
  git(dir, "-c", "user.name=gate-test", "-c", "user.email=gate@test.invalid", "add", "-A");
  git(
    dir,
    "-c",
    "user.name=gate-test",
    "-c",
    "user.email=gate@test.invalid",
    "commit",
    "-qm",
    "baseline",
  );
}

function sha256(text: string | Uint8Array): string {
  return createHash("sha256").update(text).digest("hex");
}

/** A `git` that rejects `update-ref` and delegates every other subcommand to
 *  the real binary. Prepending it to PATH pins fail deterministically without
 *  touching the temp repo, unlike chmod/bare-repo tricks that leave it broken. */
function fakeGitRejectingUpdateRef(): string {
  const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const binDir = tempDir();
  const shim = path.join(binDir, "git");
  writeFileSync(
    shim,
    [
      "#!/bin/sh",
      'if [ "$1" = "update-ref" ]; then',
      '  echo "fake git: update-ref rejected" >&2',
      "  exit 128",
      "fi",
      `exec ${JSON.stringify(realGit)} "$@"`,
      "",
    ].join("\n"),
  );
  chmodSync(shim, 0o755);
  return binDir;
}

/** Run fn with dir prepended to PATH, restoring PATH even when fn throws. */
function withPathPrefix<T>(dir: string, fn: () => T): T {
  const previous = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${previous ?? ""}`;
  try {
    return fn();
  } finally {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
  }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("gitTreeHash", () => {
  test("is deterministic and shaped like a git tree id", () => {
    const repo = tempRepo();
    writeFile(repo, "src/a.ts", "export const a = 1;\n");

    const first = gitTreeHash(repo);

    expect(gitTreeHash(repo)).toBe(first);
    expect(first).toMatch(/^[0-9a-f]{40}$/);
  });

  test("changes when a tracked file changes", () => {
    const repo = tempRepo();
    writeFile(repo, "keep.txt", "one\n");
    commitAll(repo);
    const before = gitTreeHash(repo);

    writeFile(repo, "keep.txt", "two\n");

    expect(gitTreeHash(repo)).not.toBe(before);
  });

  test("changes when an untracked non-ignored file is added", () => {
    const repo = tempRepo();
    writeFile(repo, "keep.txt", "one\n");
    commitAll(repo);
    const before = gitTreeHash(repo);

    writeFile(repo, "fresh.txt", "new\n");

    expect(gitTreeHash(repo)).not.toBe(before);
  });

  test("ignores .git/ and .gitignore'd files", () => {
    const repo = tempRepo();
    writeFile(repo, ".gitignore", "ignored/\n*.log\n");
    writeFile(repo, "keep.txt", "keep\n");
    commitAll(repo);
    const before = gitTreeHash(repo);

    writeFile(repo, "ignored/data.txt", "noise\n");
    writeFile(repo, "debug.log", "noise\n");
    writeFile(repo, ".git/gate-scribble", "noise\n");

    expect(gitTreeHash(repo)).toBe(before);
  });

  test("throws a clear error outside a git worktree", () => {
    expect(() => gitTreeHash(tempDir())).toThrow(/git add -A failed/);
  });
});

describe("testFilesHash", () => {
  test("hashes sorted path/blob pairs of test files only", () => {
    const repo = tempRepo();
    writeFile(repo, "tests/a.test.ts", "a\n");
    writeFile(repo, "tests/helpers.ts", "helper\n");
    writeFile(repo, "src/b.spec.ts", "b\n");
    writeFile(repo, "src/app.ts", "app\n");
    const tree = gitTreeHash(repo);
    const blob = (file: string) => git(repo, "rev-parse", `${tree}:${file}`);

    const expected = sha256(
      `src/b.spec.ts\0${blob("src/b.spec.ts")}\n` +
        `tests/a.test.ts\0${blob("tests/a.test.ts")}\n` +
        `tests/helpers.ts\0${blob("tests/helpers.ts")}\n`,
    );

    expect(testFilesHash(repo, tree)).toBe(expected);
  });

  test("is the empty-string sha256 when there are no test files", () => {
    const repo = tempRepo();
    writeFile(repo, "src/app.ts", "app\n");

    expect(testFilesHash(repo, gitTreeHash(repo))).toBe(sha256(""));
  });

  test("is stable across non-test changes and follows test changes", () => {
    const repo = tempRepo();
    writeFile(repo, "tests/unit.test.ts", "test v1\n");
    writeFile(repo, "src/app.ts", "app v1\n");
    const first = testFilesHash(repo, gitTreeHash(repo));

    writeFile(repo, "src/app.ts", "app v2\n");
    expect(testFilesHash(repo, gitTreeHash(repo))).toBe(first);

    writeFile(repo, "tests/unit.test.ts", "test v2\n");
    const changed = testFilesHash(repo, gitTreeHash(repo));
    expect(changed).not.toBe(first);

    writeFile(repo, "tests/extra.spec.ts", "extra\n");
    expect(testFilesHash(repo, gitTreeHash(repo))).not.toBe(changed);
  });
});

describe("runGit maxBuffer", () => {
  test("lists a tree whose ls-tree output exceeds 1 MiB", () => {
    const repo = tempRepo();
    // One shared deep directory of ~600 chars: each ls-tree record is ~667
    // bytes, so 2,000 files exceed Node's 1 MiB default maxBuffer.
    const segment = "d".repeat(150);
    const deep = [segment, segment, segment, segment].join("/");
    for (let index = 0; index < 2_000; index++) {
      writeFile(repo, `${deep}/f${String(index).padStart(4, "0")}.txt`, "x\n");
    }
    const tree = gitTreeHash(repo);

    const listing = execFileSync("git", ["ls-tree", "-r", "-z", tree], {
      cwd: repo,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    expect(Buffer.byteLength(listing, "utf8")).toBeGreaterThan(1024 * 1024);

    expect(() => testFilesHash(repo, tree)).not.toThrow();
    expect(testFilesHash(repo, tree)).toBe(sha256(""));
  });
});

describe("envHash", () => {
  const base = {
    toolchains: { bun: "1.4.5", git: "git version 2.56.1", go: "go version go1.21.0" },
    lockfiles: { "bun.lock": "a".repeat(64), "nested/go.sum": "b".repeat(64) },
    env: { NODE_ENV: "test", CI: "1" },
  };

  test("is stable and independent of env and map key order", () => {
    expect(envHash(base)).toBe(
      envHash({
        toolchains: { go: "go version go1.21.0", git: "git version 2.56.1", bun: "1.4.5" },
        lockfiles: { "nested/go.sum": "b".repeat(64), "bun.lock": "a".repeat(64) },
        env: { CI: "1", NODE_ENV: "test" },
      }),
    );
    expect(envHash(base)).toMatch(/^[0-9a-f]{64}$/);
  });

  test("changes when any input changes", () => {
    const original = envHash(base);

    expect(
      envHash({ ...base, toolchains: { ...base.toolchains, bun: "1.4.6" } }),
    ).not.toBe(original);
    expect(
      envHash({ ...base, toolchains: { ...base.toolchains, git: "git version 2.57.0" } }),
    ).not.toBe(original);
    expect(
      envHash({ ...base, toolchains: { ...base.toolchains, go: "go version go1.22.0" } }),
    ).not.toBe(original);
    expect(envHash({ ...base, lockfiles: { ...base.lockfiles, "bun.lock": "c".repeat(64) } })).not.toBe(
      original,
    );
    expect(
      envHash({ ...base, lockfiles: { ...base.lockfiles, "nested/go.sum": "d".repeat(64) } }),
    ).not.toBe(original);
    expect(envHash({ ...base, env: { ...base.env, CI: "0" } })).not.toBe(original);
    expect(envHash({ ...base, env: { NODE_ENV: "test" } })).not.toBe(original);
  });
});

describe("gateCacheKey", () => {
  const parts = {
    treeHash: "tree",
    testFilesHash: "tests",
    commandId: "test.unit",
    envHash: "env",
  };

  test("is sha256 of the four parts joined with NUL", () => {
    expect(gateCacheKey(parts)).toBe(sha256("tree\0tests\0test.unit\0env"));
  });

  test("changes when any component changes", () => {
    const original = gateCacheKey(parts);

    expect(gateCacheKey({ ...parts, treeHash: "tree2" })).not.toBe(original);
    expect(gateCacheKey({ ...parts, testFilesHash: "tests2" })).not.toBe(original);
    expect(gateCacheKey({ ...parts, commandId: "test.integration" })).not.toBe(original);
    expect(gateCacheKey({ ...parts, envHash: "env2" })).not.toBe(original);
  });
});

describe("sealGate", () => {
  test("writes pretty JSON whose log hash matches the log", () => {
    const dir = tempDir();
    const logPath = path.join(dir, "logs", "unit.log");
    writeFile(dir, "logs/unit.log", "all green\n");
    const sealPath = path.join(dir, "seals", "unit.json");
    const treeHash = "a".repeat(40);
    const testFilesHash = "b".repeat(64);
    const envHashValue = "c".repeat(64);

    const seal = sealGate({
      sealPath,
      commandId: "test.unit",
      command: ["bun", "test"],
      treeHash,
      testFilesHash,
      envHash: envHashValue,
      logPath,
      result: "pass",
      exitCode: 0,
      signal: null,
      startedAt: "2026-01-01T00:00:00.000Z",
      endedAt: "2026-01-01T00:00:01.000Z",
      envAllow: ["TZ", "CI"],
    });

    const text = readFileSync(sealPath, "utf8");
    expect(text.endsWith("\n")).toBe(true);
    expect(text).toContain("\n  ");
    expect(JSON.parse(text) as unknown).toEqual(seal);
    expect(seal).toMatchObject({
      version: 2,
      command_id: "test.unit",
      command: ["bun", "test"],
      exit_code: 0,
      signal: null,
      tree_hash: treeHash,
      test_files_hash: testFilesHash,
      env_hash: envHashValue,
      result: "pass",
      env_allow: ["CI", "TZ"],
    });
    expect(seal.log_sha256).toBe(sha256("all green\n"));
    expect(seal.log_sha256).toBe(sha256File(logPath));
    expect(seal.cache_key).toBe(
      gateCacheKey({
        treeHash,
        testFilesHash,
        commandId: "test.unit",
        envHash: envHashValue,
      }),
    );
    expect(Number.isNaN(Date.parse(seal.created_at))).toBe(false);
  });
});

describe("runGate", () => {
  test("passes and seals when the command exits 0", () => {
    const repo = tempRepo();
    writeFile(repo, "src/app.ts", "app\n");
    writeFile(repo, "tests/app.test.ts", "test\n");
    const outDir = tempDir();
    const logPath = path.join(outDir, "logs", "pass.log");
    const sealPath = path.join(outDir, "seals", "pass.json");
    const tree = gitTreeHash(repo);
    const tests = testFilesHash(repo, tree);

    const result = runGate({
      worktree: repo,
      command: ["sh", "-c", "echo gate-ok"],
      commandId: "test.unit",
      logPath,
      sealPath,
    });

    expect(result.outcome).toBe("pass");
    expect(result.reason).toBeUndefined();
    expect(result.seal).not.toBeNull();
    expect(result.seal?.result).toBe("pass");
    expect(result.seal?.version).toBe(2);
    expect(result.seal?.command).toEqual(["sh", "-c", "echo gate-ok"]);
    expect(result.seal?.exit_code).toBe(0);
    expect(result.seal?.signal).toBeNull();
    expect(result.seal?.tree_hash).toBe(tree);
    expect(result.seal?.test_files_hash).toBe(tests);
    expect(readFileSync(logPath, "utf8")).toContain("gate-ok");
    expect(JSON.parse(readFileSync(sealPath, "utf8")) as unknown).toEqual(result.seal);

    const ref = `refs/alh/gates/${tree}`;
    expect(git(repo, "show-ref", "--verify", ref)).toBe(`${tree} ${ref}`);
  });

  test("pins the before tree idempotently across repeated gates", () => {
    const repo = tempRepo();
    writeFile(repo, "src/app.ts", "app\n");
    const tree = gitTreeHash(repo);
    const outDir = tempDir();
    const ref = `refs/alh/gates/${tree}`;

    for (const name of ["first", "second"]) {
      const result = runGate({
        worktree: repo,
        command: ["sh", "-c", "true"],
        commandId: "test.unit",
        logPath: path.join(outDir, "logs", `${name}.log`),
        sealPath: path.join(outDir, "seals", `${name}.json`),
      });
      expect(result.outcome).toBe("pass");
    }

    expect(git(repo, "show-ref", "--verify", ref)).toBe(`${tree} ${ref}`);
    expect(git(repo, "for-each-ref", "--format=%(refname)", "refs/alh/gates")).toBe(ref);
  });

  test("fails and seals when the command exits non-zero", () => {
    const repo = tempRepo();
    writeFile(repo, "src/app.ts", "app\n");
    const outDir = tempDir();
    const logPath = path.join(outDir, "logs", "fail.log");
    const sealPath = path.join(outDir, "seals", "fail.json");

    const result = runGate({
      worktree: repo,
      command: ["sh", "-c", "echo boom; exit 7"],
      commandId: "test.unit",
      logPath,
      sealPath,
    });

    expect(result.outcome).toBe("fail");
    expect(result.seal?.result).toBe("fail");
    expect(result.seal?.exit_code).toBe(7);
    expect(result.seal?.signal).toBeNull();
    expect(readFileSync(logPath, "utf8")).toContain("boom");
  });

  test("is invalid when the tree changes during the command", () => {
    const repo = tempRepo();
    writeFile(repo, "src/app.ts", "app\n");
    const outDir = tempDir();
    const logPath = path.join(outDir, "logs", "dirty.log");
    const sealPath = path.join(outDir, "seals", "dirty.json");
    const tree = gitTreeHash(repo);
    const tests = testFilesHash(repo, tree);

    const result = runGate({
      worktree: repo,
      command: ["sh", "-c", "echo dirty >> src/app.ts"],
      commandId: "test.unit",
      logPath,
      sealPath,
    });

    expect(result.outcome).toBe("invalid");
    expect(result.reason).toMatch(/tree changed/i);
    expect(result.seal?.result).toBe("invalid");
    expect(result.seal?.tree_hash).toBe(tree);
    expect(result.seal?.test_files_hash).toBe(tests);
    expect(readFileSync(path.join(repo, "src/app.ts"), "utf8")).toContain("dirty");
    expect(readFileSync(logPath, "utf8")).toBe("");
  });

  test("is invalid with a reason when the command times out", () => {
    const repo = tempRepo();
    writeFile(repo, "src/app.ts", "app\n");
    const outDir = tempDir();
    const logPath = path.join(outDir, "logs", "timeout.log");
    const sealPath = path.join(outDir, "seals", "timeout.json");
    const tree = gitTreeHash(repo);

    const result = runGate({
      worktree: repo,
      command: ["sh", "-c", "exec sleep 5"],
      commandId: "test.unit",
      logPath,
      sealPath,
      timeoutMs: 150,
    });

    expect(result.outcome).toBe("invalid");
    expect(result.reason).toMatch(/timed out/i);
    expect(result.seal?.result).toBe("invalid");
    expect(result.seal?.exit_code).toBeNull();
    expect(result.seal?.tree_hash).toBe(tree);
    expect(readFileSync(logPath, "utf8")).toBe("");
  });

  test("kills the whole process group on timeout so grandchildren cannot write later", async () => {
    const repo = tempRepo();
    writeFile(repo, "src/app.ts", "app\n");
    const outDir = tempDir();
    const logPath = path.join(outDir, "logs", "timeout-group.log");
    const sealPath = path.join(outDir, "seals", "timeout-group.json");
    const leaked = path.join(repo, "leaked.txt");

    const result = runGate({
      worktree: repo,
      command: ["sh", "-c", "(sleep 0.6; echo late > leaked.txt) & sleep 5"],
      commandId: "test.unit",
      logPath,
      sealPath,
      timeoutMs: 150,
    });

    expect(result.outcome).toBe("invalid");
    expect(result.reason).toMatch(/timed out/i);
    expect(result.seal?.result).toBe("invalid");
    expect(result.seal?.exit_code).toBeNull();

    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(existsSync(leaked)).toBe(false);
  });

  test("cleans up background descendants after a normal completion", async () => {
    const repo = tempRepo();
    writeFile(repo, "src/app.ts", "app\n");
    const outDir = tempDir();
    const logPath = path.join(outDir, "logs", "background.log");
    const sealPath = path.join(outDir, "seals", "background.json");
    const leaked = path.join(repo, "leaked.txt");

    const result = runGate({
      worktree: repo,
      command: ["sh", "-c", "(sleep 0.6; echo late > leaked.txt) &"],
      commandId: "test.unit",
      logPath,
      sealPath,
    });

    expect(result.outcome).toBe("pass");
    expect(result.seal?.result).toBe("pass");

    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(existsSync(leaked)).toBe(false);
  });

  test("is invalid with a reason when the command cannot spawn", () => {
    const repo = tempRepo();
    writeFile(repo, "src/app.ts", "app\n");
    const outDir = tempDir();
    const logPath = path.join(outDir, "logs", "spawn.log");
    const sealPath = path.join(outDir, "seals", "spawn.json");

    const result = runGate({
      worktree: repo,
      command: ["/definitely/not/a/binary-alh-gate"],
      commandId: "test.unit",
      logPath,
      sealPath,
    });

    expect(result.outcome).toBe("invalid");
    expect(result.reason).toMatch(/spawn failed/i);
    expect(result.seal?.result).toBe("invalid");
    expect(result.seal?.exit_code).toBeNull();
    expect(result.seal?.signal).toBeNull();
    expect(readFileSync(logPath, "utf8")).toBe("");
  });

  test("is invalid with no seal when the before tree cannot be pinned", () => {
    // Pin failure method: a fake `git` first on PATH fails only `update-ref`
    // and delegates everything else to the real git. Chosen over chmod/bare-repo
    // tricks because it is deterministic and never mutates the repo; PATH is
    // restored in `finally`, and the retry below proves the repo stays usable.
    const repo = tempRepo();
    writeFile(repo, "src/app.ts", "app\n");
    const tree = gitTreeHash(repo);
    const outDir = tempDir();
    const logPath = path.join(outDir, "logs", "pin.log");
    const sealPath = path.join(outDir, "seals", "pin.json");
    const ref = `refs/alh/gates/${tree}`;
    const gate = () =>
      runGate({
        worktree: repo,
        command: ["sh", "-c", "echo gate-ok"],
        commandId: "test.unit",
        logPath,
        sealPath,
      });

    const result = withPathPrefix(fakeGitRejectingUpdateRef(), gate);

    expect(result.outcome).toBe("invalid");
    expect(result.reason).toMatch(/could not pin gate tree/i);
    expect(result.reason).toMatch(/update-ref/);
    expect(result.seal).toBeNull();
    expect(existsSync(sealPath)).toBe(false);
    expect(git(repo, "for-each-ref", "--format=%(refname)", "refs/alh/gates")).toBe("");

    const retry = gate();
    expect(retry.outcome).toBe("pass");
    expect(git(repo, "show-ref", "--verify", ref)).toBe(`${tree} ${ref}`);
  });

  test("runs the command in cwd when provided", () => {
    const repo = tempRepo();
    writeFile(repo, "src/app.ts", "app\n");
    const cwd = tempDir();
    writeFile(cwd, "marker.txt", "here\n");
    const outDir = tempDir();

    const result = runGate({
      worktree: repo,
      cwd,
      command: ["sh", "-c", "test -f marker.txt"],
      commandId: "test.unit",
      logPath: path.join(outDir, "logs", "cwd.log"),
      sealPath: path.join(outDir, "seals", "cwd.json"),
    });

    expect(result.outcome).toBe("pass");
  });
});
