import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import * as path from "node:path";
import { runGate } from "../gate/run";
import { ProjectLock } from "./lock";

export class LandingConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LandingConflictError";
  }
}

export class PostGateFailedError extends Error {
  constructor(
    message: string,
    readonly outcome: "fail" | "invalid",
    readonly logPath: string,
  ) {
    super(message);
    this.name = "PostGateFailedError";
  }
}

export interface LandResult {
  landedCommit: string;
  integrationRef: string; // "refs/heads/harness/integration"
  treeHash: string;
  reusedGate: boolean;
  postGate?: {
    commandId: string;
    result: "pass";
    treeHash: string;
    logPath: string;
    sealPath: string;
  };
}

const INTEGRATION_BRANCH = "harness/integration";
const INTEGRATION_REF = `refs/heads/${INTEGRATION_BRANCH}`;
const GIT_MAX_BUFFER = 256 * 1024 * 1024;

function stderrOf(error: unknown): string {
  if (typeof error !== "object" || error === null) return "";
  const stderr = (error as { stderr?: unknown }).stderr;
  if (typeof stderr === "string") return stderr.trim();
  if (stderr instanceof Uint8Array) return Buffer.from(stderr).toString("utf8").trim();
  return "";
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
    const stderr = stderrOf(error);
    throw new Error(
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

function refExists(cwd: string, ref: string): boolean {
  const result = spawnSync("git", ["rev-parse", "--verify", "--quiet", ref], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "ignore", "ignore"],
  });
  return result.status === 0;
}

function commonDirOf(cwd: string): string {
  const out = runGit(cwd, ["rev-parse", "--git-common-dir"]);
  return realpathSync(path.resolve(cwd, out));
}

function gitDirOf(cwd: string): string {
  const out = runGit(cwd, ["rev-parse", "--git-dir"]);
  return realpathSync(path.resolve(cwd, out));
}

