import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import * as path from "node:path";
import { ArtifactStore } from "../artifacts/store";
import { runGate } from "../gate/run";
import { uniquePostGateDir } from "./evidence";
import { ProjectLock } from "./lock";

export class PublishError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PublishError";
  }
}

export class PublishConflictError extends PublishError {
  constructor(message: string) {
    super(message);
    this.name = "PublishConflictError";
  }
}

export interface PublishResult {
  targetBranch: string;
  targetRef: string;
  publishedCommit: string;
  previousTip: string;
  method: "update-ref" | "ff-merge" | "merge";
  postGate?: {
    commandId: string;
    result: "pass";
    treeHash: string;
    logPath: string;
    sealPath: string;
    logRef: string;
    sealRef: string;
  };
}

const INTEGRATION_BRANCH = "alh/integration";
const INTEGRATION_REF = `refs/heads/${INTEGRATION_BRANCH}`;
const GIT_MAX_BUFFER = 256 * 1024 * 1024;

function text(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (value instanceof Uint8Array) return Buffer.from(value).toString("utf8").trim();
  return "";
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function runGit(cwd: string, args: readonly string[]): string {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: GIT_MAX_BUFFER,
    }).trim();
  } catch (error) {
    const stderr = text((error as { stderr?: unknown }).stderr);
    throw new PublishError(
      `git ${args.join(" ")} failed in ${cwd}${stderr === "" ? "" : `: ${stderr}`}`,
    );
  }
}

function spawnGit(cwd: string, args: readonly string[]) {
  return spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: GIT_MAX_BUFFER,
  });
}

function spawnDetail(result: ReturnType<typeof spawnGit>): string {
  if (result.error !== undefined) return result.error.message;
  const stderr = text(result.stderr);
  if (stderr !== "") return stderr;
  return text(result.stdout);
}

function findTargetWorktree(projectRoot: string, targetRef: string): string | undefined {
  const out = runGit(projectRoot, ["worktree", "list", "--porcelain"]);
  let current: string | undefined;
  let branch: string | undefined;
  const flush = (): string | undefined => {
    const matched = current !== undefined && branch === targetRef ? current : undefined;
    current = undefined;
    branch = undefined;
    return matched;
  };
  for (const line of out.split("\n")) {
    if (line === "") {
      const matched = flush();
      if (matched !== undefined) return matched;
    } else if (line.startsWith("worktree ")) {
      current = line.slice("worktree ".length);
    } else if (line.startsWith("branch ")) {
      branch = line.slice("branch ".length);
    }
  }
  return flush();
}

function isAncestor(projectRoot: string, ancestor: string, descendant: string): boolean {
  const result = spawnGit(projectRoot, [
    "merge-base",
    "--is-ancestor",
    ancestor,
    descendant,
  ]);
  if (result.error !== undefined || result.status === null) {
    throw new PublishError(
      `git merge-base --is-ancestor failed: ${spawnDetail(result)}`,
    );
  }
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  throw new PublishError(
    `git merge-base --is-ancestor failed: ${spawnDetail(result)}`,
  );
}

function updateRefCompareAndSwap(input: {
  projectRoot: string;
  targetBranch: string;
  targetRef: string;
  newCommit: string;
  oldCommit: string;
}): void {
  const result = spawnGit(input.projectRoot, [
    "update-ref",
    "-m",
    `publish ${input.targetBranch}`,
    input.targetRef,
    input.newCommit,
    input.oldCommit,
  ]);
  if (result.error !== undefined || result.status !== 0) {
    throw new PublishError(
      `could not update ${input.targetRef} with compare-and-swap from ${input.oldCommit}: ${spawnDetail(result)}`,
    );
  }
}

function cleanupDisposableWorktree(
  projectRoot: string,
  worktreePath: string,
  tempBranch: string,
): void {
  spawnGit(projectRoot, ["worktree", "remove", "--force", worktreePath]);
  if (existsSync(worktreePath)) {
    rmSync(worktreePath, { recursive: true, force: true });
  }
  spawnGit(projectRoot, ["worktree", "prune"]);
  spawnGit(projectRoot, ["branch", "-D", tempBranch]);
}

