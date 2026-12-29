import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import * as path from "node:path";
import { ArtifactStore } from "../artifacts/store";
import { runGate } from "../gate/run";
import { uniquePostGateDir } from "./evidence";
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
  baseCommit: string;
  landedCommit: string;
  integrationRef: string; // "refs/heads/alh/integration"
  treeHash: string;
  reusedGate: boolean;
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
const LANDING_TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const FULL_COMMIT_OID_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** Strictly validate a landing task id before it can be used in refs or paths. */
export function assertLandingTaskId(taskId: string): void {
  if (typeof taskId !== "string" || !LANDING_TASK_ID_RE.test(taskId)) {
    throw new Error(
      `invalid landing task id ${JSON.stringify(taskId)} (expected ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$)`,
    );
  }
}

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

function resolveBaseCommit(projectRoot: string, raw: unknown): string {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new Error("baseCommit must be a non-empty commit reference");
  }
  if (raw.startsWith("-")) {
    throw new Error(
      `baseCommit must be a commit reference that does not start with "-": ${JSON.stringify(raw)}`,
    );
  }
  let resolved: string;
  try {
    resolved = runGit(projectRoot, [
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${raw}^{commit}`,
    ]);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `baseCommit ${JSON.stringify(raw)} does not resolve to a commit in ${projectRoot}: ${detail}`,
    );
  }
  if (!FULL_COMMIT_OID_RE.test(resolved)) {
    throw new Error(
      `baseCommit ${JSON.stringify(raw)} does not resolve to a full commit OID in ${projectRoot}`,
    );
  }
  return resolved;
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

/** Restore the alh integration worktree; never used on user worktrees. */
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
  runId?: string;
  postGate?: { command: string[]; commandId: string; timeoutMs?: number };
}): LandResult {
  assertLandingTaskId(input.taskId);
  const baseCommit = resolveBaseCommit(input.projectRoot, input.baseCommit);
  const lock = ProjectLock.acquire({
    lockDir: path.join(input.storeRoot, "locks", input.projectId),
  });
  try {
    const integration = ensureIntegrationWorktree({
      projectRoot: input.projectRoot,
      worktreeRoot: input.worktreeRoot,
      projectId: input.projectId,
      baseCommit,
    });

    const taskCommit = runGit(integration, [
      "commit-tree",
      input.verifiedTree,
      "-p",
      baseCommit,
      "-m",
      input.message,
    ]);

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
          logRef: string;
          sealRef: string;
        }
      | undefined;

    if (tip === baseCommit) {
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

        const postGateDir = uniquePostGateDir(
          path.join(input.storeRoot, "landing", input.taskId),
          input.runId,
        );
        const logPath = path.join(postGateDir, "post-gate.log");
        const sealPath = path.join(postGateDir, "post-gate.seal.json");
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

        let logRef: string;
        let sealRef: string;
        try {
          const store = ArtifactStore.open(input.storeRoot);
          logRef = store.putFile(logPath, {
            kind: "log",
            producer: "alh-land",
            task_id: input.taskId,
            ...(input.runId !== undefined ? { run_id: input.runId } : {}),
          }).ref;
          sealRef = store.putFile(sealPath, {
            kind: "evidence",
            producer: "alh-land",
            task_id: input.taskId,
            ...(input.runId !== undefined ? { run_id: input.runId } : {}),
          }).ref;
        } catch (error) {
          rollbackIntegration(integration, preMergeTip);
          throw error;
        }

        postGate = {
          commandId: input.postGate.commandId,
          result: "pass",
          treeHash: gateResult.seal.tree_hash,
          logPath,
          sealPath,
          logRef,
          sealRef,
        };
        reusedGate = false;
      }
    }

    const landedCommit = runGit(integration, ["rev-parse", "HEAD"]);
    const treeHash = runGit(integration, ["rev-parse", "HEAD^{tree}"]);
    if (treeHash !== expectedTree) {
      throw new Error(`integration tree mismatch: expected ${expectedTree}, got ${treeHash}`);
    }
    runGit(integration, ["update-ref", `refs/alh/landing/${input.taskId}`, taskCommit]);

    const result: LandResult = {
      baseCommit,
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
