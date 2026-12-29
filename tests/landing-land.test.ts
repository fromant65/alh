import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { ArtifactStore } from "../src/artifacts/store";
import { gitTreeHash } from "../src/gate/tree";
import {
  LandingConflictError,
  PostGateFailedError,
  landTask,
  type LandResult,
} from "../src/landing/land";

const tempRoots: string[] = [];

function tempRoot(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "alh-landing-land-"));
  tempRoots.push(dir);
  return dir;
}

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function writeFile(dir: string, rel: string, content: string): void {
  const file = path.join(dir, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function initRepo(root: string): { repo: string; base: string } {
  const repo = path.join(root, "repo");
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "landing-test");
  git(repo, "config", "user.email", "landing@test.invalid");
  git(repo, "config", "commit.gpgsign", "false");
  writeFile(repo, "base.txt", "base\n");
  git(repo, "add", "base.txt");
  git(repo, "commit", "-qm", "initial");
  return { repo, base: git(repo, "rev-parse", "HEAD") };
}

function addTaskWorktree(root: string, repo: string, branch: string, base: string): string {
  const worktree = path.join(root, branch);
  git(repo, "worktree", "add", "-q", "-b", branch, worktree, base);
  return worktree;
}

function mainState(repo: string): { head: string; branch: string; status: string } {
  return {
    head: git(repo, "rev-parse", "HEAD"),
    branch: git(repo, "symbolic-ref", "--short", "HEAD"),
    status: git(repo, "status", "--porcelain"),
  };
}

function integrationPath(root: string, projectId = "proj-1"): string {
  return path.join(root, "worktrees", projectId, "integration");
}

function refExists(repo: string, ref: string): boolean {
  return (
    spawnSync("git", ["show-ref", "--verify", "--quiet", ref], {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "ignore", "ignore"],
    }).status === 0
  );
}

function landParams(
  root: string,
  repo: string,
  overrides: Pick<
    Parameters<typeof landTask>[0],
    "baseCommit" | "verifiedTree" | "taskId" | "message"
  > &
    Partial<Parameters<typeof landTask>[0]>,
): Parameters<typeof landTask>[0] {
  const merged: Parameters<typeof landTask>[0] = {
    projectRoot: repo,
    storeRoot: path.join(root, "store"),
    worktreeRoot: path.join(root, "worktrees"),
    projectId: "proj-1",
    baseCommit: overrides.baseCommit,
    verifiedTree: overrides.verifiedTree,
    taskId: overrides.taskId,
    message: overrides.message,
  };
  if (overrides.postGate !== undefined) merged.postGate = overrides.postGate;
  if (overrides.runId !== undefined) merged.runId = overrides.runId;
  return merged;
}