export function publish(input: {
  projectRoot: string;
  storeRoot: string;
  worktreeRoot: string;
  projectId: string;
  targetBranch: string;
  landedCommit: string;
  runId?: string;
  postGate?: { command: string[]; commandId: string; timeoutMs?: number };
}): PublishResult {
  const lock = ProjectLock.acquire({
    lockDir: path.join(input.storeRoot, "locks", input.projectId),
  });
  try {
    if (input.targetBranch.trim() === "") {
      throw new PublishError("target branch must not be empty");
    }
    const targetBranch = input.targetBranch;
    const targetRef = `refs/heads/${targetBranch}`;
    if (
      targetBranch === INTEGRATION_BRANCH ||
      targetBranch === INTEGRATION_REF ||
      targetRef === INTEGRATION_REF
    ) {
      throw new PublishError(
        `refusing to publish to the integration ref ${INTEGRATION_REF}`,
      );
    }

    const landedType = spawnGit(input.projectRoot, [
      "cat-file",
      "-t",
      input.landedCommit,
    ]);
    if (
      landedType.error !== undefined ||
      landedType.status !== 0 ||
      text(landedType.stdout) !== "commit"
    ) {
      throw new PublishError(
        `landed commit does not exist or is not a commit: ${input.landedCommit}`,
      );
    }
    const landedCommit = runGit(input.projectRoot, [
      "rev-parse",
      "--verify",
      `${input.landedCommit}^{commit}`,
    ]);

    const integrationTipResult = spawnGit(input.projectRoot, [
      "rev-parse",
      "--verify",
      "--quiet",
      `${INTEGRATION_REF}^{commit}`,
    ]);
    const integrationTip = text(integrationTipResult.stdout);
    if (
      integrationTipResult.error !== undefined ||
      integrationTipResult.status !== 0 ||
      integrationTip === ""
    ) {
      throw new PublishError(
        `cannot publish commit ${landedCommit}: integration ref ${INTEGRATION_REF} does not exist`,
      );
    }
    if (!isAncestor(input.projectRoot, landedCommit, integrationTip)) {
      throw new PublishError(
        `refusing to publish commit ${landedCommit}: it is not reachable from ${INTEGRATION_REF}`,
      );
    }

    const targetExists = spawnGit(input.projectRoot, [
      "show-ref",
      "--verify",
      "--quiet",
      targetRef,
    ]);
    if (targetExists.error !== undefined || targetExists.status !== 0) {
      throw new PublishError(`target branch does not exist: ${targetRef}`);
    }
    const previousTip = runGit(input.projectRoot, [
      "rev-parse",
      "--verify",
      targetRef,
    ]);

    const targetWorktree = findTargetWorktree(input.projectRoot, targetRef);
    if (targetWorktree !== undefined) {
      const statusResult = spawnGit(targetWorktree, ["status", "--porcelain"]);
      if (statusResult.error !== undefined || statusResult.status !== 0) {
        throw new PublishError(
          `could not inspect target worktree ${targetWorktree}: ${spawnDetail(statusResult)}`,
        );
      }
      if (text(statusResult.stdout) !== "") {
        throw new PublishError(
          `target worktree for ${targetBranch} is not clean: ${targetWorktree}`,
        );
      }
      if (!isAncestor(input.projectRoot, previousTip, landedCommit)) {
        throw new PublishError(
          `target branch ${targetBranch} has diverged in checked-out worktree ${targetWorktree}; integrate manually`,
        );
      }
      const mergeResult = spawnGit(targetWorktree, [
        "merge",
        "--ff-only",
        landedCommit,
      ]);
      if (mergeResult.error !== undefined || mergeResult.status !== 0) {
        throw new PublishError(
          `fast-forward of checked-out branch ${targetBranch} failed: ${spawnDetail(mergeResult)}`,
        );
      }
      return {
        targetBranch,
        targetRef,
        publishedCommit: landedCommit,
        previousTip,
        method: "ff-merge",
      };
    }

    if (isAncestor(input.projectRoot, previousTip, landedCommit)) {
      updateRefCompareAndSwap({
        projectRoot: input.projectRoot,
        targetBranch,
        targetRef,
        newCommit: landedCommit,
        oldCommit: previousTip,
      });
      return {
        targetBranch,
        targetRef,
        publishedCommit: landedCommit,
        previousTip,
        method: "update-ref",
      };
    }

    if (input.postGate === undefined) {
      throw new PublishError(
        `post-gate is required to merge landed commit into diverged target branch ${targetBranch}`,
      );
    }

    const suffix = randomBytes(6).toString("hex");
    const tempBranch = `alh/publish-${suffix}`;
    const worktreePath = path.join(
      input.worktreeRoot,
      input.projectId,
      `publish-${suffix}`,
    );
    mkdirSync(path.dirname(worktreePath), { recursive: true });

    const added = spawnGit(input.projectRoot, [
      "worktree",
      "add",
      "-b",
      tempBranch,
      worktreePath,
      previousTip,
    ]);
    if (added.error !== undefined || added.status !== 0) {
      cleanupDisposableWorktree(input.projectRoot, worktreePath, tempBranch);
      throw new PublishError(
        `could not create disposable publish worktree at ${previousTip}: ${spawnDetail(added)}`,
      );
    }

    try {
      const mergeResult = spawnGit(worktreePath, [
        "merge",
        "--no-ff",
        landedCommit,
        "-m",
        `publish ${targetBranch}`,
      ]);
      if (mergeResult.error !== undefined || mergeResult.status !== 0) {
        spawnGit(worktreePath, ["merge", "--abort"]);
        const detail = spawnDetail(mergeResult);
        throw new PublishConflictError(
          `merge conflict publishing ${landedCommit} to ${targetBranch}${detail === "" ? "" : `: ${detail}`}`,
        );
      }

      const mergedCommit = runGit(worktreePath, ["rev-parse", "HEAD"]);
      const mergedTree = runGit(worktreePath, ["rev-parse", "HEAD^{tree}"]);
      const postGateDir = uniquePostGateDir(
        path.join(
          input.storeRoot,
          "landing",
          input.projectId,
          "publish",
          targetBranch,
        ),
        input.runId,
      );
      const logPath = path.join(postGateDir, "post-gate.log");
      const sealPath = path.join(postGateDir, "post-gate.seal.json");

      let gateResult: ReturnType<typeof runGate>;
      try {
        gateResult = runGate({
          worktree: worktreePath,
          command: input.postGate.command,
          commandId: input.postGate.commandId,
          logPath,
          sealPath,
          ...(input.postGate.timeoutMs !== undefined
            ? { timeoutMs: input.postGate.timeoutMs }
            : {}),
        });
      } catch (error) {
        throw new PublishError(
          `post-gate error publishing ${targetBranch}: ${messageOf(error)} log=${logPath} seal=${sealPath}`,
        );
      }
      if (gateResult.outcome !== "pass") {
        throw new PublishError(
          `post-gate ${gateResult.outcome} publishing ${targetBranch}: log=${logPath} seal=${sealPath}${gateResult.reason === undefined ? "" : ` (${gateResult.reason})`}`,
        );
      }
      if (gateResult.seal === null || gateResult.seal.tree_hash !== mergedTree) {
        throw new PublishError(
          `post-gate seal mismatch publishing ${targetBranch}: log=${logPath} seal=${sealPath}`,
        );
      }

      let logRef: string;
      let sealRef: string;
      try {
        const store = ArtifactStore.open(input.storeRoot);
        logRef = store.putFile(logPath, {
          kind: "log",
          producer: "alh-publish",
          ...(input.runId !== undefined ? { run_id: input.runId } : {}),
        }).ref;
        sealRef = store.putFile(sealPath, {
          kind: "evidence",
          producer: "alh-publish",
          ...(input.runId !== undefined ? { run_id: input.runId } : {}),
        }).ref;
      } catch (error) {
        throw new PublishError(
          `could not store post-gate artifacts publishing ${targetBranch}: ${messageOf(error)}`,
        );
      }

      updateRefCompareAndSwap({
        projectRoot: input.projectRoot,
        targetBranch,
        targetRef,
        newCommit: mergedCommit,
        oldCommit: previousTip,
      });

      return {
        targetBranch,
        targetRef,
        publishedCommit: mergedCommit,
        previousTip,
        method: "merge",
        postGate: {
          commandId: input.postGate.commandId,
          result: "pass",
          treeHash: gateResult.seal.tree_hash,
          logPath,
          sealPath,
          logRef,
          sealRef,
        },
      };
    } finally {
      cleanupDisposableWorktree(input.projectRoot, worktreePath, tempBranch);
    }
  } finally {
    lock.release();
  }
}
