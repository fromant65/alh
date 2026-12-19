import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import * as path from "node:path";

export class NotAGitRepoError extends Error {
  constructor(cwd: string) {
    super(`not a git repository: ${cwd}`);
    this.name = "NotAGitRepoError";
  }
}

/** Absolute path of the git common dir. Shared by every worktree of the repo. */
export function gitCommonDir(cwd: string): string {
  try {
    const out = execFileSync("git", ["rev-parse", "--git-common-dir"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (out.length === 0) throw new Error("empty git-common-dir");
    return path.resolve(cwd, out);
  } catch {
    throw new NotAGitRepoError(cwd);
  }
}

/** alh store: <git-common-dir>/alh (D-02). Invisible to git status and
 *  shared by all worktrees; survives git clean/checkout/reset. */
export function storeRoot(cwd: string): string {
  return path.join(gitCommonDir(cwd), "alh");
}

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function assertRunId(runId: string): void {
  if (!RUN_ID.test(runId)) {
    throw new Error(`invalid run_id: ${JSON.stringify(runId)}`);
  }
}

export function runsDir(root: string): string {
  return path.join(root, "runs");
}

export function runDir(root: string, runId: string): string {
  assertRunId(runId);
  return path.join(runsDir(root), runId);
}

export function runLogPath(root: string, runId: string): string {
  return path.join(runDir(root, runId), "events.jsonl");
}

/** Per-run lock directory under the shared store, never in the repo worktree. */
export function runLockPath(root: string, runId: string): string {
  assertRunId(runId);
  return path.join(root, "locks", "runs", `${runId}.lock`);
}

/** Stable project id: sha256(realpath(git-common-dir))[:16], shared by worktrees. */
export function projectId(cwd: string): string {
  const common = realpathSync(gitCommonDir(cwd));
  return createHash("sha256").update(common).digest("hex").slice(0, 16);
}