function setupFirstTask(root: string): {
  repo: string;
  base: string;
  tree1: string;
  result1: LandResult;
  integration: string;
} {
  const { repo, base } = initRepo(root);
  const task1 = addTaskWorktree(root, repo, "task-1", base);
  writeFile(task1, "base.txt", "from task 1\n");
  const tree1 = gitTreeHash(task1);
  const result1 = landTask(
    landParams(root, repo, {
      baseCommit: base,
      verifiedTree: tree1,
      taskId: "task-1",
      message: "task 1",
    }),
  );
  return { repo, base, tree1, result1, integration: integrationPath(root) };
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    const repo = path.join(root, "repo");
    if (existsSync(path.join(repo, ".git"))) {
      const listed = spawnSync("git", ["worktree", "list", "--porcelain"], {
        cwd: repo,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      if (listed.status === 0) {
        for (const line of listed.stdout.split("\n")) {
          if (!line.startsWith("worktree ")) continue;
          const worktree = line.slice("worktree ".length).trim();
          if (path.resolve(worktree) === path.resolve(repo)) continue;
          spawnSync("git", ["worktree", "remove", "--force", worktree], {
            cwd: repo,
            encoding: "utf8",
            stdio: ["ignore", "ignore", "ignore"],
          });
        }
        spawnSync("git", ["worktree", "prune"], {
          cwd: repo,
          encoding: "utf8",
          stdio: ["ignore", "ignore", "ignore"],
        });
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});

describe("landTask", () => {
  test("fast-forwards the integration branch when its tip equals the base", () => {
    const root = tempRoot();
    const { repo, base } = initRepo(root);
    const task = addTaskWorktree(root, repo, "task-1", base);
    writeFile(task, "feature.txt", "hello\n");
    const tree = gitTreeHash(task);
    const before = mainState(repo);

    const result = landTask(
      landParams(root, repo, {
        baseCommit: base,
        verifiedTree: tree,
        taskId: "task-1",
        message: "add feature",
      }),
    );

    const integration = integrationPath(root);
    expect(result.integrationRef).toBe("refs/heads/alh/integration");
    expect(result.reusedGate).toBe(true);
    expect(result.postGate).toBeUndefined();
    expect(result.treeHash).toBe(tree);
    expect(result.landedCommit).toBe(git(integration, "rev-parse", "HEAD"));
    expect(git(integration, "rev-parse", "HEAD^{tree}")).toBe(tree);
    expect(git(repo, "rev-parse", "refs/heads/alh/integration")).toBe(result.landedCommit);
    expect(git(repo, "rev-parse", "refs/alh/landing/task-1")).toBe(result.landedCommit);
    expect(git(integration, "rev-list", "--parents", "-n", "1", "HEAD")).toBe(
      `${result.landedCommit} ${base}`,
    );
    expect(git(integration, "status", "--porcelain")).toBe("");
    expect(readFileSync(path.join(integration, "feature.txt"), "utf8")).toBe("hello\n");
    expect(mainState(repo)).toEqual(before);
    expect(existsSync(path.join(root, "store", "locks", "proj-1"))).toBe(false);
  });

  test("resolves symbolic and abbreviated baseCommit refs to full OIDs", () => {
    for (const kind of ["branch", "tag", "abbreviated"] as const) {
      const root = tempRoot();
      const { repo, base } = initRepo(root);
      git(repo, "tag", "base-tag", base);
      const task = addTaskWorktree(root, repo, "task-1", base);
      writeFile(task, "feature.txt", "hello\n");
      const tree = gitTreeHash(task);
      const ref =
        kind === "branch" ? "main" : kind === "tag" ? "base-tag" : base.slice(0, 12);

      const result = landTask(
        landParams(root, repo, {
          baseCommit: ref,
          verifiedTree: tree,
          taskId: "task-1",
          message: "add feature",
        }),
      );

      const integration = integrationPath(root);
      expect(result.baseCommit).toBe(base);
      expect(result.reusedGate).toBe(true);
      expect(result.treeHash).toBe(tree);
      expect(git(integration, "rev-list", "--parents", "-n", "1", "HEAD")).toBe(
        `${result.landedCommit} ${base}`,
      );
      expect(git(repo, "rev-parse", "refs/heads/alh/integration")).toBe(
        result.landedCommit,
      );
    }
  });

  test("rejects option-like, non-string, and unknown base commits before side effects", () => {
    const root = tempRoot();
    const { repo, base } = initRepo(root);
    const task = addTaskWorktree(root, repo, "task-1", base);
    writeFile(task, "feature.txt", "hello\n");
    const tree = gitTreeHash(task);
    const before = mainState(repo);
    const badBases: unknown[] = [
      "-n",
      "--help",
      "--output=/tmp/escaped",
      "",
      "   ",
      "not-a-commit",
      "0".repeat(40),
      "HEAD^{tree}",
      42,
      null,
      undefined,
    ];

    for (const bad of badBases) {
      expect(() =>
        landTask(
          landParams(root, repo, {
            baseCommit: bad as string,
            verifiedTree: tree,
            taskId: "task-1",
            message: "bad base",
          }),
        ),
      ).toThrow(/baseCommit/i);
      expect(existsSync(integrationPath(root))).toBe(false);
      expect(existsSync(path.join(root, "store", "locks", "proj-1"))).toBe(false);
      expect(refExists(repo, "refs/heads/alh/integration")).toBe(false);
    }
    expect(mainState(repo)).toEqual(before);
  });

  test("merges a second task and re-gates when the merge changes the tree", () => {
    const root = tempRoot();
    const { repo, base, result1, integration } = setupFirstTask(root);
    const task2 = addTaskWorktree(root, repo, "task-2", base);
    writeFile(task2, "second.txt", "two\n");
    const tree2 = gitTreeHash(task2);
    const before = mainState(repo);

    const result = landTask(
      landParams(root, repo, {
        baseCommit: base,
        verifiedTree: tree2,
        taskId: "task-2",
        message: "second task",
        runId: "run-1",
        postGate: {
          command: ["sh", "-c", "pwd; echo post-gate-ok"],
          commandId: "test.post",
        },
      }),
    );

    expect(result.reusedGate).toBe(false);
    expect(result.postGate).toBeDefined();
    const postGate = result.postGate;
    if (postGate === undefined) throw new Error("expected postGate details");
    expect(postGate.commandId).toBe("test.post");
    expect(postGate.result).toBe("pass");
    expect(postGate.treeHash).toBe(result.treeHash);
    expect(postGate.treeHash).not.toBe(tree2);
    expect(postGate.treeHash).toBe(git(integration, "rev-parse", "HEAD^{tree}"));
    expect(git(integration, "rev-parse", "HEAD")).toBe(result.landedCommit);
    expect(git(repo, "rev-parse", "refs/heads/alh/integration")).toBe(result.landedCommit);

    const parents = git(repo, "rev-list", "--parents", "-n", "1", result.landedCommit)
      .split(" ")
      .slice(1);
    const taskCommit = git(repo, "rev-parse", "refs/alh/landing/task-2");
    expect(parents).toEqual([result1.landedCommit, taskCommit]);

    expect(existsSync(postGate.logPath)).toBe(true);
    expect(existsSync(postGate.sealPath)).toBe(true);
    const log = readFileSync(postGate.logPath, "utf8");
    expect(log).toContain(realpathSync(integration));
    expect(log).toContain("post-gate-ok");
    const seal = JSON.parse(readFileSync(postGate.sealPath, "utf8")) as {
      command_id: string;
      result: string;
      tree_hash: string;
    };
    expect(seal.command_id).toBe("test.post");
    expect(seal.result).toBe("pass");
    expect(seal.tree_hash).toBe(result.treeHash);
    expect(postGate.logRef).toMatch(/^artifact:\/\/sha256\/[0-9a-f]{64}$/);
    expect(postGate.sealRef).toMatch(/^artifact:\/\/sha256\/[0-9a-f]{64}$/);
    const artifactStore = ArtifactStore.open(path.join(root, "store"));
    const logStat = artifactStore.stat(postGate.logRef);
    expect(logStat.kind).toBe("log");
    expect(logStat.producer).toBe("alh-land");
    expect(logStat.task_id).toBe("task-2");
    expect(logStat.run_id).toBe("run-1");
    expect(Buffer.from(artifactStore.get(postGate.logRef)).toString("utf8")).toBe(log);
    const sealStat = artifactStore.stat(postGate.sealRef);
    expect(sealStat.kind).toBe("evidence");
    expect(sealStat.producer).toBe("alh-land");
    expect(sealStat.task_id).toBe("task-2");
    expect(sealStat.run_id).toBe("run-1");
    expect(Buffer.from(artifactStore.get(postGate.sealRef)).toString("utf8")).toBe(
      readFileSync(postGate.sealPath, "utf8"),
    );
    const gateRef = `refs/alh/gates/${result.treeHash}`;
    expect(git(repo, "show-ref", "--verify", gateRef)).toBe(`${result.treeHash} ${gateRef}`);
    expect(readFileSync(path.join(integration, "base.txt"), "utf8")).toBe("from task 1\n");
    expect(readFileSync(path.join(integration, "second.txt"), "utf8")).toBe("two\n");
    expect(mainState(repo)).toEqual(before);
    expect(existsSync(path.join(root, "store", "locks", "proj-1"))).toBe(false);
  });

  test("aborts a tree-changing merge when no post-gate is provided", () => {
    const root = tempRoot();
    const { repo, base, tree1, result1, integration } = setupFirstTask(root);
    const task2 = addTaskWorktree(root, repo, "task-2", base);
    writeFile(task2, "second.txt", "two\n");
    const tree2 = gitTreeHash(task2);
    const before = mainState(repo);

    expect(() =>
      landTask(
        landParams(root, repo, {
          baseCommit: base,
          verifiedTree: tree2,
          taskId: "task-2",
          message: "second task",
        }),
      ),
    ).toThrow(/post-gate/i);

    expect(git(repo, "rev-parse", "refs/heads/alh/integration")).toBe(result1.landedCommit);
    expect(git(integration, "rev-parse", "HEAD")).toBe(result1.landedCommit);
    expect(git(integration, "rev-parse", "HEAD^{tree}")).toBe(tree1);
    expect(git(integration, "status", "--porcelain")).toBe("");
    expect(refExists(repo, "refs/alh/landing/task-2")).toBe(false);
    expect(mainState(repo)).toEqual(before);
    expect(existsSync(path.join(root, "store", "locks", "proj-1"))).toBe(false);
  });

  test("rolls back the merge when the post-gate fails", () => {
    const root = tempRoot();
    const { repo, base, tree1, result1, integration } = setupFirstTask(root);
    const task2 = addTaskWorktree(root, repo, "task-2", base);
    writeFile(task2, "second.txt", "two\n");
    const tree2 = gitTreeHash(task2);
    const before = mainState(repo);

    let caught: unknown;
    try {
      landTask(
        landParams(root, repo, {
          baseCommit: base,
          verifiedTree: tree2,
          taskId: "task-2",
          message: "second task",
          postGate: {
            command: ["sh", "-c", "echo post-gate-boom; exit 7"],
            commandId: "test.post",
          },
        }),
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(PostGateFailedError);
    const failed = caught as PostGateFailedError;
    expect(failed.outcome).toBe("fail");
    expect(failed.logPath).toContain("post-gate");
    expect(existsSync(failed.logPath)).toBe(true);
    expect(readFileSync(failed.logPath, "utf8")).toContain("post-gate-boom");
    expect(failed.message).toContain(failed.logPath);
    expect(failed.message).toMatch(/seal/i);

    expect(git(repo, "rev-parse", "refs/heads/alh/integration")).toBe(result1.landedCommit);
    expect(git(integration, "rev-parse", "HEAD")).toBe(result1.landedCommit);
    expect(git(integration, "rev-parse", "HEAD^{tree}")).toBe(tree1);
    expect(git(integration, "status", "--porcelain")).toBe("");
    expect(existsSync(path.join(integration, "second.txt"))).toBe(false);
    expect(refExists(repo, "refs/alh/landing/task-2")).toBe(false);
    expect(mainState(repo)).toEqual(before);
    expect(existsSync(path.join(root, "store", "locks", "proj-1"))).toBe(false);
  });

  test("rolls back and reports invalid when the post-gate changes the tree", () => {
    const root = tempRoot();
    const { repo, base, result1, integration } = setupFirstTask(root);
    const task2 = addTaskWorktree(root, repo, "task-2", base);
    writeFile(task2, "second.txt", "two\n");
    const tree2 = gitTreeHash(task2);
    const before = mainState(repo);

    let caught: unknown;
    try {
      landTask(
        landParams(root, repo, {
          baseCommit: base,
          verifiedTree: tree2,
          taskId: "task-2",
          message: "second task",
          postGate: {
            command: ["sh", "-c", "echo stray > stray.txt"],
            commandId: "test.post",
          },
        }),
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(PostGateFailedError);
    const failed = caught as PostGateFailedError;
    expect(failed.outcome).toBe("invalid");
    expect(existsSync(failed.logPath)).toBe(true);

    expect(git(repo, "rev-parse", "refs/heads/alh/integration")).toBe(result1.landedCommit);
    expect(git(integration, "rev-parse", "HEAD")).toBe(result1.landedCommit);
    expect(git(integration, "status", "--porcelain")).toBe("");
    expect(existsSync(path.join(integration, "stray.txt"))).toBe(false);
    expect(refExists(repo, "refs/alh/landing/task-2")).toBe(false);
    expect(mainState(repo)).toEqual(before);
    expect(existsSync(path.join(root, "store", "locks", "proj-1"))).toBe(false);
  });

  test("aborts a conflicting merge and leaves the integration tip unchanged", () => {
    const root = tempRoot();
    const { repo, base, tree1, result1, integration } = setupFirstTask(root);
    const task2 = addTaskWorktree(root, repo, "task-2", base);
    writeFile(task2, "base.txt", "from task 2\n");
    const tree2 = gitTreeHash(task2);
    const before = mainState(repo);

    let caught: unknown;
    try {
      landTask(
        landParams(root, repo, {
          baseCommit: base,
          verifiedTree: tree2,
          taskId: "task-2",
          message: "second task",
          postGate: {
            command: ["sh", "-c", "true"],
            commandId: "test.post",
          },
        }),
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(LandingConflictError);
    expect(git(repo, "rev-parse", "refs/heads/alh/integration")).toBe(result1.landedCommit);
    expect(git(integration, "rev-parse", "HEAD")).toBe(result1.landedCommit);
    expect(git(integration, "rev-parse", "HEAD^{tree}")).toBe(tree1);
    expect(git(integration, "status", "--porcelain")).toBe("");
    expect(readFileSync(path.join(integration, "base.txt"), "utf8")).toBe("from task 1\n");
    expect(refExists(repo, "refs/alh/landing/task-2")).toBe(false);
    expect(mainState(repo)).toEqual(before);
    expect(existsSync(path.join(root, "store", "locks", "proj-1"))).toBe(false);
  });

  test("fails closed when the integration worktree is not clean", () => {
    const root = tempRoot();
    const { repo, base, result1, integration } = setupFirstTask(root);
    const before = mainState(repo);
    writeFile(integration, "dirty.txt", "untracked\n");
    const task2 = addTaskWorktree(root, repo, "task-2", base);
    writeFile(task2, "second.txt", "two\n");
    const tree2 = gitTreeHash(task2);

    expect(() =>
      landTask(
        landParams(root, repo, {
          baseCommit: base,
          verifiedTree: tree2,
          taskId: "task-2",
          message: "second task",
        }),
      ),
    ).toThrow(/clean/i);

    expect(git(repo, "rev-parse", "refs/heads/alh/integration")).toBe(result1.landedCommit);
    expect(git(integration, "rev-parse", "HEAD")).toBe(result1.landedCommit);
    expect(mainState(repo)).toEqual(before);
    expect(existsSync(path.join(root, "store", "locks", "proj-1"))).toBe(false);
  });

  test("fails closed when the integration path is not a worktree of the project", () => {
    const root = tempRoot();
    const { repo, base } = initRepo(root);
    const fake = integrationPath(root);
    mkdirSync(fake, { recursive: true });
    writeFile(fake, "note.txt", "not a worktree\n");
    const before = mainState(repo);
    const task = addTaskWorktree(root, repo, "task-1", base);
    writeFile(task, "feature.txt", "hello\n");
    const tree = gitTreeHash(task);

    expect(() =>
      landTask(
        landParams(root, repo, {
          baseCommit: base,
          verifiedTree: tree,
          taskId: "task-1",
          message: "add feature",
        }),
      ),
    ).toThrow(/worktree/i);

    expect(mainState(repo)).toEqual(before);
    expect(existsSync(path.join(root, "store", "locks", "proj-1"))).toBe(false);
  });

  test("rejects invalid task ids before any git or store mutation", () => {
    const root = tempRoot();
    const { repo, base } = initRepo(root);
    const task = addTaskWorktree(root, repo, "task-1", base);
    writeFile(task, "feature.txt", "hello\n");
    const tree = gitTreeHash(task);
    const before = mainState(repo);

    for (const taskId of [
      "../escape",
      "a/b",
      ".hidden",
      "-dash",
      "_under",
      "",
      "a".repeat(65),
    ]) {
      expect(() =>
        landTask(
          landParams(root, repo, {
            baseCommit: base,
            verifiedTree: tree,
            taskId,
            message: "bad task",
          }),
        ),
      ).toThrow(/task id/i);
      expect(existsSync(integrationPath(root))).toBe(false);
      expect(existsSync(path.join(root, "store", "locks", "proj-1"))).toBe(false);
      expect(existsSync(path.join(root, "escape"))).toBe(false);
      expect(refExists(repo, "refs/heads/alh/integration")).toBe(false);
    }
    expect(mainState(repo)).toEqual(before);
  });

  test("uses unique post-gate paths and keeps the landing ref unchanged on failure", () => {
    const root = tempRoot();
    const { repo, base, result1, integration } = setupFirstTask(root);
    const task2 = addTaskWorktree(root, repo, "task-0", base);
    writeFile(task2, "second.txt", "two\n");
    const tree2 = gitTreeHash(task2);
    const before = mainState(repo);

    let caught: unknown;
    try {
      landTask(
        landParams(root, repo, {
          baseCommit: base,
          verifiedTree: tree2,
          taskId: "task-1",
          message: "retry task 1",
          runId: "run-1",
          postGate: {
            command: ["sh", "-c", "echo first-post-gate-boom; exit 4"],
            commandId: "test.post",
          },
        }),
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PostGateFailedError);
    const firstLogPath = (caught as PostGateFailedError).logPath;
    expect(existsSync(firstLogPath)).toBe(true);
    expect(readFileSync(firstLogPath, "utf8")).toContain("first-post-gate-boom");
    expect(git(repo, "rev-parse", "refs/alh/landing/task-1")).toBe(result1.landedCommit);
    expect(git(repo, "rev-parse", "refs/heads/alh/integration")).toBe(result1.landedCommit);
    expect(git(integration, "rev-parse", "HEAD")).toBe(result1.landedCommit);
    expect(mainState(repo)).toEqual(before);

    const result = landTask(
      landParams(root, repo, {
        baseCommit: base,
        verifiedTree: tree2,
        taskId: "task-1",
        message: "retry task 1",
        runId: "run-1",
        postGate: {
          command: ["sh", "-c", "echo second-post-gate-ok"],
          commandId: "test.post",
        },
      }),
    );
    const postGate = result.postGate;
    if (postGate === undefined) throw new Error("expected postGate details");
    expect(postGate.logPath).not.toBe(firstLogPath);
    expect(path.dirname(postGate.logPath)).not.toBe(path.dirname(firstLogPath));
    expect(existsSync(firstLogPath)).toBe(true);
    expect(readFileSync(firstLogPath, "utf8")).toContain("first-post-gate-boom");
    expect(readFileSync(postGate.logPath, "utf8")).toContain("second-post-gate-ok");
    const landedTaskCommit = git(repo, "rev-parse", `${result.landedCommit}^2`);
    expect(landedTaskCommit).not.toBe(result1.landedCommit);
    expect(git(repo, "rev-parse", "refs/alh/landing/task-1")).toBe(landedTaskCommit);
    const artifactStore = ArtifactStore.open(path.join(root, "store"));
    expect(artifactStore.has(postGate.logRef)).toBe(true);
    expect(artifactStore.has(postGate.sealRef)).toBe(true);
  });

  test("rolls back the integration merge when post-gate artifact persistence fails", () => {
    const root = tempRoot();
    const { repo, base, result1, integration } = setupFirstTask(root);
    const task2 = addTaskWorktree(root, repo, "task-2", base);
    writeFile(task2, "second.txt", "two\n");
    const tree2 = gitTreeHash(task2);
    const before = mainState(repo);

    const spy = spyOn(ArtifactStore.prototype, "putFile").mockImplementation(() => {
      throw new Error("artifact store unavailable");
    });
    try {
      expect(() =>
        landTask(
          landParams(root, repo, {
            baseCommit: base,
            verifiedTree: tree2,
            taskId: "task-2",
            message: "second task",
            runId: "run-1",
            postGate: {
              command: ["sh", "-c", "true"],
              commandId: "test.post",
            },
          }),
        ),
      ).toThrow(/artifact store unavailable/i);
    } finally {
      spy.mockRestore();
    }

    expect(git(repo, "rev-parse", "refs/heads/alh/integration")).toBe(result1.landedCommit);
    expect(git(integration, "rev-parse", "HEAD")).toBe(result1.landedCommit);
    expect(git(integration, "status", "--porcelain")).toBe("");
    expect(refExists(repo, "refs/alh/landing/task-2")).toBe(false);
    expect(mainState(repo)).toEqual(before);
    expect(existsSync(path.join(root, "store", "locks", "proj-1"))).toBe(false);
  });
});
