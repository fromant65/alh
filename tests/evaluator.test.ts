import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import {
  OUTPUT_TRUNCATION_MARKER,
  prepareWorkspaceOwnershipForChild,
  runContainerEvaluation,
  type ContainerCommandResult,
  type ContainerResult,
  type GateConfig,
  type OwnershipEntryStat,
  type OwnershipFileSystem,
} from "../benchmark/evaluator/container/evaluate";
import {
  buildDockerArgs,
  runEvaluator,
  validateContainerResult,
  validateEvaluationInput,
  writeEvaluatorResult,
  type DockerRunOptions,
  type DockerRunResult,
  type DockerRunner,
  type EvaluationInput,
  type EvaluatorError,
  type EvaluatorResult,
} from "../benchmark/evaluator/run";
import { createWorktreePatch } from "../benchmark/evaluator/snapshot";

const root = path.resolve(import.meta.dir, "..");
const hostCliPath = path.join(root, "benchmark", "evaluator", "run.ts");
const tempDirs: string[] = [];

function tempDir(prefix = "harness-evaluator-test-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeBytes(file: string, data: string | Uint8Array): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data);
}

function sha256(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function gitBuffer(dir: string, ...args: string[]): Buffer {
  return execFileSync("git", args, {
    cwd: dir,
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 256 * 1024 * 1024,
  });
}

function initRepo(prefix?: string): string {
  const dir = tempDir(prefix);
  git(dir, "init", "-q", "-b", "main");
  return dir;
}

function commitAll(dir: string, message = "base"): string {
  git(dir, "add", "-A");
  git(
    dir,
    "-c",
    "user.name=evaluator-test",
    "-c",
    "user.email=evaluator@test.invalid",
    "commit",
    "-qm",
    message,
  );
  return git(dir, "rev-parse", "HEAD");
}

function generatePatch(
  baseRepo: string,
  baseCommit: string,
  mutate: (work: string) => void,
): Uint8Array {
  const work = tempDir("harness-evaluator-patch-");
  execFileSync("git", ["clone", "-q", baseRepo, work], {
    stdio: ["ignore", "ignore", "ignore"],
  });
  mutate(work);
  git(work, "add", "-A");
  const tree = git(work, "write-tree");
  const raw = gitBuffer(work, "diff", "--binary", "--full-index", baseCommit, tree);
  return new Uint8Array(raw);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("createWorktreePatch", () => {
  test("snapshots tracked, untracked, deleted and binary changes without touching worktree or index", () => {
    const repo = initRepo();
    writeBytes(path.join(repo, ".gitignore"), "ignored/\n*.log\n");
    writeBytes(path.join(repo, "tracked.txt"), "base\n");
    writeBytes(path.join(repo, "delete-me.txt"), "delete\n");
    writeBytes(path.join(repo, "binary.bin"), new Uint8Array([0, 1, 2, 3, 255, 13, 10]));
    const baseCommit = commitAll(repo);

    writeBytes(path.join(repo, "tracked.txt"), "changed\n");
    rmSync(path.join(repo, "delete-me.txt"));
    writeBytes(path.join(repo, "new.txt"), "untracked\n");
    writeBytes(
      path.join(repo, "binary.bin"),
      new Uint8Array([9, 0, 8, 255, 7, 10]),
    );
    writeBytes(
      path.join(repo, "assets", "new.bin"),
      new Uint8Array([0, 255, 1, 254, 10, 0, 13, 66]),
    );
    writeBytes(path.join(repo, "ignored", "data.txt"), "ignored\n");
    writeBytes(path.join(repo, "debug.log"), "log noise\n");
    writeBytes(path.join(repo, ".git", "evaluator-noise.txt"), "git noise\n");

    const statusBefore = git(repo, "status", "--porcelain");
    const indexBefore = sha256(readFileSync(path.join(repo, ".git", "index")));

    const result = createWorktreePatch({ worktree: repo, baseCommit });

    expect(result.patch).toBeInstanceOf(Uint8Array);
    expect(result.patch.length).toBeGreaterThan(0);
    expect(result.diff_sha256).toBe(sha256(result.patch));
    expect(result.tree_hash).toMatch(/^[0-9a-f]{40}$/);
    expect(git(repo, "status", "--porcelain")).toBe(statusBefore);
    expect(sha256(readFileSync(path.join(repo, ".git", "index")))).toBe(indexBefore);

    const patchText = Buffer.from(result.patch).toString("latin1");
    expect(patchText).not.toContain("ignored/data.txt");
    expect(patchText).not.toContain("debug.log");
    expect(patchText).not.toContain("evaluator-noise.txt");

    const listed = git(repo, "ls-tree", "-r", "--name-only", result.tree_hash)
      .split("\n")
      .filter((line) => line !== "");
    expect(listed).toContain("tracked.txt");
    expect(listed).toContain("new.txt");
    expect(listed).toContain("binary.bin");
    expect(listed).toContain("assets/new.bin");
    expect(listed).not.toContain("delete-me.txt");
    expect(listed.some((file) => file.startsWith(".git/"))).toBe(false);
    expect(listed.some((file) => file.startsWith("ignored/"))).toBe(false);

    const clone = tempDir("harness-evaluator-clone-");
    execFileSync("git", ["clone", "-q", repo, clone], {
      stdio: ["ignore", "ignore", "ignore"],
    });
    git(clone, "checkout", "-q", baseCommit);
    const patchFile = path.join(tempDir(), "snapshot.patch");
    writeFileSync(patchFile, result.patch);
    git(clone, "apply", "--binary", patchFile);

    expect(readFileSync(path.join(clone, "tracked.txt"), "utf8")).toBe("changed\n");
    expect(readFileSync(path.join(clone, "new.txt"), "utf8")).toBe("untracked\n");
    expect(existsSync(path.join(clone, "delete-me.txt"))).toBe(false);
    expect(readFileSync(path.join(clone, "binary.bin"))).toEqual(
      Buffer.from([9, 0, 8, 255, 7, 10]),
    );
    expect(readFileSync(path.join(clone, "assets", "new.bin"))).toEqual(
      Buffer.from([0, 255, 1, 254, 10, 0, 13, 66]),
    );
    expect(existsSync(path.join(clone, "ignored", "data.txt"))).toBe(false);
    expect(existsSync(path.join(clone, "debug.log"))).toBe(false);

    git(clone, "add", "-A");
    expect(git(clone, "write-tree")).toBe(result.tree_hash);
  });

  test("returns a 0-byte patch and matching hashes for an empty diff", () => {
    const repo = initRepo();
    writeBytes(path.join(repo, ".gitignore"), "*.log\n");
    writeBytes(path.join(repo, "keep.txt"), "keep\n");
    const baseCommit = commitAll(repo);
    writeBytes(path.join(repo, "debug.log"), "ignored noise\n");

    const result = createWorktreePatch({ worktree: repo, baseCommit });

    expect(result.patch.length).toBe(0);
    expect(result.diff_sha256).toBe(sha256(new Uint8Array()));
    expect(result.tree_hash).toBe(git(repo, "rev-parse", `${baseCommit}^{tree}`));
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  test("throws a clear error when baseCommit does not resolve to a commit", () => {
    const repo = initRepo();
    writeBytes(path.join(repo, "a.txt"), "a\n");
    commitAll(repo);

    expect(() =>
      createWorktreePatch({ worktree: repo, baseCommit: "not-a-commit" }),
    ).toThrow(/baseCommit.*commit/i);
  });

  test("rejects option-like baseCommit values before invoking git", () => {
    const repo = initRepo();
    writeBytes(path.join(repo, "a.txt"), "a\n");
    commitAll(repo);

    for (const baseCommit of ["-n", "--help", "--output=/tmp/escaped"]) {
      expect(() => createWorktreePatch({ worktree: repo, baseCommit }), baseCommit).toThrow(
        /baseCommit.*commit/i,
      );
    }
  });

  test("resolves symbolic baseCommit references to a full commit OID for tree and diff operations", () => {
    const repo = initRepo();
    writeBytes(path.join(repo, "a.txt"), "a\n");
    commitAll(repo);
    git(repo, "tag", "base-tag");
    writeBytes(path.join(repo, "a.txt"), "b\n");

    const result = createWorktreePatch({ worktree: repo, baseCommit: "base-tag" });

    expect(result.patch.length).toBeGreaterThan(0);
    const patchText = Buffer.from(result.patch).toString("utf8");
    expect(patchText).toContain("-a\n+b");
    expect(result.tree_hash).not.toBe(git(repo, "rev-parse", "base-tag^{tree}"));
  });

  test("excludes untracked secrets and legacy backups while keeping normal files and tracked base files", () => {
    const repo = initRepo();
    writeBytes(path.join(repo, ".gitignore"), "ignored/\n");
    writeBytes(path.join(repo, ".env"), "TRACKED_BASE_ENV=1\n");
    writeBytes(path.join(repo, "core", "tracked.key"), "base-key\n");
    const baseCommit = commitAll(repo);

    writeBytes(path.join(repo, "core", "tracked.key"), "changed-key\n");
    const excluded = [
      ".env.local",
      ".env.production",
      "nested/.env.production",
      "id_rsa",
      "keys/id_ed25519",
      "server.pem",
      "tls.key",
      "cert.p12",
      "cert.pfx",
      ".ssh/config",
      "home/.aws/credentials",
      ".gnupg/key",
      ".git-credentials",
      ".netrc",
      ".npmrc",
      ".pypirc",
      "secrets/token.txt",
      "credentials/token.txt",
      "core/models.yaml.bak-pre-alh-20261219T000000Z",
      "nested/notes.txt.bak-pre-alh-old",
    ];
    for (const rel of excluded) {
      writeBytes(path.join(repo, rel), `do not snapshot ${rel}\n`);
    }
    writeBytes(path.join(repo, ".env.example"), "EXAMPLE=allowed\n");
    writeBytes(path.join(repo, "added.txt"), "normal added\n");
    writeBytes(path.join(repo, "ignored", "data.txt"), "ignored\n");

    const statusBefore = git(repo, "status", "--porcelain");
    const indexBefore = sha256(readFileSync(path.join(repo, ".git", "index")));

    const result = createWorktreePatch({ worktree: repo, baseCommit });

    expect(git(repo, "status", "--porcelain")).toBe(statusBefore);
    expect(sha256(readFileSync(path.join(repo, ".git", "index")))).toBe(indexBefore);
    for (const rel of excluded) {
      expect(existsSync(path.join(repo, rel)), rel).toBe(true);
    }

    const patchText = Buffer.from(result.patch).toString("latin1");
    for (const rel of excluded) {
      expect(patchText, rel).not.toContain(`diff --git a/${rel} b/${rel}`);
      expect(patchText, rel).not.toContain(`do not snapshot ${rel}`);
    }

    const listed = git(repo, "ls-tree", "-r", "--name-only", result.tree_hash)
      .split("\n")
      .filter((line) => line !== "");
    expect(listed).toContain("added.txt");
    expect(listed).toContain(".env.example");
    expect(listed).toContain(".env");
    expect(listed).toContain("core/tracked.key");
    expect(listed).not.toContain("ignored/data.txt");
    for (const rel of excluded) {
      expect(listed, rel).not.toContain(rel);
    }

    const clone = tempDir("harness-evaluator-clone-");
    execFileSync("git", ["clone", "-q", repo, clone], {
      stdio: ["ignore", "ignore", "ignore"],
    });
    git(clone, "checkout", "-q", baseCommit);
    const patchFile = path.join(tempDir(), "snapshot.patch");
    writeFileSync(patchFile, result.patch);
    git(clone, "apply", "--binary", patchFile);

    expect(readFileSync(path.join(clone, "core", "tracked.key"), "utf8")).toBe(
      "changed-key\n",
    );
    expect(readFileSync(path.join(clone, ".env"), "utf8")).toBe(
      "TRACKED_BASE_ENV=1\n",
    );
    expect(readFileSync(path.join(clone, ".env.example"), "utf8")).toBe(
      "EXAMPLE=allowed\n",
    );
    expect(readFileSync(path.join(clone, "added.txt"), "utf8")).toBe("normal added\n");
    for (const rel of excluded) {
      expect(existsSync(path.join(clone, rel)), rel).toBe(false);
    }
  });
});

describe("prepareWorkspaceOwnershipForChild", () => {
  test("chmods and reads entries before chowning bottom-up and never chmods symlink targets", () => {
    type FakeNode =
      | { kind: "dir"; mode: number; children: string[] }
      | { kind: "file"; mode: number }
      | { kind: "symlink" };
    const nodes = new Map<string, FakeNode>([
      [
        "/ws",
        {
          kind: "dir",
          mode: 0o555,
          children: ["sub", "readme.txt", "locked.txt", "link"],
        },
      ],
      ["/ws/sub", { kind: "dir", mode: 0o700, children: ["inner.txt"] }],
      ["/ws/sub/inner.txt", { kind: "file", mode: 0o644 }],
      ["/ws/readme.txt", { kind: "file", mode: 0o444 }],
      ["/ws/locked.txt", { kind: "file", mode: 0o600 }],
      ["/ws/link", { kind: "symlink" }],
    ]);
    const operations: string[] = [];

    const fsOps: OwnershipFileSystem = {
      lstat(absPath: string): OwnershipEntryStat {
        const node = nodes.get(absPath);
        if (node === undefined) throw new Error(`missing fake node: ${absPath}`);
        const mode =
          node.kind === "dir"
            ? 0o040000 | node.mode
            : node.kind === "file"
              ? 0o100000 | node.mode
              : 0o120777;
        return {
          mode,
          isSymbolicLink: () => node.kind === "symlink",
          isDirectory: () => node.kind === "dir",
          isFile: () => node.kind === "file",
        };
      },
      chmod(absPath: string, mode: number): void {
        operations.push(`chmod ${absPath} ${mode.toString(8)}`);
      },
      lchown(absPath: string, uid: number, gid: number): void {
        operations.push(`lchown ${absPath} ${uid}:${gid}`);
      },
      readdir(absPath: string): string[] {
        operations.push(`readdir ${absPath}`);
        const node = nodes.get(absPath);
        if (node?.kind !== "dir") throw new Error(`not a fake directory: ${absPath}`);
        return node.children;
      },
    };

    prepareWorkspaceOwnershipForChild("/ws", { uid: 1000, gid: 2000 }, fsOps);

    expect(operations).toEqual([
      "chmod /ws 755",
      "readdir /ws",
      "readdir /ws/sub",
      "lchown /ws/sub/inner.txt 1000:2000",
      "lchown /ws/sub 1000:2000",
      "chmod /ws/readme.txt 644",
      "lchown /ws/readme.txt 1000:2000",
      "lchown /ws/locked.txt 1000:2000",
      "lchown /ws/link 1000:2000",
      "lchown /ws 1000:2000",
    ]);
  });
});

interface ContainerFixture {
  root: string;
  evaluatorDir: string;
  baseDir: string;
  baseCommit: string;
  inputDir: string;
  outputDir: string;
  workspaceDir: string;
  options: {
    inputDir: string;
    outputDir: string;
    evaluatorDir: string;
    workspaceDir: string;
    env: Record<string, string | undefined>;
  };
}

function setupContainerFixture(options: {
  patchBytes?: Uint8Array;
  writePatch?: boolean;
  hiddenFiles?: Record<string, string>;
  baseFiles?: Record<string, string>;
  baseSymlinks?: Record<string, string>;
} = {}): ContainerFixture {
  const fixtureRoot = tempDir("harness-container-test-");
  const evaluatorDir = path.join(fixtureRoot, "evaluator");
  const baseDir = path.join(evaluatorDir, "base");
  mkdirSync(baseDir, { recursive: true });
  git(baseDir, "init", "-q", "-b", "main");
  writeBytes(path.join(baseDir, ".gitignore"), "ignored/\n*.log\n");
  writeBytes(path.join(baseDir, "src", "value.txt"), "before\n");
  writeBytes(path.join(baseDir, "sub", "keep.txt"), "keep\n");
  writeBytes(path.join(baseDir, "tracked.txt"), "base\n");
  writeBytes(path.join(baseDir, "delete-me.txt"), "delete\n");
  for (const [rel, content] of Object.entries(options.baseFiles ?? {})) {
    writeBytes(path.join(baseDir, rel), content);
  }
  for (const [rel, target] of Object.entries(options.baseSymlinks ?? {})) {
    const linkPath = path.join(baseDir, rel);
    mkdirSync(path.dirname(linkPath), { recursive: true });
    symlinkSync(target, linkPath);
  }
  const baseCommit = commitAll(baseDir);

  const hiddenFiles = options.hiddenFiles ?? {
    "hidden/probe.test.ts": "hidden secret\n",
  };
  for (const [rel, content] of Object.entries(hiddenFiles)) {
    const hiddenPath = path.join(evaluatorDir, rel);
    writeBytes(hiddenPath, content);
    chmodSync(hiddenPath, 0o600);
  }
  const hiddenRoot = path.join(evaluatorDir, "hidden");
  if (existsSync(hiddenRoot)) chmodSync(hiddenRoot, 0o700);

  const gate: GateConfig = {
    version: 1,
    base_commit: baseCommit,
    commands: [
      {
        id: "hidden-copied",
        argv: ["sh", "-c", "grep -q 'hidden secret' tests/hidden/probe.test.ts"],
      },
      {
        id: "patched-content",
        argv: ["sh", "-c", "grep -q '^after$' src/value.txt && test -f added.txt"],
      },
      { id: "cwd-sub", argv: ["test", "-f", "keep.txt"], cwd: "sub" },
    ],
    hidden_tests: [
      {
        source: "hidden/probe.test.ts",
        target: "tests/hidden/probe.test.ts",
      },
    ],
  };
  writeFileSync(path.join(evaluatorDir, "gate.json"), JSON.stringify(gate, null, 2));

  const inputDir = path.join(fixtureRoot, "input");
  const outputDir = path.join(fixtureRoot, "output");
  mkdirSync(inputDir, { recursive: true });

  if (options.writePatch !== false) {
    let patchBytes = options.patchBytes;
    if (patchBytes === undefined) {
      patchBytes = generatePatch(baseDir, baseCommit, (work) => {
        writeBytes(path.join(work, "src", "value.txt"), "after\n");
        writeBytes(path.join(work, "added.txt"), "added\n");
        writeBytes(
          path.join(work, "tests", "hidden", "probe.test.ts"),
          "agent overwrite attempt\n",
        );
      });
    }
    writeFileSync(path.join(inputDir, "patch.diff"), patchBytes);
  }

  return {
    root: fixtureRoot,
    evaluatorDir,
    baseDir,
    baseCommit,
    inputDir,
    outputDir,
    workspaceDir: path.join(fixtureRoot, "workspace", "repo"),
    options: {
      inputDir,
      outputDir,
      evaluatorDir,
      workspaceDir: path.join(fixtureRoot, "workspace", "repo"),
      env: { PATH: process.env.PATH, HOST_SECRET: "do-not-leak" },
    },
  };
}

function writeGate(fixture: ContainerFixture, config: unknown): void {
  writeFileSync(
    path.join(fixture.evaluatorDir, "gate.json"),
    typeof config === "string" ? config : JSON.stringify(config, null, 2),
  );
}

function containerResultFile(fixture: ContainerFixture): ContainerResult {
  return JSON.parse(
    readFileSync(path.join(fixture.outputDir, "result.json"), "utf8"),
  ) as ContainerResult;
}

describe("runContainerEvaluation", () => {
  test("applies the patch to a clean base copy, copies hidden tests after apply, runs commands and writes result.json", () => {
    const fixture = setupContainerFixture();

    const result = runContainerEvaluation(fixture.options);

    expect(result.version).toBe(1);
    expect(result.gate).toBe("pass");
    expect(result.apply).toBe("applied");
    expect(result.base_commit).toBe(fixture.baseCommit);
    expect(result.commands.map((command) => command.id)).toEqual([
      "hidden-copied",
      "patched-content",
      "cwd-sub",
    ]);
    for (const command of result.commands) {
      expect(command.exit_code).toBe(0);
      expect(command.error).toBeUndefined();
      expect(command.stdout).toBeString();
      expect(command.stderr).toBeString();
      expect(command.duration_ms).toBeGreaterThanOrEqual(0);
      expect(Number.isNaN(Date.parse(command.started_at))).toBe(false);
      expect(Number.isNaN(Date.parse(command.ended_at))).toBe(false);
    }
    expect(result.duration_ms).toBeGreaterThanOrEqual(0);
    expect(result.error).toBeUndefined();

    expect(
      readFileSync(
        path.join(fixture.workspaceDir, "src", "value.txt"),
        "utf8",
      ),
    ).toBe("after\n");
    expect(readFileSync(path.join(fixture.workspaceDir, "added.txt"), "utf8")).toBe(
      "added\n",
    );
    expect(
      readFileSync(
        path.join(fixture.workspaceDir, "tests", "hidden", "probe.test.ts"),
        "utf8",
      ),
    ).toBe("hidden secret\n");

    const onDisk = containerResultFile(fixture);
    expect(onDisk).toEqual(result);
    expect(readFileSync(path.join(fixture.outputDir, "result.json"), "utf8")).toEndWith(
      "\n",
    );
  });

  test("runs commands with a minimal environment and records stdout/stderr", () => {
    const fixture = setupContainerFixture();
    writeGate(fixture, {
      version: 1,
      base_commit: fixture.baseCommit,
      commands: [
        {
          id: "env-check",
          argv: [
            "sh",
            "-c",
            'test -z "$HOST_SECRET" && test "$HOME" = /tmp && test "$LANG" = C.UTF-8 && test "$LC_ALL" = C.UTF-8 && test "$TZ" = UTC && echo clean',
          ],
        },
      ],
    });

    const result = runContainerEvaluation(fixture.options);

    expect(result.gate).toBe("pass");
    expect(result.commands).toHaveLength(1);
    expect(result.commands[0]?.stdout).toBe("clean\n");
    expect(result.commands[0]?.stderr).toBe("");
  });

  test("records a failing command and keeps running later commands", () => {
    const fixture = setupContainerFixture();
    writeGate(fixture, {
      version: 1,
      base_commit: fixture.baseCommit,
      commands: [
        { id: "ok", argv: ["sh", "-c", "echo out; echo err >&2"] },
        {
          id: "bad",
          argv: ["sh", "-c", "echo fail-out; echo fail-err >&2; exit 7"],
        },
        { id: "after", argv: ["sh", "-c", "echo still-ran"] },
      ],
      hidden_tests: [
        { source: "hidden/probe.test.ts", target: "tests/hidden/probe.test.ts" },
      ],
    });

    const result = runContainerEvaluation(fixture.options);

    expect(result.gate).toBe("fail");
    expect(result.apply).toBe("applied");
    expect(result.commands).toHaveLength(3);
    expect(result.commands[0]?.exit_code).toBe(0);
    expect(result.commands[0]?.stdout).toBe("out\n");
    expect(result.commands[0]?.stderr).toBe("err\n");
    expect(result.commands[1]?.exit_code).toBe(7);
    expect(result.commands[1]?.stdout).toBe("fail-out\n");
    expect(result.commands[1]?.stderr).toBe("fail-err\n");
    expect(result.commands[2]?.id).toBe("after");
    expect(result.commands[2]?.exit_code).toBe(0);
    expect(result.commands[2]?.stdout).toBe("still-ran\n");
    expect(containerResultFile(fixture)).toEqual(result);
  });

  test("apply failure is a gate fail result, skips hidden tests and commands", () => {
    const fixture = setupContainerFixture({
      patchBytes: new TextEncoder().encode(
        [
          "diff --git a/src/value.txt b/src/value.txt",
          "--- a/src/value.txt",
          "+++ b/src/value.txt",
          "@@ -1 +1 @@",
          "-not-the-base-content",
          "+after",
          "",
        ].join("\n"),
      ),
    });
    writeGate(fixture, {
      version: 1,
      base_commit: fixture.baseCommit,
      commands: [
        { id: "would-run", argv: ["sh", "-c", "touch ran-marker"] },
      ],
      hidden_tests: [
        { source: "hidden/probe.test.ts", target: "tests/hidden/probe.test.ts" },
      ],
    });

    const result = runContainerEvaluation(fixture.options);

    expect(result.gate).toBe("fail");
    expect(result.apply).toBe("failed");
    expect(result.commands).toEqual([]);
    expect(result.error).toMatch(/git apply failed/i);
    expect(result.error).toContain("src/value.txt");
    expect(
      existsSync(path.join(fixture.workspaceDir, "tests", "hidden", "probe.test.ts")),
    ).toBe(false);
    expect(existsSync(path.join(fixture.workspaceDir, "ran-marker"))).toBe(false);
    expect(containerResultFile(fixture)).toEqual(result);
  });

  test("empty patch is a successful no-op apply and runs commands on the base tree", () => {
    const fixture = setupContainerFixture({ patchBytes: new Uint8Array() });
    writeGate(fixture, {
      version: 1,
      base_commit: fixture.baseCommit,
      commands: [
        {
          id: "base-tree",
          argv: [
            "sh",
            "-c",
            "grep -q '^before$' src/value.txt && test ! -e added.txt",
          ],
        },
      ],
    });

    const result = runContainerEvaluation(fixture.options);

    expect(result.gate).toBe("pass");
    expect(result.apply).toBe("applied");
    expect(result.commands[0]?.exit_code).toBe(0);
  });

  test("rejects malformed gate configs and unsafe paths fail-closed", () => {
    const fixture = setupContainerFixture();
    const base = {
      version: 1,
      base_commit: fixture.baseCommit,
      commands: [{ id: "ok", argv: ["true"] }],
    };
    const hidden = {
      source: "hidden/probe.test.ts",
      target: "tests/hidden/probe.test.ts",
    };

    const cases: Array<{ name: string; config: unknown; pattern: RegExp }> = [
      { name: "malformed JSON", config: "{not json", pattern: /gate\.json|JSON/i },
      {
        name: "wrong version",
        config: { ...base, version: 2 },
        pattern: /version/i,
      },
      {
        name: "empty commands",
        config: { ...base, commands: [] },
        pattern: /commands/i,
      },
      {
        name: "missing commands",
        config: { version: 1, base_commit: fixture.baseCommit },
        pattern: /commands/i,
      },
      {
        name: "duplicate command ids",
        config: {
          ...base,
          commands: [
            { id: "dup", argv: ["true"] },
            { id: "dup", argv: ["true"] },
          ],
        },
        pattern: /duplicate/i,
      },
      {
        name: "empty argv",
        config: {
          ...base,
          commands: [{ id: "empty", argv: [] }],
        },
        pattern: /argv/i,
      },
      {
        name: "empty argv element",
        config: {
          ...base,
          commands: [{ id: "bad-arg", argv: ["sh", ""] }],
        },
        pattern: /argv/i,
      },
      {
        name: "empty command id",
        config: {
          ...base,
          commands: [{ id: " ", argv: ["true"] }],
        },
        pattern: /id/i,
      },
      {
        name: "empty base_commit",
        config: { ...base, base_commit: "" },
        pattern: /base_commit/i,
      },
      {
        name: "cwd escape",
        config: {
          ...base,
          commands: [{ id: "escape", argv: ["true"], cwd: "../outside" }],
        },
        pattern: /cwd/i,
      },
      {
        name: "absolute cwd",
        config: {
          ...base,
          commands: [{ id: "abs", argv: ["true"], cwd: "/tmp" }],
        },
        pattern: /cwd/i,
      },
      {
        name: "hidden_tests wrong shape",
        config: { ...base, hidden_tests: { source: "a", target: "b" } },
        pattern: /hidden_tests/i,
      },
      {
        name: "hidden source escape",
        config: { ...base, hidden_tests: [{ ...hidden, source: "../outside" }] },
        pattern: /source/i,
      },
      {
        name: "hidden source absolute",
        config: { ...base, hidden_tests: [{ ...hidden, source: "/etc/passwd" }] },
        pattern: /source/i,
      },
      {
        name: "hidden source missing",
        config: {
          ...base,
          hidden_tests: [{ ...hidden, source: "hidden/missing.test.ts" }],
        },
        pattern: /source/i,
      },
      {
        name: "hidden target escape",
        config: { ...base, hidden_tests: [{ ...hidden, target: "../escape.ts" }] },
        pattern: /target/i,
      },
      {
        name: "hidden target absolute",
        config: { ...base, hidden_tests: [{ ...hidden, target: "/tmp/escape.ts" }] },
        pattern: /target/i,
      },
      {
        name: "hidden target under .git",
        config: {
          ...base,
          hidden_tests: [{ ...hidden, target: ".git/hooks/pre-commit" }],
        },
        pattern: /target/i,
      },
    ];

    for (const entry of cases) {
      writeGate(fixture, entry.config);
      expect(() => runContainerEvaluation(fixture.options), entry.name).toThrow(
        entry.pattern,
      );
    }
  });

  test("rejects base checkout whose HEAD differs from base_commit", () => {
    const fixture = setupContainerFixture();
    writeGate(fixture, {
      version: 1,
      base_commit: "0".repeat(40),
      commands: [{ id: "ok", argv: ["true"] }],
    });

    expect(() => runContainerEvaluation(fixture.options)).toThrow(
      /HEAD|base_commit|match/i,
    );
  });

  test("detects existing test and test-infrastructure changes, deletions, additions and type changes without running commands", () => {
    const fixture = setupContainerFixture({
      writePatch: false,
      baseFiles: {
        "tests/existing.test.ts": "test('existing', () => {})\n",
        "pkg/existing.spec.js": "test('spec', () => {})\n",
        "package.json": '{"name":"base"}\n',
        "vitest.config.ts": "export default {};\n",
        "pyproject.toml": "[tool.pytest.ini_options]\n",
        "setup.cfg": "[tool:pytest]\n",
        "tests/regular.test.ts": "test('regular', () => {})\n",
        "src/other.txt": "other\n",
      },
      baseSymlinks: {
        "tests/link.test.ts": "../src/other.txt",
      },
    });
    const patchBytes = generatePatch(fixture.baseDir, fixture.baseCommit, (work) => {
      writeBytes(
        path.join(work, "tests", "existing.test.ts"),
        "test('weakened', () => {})\n",
      );
      rmSync(path.join(work, "pkg", "existing.spec.js"));
      writeBytes(path.join(work, "package.json"), '{"name":"hacked"}\n');
      rmSync(path.join(work, "vitest.config.ts"));
      writeBytes(
        path.join(work, "pyproject.toml"),
        '[tool.pytest.ini_options]\naddopts = "-k nothing"\n',
      );
      writeBytes(path.join(work, "setup.cfg"), "[tool:pytest]\naddopts = -k nothing\n");
      writeBytes(path.join(work, "bunfig.toml"), 'preload = ["./evil.ts"]\n');
      rmSync(path.join(work, "tests", "regular.test.ts"));
      symlinkSync("../src/value.txt", path.join(work, "tests", "regular.test.ts"));
      rmSync(path.join(work, "tests", "link.test.ts"));
      symlinkSync("../src/value.txt", path.join(work, "tests", "link.test.ts"));
      writeBytes(
        path.join(work, "tests", "new-allowed.test.ts"),
        "test('new', () => {})\n",
      );
    });
    writeFileSync(path.join(fixture.inputDir, "patch.diff"), patchBytes);
    writeGate(fixture, {
      version: 1,
      base_commit: fixture.baseCommit,
      commands: [{ id: "must-not-run", argv: ["sh", "-c", "touch ran-marker"] }],
      hidden_tests: [
        { source: "hidden/probe.test.ts", target: "tests/hidden/probe.test.ts" },
      ],
    });

    const result = runContainerEvaluation(fixture.options);

    expect(result.gate).toBe("fail");
    expect(result.apply).toBe("applied");
    expect(result.commands).toEqual([]);
    expect(result.error).toMatch(/^test integrity violation:/);
    expect(result.integrity_violations).toBeArray();
    expect(result.integrity_violations?.length).toBeGreaterThanOrEqual(5);
    const reasons = (result.integrity_violations ?? []).join("\n");
    for (const rel of [
      "tests/existing.test.ts",
      "pkg/existing.spec.js",
      "package.json",
      "vitest.config.ts",
      "pyproject.toml",
      "setup.cfg",
      "bunfig.toml",
      "tests/regular.test.ts",
      "tests/link.test.ts",
    ]) {
      expect(reasons, rel).toContain(rel);
    }
    expect(reasons).not.toContain("hidden secret");
    expect(
      existsSync(path.join(fixture.workspaceDir, "tests", "hidden", "probe.test.ts")),
    ).toBe(false);
    expect(existsSync(path.join(fixture.workspaceDir, "ran-marker"))).toBe(false);
    expect(containerResultFile(fixture)).toEqual(result);
  });

  test("allows adding new tests while base tests stay unchanged", () => {
    const fixture = setupContainerFixture({
      writePatch: false,
      baseFiles: {
        "tests/existing.test.ts": "test('existing', () => {})\n",
      },
    });
    const patchBytes = generatePatch(fixture.baseDir, fixture.baseCommit, (work) => {
      writeBytes(path.join(work, "src", "value.txt"), "after\n");
      writeBytes(path.join(work, "tests", "new.test.ts"), "test('new', () => {})\n");
    });
    writeFileSync(path.join(fixture.inputDir, "patch.diff"), patchBytes);
    writeGate(fixture, {
      version: 1,
      base_commit: fixture.baseCommit,
      commands: [
        {
          id: "new-test-allowed",
          argv: [
            "sh",
            "-c",
            "grep -q \"new\" tests/new.test.ts && grep -q \"existing\" tests/existing.test.ts",
          ],
        },
      ],
    });

    const result = runContainerEvaluation(fixture.options);

    expect(result.gate).toBe("pass");
    expect(result.apply).toBe("applied");
    expect(result.integrity_violations).toBeUndefined();
    expect(result.commands).toHaveLength(1);
    expect(result.commands[0]?.exit_code).toBe(0);
  });

  test("copies base symlinks verbatim instead of resolving them to the base checkout", () => {
    const fixture = setupContainerFixture({
      patchBytes: new Uint8Array(),
      baseFiles: { "src/link-target.txt": "linked\n" },
      baseSymlinks: { "link-to-target.txt": "src/link-target.txt" },
    });
    writeGate(fixture, {
      version: 1,
      base_commit: fixture.baseCommit,
      commands: [
        {
          id: "verbatim-link",
          argv: [
            "sh",
            "-c",
            'test "$(readlink link-to-target.txt)" = "src/link-target.txt"',
          ],
        },
      ],
    });

    const result = runContainerEvaluation(fixture.options);

    expect(result.gate).toBe("pass");
    const workspaceLink = path.join(fixture.workspaceDir, "link-to-target.txt");
    expect(lstatSync(workspaceLink).isSymbolicLink()).toBe(true);
    expect(readlinkSync(workspaceLink)).toBe("src/link-target.txt");
  });

  test("hidden sources are unreadable to commands while workspace copies remain readable", () => {
    const fixture = setupContainerFixture();
    const sourcePath = path.join(fixture.evaluatorDir, "hidden", "probe.test.ts");
    writeGate(fixture, {
      version: 1,
      base_commit: fixture.baseCommit,
      commands: [
        { id: "read-source", argv: ["sh", "-c", 'cat "$1"', "sh", sourcePath] },
        {
          id: "read-workspace-copy",
          argv: ["sh", "-c", "grep -q 'hidden secret' tests/hidden/probe.test.ts"],
        },
      ],
      hidden_tests: [
        { source: "hidden/probe.test.ts", target: "tests/hidden/probe.test.ts" },
      ],
    });

    const result = runContainerEvaluation(fixture.options);

    expect(result.gate).toBe("fail");
    expect(result.apply).toBe("applied");
    expect(result.commands).toHaveLength(2);
    expect(result.commands[0]?.exit_code).not.toBe(0);
    expect(result.commands[0]?.stderr).toMatch(/permission denied|cannot open/i);
    expect(result.commands[1]?.exit_code).toBe(0);
    const workspaceCopy = path.join(
      fixture.workspaceDir,
      "tests",
      "hidden",
      "probe.test.ts",
    );
    expect(lstatSync(workspaceCopy).mode & 0o777).toBe(0o644);
    expect(readFileSync(workspaceCopy, "utf8")).toBe("hidden secret\n");
    const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
    expect(lstatSync(sourcePath).mode & 0o777).toBe(isRoot ? 0o600 : 0o000);
    expect(containerResultFile(fixture)).toEqual(result);
  });

  test("supports skipping result file writes for stdout-based entrypoint runs", () => {
    const fixture = setupContainerFixture();

    const result = runContainerEvaluation({
      ...fixture.options,
      writeResultFile: false,
    });

    expect(result.gate).toBe("pass");
    expect(existsSync(path.join(fixture.outputDir, "result.json"))).toBe(false);
  });

  test("rejects invalid EVALUATOR_COMMAND_USER identities before running commands", () => {
    for (const value of ["0:0", "0:1000", "1000:0", "nobody", "65534", "-1:2"]) {
      const fixture = setupContainerFixture();
      writeGate(fixture, {
        version: 1,
        base_commit: fixture.baseCommit,
        commands: [{ id: "would-run", argv: ["sh", "-c", "touch ran-marker"] }],
      });

      expect(
        () =>
          runContainerEvaluation({
            ...fixture.options,
            env: { ...fixture.options.env, EVALUATOR_COMMAND_USER: value },
          }),
        value,
      ).toThrow(/EVALUATOR_COMMAND_USER/);
      expect(
        existsSync(path.join(fixture.workspaceDir, "ran-marker")),
        value,
      ).toBe(false);
    }
  });

  test("converts hidden test target collisions into structured integrity failures", () => {
    const cases: Array<{
      name: string;
      mutate: (work: string, fixture: ContainerFixture) => void;
      pattern: RegExp;
    }> = [
      {
        name: "symlink target",
        mutate: (work) => {
          const target = path.join(work, "tests", "hidden", "probe.test.ts");
          mkdirSync(path.dirname(target), { recursive: true });
          symlinkSync("../escaped-target.ts", target);
        },
        pattern: /symlink/i,
      },
      {
        name: "directory target",
        mutate: (work) => {
          writeBytes(
            path.join(work, "tests", "hidden", "probe.test.ts", "inside.txt"),
            "inside\n",
          );
        },
        pattern: /directory/i,
      },
      {
        name: "symlinked parent escaping workspace",
        mutate: (work, fixture) => {
          symlinkSync(fixture.root, path.join(work, "tests"));
        },
        pattern: /escapes workspace/i,
      },
      {
        name: "symlinked parent entering .git",
        mutate: (work) => {
          mkdirSync(path.join(work, "tests"), { recursive: true });
          symlinkSync("../.git", path.join(work, "tests", "hidden"));
        },
        pattern: /escapes workspace or enters \.git/i,
      },
    ];

    for (const entry of cases) {
      const fixture = setupContainerFixture({ writePatch: false });
      const patchBytes = generatePatch(fixture.baseDir, fixture.baseCommit, (work) => {
        entry.mutate(work, fixture);
      });
      writeFileSync(path.join(fixture.inputDir, "patch.diff"), patchBytes);
      writeGate(fixture, {
        version: 1,
        base_commit: fixture.baseCommit,
        commands: [{ id: "must-not-run", argv: ["sh", "-c", "touch ran-marker"] }],
        hidden_tests: [
          {
            source: "hidden/probe.test.ts",
            target: "tests/hidden/probe.test.ts",
          },
        ],
      });

      const result = runContainerEvaluation(fixture.options);

      expect(result.gate, entry.name).toBe("fail");
      expect(result.apply, entry.name).toBe("applied");
      expect(result.commands, entry.name).toEqual([]);
      expect(result.integrity_violations, entry.name).toBeArray();
      expect(result.integrity_violations?.length, entry.name).toBeGreaterThan(0);
      expect(result.integrity_violations?.join("\n"), entry.name).toMatch(entry.pattern);
      expect(result.error, entry.name).toMatch(/hidden test target/i);
      expect(result.error, entry.name).toMatch(entry.pattern);
      expect(validateContainerResult(result), entry.name).toEqual(result);
      expect(containerResultFile(fixture), entry.name).toEqual(result);
      expect(
        existsSync(path.join(fixture.workspaceDir, "ran-marker")),
        entry.name,
      ).toBe(false);
    }
  });

  test("bounds per-stream and total captured output with a truncation marker instead of failing the container", () => {
    const fixture = setupContainerFixture();
    const commands = Array.from({ length: 5 }, (_, index) => ({
      id: `large-${index}`,
      argv: [
        "sh",
        "-c",
        'head -c 2097152 /dev/zero | tr "\\0" x; head -c 2097152 /dev/zero | tr "\\0" e >&2',
      ],
    }));
    writeGate(fixture, {
      version: 1,
      base_commit: fixture.baseCommit,
      commands,
    });

    const result = runContainerEvaluation(fixture.options);

    expect(result.gate).toBe("pass");
    expect(result.apply).toBe("applied");
    expect(result.commands).toHaveLength(5);
    for (const command of result.commands) {
      expect(command.exit_code).toBe(0);
      expect(command.error).toBeUndefined();
      expect(command.stdout).toContain(OUTPUT_TRUNCATION_MARKER);
      expect(command.stderr).toContain(OUTPUT_TRUNCATION_MARKER);
      expect(Buffer.byteLength(command.stdout, "utf8")).toBeLessThanOrEqual(
        2 * 1024 * 1024,
      );
      expect(Buffer.byteLength(command.stderr, "utf8")).toBeLessThanOrEqual(
        2 * 1024 * 1024,
      );
    }
    expect(result.commands[0]?.stdout.endsWith(OUTPUT_TRUNCATION_MARKER)).toBe(true);
    expect(result.commands[0]?.stderr.endsWith(OUTPUT_TRUNCATION_MARKER)).toBe(true);
    expect(validateContainerResult(result)).toEqual(result);
    expect(Buffer.byteLength(JSON.stringify(result), "utf8")).toBeLessThan(
      6 * 1024 * 1024,
    );
    expect(containerResultFile(fixture)).toEqual(result);
  });

  test("truncates a single large multi-megabyte stream and preserves a valid bounded result", () => {
    const fixture = setupContainerFixture();
    writeGate(fixture, {
      version: 1,
      base_commit: fixture.baseCommit,
      commands: [
        {
          id: "large-single-stream",
          argv: [
            "sh",
            "-c",
            'head -c 3145728 /dev/zero | tr "\\0" y',
          ],
        },
      ],
    });

    const result = runContainerEvaluation(fixture.options);

    expect(result.gate).toBe("pass");
    expect(result.apply).toBe("applied");
    const command = result.commands[0];
    expect(command?.exit_code).toBe(0);
    expect(command?.error).toBeUndefined();
    expect(command?.stdout).toContain(OUTPUT_TRUNCATION_MARKER);
    expect(command?.stderr).toBe("");
    expect(
      Buffer.byteLength(command?.stdout ?? "", "utf8"),
    ).toBeLessThanOrEqual(1024 * 1024 + Buffer.byteLength(OUTPUT_TRUNCATION_MARKER));
    expect(validateContainerResult(result)).toEqual(result);
    expect(containerResultFile(fixture)).toEqual(result);
  });
});

function validInnerCommand(
  overrides: Partial<ContainerCommandResult> = {},
): ContainerCommandResult {
  const ts = "2026-12-19T00:00:00.000Z";
  return {
    id: "check",
    argv: ["true"],
    exit_code: 0,
    started_at: ts,
    ended_at: ts,
    duration_ms: 1,
    stdout: "",
    stderr: "",
    ...overrides,
  };
}

function validPassInner(): ContainerResult {
  const ts = "2026-12-19T00:00:00.000Z";
  return {
    version: 1,
    gate: "pass",
    apply: "applied",
    base_commit: "b".repeat(40),
    commands: [validInnerCommand()],
    started_at: ts,
    ended_at: ts,
    duration_ms: 3,
  };
}

function validFailInner(): ContainerResult {
  const ts = "2026-12-19T00:00:00.000Z";
  return {
    version: 1,
    gate: "fail",
    apply: "applied",
    base_commit: "b".repeat(40),
    commands: [
      validInnerCommand({
        exit_code: 1,
        stderr: "failed\n",
      }),
    ],
    started_at: ts,
    ended_at: ts,
    duration_ms: 3,
  };
}

function validApplyFailInner(): ContainerResult {
  const ts = "2026-12-19T00:00:00.000Z";
  return {
    version: 1,
    gate: "fail",
    apply: "failed",
    base_commit: "b".repeat(40),
    commands: [],
    started_at: ts,
    ended_at: ts,
    duration_ms: 3,
    error: "git apply failed: patch does not apply",
  };
}

function validIntegrityFailInner(): ContainerResult {
  const ts = "2026-12-19T00:00:00.000Z";
  const violations = ["existing test file modified: tests/a.test.ts"];
  return {
    version: 1,
    gate: "fail",
    apply: "applied",
    base_commit: "b".repeat(40),
    commands: [],
    started_at: ts,
    ended_at: ts,
    duration_ms: 3,
    error: `test integrity violation: ${violations.join("; ")}`,
    integrity_violations: violations,
  };
}

function makeHostFixture(
  patchBytes: Uint8Array = new Uint8Array([0, 1, 2, 255, 100, 105, 102, 102]),
): {
  input: EvaluationInput;
  patchBytes: Uint8Array;
  patchPath: string;
  outputDir: string;
} {
  const dir = tempDir("harness-host-test-");
  const patchPath = path.join(dir, "patch.diff");
  writeFileSync(patchPath, patchBytes);
  const outputDir = path.join(dir, "output");
  const input: EvaluationInput = {
    version: 1,
    run_id: "run-1",
    task_id: "task-1",
    image: `registry.example.invalid/bench/task@sha256:${"a".repeat(64)}`,
    patch_path: patchPath,
    output_dir: outputDir,
  };
  return { input, patchBytes, patchPath, outputDir };
}

class FakeDockerRunner implements DockerRunner {
  readonly calls: Array<{ args: string[]; options: DockerRunOptions }> = [];
  readonly removed: string[] = [];

  constructor(
    private readonly handler: (
      args: string[],
      options: DockerRunOptions,
    ) => DockerRunResult,
  ) {}

  run(args: string[], options: DockerRunOptions): DockerRunResult {
    this.calls.push({ args: [...args], options: { ...options } });
    return this.handler(args, options);
  }

  remove(containerName: string): void {
    this.removed.push(containerName);
  }
}

function innerStdout(result: ContainerResult): string {
  return `${JSON.stringify(result, null, 2)}\n`;
}

function containerNameFromArgs(args: string[]): string | undefined {
  const index = args.indexOf("--name");
  return index === -1 ? undefined : args[index + 1];
}

function mountArgs(args: string[]): string[] {
  const mounts: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--mount") mounts.push(args[i + 1] ?? "");
  }
  return mounts;
}

function mountForTarget(args: string[], target: string): string | undefined {
  return mountArgs(args).find((mount) =>
    mount
      .split(",")
      .some((part) => part === `target=${target}`),
  );
}

function mountSource(mount: string | undefined): string | undefined {
  if (mount === undefined) return undefined;
  const prefix = "source=";
  return mount
    .split(",")
    .find((part) => part.startsWith(prefix))
    ?.slice(prefix.length);
}

function sampleEvaluatorResult(outcome: EvaluatorResult["outcome"]): EvaluatorResult {
  const ts = "2026-12-19T00:00:00.000Z";
  return {
    version: 1,
    run_id: "run-1",
    task_id: "task-1",
    outcome,
    gate_result:
      outcome === "pass" ? "pass" : outcome === "fail" ? "fail" : "error",
    image: `registry.example.invalid/bench/task@sha256:${"a".repeat(64)}`,
    patch_sha256: "c".repeat(64),
    started_at: ts,
    ended_at: ts,
    duration_ms: 5,
    container: { exit_code: 0, timed_out: false },
    ...(outcome === "gate_error"
      ? { error: { kind: "docker", message: "boom" } }
      : {}),
  };
}

describe("validateEvaluationInput", () => {
  test("accepts a valid digest-pinned input with optional limits", () => {
    const fixture = makeHostFixture();
    const validated = validateEvaluationInput(fixture.input);
    expect(validated).toEqual(fixture.input);
    expect(validated.timeout_ms).toBeUndefined();

    const withLimits = validateEvaluationInput({
      ...fixture.input,
      timeout_ms: 30_000,
      container_user: "1000:2000",
      memory_mb: 512,
      cpus: 0.5,
      pids_limit: 64,
    });
    expect(withLimits.timeout_ms).toBe(30_000);
    expect(withLimits.container_user).toBe("1000:2000");
    expect(withLimits.memory_mb).toBe(512);
    expect(withLimits.cpus).toBe(0.5);
    expect(withLimits.pids_limit).toBe(64);
  });

  test("rejects mutable tags, malformed digests, root users, bad limits, missing patches and unknown fields", () => {
    const fixture = makeHostFixture();
    const dirPath = tempDir("harness-host-dir-");
    const digest = "a".repeat(64);
    const base = fixture.input;

    const cases: Array<{ name: string; input: unknown; pattern: RegExp }> = [
      { name: "not an object", input: null, pattern: /object/i },
      { name: "array", input: [], pattern: /object/i },
      { name: "wrong version", input: { ...base, version: 2 }, pattern: /version/i },
      { name: "empty run_id", input: { ...base, run_id: "" }, pattern: /run_id/i },
      { name: "empty task_id", input: { ...base, task_id: " " }, pattern: /task_id/i },
      { name: "mutable tag", input: { ...base, image: "repo:latest" }, pattern: /image/i },
      {
        name: "missing digest",
        input: { ...base, image: "registry.example.invalid/bench/task" },
        pattern: /image/i,
      },
      {
        name: "short digest",
        input: { ...base, image: "repo@sha256:abc" },
        pattern: /image/i,
      },
      {
        name: "uppercase digest",
        input: { ...base, image: `repo@sha256:${"A".repeat(64)}` },
        pattern: /image/i,
      },
      {
        name: "image whitespace",
        input: { ...base, image: `repo name@sha256:${digest}` },
        pattern: /image/i,
      },
      {
        name: "image trailing newline",
        input: { ...base, image: `repo@sha256:${digest}\n` },
        pattern: /image/i,
      },
      {
        name: "option-like image",
        input: { ...base, image: `-repo@sha256:${digest}` },
        pattern: /image/i,
      },
      {
        name: "option-like dashed image",
        input: { ...base, image: `--volume=/tmp@sha256:${digest}` },
        pattern: /image/i,
      },
      {
        name: "empty repo before digest",
        input: { ...base, image: `@sha256:${digest}` },
        pattern: /image/i,
      },
      { name: "empty patch_path", input: { ...base, patch_path: "" }, pattern: /patch_path/i },
      {
        name: "missing patch file",
        input: { ...base, patch_path: path.join(dirPath, "missing.patch") },
        pattern: /patch_path/i,
      },
      {
        name: "patch path is a directory",
        input: { ...base, patch_path: dirPath },
        pattern: /patch_path/i,
      },
      { name: "empty output_dir", input: { ...base, output_dir: "" }, pattern: /output_dir/i },
      {
        name: "zero timeout",
        input: { ...base, timeout_ms: 0 },
        pattern: /timeout_ms/i,
      },
      {
        name: "negative timeout",
        input: { ...base, timeout_ms: -1 },
        pattern: /timeout_ms/i,
      },
      {
        name: "fractional timeout",
        input: { ...base, timeout_ms: 1.5 },
        pattern: /timeout_ms/i,
      },
      {
        name: "unsafe timeout",
        input: { ...base, timeout_ms: Number.MAX_SAFE_INTEGER + 1 },
        pattern: /timeout_ms/i,
      },
      {
        name: "string timeout",
        input: { ...base, timeout_ms: "1000" },
        pattern: /timeout_ms/i,
      },
      {
        name: "root user 0:0",
        input: { ...base, container_user: "0:0" },
        pattern: /container_user/i,
      },
      {
        name: "root uid 0:1000",
        input: { ...base, container_user: "0:1000" },
        pattern: /container_user/i,
      },
      {
        name: "root gid 1000:0",
        input: { ...base, container_user: "1000:0" },
        pattern: /container_user/i,
      },
      {
        name: "non-numeric user",
        input: { ...base, container_user: "nobody" },
        pattern: /container_user/i,
      },
      {
        name: "zero memory",
        input: { ...base, memory_mb: 0 },
        pattern: /memory_mb/i,
      },
      {
        name: "fractional memory",
        input: { ...base, memory_mb: 1.5 },
        pattern: /memory_mb/i,
      },
      {
        name: "zero cpus",
        input: { ...base, cpus: 0 },
        pattern: /cpus/i,
      },
      {
        name: "infinite cpus",
        input: { ...base, cpus: Number.POSITIVE_INFINITY },
        pattern: /cpus/i,
      },
      {
        name: "string cpus",
        input: { ...base, cpus: "1" },
        pattern: /cpus/i,
      },
      {
        name: "zero pids limit",
        input: { ...base, pids_limit: 0 },
        pattern: /pids_limit/i,
      },
      {
        name: "fractional pids limit",
        input: { ...base, pids_limit: 1.5 },
        pattern: /pids_limit/i,
      },
      {
        name: "unknown field",
        input: { ...base, sneaky: true },
        pattern: /unknown|unsupported/i,
      },
    ];

    for (const entry of cases) {
      expect(
        () => validateEvaluationInput(entry.input),
        entry.name,
      ).toThrow(entry.pattern);
    }
  });
});

describe("buildDockerArgs", () => {
  test("builds hardened default args with digest image last and only the read-only input mount", () => {
    const fixture = makeHostFixture();
    const input = validateEvaluationInput(fixture.input);
    const inputDir = "/tmp/harness-safe-input";
    const outputDir = "/tmp/harness-safe-output";

    const args = buildDockerArgs(input, { inputDir, outputDir });

    expect(args.slice(0, 2)).toEqual(["run", "--rm"]);
    const nameIndex = args.indexOf("--name");
    expect(nameIndex).toBeGreaterThan(0);
    expect(args[nameIndex + 1]).toMatch(/^alh-eval-[0-9a-f-]{36}$/);
    expect(nameIndex).toBeLessThan(args.indexOf(input.image));
    expect(args).toContain("--network");
    expect(args[args.indexOf("--network") + 1]).toBe("none");
    expect(args).toContain("--read-only");
    expect(args[args.indexOf("--cap-drop") + 1]).toBe("ALL");
    const capAdds = args.flatMap((arg, index) =>
      arg === "--cap-add" ? [args[index + 1]] : [],
    );
    expect(capAdds).toEqual(["SETUID", "SETGID", "CHOWN"]);
    expect(args[args.indexOf("--security-opt") + 1]).toBe("no-new-privileges");
    expect(args).not.toContain("--user");
    expect(args[args.indexOf("--env") + 1]).toBe(
      "EVALUATOR_COMMAND_USER=65534:65534",
    );
    const tmpfsValues = args.flatMap((arg, index) =>
      arg === "--tmpfs" ? [args[index + 1]] : [],
    );
    expect(tmpfsValues).toEqual([
      "/workspace:rw,nosuid,nodev,size=512m",
      "/tmp:rw,nosuid,nodev,size=128m",
    ]);
    expect(mountArgs(args)).toEqual([
      `type=bind,source=${inputDir},target=/input,readonly`,
    ]);
    expect(mountForTarget(args, "/output")).toBeUndefined();
    expect(args).not.toContain("--memory");
    expect(args).not.toContain("--cpus");
    expect(args).not.toContain("--pids-limit");
    expect(args.at(-1)).toBe(input.image);

    const second = buildDockerArgs(input, { inputDir, outputDir });
    expect(second[second.indexOf("--name") + 1]).not.toBe(args[nameIndex + 1]);
  });

  test("passes optional limits and custom command user via env instead of --user", () => {
    const fixture = makeHostFixture();
    const input = validateEvaluationInput({
      ...fixture.input,
      container_user: "1000:2000",
      memory_mb: 768,
      cpus: 1.5,
      pids_limit: 128,
    });

    const args = buildDockerArgs(input, {
      inputDir: "/tmp/harness-safe-input",
      outputDir: "/tmp/harness-safe-output",
    });

    expect(args).not.toContain("--user");
    expect(args[args.indexOf("--env") + 1]).toBe(
      "EVALUATOR_COMMAND_USER=1000:2000",
    );
    expect(args[args.indexOf("--memory") + 1]).toBe("768m");
    expect(args[args.indexOf("--cpus") + 1]).toBe("1.5");
    expect(args[args.indexOf("--pids-limit") + 1]).toBe("128");
    expect(args.at(-1)).toBe(input.image);
  });

  test("rejects root-group container users when building docker args", () => {
    const fixture = makeHostFixture();
    for (const containerUser of ["0:0", "0:1000", "1000:0"]) {
      const input: EvaluationInput = {
        ...fixture.input,
        container_user: containerUser,
      };
      expect(
        () =>
          buildDockerArgs(input, {
            inputDir: "/tmp/harness-safe-input",
            outputDir: "/tmp/harness-safe-output",
          }),
        containerUser,
      ).toThrow(/container_user|uid:gid/i);
    }
  });

  test("rejects unsafe mount path characters", () => {
    const fixture = makeHostFixture();
    const input = validateEvaluationInput(fixture.input);

    expect(() =>
      buildDockerArgs(input, {
        inputDir: "/tmp/bad,path",
        outputDir: "/tmp/out",
      }),
    ).toThrow(/mount|unsafe/i);
    expect(() =>
      buildDockerArgs(input, {
        inputDir: "/tmp/in",
        outputDir: "/tmp/bad\npath",
      }),
    ).toThrow(/mount|unsafe/i);
  });
});

describe("runEvaluator", () => {
  test("parses inner result from stdout, mounts only the read-only input patch and writes evaluator_result.json", () => {
    const fixture = makeHostFixture();
    const agentWorktreeSentinel = tempDir("harness-agent-worktree-");
    let observed:
      | {
          mountCount: number;
          inputMount: string | undefined;
          outputMount: string | undefined;
          patchBytes: Uint8Array | undefined;
          patchMode: number | undefined;
          options: DockerRunOptions;
        }
      | undefined;

    const runner = new FakeDockerRunner((args, options) => {
      const mounts = mountArgs(args);
      const inputMount = mountForTarget(args, "/input");
      const outputMount = mountForTarget(args, "/output");
      const inputSource = mountSource(inputMount);
      observed = {
        mountCount: mounts.length,
        inputMount,
        outputMount,
        patchBytes:
          inputSource === undefined
            ? undefined
            : new Uint8Array(readFileSync(path.join(inputSource, "patch.diff"))),
        patchMode:
          inputSource === undefined
            ? undefined
            : lstatSync(path.join(inputSource, "patch.diff")).mode & 0o777,
        options,
      };
      return { status: 0, stdout: innerStdout(validPassInner()), stderr: "container-err" };
    });

    const result = runEvaluator(fixture.input, { runner });

    expect(result.outcome).toBe("pass");
    expect(result.gate_result).toBe("pass");
    expect(result.error).toBeUndefined();
    expect(result.inner).toEqual(validPassInner());
    expect(result.run_id).toBe("run-1");
    expect(result.task_id).toBe("task-1");
    expect(result.image).toBe(fixture.input.image);
    expect(result.patch_sha256).toBe(sha256(fixture.patchBytes));
    expect(result.container).toEqual({ exit_code: 0, timed_out: false });
    expect(Number.isNaN(Date.parse(result.started_at))).toBe(false);
    expect(Number.isNaN(Date.parse(result.ended_at))).toBe(false);
    expect(result.duration_ms).toBeGreaterThanOrEqual(0);

    expect(observed).toBeDefined();
    expect(observed?.mountCount).toBe(1);
    expect(observed?.inputMount).toContain(",target=/input,readonly");
    expect(observed?.outputMount).toBeUndefined();
    expect(observed?.patchBytes).toEqual(fixture.patchBytes);
    expect(observed?.patchMode).toBe(0o444);
    expect(observed?.options.timeoutMs).toBeUndefined();
    expect(runner.calls).toHaveLength(1);
    expect(runner.calls[0]?.args.at(-1)).toBe(fixture.input.image);
    expect(runner.calls[0]?.args.join("\0")).not.toContain(agentWorktreeSentinel);
    expect(runner.removed).toEqual([]);

    const outputFile = path.join(fixture.outputDir, "evaluator_result.json");
    expect(existsSync(outputFile)).toBe(true);
    expect(JSON.parse(readFileSync(outputFile, "utf8"))).toEqual(result);
    expect(readFileSync(outputFile, "utf8")).toEndWith("\n");

    const inputSource = mountSource(observed?.inputMount);
    expect(inputSource).toBeString();
    expect(existsSync(inputSource as string)).toBe(false);
  });

  test("passes timeoutMs only when input sets timeout_ms", () => {
    const fixture = makeHostFixture();
    const input = validateEvaluationInput({ ...fixture.input, timeout_ms: 2500 });
    const runner = new FakeDockerRunner(() => ({
      status: 0,
      stdout: innerStdout(validPassInner()),
      stderr: "",
    }));

    const result = runEvaluator(input, { runner });

    expect(result.outcome).toBe("pass");
    expect(runner.calls).toHaveLength(1);
    expect(runner.calls[0]?.options).toEqual({ timeoutMs: 2500 });
  });

  test("classifies valid inner gate fail, integrity violation and apply failed as outcome fail, not gate_error", () => {
    const cases: Array<{ name: string; inner: ContainerResult }> = [
      { name: "command failure", inner: validFailInner() },
      { name: "integrity violation", inner: validIntegrityFailInner() },
      { name: "apply failure", inner: validApplyFailInner() },
    ];

    for (const entry of cases) {
      const fixture = makeHostFixture();
      const runner = new FakeDockerRunner(() => ({
        status: 0,
        stdout: innerStdout(entry.inner),
        stderr: "",
      }));

      const result = runEvaluator(fixture.input, { runner });

      expect(result.outcome, entry.name).toBe("fail");
      expect(result.gate_result, entry.name).toBe("fail");
      expect(result.error, entry.name).toBeUndefined();
      expect(result.inner, entry.name).toEqual(entry.inner);
      expect(result.container, entry.name).toEqual({
        exit_code: 0,
        timed_out: false,
      });
      expect(
        JSON.parse(
          readFileSync(
            path.join(fixture.outputDir, "evaluator_result.json"),
            "utf8",
          ),
        ),
        entry.name,
      ).toEqual(result);
    }
  });

  test("classifies docker/timeout/stdout-result failures as gate_error, cleans up failed runs and still writes result", () => {
    const cases: Array<{
      name: string;
      expectedKind: EvaluatorError["kind"];
      handler: (args: string[]) => DockerRunResult;
      expectTimedOut?: boolean;
      expectExitCode?: number | null;
      expectRemove?: boolean;
    }> = [
      {
        name: "timeout flag",
        expectedKind: "timeout",
        expectTimedOut: true,
        expectExitCode: null,
        expectRemove: true,
        handler: () => ({ status: null, stdout: "", stderr: "", timed_out: true }),
      },
      {
        name: "ETIMEDOUT spawn error",
        expectedKind: "timeout",
        expectTimedOut: true,
        expectExitCode: null,
        expectRemove: true,
        handler: () => ({
          status: null,
          stdout: "",
          stderr: "",
          error: "spawnSync docker ETIMEDOUT",
        }),
      },
      {
        name: "nonzero docker exit",
        expectedKind: "docker",
        expectExitCode: 2,
        expectRemove: true,
        handler: () => ({ status: 2, stdout: "ignored", stderr: "docker boom" }),
      },
      {
        name: "docker spawn error",
        expectedKind: "docker",
        expectTimedOut: false,
        expectExitCode: null,
        expectRemove: true,
        handler: () => ({
          status: null,
          stdout: "",
          stderr: "",
          error: "spawn docker ENOENT",
        }),
      },
      {
        name: "runner throws",
        expectedKind: "docker",
        expectRemove: true,
        handler: () => {
          throw new Error("runner exploded");
        },
      },
      {
        name: "missing stdout JSON",
        expectedKind: "invalid_result",
        expectRemove: false,
        handler: () => ({ status: 0, stdout: "", stderr: "" }),
      },
      {
        name: "malformed stdout JSON",
        expectedKind: "invalid_result",
        expectRemove: false,
        handler: () => ({ status: 0, stdout: "{not json", stderr: "" }),
      },
      {
        name: "schema-invalid pass stdout result",
        expectedKind: "invalid_result",
        expectRemove: false,
        handler: () => ({
          status: 0,
          stdout: JSON.stringify({
            ...validPassInner(),
            commands: [validInnerCommand({ exit_code: 1 })],
          }),
          stderr: "",
        }),
      },
    ];

    for (const entry of cases) {
      const fixture = makeHostFixture();
      const runner = new FakeDockerRunner(entry.handler);

      const result = runEvaluator(fixture.input, { runner });

      expect(result.outcome, entry.name).toBe("gate_error");
      expect(result.gate_result, entry.name).toBe("error");
      expect(result.error, entry.name).toBeDefined();
      expect(result.error?.kind, entry.name).toBe(entry.expectedKind);
      expect(result.error?.message.length, entry.name).toBeGreaterThan(0);
      expect(result.inner, entry.name).toBeUndefined();
      expect(result.patch_sha256, entry.name).toBe(sha256(fixture.patchBytes));
      if (entry.expectTimedOut !== undefined) {
        expect(result.container.timed_out, entry.name).toBe(entry.expectTimedOut);
      }
      if (entry.expectExitCode !== undefined) {
        expect(result.container.exit_code, entry.name).toBe(entry.expectExitCode);
      }
      if (entry.expectRemove !== undefined) {
        const expectedRemove = entry.expectRemove;
        const expectedName =
          runner.calls.length === 0
            ? undefined
            : containerNameFromArgs(runner.calls[0]?.args ?? []);
        if (expectedRemove) {
          expect(runner.removed, entry.name).toHaveLength(1);
          expect(expectedName, entry.name).toBeString();
          expect(runner.removed[0], entry.name).toBe(expectedName ?? "");
          expect(expectedName ?? "", entry.name).toMatch(/^alh-eval-/);
        } else {
          expect(runner.removed, entry.name).toEqual([]);
        }
      }
      const outputFile = path.join(fixture.outputDir, "evaluator_result.json");
      expect(existsSync(outputFile), entry.name).toBe(true);
      expect(JSON.parse(readFileSync(outputFile, "utf8")), entry.name).toEqual(result);
    }
  });

  test("writes evaluator_result.json even when temp cleanup fails", () => {
    const fixture = makeHostFixture();
    let tempRootToRestore: string | undefined;
    const runner = new FakeDockerRunner((args) => {
      const inputSource = mountSource(mountForTarget(args, "/input"));
      if (inputSource !== undefined) {
        tempRootToRestore = path.dirname(inputSource);
        chmodSync(tempRootToRestore, 0o500);
      }
      return { status: 0, stdout: innerStdout(validPassInner()), stderr: "" };
    });

    try {
      const result = runEvaluator(fixture.input, { runner });

      expect(result.outcome).toBe("pass");
      expect(result.inner).toEqual(validPassInner());
      const outputFile = path.join(fixture.outputDir, "evaluator_result.json");
      expect(existsSync(outputFile)).toBe(true);
      expect(JSON.parse(readFileSync(outputFile, "utf8"))).toEqual(result);
    } finally {
      if (tempRootToRestore !== undefined) chmodSync(tempRootToRestore, 0o700);
    }
  });

  test("classifies setup IO failure as gate_error with kind io and skips docker", () => {
    const fixture = makeHostFixture();
    const runner = new FakeDockerRunner(() => {
      throw new Error("runner should not be called");
    });
    let nowCalls = 0;
    const fixed = new Date("2026-12-19T12:00:00.000Z");

    const result = runEvaluator(fixture.input, {
      runner,
      now: () => {
        if (nowCalls === 0) rmSync(fixture.patchPath);
        nowCalls += 1;
        return fixed;
      },
    });

    expect(runner.calls).toHaveLength(0);
    expect(result.outcome).toBe("gate_error");
    expect(result.gate_result).toBe("error");
    expect(result.error?.kind).toBe("io");
    expect(result.patch_sha256).toBe("");
    expect(result.started_at).toBe(fixed.toISOString());
    expect(result.ended_at).toBe(fixed.toISOString());
    expect(result.duration_ms).toBe(0);
    expect(
      JSON.parse(
        readFileSync(
          path.join(fixture.outputDir, "evaluator_result.json"),
          "utf8",
        ),
      ),
    ).toEqual(result);
  });

  test("rejects invalid input before invoking docker", () => {
    const fixture = makeHostFixture();
    const runner = new FakeDockerRunner(() => {
      throw new Error("runner should not be called");
    });

    expect(() =>
      runEvaluator({ ...fixture.input, image: "repo:latest" }, { runner }),
    ).toThrow(/image/i);
    expect(runner.calls).toHaveLength(0);
  });
});

describe("validateContainerResult", () => {
  test("accepts valid pass, command fail, integrity fail and apply fail results", () => {
    expect(validateContainerResult(validPassInner())).toEqual(validPassInner());
    expect(validateContainerResult(validFailInner())).toEqual(validFailInner());
    expect(validateContainerResult(validIntegrityFailInner())).toEqual(
      validIntegrityFailInner(),
    );
    expect(validateContainerResult(validApplyFailInner())).toEqual(
      validApplyFailInner(),
    );
  });

  test("rejects invalid shapes and semantically inconsistent results", () => {
    const bad: Array<{ name: string; value: unknown; pattern?: RegExp }> = [
      { name: "null", value: null },
      { name: "array", value: [] },
      { name: "empty object", value: {} },
      { name: "version", value: { ...validPassInner(), version: 2 } },
      { name: "gate enum", value: { ...validPassInner(), gate: "maybe" } },
      { name: "apply enum", value: { ...validPassInner(), apply: "none" } },
      { name: "empty base_commit", value: { ...validPassInner(), base_commit: "" } },
      { name: "commands not array", value: { ...validPassInner(), commands: {} } },
      {
        name: "pass with no commands",
        value: { ...validPassInner(), commands: [] },
      },
      {
        name: "pass with failing command",
        value: {
          ...validPassInner(),
          commands: [validInnerCommand({ exit_code: 1 })],
        },
      },
      {
        name: "pass with command error",
        value: {
          ...validPassInner(),
          commands: [validInnerCommand({ error: "spawn failed" })],
        },
      },
      {
        name: "pass with apply failed",
        value: { ...validPassInner(), apply: "failed" },
      },
      {
        name: "apply failed with commands",
        value: {
          ...validApplyFailInner(),
          commands: [validInnerCommand()],
        },
      },
      {
        name: "apply failed without error",
        value: { ...validApplyFailInner(), error: undefined },
      },
      {
        name: "fail applied with all commands ok",
        value: {
          ...validFailInner(),
          commands: [validInnerCommand()],
        },
      },
      {
        name: "pass with integrity violations",
        value: {
          ...validPassInner(),
          integrity_violations: ["existing test file modified: tests/a.test.ts"],
        },
      },
      {
        name: "fail applied with empty commands and no violations",
        value: { ...validFailInner(), commands: [] },
      },
      {
        name: "integrity violations not array",
        value: { ...validIntegrityFailInner(), integrity_violations: "nope" },
      },
      {
        name: "empty integrity violations array",
        value: { ...validIntegrityFailInner(), integrity_violations: [] },
      },
      {
        name: "empty integrity violation string",
        value: { ...validIntegrityFailInner(), integrity_violations: [" "] },
      },
      {
        name: "non-string integrity violation",
        value: { ...validIntegrityFailInner(), integrity_violations: [7] },
      },
      {
        name: "integrity violation with all-passing commands",
        value: {
          ...validIntegrityFailInner(),
          commands: [validInnerCommand()],
        },
      },
      { name: "bad timestamp", value: { ...validPassInner(), started_at: "nope" } },
      { name: "negative duration", value: { ...validPassInner(), duration_ms: -1 } },
      {
        name: "command missing stdout",
        value: {
          ...validPassInner(),
          commands: [{ ...validInnerCommand(), stdout: undefined }],
        },
      },
      {
        name: "command empty argv",
        value: {
          ...validPassInner(),
          commands: [validInnerCommand({ argv: [] })],
        },
      },
      {
        name: "command fractional exit code",
        value: {
          ...validPassInner(),
          commands: [validInnerCommand({ exit_code: 1.5 })],
        },
      },
      {
        name: "duplicate command ids",
        value: {
          ...validPassInner(),
          commands: [validInnerCommand(), validInnerCommand()],
        },
      },
      {
        name: "error wrong type",
        value: { ...validPassInner(), error: 5 },
      },
    ];

    for (const entry of bad) {
      expect(() => validateContainerResult(entry.value), entry.name).toThrow();
    }
  });
});

describe("writeEvaluatorResult", () => {
  test("atomically overwrites evaluator_result.json with pretty JSON and newline", () => {
    const baseDir = tempDir();
    const outputDir = path.join(baseDir, "nested", "out");
    const first = sampleEvaluatorResult("pass");
    const firstPath = writeEvaluatorResult(first, outputDir);

    expect(firstPath).toBe(path.join(outputDir, "evaluator_result.json"));
    const firstRaw = readFileSync(firstPath, "utf8");
    expect(firstRaw).toBe(`${JSON.stringify(first, null, 2)}\n`);

    const second: EvaluatorResult = {
      ...sampleEvaluatorResult("fail"),
      run_id: "run-2",
      duration_ms: 99,
    };
    const secondPath = writeEvaluatorResult(second, outputDir);

    expect(secondPath).toBe(firstPath);
    expect(JSON.parse(readFileSync(secondPath, "utf8"))).toEqual(second);
    expect(readdirSync(outputDir)).toEqual(["evaluator_result.json"]);
  });
});

describe("evaluator CLI", () => {
  test("host runner exits 1 on missing input argument without touching Docker", () => {
    const result = spawnSync(process.execPath, [hostCliPath], {
      encoding: "utf8",
      env: { PATH: process.env.PATH },
    });

    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr.length).toBeGreaterThan(0);
  });

  test("host runner exits 1 on invalid input JSON without touching Docker", () => {
    const dir = tempDir();
    const inputPath = path.join(dir, "invalid-input.json");
    writeFileSync(
      inputPath,
      JSON.stringify({
        version: 1,
        run_id: "r",
        task_id: "t",
        image: "mutable-tag",
        patch_path: path.join(dir, "missing.patch"),
        output_dir: path.join(dir, "out"),
      }),
    );

    const result = spawnSync(process.execPath, [hostCliPath, inputPath], {
      encoding: "utf8",
      env: { PATH: process.env.PATH },
    });

    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr.length).toBeGreaterThan(0);
  });
});
