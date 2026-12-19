import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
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
import { ArtifactStore } from "../src/artifacts/store";
import {
  PublishConflictError,
  PublishError,
  publish,
} from "../src/landing/publish";

const tempRoots: string[] = [];
let authorCounter = 0;
let checkedOutCounter = 0;

function tempRoot(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "alh-landing-publish-"));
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

function spawnGit(dir: string, ...args: string[]) {
  return spawnSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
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
  git(repo, "config", "user.name", "publish-test");
  git(repo, "config", "user.email", "publish@test.invalid");
  git(repo, "config", "commit.gpgsign", "false");
  writeFile(repo, "base.txt", "base\n");
  git(repo, "add", "base.txt");
  git(repo, "commit", "-qm", "initial");
  return { repo, base: git(repo, "rev-parse", "HEAD") };
}

/** Commit files in a throwaway linked worktree, then remove the worktree. */
function commitInLinkedWorktree(input: {
  root: string;
  repo: string;
  branch: string;
  files: Record<string, string>;
  message: string;
  parent?: string;
  existingBranch?: boolean;
}): string {
  const worktree = path.join(input.root, `author-${++authorCounter}`);
  if (input.existingBranch === true) {
    git(input.repo, "worktree", "add", "-q", worktree, input.branch);
  } else {
    git(
      input.repo,
      "worktree",
      "add",
      "-q",
      "-b",
      input.branch,
      worktree,
      input.parent ?? "HEAD",
    );
  }
  for (const [rel, content] of Object.entries(input.files)) {
    writeFile(worktree, rel, content);
  }
  git(worktree, "add", "-A");
  git(worktree, "commit", "-qm", input.message);
  const sha = git(worktree, "rev-parse", "HEAD");
  git(input.repo, "worktree", "remove", "--force", worktree);
  return sha;
}

function addCheckedOutWorktree(
  root: string,
  repo: string,
  branch: string,
  at: string,
): string {
  const worktree = path.join(root, `wt-${++checkedOutCounter}-${branch.replace(/\//g, "-")}`);
  git(repo, "worktree", "add", "-q", "-b", branch, worktree, at);
  return worktree;
}

function mainState(repo: string): { head: string; branch: string; status: string } {
  return {
    head: git(repo, "rev-parse", "HEAD"),
    branch: git(repo, "symbolic-ref", "--short", "HEAD"),
    status: git(repo, "status", "--porcelain"),
  };
}

function worktreeState(worktree: string): { head: string; branch: string; status: string } {
  return {
    head: git(worktree, "rev-parse", "HEAD"),
    branch: git(worktree, "symbolic-ref", "--short", "HEAD"),
    status: git(worktree, "status", "--porcelain"),
  };
}

function publishInput(
  root: string,
  repo: string,
  overrides: Partial<Parameters<typeof publish>[0]> & { landedCommit: string },
): Parameters<typeof publish>[0] {
  const merged: Parameters<typeof publish>[0] = {
    projectRoot: repo,
    storeRoot: path.join(root, "store"),
    worktreeRoot: path.join(root, "worktrees"),
    projectId: "proj-1",
    targetBranch: "release",
    landedCommit: overrides.landedCommit,
  };
  if (overrides.targetBranch !== undefined) merged.targetBranch = overrides.targetBranch;
  if (overrides.projectId !== undefined) merged.projectId = overrides.projectId;
  if (overrides.postGate !== undefined) merged.postGate = overrides.postGate;
  if (overrides.runId !== undefined) merged.runId = overrides.runId;
  return merged;
}

function captureError(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected function to throw");
}

function disposableArtifacts(
  root: string,
  repo: string,
): {
  worktreeDirs: string[];
  tempBranches: string[];
  publishWorktrees: string[];
} {
  const projectWorktrees = path.join(root, "worktrees", "proj-1");
  const worktreeDirs = existsSync(projectWorktrees)
    ? readdirSync(projectWorktrees).filter((name) => name.startsWith("publish-"))
    : [];
  const tempBranches = git(
    repo,
    "for-each-ref",
    "--format=%(refname:short)",
    "refs/heads/alh/publish-",
  )
    .split("\n")
    .filter((line) => line !== "");
  const publishWorktrees: string[] = [];
  const listed = spawnGit(repo, "worktree", "list", "--porcelain");
  if (listed.status === 0) {
    for (const line of listed.stdout.split("\n")) {
      if (!line.startsWith("worktree ")) continue;
      const wt = line.slice("worktree ".length).trim();
      if (
        path.basename(path.dirname(wt)) === "proj-1" &&
        path.basename(wt).startsWith("publish-")
      ) {
        publishWorktrees.push(wt);
      }
    }
  }
  return { worktreeDirs, tempBranches, publishWorktrees };
}

