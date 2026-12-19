import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";

export interface WorktreePatch {
  patch: Uint8Array;
  diff_sha256: string;
  tree_hash: string;
}

/** Generous ceiling for git output: large trees blow past Node's 1 MiB default. */
const GIT_MAX_BUFFER = 256 * 1024 * 1024;

function stderrOf(error: unknown): string {
  if (typeof error !== "object" || error === null) return "";
  const stderr = (error as { stderr?: unknown }).stderr;
  if (typeof stderr === "string") return stderr.trim();
  if (stderr instanceof Uint8Array) return Buffer.from(stderr).toString("utf8").trim();
  return "";
}

function runGitText(
  worktree: string,
  args: readonly string[],
  env?: Record<string, string>,
): string {
  try {
    return execFileSync("git", args, {
      cwd: worktree,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: GIT_MAX_BUFFER,
      env: env === undefined ? process.env : { ...process.env, ...env },
    });
  } catch (error) {
    const stderr = stderrOf(error);
    throw new Error(
      `git ${args.join(" ")} failed in ${worktree}${stderr === "" ? "" : `: ${stderr}`}`,
    );
  }
}

function runGitBuffer(worktree: string, args: readonly string[]): Buffer {
  try {
    return execFileSync("git", args, {
      cwd: worktree,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: GIT_MAX_BUFFER,
    });
  } catch (error) {
    const stderr = stderrOf(error);
    throw new Error(
      `git ${args.join(" ")} failed in ${worktree}${stderr === "" ? "" : `: ${stderr}`}`,
    );
  }
}

/** Snapshot a worktree as a binary-safe patch plus provenance hashes.
 *
 * Uses a temporary index outside the worktree so tracked changes and
 * untracked non-ignored files are included without touching the worktree or
 * its real index. `.git/` is never part of the index or patch. */
export function createWorktreePatch(input: {
  worktree: string;
  baseCommit: string;
}): WorktreePatch {
  const { worktree, baseCommit } = input;
  if (typeof baseCommit !== "string" || baseCommit.trim() === "") {
    throw new Error("baseCommit must be a non-empty commit reference");
  }

  try {
    runGitText(worktree, ["rev-parse", "--verify", `${baseCommit}^{commit}`]);
  } catch (error) {
    const stderr = stderrOf(error);
    throw new Error(
      `baseCommit ${JSON.stringify(baseCommit)} does not resolve to a commit in ${worktree}${
        stderr === "" ? "" : `: ${stderr}`
      }`,
    );
  }

  const indexDir = mkdtempSync(path.join(tmpdir(), "harness-evaluator-index-"));
  try {
    const indexFile = path.join(indexDir, "index");
    const env = { GIT_INDEX_FILE: indexFile };
    runGitText(worktree, ["add", "-A"], env);
    const treeHash = runGitText(worktree, ["write-tree"], env).trim();
    const patch = new Uint8Array(
      runGitBuffer(worktree, [
        "diff",
        "--binary",
        "--full-index",
        "--no-color",
        baseCommit,
        treeHash,
      ]),
    );
    return {
      patch,
      diff_sha256: createHash("sha256").update(patch).digest("hex"),
      tree_hash: treeHash,
    };
  } finally {
    rmSync(indexDir, { recursive: true, force: true });
  }
}