function verifyExistingWorktree(projectRoot: string, worktreePath: string): void {
  const projectCommon = commonDirOf(projectRoot);
  let worktreeCommon: string;
  try {
    worktreeCommon = commonDirOf(worktreePath);
  } catch {
    throw new Error(`integration path is not a git worktree: ${worktreePath}`);
  }
  if (worktreeCommon !== projectCommon) {
    throw new Error(`integration path is not a worktree of the project: ${worktreePath}`);
  }
  if (gitDirOf(worktreePath) === worktreeCommon) {
    throw new Error(`refusing to operate on the main worktree at ${worktreePath}`);
  }
  const branchResult = spawnGit(worktreePath, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const branch = String(branchResult.stdout ?? "").trim();
  if (branchResult.status !== 0 || branch !== INTEGRATION_BRANCH) {
    throw new Error(`integration worktree ${worktreePath} is not on ${INTEGRATION_BRANCH}`);
  }
  const status = runGit(worktreePath, ["status", "--porcelain"]);
  if (status !== "") {
    throw new Error(`integration worktree is not clean: ${worktreePath}`);
  }
}

function ensureIntegrationWorktree(input: {
  projectRoot: string;
  worktreeRoot: string;
  projectId: string;
  baseCommit: string;
}): string {
  const worktreePath = path.join(input.worktreeRoot, input.projectId, "integration");
  if (existsSync(worktreePath)) {
    verifyExistingWorktree(input.projectRoot, worktreePath);
    return worktreePath;
  }

  mkdirSync(path.dirname(worktreePath), { recursive: true });
  runGit(input.projectRoot, ["worktree", "prune"]);
  if (refExists(input.projectRoot, INTEGRATION_REF)) {
    runGit(input.projectRoot, ["worktree", "add", worktreePath, INTEGRATION_BRANCH]);
  } else {
    runGit(input.projectRoot, [
      "worktree",
      "add",
      "-b",
      INTEGRATION_BRANCH,
      worktreePath,
      input.baseCommit,
    ]);
  }
  return worktreePath;
}

/** Restore the harness-owned integration worktree; never used on user worktrees. */
function rollbackIntegration(worktreePath: string, preMergeTip: string): void {
  runGit(worktreePath, ["reset", "--hard", preMergeTip]);
  runGit(worktreePath, ["clean", "-fd"]);
  const tip = runGit(worktreePath, ["rev-parse", "HEAD"]);
  if (tip !== preMergeTip) {
    throw new Error(`rollback failed: expected ${preMergeTip}, got ${tip}`);
  }
}

function abortIntegrationMerge(worktreePath: string, preMergeTip: string): void {
  spawnGit(worktreePath, ["merge", "--abort"]);
  const tip = runGit(worktreePath, ["rev-parse", "HEAD"]);
  if (tip !== preMergeTip) {
    rollbackIntegration(worktreePath, preMergeTip);
    return;
  }
  runGit(worktreePath, ["clean", "-fd"]);
}

export function landTask(input: {
  projectRoot: string;
  storeRoot: string;
  worktreeRoot: string;
  projectId: string;
  baseCommit: string;
  verifiedTree: string;
  taskId: string;
  message: string;
  postGate?: { command: string[]; commandId: string; timeoutMs?: number };
}): LandResult {
  const lock = ProjectLock.acquire({
    lockDir: path.join(input.storeRoot, "locks", input.projectId),
  });
  try {
    const integration = ensureIntegrationWorktree({
      projectRoot: input.projectRoot,
      worktreeRoot: input.worktreeRoot,
      projectId: input.projectId,
      baseCommit: input.baseCommit,
    });

    const taskCommit = runGit(integration, [
      "commit-tree",
      input.verifiedTree,
      "-p",
      input.baseCommit,
      "-m",
      input.message,
    ]);
    runGit(integration, ["update-ref", `refs/harness/landing/${input.taskId}`, taskCommit]);

    const tip = runGit(integration, ["rev-parse", "HEAD"]);
    let reusedGate = false;
    let expectedTree = input.verifiedTree;
    let postGate:
      | {
          commandId: string;
          result: "pass";
          treeHash: string;
          logPath: string;
          sealPath: string;
        }
      | undefined;

    if (tip === input.baseCommit) {
      runGit(integration, ["merge", "--ff-only", taskCommit]);
      const tree = runGit(integration, ["rev-parse", "HEAD^{tree}"]);
      if (tree !== input.verifiedTree) {
        throw new Error(
          `fast-forward tree mismatch: expected ${input.verifiedTree}, got ${tree}`,
        );
      }
      reusedGate = true;
    } else {
      const preMergeTip = tip;
      const merged = spawnGit(integration, [
        "merge",
        "--no-ff",
        taskCommit,
        "-m",
        `land ${input.taskId}`,
      ]);
      if (merged.error !== undefined || merged.status !== 0) {
        const detail =
          merged.error?.message ?? String(merged.stderr ?? "").trim();
        abortIntegrationMerge(integration, preMergeTip);
        throw new LandingConflictError(
          `merge conflict while landing ${input.taskId}${detail === "" ? "" : `: ${detail}`}`,
        );
      }

      const mergedTree = runGit(integration, ["rev-parse", "HEAD^{tree}"]);
      if (mergedTree === input.verifiedTree) {
        reusedGate = true;
      } else {
        expectedTree = mergedTree;
        if (input.postGate === undefined) {
          rollbackIntegration(integration, preMergeTip);
          throw new Error(
            `post-gate required: merged tree ${mergedTree} differs from verified tree ${input.verifiedTree}`,
          );
        }

        const logPath = path.join(input.storeRoot, "landing", input.taskId, "post-gate.log");
        const sealPath = path.join(
          input.storeRoot,
          "landing",
          input.taskId,
          "post-gate.seal.json",
        );
        let gateResult: ReturnType<typeof runGate>;
        try {
          gateResult = runGate({
            worktree: integration,
            command: input.postGate.command,
            commandId: input.postGate.commandId,
            logPath,
            sealPath,
            ...(input.postGate.timeoutMs !== undefined
              ? { timeoutMs: input.postGate.timeoutMs }
              : {}),
          });
        } catch (error) {
          rollbackIntegration(integration, preMergeTip);
          throw error;
        }

        if (gateResult.outcome !== "pass") {
          rollbackIntegration(integration, preMergeTip);
          throw new PostGateFailedError(
            `post-gate ${gateResult.outcome} for task ${input.taskId}: log=${logPath} seal=${sealPath}${gateResult.reason === undefined ? "" : ` (${gateResult.reason})`}`,
            gateResult.outcome,
            logPath,
          );
        }
        if (gateResult.seal === null || gateResult.seal.tree_hash !== mergedTree) {
          rollbackIntegration(integration, preMergeTip);
          throw new PostGateFailedError(
            `post-gate seal mismatch for task ${input.taskId}: log=${logPath} seal=${sealPath}`,
            "invalid",
            logPath,
          );
        }

        postGate = {
          commandId: input.postGate.commandId,
          result: "pass",
          treeHash: gateResult.seal.tree_hash,
          logPath,
          sealPath,
        };
        reusedGate = false;
      }
    }

    const landedCommit = runGit(integration, ["rev-parse", "HEAD"]);
    const treeHash = runGit(integration, ["rev-parse", "HEAD^{tree}"]);
    if (treeHash !== expectedTree) {
      throw new Error(`integration tree mismatch: expected ${expectedTree}, got ${treeHash}`);
    }

    const result: LandResult = {
      landedCommit,
      integrationRef: INTEGRATION_REF,
      treeHash,
      reusedGate,
    };
    if (postGate !== undefined) result.postGate = postGate;
    return result;
  } finally {
    lock.release();
  }
}