function lockHeld(root: string, projectId = "proj-1"): boolean {
  return existsSync(path.join(root, "store", "locks", projectId));
}

function setupDiverged(root: string): {
  repo: string;
  base: string;
  releaseTip: string;
  landedCommit: string;
  before: { head: string; branch: string; status: string };
} {
  const { repo, base } = initRepo(root);
  git(repo, "branch", "release", base);
  const releaseTip = commitInLinkedWorktree({
    root,
    repo,
    branch: "release",
    existingBranch: true,
    files: { "release.txt": "release\n" },
    message: "release work",
  });
  const landedCommit = commitInLinkedWorktree({
    root,
    repo,
    branch: "alh/integration",
    parent: base,
    files: { "landed.txt": "landed\n" },
    message: "landed work",
  });
  return { repo, base, releaseTip, landedCommit, before: mainState(repo) };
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

const NO_DISPOSABLES: {
  worktreeDirs: string[];
  tempBranches: string[];
  publishWorktrees: string[];
} = {
  worktreeDirs: [],
  tempBranches: [],
  publishWorktrees: [],
};

describe("publish", () => {
  test("fast-forwards an unchecked-out target with CAS update-ref", () => {
    const root = tempRoot();
    const { repo, base } = initRepo(root);
    git(repo, "branch", "release", base);
    const landedCommit = commitInLinkedWorktree({
      root,
      repo,
      branch: "alh/integration",
      parent: base,
      files: { "landed.txt": "landed\n" },
      message: "landed work",
    });
    const before = mainState(repo);

    const result = publish(publishInput(root, repo, { landedCommit }));

    expect(result).toEqual({
      targetBranch: "release",
      targetRef: "refs/heads/release",
      publishedCommit: landedCommit,
      previousTip: base,
      method: "update-ref",
    });
    expect(result.postGate).toBeUndefined();
    expect(git(repo, "rev-parse", "refs/heads/release")).toBe(landedCommit);
    expect(mainState(repo)).toEqual(before);
    expect(disposableArtifacts(root, repo)).toEqual(NO_DISPOSABLES);
    expect(lockHeld(root)).toBe(false);
  });

  test("merges a diverged unchecked-out target in a disposable worktree with a passing post-gate", () => {
    const root = tempRoot();
    const { repo, releaseTip, landedCommit, before } = setupDiverged(root);

    const result = publish(
      publishInput(root, repo, {
        landedCommit,
        runId: "run-1",
        postGate: {
          command: [
            "sh",
            "-c",
            "test -f release.txt && test -f landed.txt && echo publish-gate-ok",
          ],
          commandId: "test.publish",
        },
      }),
    );

    expect(result.targetBranch).toBe("release");
    expect(result.targetRef).toBe("refs/heads/release");
    expect(result.method).toBe("merge");
    expect(result.previousTip).toBe(releaseTip);
    expect(result.publishedCommit).not.toBe(releaseTip);
    expect(result.publishedCommit).not.toBe(landedCommit);
    expect(git(repo, "rev-parse", "refs/heads/release")).toBe(result.publishedCommit);

    const parents = git(repo, "rev-list", "--parents", "-n", "1", result.publishedCommit)
      .split(" ")
      .slice(1);
    expect(parents).toEqual([releaseTip, landedCommit]);
    expect(git(repo, "show", `${result.publishedCommit}:release.txt`)).toBe("release");
    expect(git(repo, "show", `${result.publishedCommit}:landed.txt`)).toBe("landed");

    const tree = git(repo, "rev-parse", `${result.publishedCommit}^{tree}`);
    const postGate = result.postGate;
    if (postGate === undefined) throw new Error("expected postGate details");
    expect(postGate.commandId).toBe("test.publish");
    expect(postGate.result).toBe("pass");
    expect(postGate.treeHash).toBe(tree);
    expect(existsSync(postGate.logPath)).toBe(true);
    expect(existsSync(postGate.sealPath)).toBe(true);
    expect(readFileSync(postGate.logPath, "utf8")).toContain("publish-gate-ok");
    const seal = JSON.parse(readFileSync(postGate.sealPath, "utf8")) as {
      command_id: string;
      result: string;
      tree_hash: string;
    };
    expect(seal.command_id).toBe("test.publish");
    expect(seal.result).toBe("pass");
    expect(seal.tree_hash).toBe(tree);
    expect(postGate.logRef).toMatch(/^artifact:\/\/sha256\/[0-9a-f]{64}$/);
    expect(postGate.sealRef).toMatch(/^artifact:\/\/sha256\/[0-9a-f]{64}$/);
    const artifactStore = ArtifactStore.open(path.join(root, "store"));
    const logStat = artifactStore.stat(postGate.logRef);
    expect(logStat.kind).toBe("log");
    expect(logStat.producer).toBe("alh-publish");
    expect(logStat.run_id).toBe("run-1");
    expect(Buffer.from(artifactStore.get(postGate.logRef)).toString("utf8")).toBe(
      readFileSync(postGate.logPath, "utf8"),
    );
    const sealStat = artifactStore.stat(postGate.sealRef);
    expect(sealStat.kind).toBe("evidence");
    expect(sealStat.producer).toBe("alh-publish");
    expect(sealStat.run_id).toBe("run-1");
    expect(Buffer.from(artifactStore.get(postGate.sealRef)).toString("utf8")).toBe(
      readFileSync(postGate.sealPath, "utf8"),
    );

    expect(mainState(repo)).toEqual(before);
    expect(disposableArtifacts(root, repo)).toEqual(NO_DISPOSABLES);
    expect(lockHeld(root)).toBe(false);
  });

  test("leaves a diverged target unchanged and cleans up when the post-gate fails", () => {
    const root = tempRoot();
    const { repo, releaseTip, landedCommit, before } = setupDiverged(root);

    const error = captureError(() =>
      publish(
        publishInput(root, repo, {
          landedCommit,
          postGate: {
            command: ["sh", "-c", "echo publish-gate-boom; exit 9"],
            commandId: "test.publish",
          },
        }),
      ),
    );

    expect(error).toBeInstanceOf(PublishError);
    expect(error).not.toBeInstanceOf(PublishConflictError);
    const message = (error as Error).message;
    expect(message).toMatch(/post-gate/i);
    expect(message).toMatch(/fail/i);
    expect(message).toContain("post-gate.log");
    expect(message).toContain("post-gate.seal.json");
    const logMatch = message.match(/log=(\S+)/);
    const sealMatch = message.match(/seal=(\S+)/);
    expect(logMatch).not.toBeNull();
    expect(sealMatch).not.toBeNull();
    if (logMatch === null || sealMatch === null) throw new Error("missing log/seal paths");
    const logPath = logMatch[1]!;
    const sealPath = sealMatch[1]!;
    expect(existsSync(logPath)).toBe(true);
    expect(readFileSync(logPath, "utf8")).toContain("publish-gate-boom");
    const seal = JSON.parse(readFileSync(sealPath, "utf8")) as {
      command_id: string;
      result: string;
    };
    expect(seal.command_id).toBe("test.publish");
    expect(seal.result).toBe("fail");

    expect(git(repo, "rev-parse", "refs/heads/release")).toBe(releaseTip);
    expect(mainState(repo)).toEqual(before);
    expect(disposableArtifacts(root, repo)).toEqual(NO_DISPOSABLES);
    expect(lockHeld(root)).toBe(false);
  });

  test("leaves a diverged target unchanged and cleans up when the post-gate invalidates the tree", () => {
    const root = tempRoot();
    const { repo, releaseTip, landedCommit, before } = setupDiverged(root);

    const error = captureError(() =>
      publish(
        publishInput(root, repo, {
          landedCommit,
          postGate: {
            command: ["sh", "-c", "echo stray > stray.txt"],
            commandId: "test.publish",
          },
        }),
      ),
    );

    expect(error).toBeInstanceOf(PublishError);
    const message = (error as Error).message;
    expect(message).toMatch(/invalid/i);
    expect(message).toContain("post-gate.log");
    expect(message).toContain("post-gate.seal.json");

    expect(git(repo, "rev-parse", "refs/heads/release")).toBe(releaseTip);
    expect(mainState(repo)).toEqual(before);
    expect(disposableArtifacts(root, repo)).toEqual(NO_DISPOSABLES);
    expect(lockHeld(root)).toBe(false);
  });

  test("refuses to merge a diverged target without a post-gate", () => {
    const root = tempRoot();
    const { repo, releaseTip, landedCommit, before } = setupDiverged(root);

    const error = captureError(() =>
      publish(publishInput(root, repo, { landedCommit })),
    );

    expect(error).toBeInstanceOf(PublishError);
    expect((error as Error).message).toMatch(/post-gate/i);
    expect(git(repo, "rev-parse", "refs/heads/release")).toBe(releaseTip);
    expect(mainState(repo)).toEqual(before);
    expect(disposableArtifacts(root, repo)).toEqual(NO_DISPOSABLES);
    expect(lockHeld(root)).toBe(false);
  });

  test("aborts a conflicting merge and cleans up with the target unchanged", () => {
    const root = tempRoot();
    const { repo, base } = initRepo(root);
    git(repo, "branch", "release", base);
    const releaseTip = commitInLinkedWorktree({
      root,
      repo,
      branch: "release",
      existingBranch: true,
      files: { "base.txt": "release side\n" },
      message: "release edits base",
    });
    const landedCommit = commitInLinkedWorktree({
      root,
      repo,
      branch: "alh/integration",
      parent: base,
      files: { "base.txt": "landed side\n" },
      message: "landed edits base",
    });
    const before = mainState(repo);

    const error = captureError(() =>
      publish(
        publishInput(root, repo, {
          landedCommit,
          postGate: {
            command: ["sh", "-c", "true"],
            commandId: "test.publish",
          },
        }),
      ),
    );

    expect(error).toBeInstanceOf(PublishConflictError);
    expect(error).toBeInstanceOf(PublishError);
    expect((error as Error).message).toMatch(/conflict/i);
    expect(git(repo, "rev-parse", "refs/heads/release")).toBe(releaseTip);
    expect(mainState(repo)).toEqual(before);
    expect(disposableArtifacts(root, repo)).toEqual(NO_DISPOSABLES);
    expect(lockHeld(root)).toBe(false);
  });

  test("fast-forwards a checked-out clean target with ff-merge", () => {
    const root = tempRoot();
    const { repo, base } = initRepo(root);
    const releaseWorktree = addCheckedOutWorktree(root, repo, "release", base);
    const landedCommit = commitInLinkedWorktree({
      root,
      repo,
      branch: "alh/integration",
      parent: base,
      files: { "landed.txt": "landed\n" },
      message: "landed work",
    });
    const beforeMain = mainState(repo);

    const result = publish(publishInput(root, repo, { landedCommit }));

    expect(result).toEqual({
      targetBranch: "release",
      targetRef: "refs/heads/release",
      publishedCommit: landedCommit,
      previousTip: base,
      method: "ff-merge",
    });
    expect(result.postGate).toBeUndefined();
    expect(git(repo, "rev-parse", "refs/heads/release")).toBe(landedCommit);
    expect(worktreeState(releaseWorktree)).toEqual({
      head: landedCommit,
      branch: "release",
      status: "",
    });
    expect(readFileSync(path.join(releaseWorktree, "landed.txt"), "utf8")).toBe("landed\n");
    expect(mainState(repo)).toEqual(beforeMain);
    expect(disposableArtifacts(root, repo)).toEqual(NO_DISPOSABLES);
    expect(lockHeld(root)).toBe(false);
  });

  test("refuses a diverged checked-out target without touching it, even with a post-gate", () => {
    const root = tempRoot();
    const { repo, base } = initRepo(root);
    const releaseWorktree = addCheckedOutWorktree(root, repo, "release", base);
    writeFile(releaseWorktree, "release.txt", "release\n");
    git(releaseWorktree, "add", "-A");
    git(releaseWorktree, "commit", "-qm", "release work");
    const releaseTip = git(releaseWorktree, "rev-parse", "HEAD");
    const landedCommit = commitInLinkedWorktree({
      root,
      repo,
      branch: "alh/integration",
      parent: base,
      files: { "landed.txt": "landed\n" },
      message: "landed work",
    });
    const beforeMain = mainState(repo);
    const beforeRelease = worktreeState(releaseWorktree);

    const error = captureError(() =>
      publish(
        publishInput(root, repo, {
          landedCommit,
          postGate: {
            command: ["sh", "-c", "true"],
            commandId: "test.publish",
          },
        }),
      ),
    );

    expect(error).toBeInstanceOf(PublishError);
    expect((error as Error).message).toMatch(/manual/i);
    expect(git(repo, "rev-parse", "refs/heads/release")).toBe(releaseTip);
    expect(worktreeState(releaseWorktree)).toEqual(beforeRelease);
    expect(readFileSync(path.join(releaseWorktree, "release.txt"), "utf8")).toBe("release\n");
    expect(existsSync(path.join(releaseWorktree, "landed.txt"))).toBe(false);
    expect(mainState(repo)).toEqual(beforeMain);
    expect(disposableArtifacts(root, repo)).toEqual(NO_DISPOSABLES);
    expect(lockHeld(root)).toBe(false);
  });

  test("refuses a dirty checked-out target without touching it", () => {
    const root = tempRoot();
    const { repo, base } = initRepo(root);
    const releaseWorktree = addCheckedOutWorktree(root, repo, "release", base);
    const landedCommit = commitInLinkedWorktree({
      root,
      repo,
      branch: "alh/integration",
      parent: base,
      files: { "landed.txt": "landed\n" },
      message: "landed work",
    });
    const beforeMain = mainState(repo);
    writeFile(releaseWorktree, "base.txt", "dirty\n");
    const beforeRelease = worktreeState(releaseWorktree);
    expect(beforeRelease.status).not.toBe("");

    const error = captureError(() =>
      publish(publishInput(root, repo, { landedCommit })),
    );

    expect(error).toBeInstanceOf(PublishError);
    expect((error as Error).message).toMatch(/clean/i);
    expect(git(repo, "rev-parse", "refs/heads/release")).toBe(base);
    expect(worktreeState(releaseWorktree)).toEqual(beforeRelease);
    expect(readFileSync(path.join(releaseWorktree, "base.txt"), "utf8")).toBe("dirty\n");
    expect(mainState(repo)).toEqual(beforeMain);
    expect(disposableArtifacts(root, repo)).toEqual(NO_DISPOSABLES);
    expect(lockHeld(root)).toBe(false);
  });

  test("rejects invalid publish inputs with PublishError", () => {
    const root = tempRoot();
    const { repo, base } = initRepo(root);
    git(repo, "branch", "release", base);
    const before = mainState(repo);
    const treeHash = git(repo, "rev-parse", "HEAD^{tree}");
    const missingCommit = "0".repeat(40);

    expect(
      captureError(() =>
        publish(publishInput(root, repo, { landedCommit: base, targetBranch: "" })),
      ),
    ).toBeInstanceOf(PublishError);
    const integrationError = captureError(() =>
      publish(
        publishInput(root, repo, {
          landedCommit: base,
          targetBranch: "alh/integration",
        }),
      ),
    );
    expect(integrationError).toBeInstanceOf(PublishError);
    expect((integrationError as Error).message).toMatch(/refusing.*integration/i);
    expect(
      captureError(() =>
        publish(
          publishInput(root, repo, {
            landedCommit: base,
            targetBranch: "does-not-exist",
          }),
        ),
      ),
    ).toBeInstanceOf(PublishError);
    expect(
      captureError(() =>
        publish(publishInput(root, repo, { landedCommit: missingCommit })),
      ),
    ).toBeInstanceOf(PublishError);
    expect(
      captureError(() =>
        publish(publishInput(root, repo, { landedCommit: treeHash })),
      ),
    ).toBeInstanceOf(PublishError);

    expect(mainState(repo)).toEqual(before);
    expect(git(repo, "rev-parse", "refs/heads/release")).toBe(base);
    expect(disposableArtifacts(root, repo)).toEqual(NO_DISPOSABLES);
    expect(lockHeld(root)).toBe(false);
  });

  test("rejects a commit that is not reachable from alh/integration", () => {
    const root = tempRoot();
    const { repo, base } = initRepo(root);
    git(repo, "branch", "release", base);
    const sideCommit = commitInLinkedWorktree({
      root,
      repo,
      branch: "side",
      parent: base,
      files: { "side.txt": "side\n" },
      message: "side work",
    });
    const before = mainState(repo);

    const error = captureError(() =>
      publish(publishInput(root, repo, { landedCommit: sideCommit })),
    );

    expect(error).toBeInstanceOf(PublishError);
    expect((error as Error).message).toMatch(/integration|reachable|ancestor/i);
    expect(git(repo, "rev-parse", "refs/heads/release")).toBe(base);
    expect(mainState(repo)).toEqual(before);
    expect(disposableArtifacts(root, repo)).toEqual(NO_DISPOSABLES);
    expect(lockHeld(root)).toBe(false);
  });

  test("uses unique post-gate paths across repeated publish attempts", () => {
    const root = tempRoot();
    const { repo, releaseTip, landedCommit } = setupDiverged(root);

    const firstError = captureError(() =>
      publish(
        publishInput(root, repo, {
          landedCommit,
          runId: "run-1",
          postGate: {
            command: ["sh", "-c", "echo publish-first-boom; exit 6"],
            commandId: "test.publish",
          },
        }),
      ),
    );
    expect(firstError).toBeInstanceOf(PublishError);
    const message = (firstError as Error).message;
    const logMatch = message.match(/log=(\S+)/);
    expect(logMatch).not.toBeNull();
    if (logMatch === null) throw new Error("missing log path");
    const firstLogPath = logMatch[1]!;
    expect(existsSync(firstLogPath)).toBe(true);
    expect(readFileSync(firstLogPath, "utf8")).toContain("publish-first-boom");
    expect(git(repo, "rev-parse", "refs/heads/release")).toBe(releaseTip);

    const result = publish(
      publishInput(root, repo, {
        landedCommit,
        runId: "run-1",
        postGate: {
          command: ["sh", "-c", "echo publish-second-ok"],
          commandId: "test.publish",
        },
      }),
    );
    const postGate = result.postGate;
    if (postGate === undefined) throw new Error("expected postGate details");
    expect(postGate.logPath).not.toBe(firstLogPath);
    expect(path.dirname(postGate.logPath)).not.toBe(path.dirname(firstLogPath));
    expect(existsSync(firstLogPath)).toBe(true);
    expect(readFileSync(firstLogPath, "utf8")).toContain("publish-first-boom");
    expect(readFileSync(postGate.logPath, "utf8")).toContain("publish-second-ok");
    const artifactStore = ArtifactStore.open(path.join(root, "store"));
    expect(artifactStore.has(postGate.logRef)).toBe(true);
    expect(artifactStore.has(postGate.sealRef)).toBe(true);
    expect(git(repo, "rev-parse", "refs/heads/release")).toBe(result.publishedCommit);
    expect(disposableArtifacts(root, repo)).toEqual(NO_DISPOSABLES);
    expect(lockHeld(root)).toBe(false);
  });

  test("leaves the target unchanged when post-gate artifact persistence fails", () => {
    const root = tempRoot();
    const { repo, releaseTip, landedCommit, before } = setupDiverged(root);

    const spy = spyOn(ArtifactStore.prototype, "putFile").mockImplementation(() => {
      throw new Error("artifact store unavailable");
    });
    let error: unknown;
    try {
      error = captureError(() =>
        publish(
          publishInput(root, repo, {
            landedCommit,
            runId: "run-1",
            postGate: {
              command: ["sh", "-c", "true"],
              commandId: "test.publish",
            },
          }),
        ),
      );
    } finally {
      spy.mockRestore();
    }

    expect(error).toBeInstanceOf(PublishError);
    expect((error as Error).message).toMatch(/artifact/i);
    expect(git(repo, "rev-parse", "refs/heads/release")).toBe(releaseTip);
    expect(mainState(repo)).toEqual(before);
    expect(disposableArtifacts(root, repo)).toEqual(NO_DISPOSABLES);
    expect(lockHeld(root)).toBe(false);
  });
});
