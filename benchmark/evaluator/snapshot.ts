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

function runGitTextWithInput(
  worktree: string,
  args: readonly string[],
  input: string,
  env?: Record<string, string>,
): string {
  try {
    return execFileSync("git", args, {
      cwd: worktree,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      input,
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

const SECRET_DIRECTORY_SEGMENTS = new Set([
  ".ssh",
  ".aws",
  ".gnupg",
  "secrets",
  "credentials",
]);

/** Untracked additions matching these conservative secret/backup patterns are
 *  excluded from the snapshot before write-tree. Tracked base files are never
 *  removed, even when their names match (e.g. a committed `.env`). */
function isExcludedUntrackedPath(relPath: string): boolean {
  const segments = relPath.split("/");
  const base = segments[segments.length - 1] ?? "";
  if (base === ".env") return true;
  if (base.startsWith(".env.") && base !== ".env.example") return true;
  if (/\.(?:pem|key|p12|pfx)$/.test(base)) return true;
  if (base.includes("id_rsa") || base.includes("id_ed25519")) return true;
  if (/\.bak-pre-alh-/.test(base)) return true;
  if (
    base === ".git-credentials" ||
    base === ".netrc" ||
    base === ".npmrc" ||
    base === ".pypirc"
  ) {
    return true;
  }
  if (segments.slice(0, -1).some((segment) => SECRET_DIRECTORY_SEGMENTS.has(segment))) {
    return true;
  }
  return segments.slice(0, -1).some((segment) => /\.bak-pre-alh-/.test(segment));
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
  if (baseCommit.startsWith("-")) {
    throw new Error(
      `baseCommit must be a commit reference that does not start with "-": ${JSON.stringify(
        baseCommit,
      )}`,
    );
  }

  let resolvedBaseCommit: string;
  try {
    resolvedBaseCommit = runGitText(worktree, [
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${baseCommit}^{commit}`,
    ]).trim();
  } catch (error) {
    const stderr = stderrOf(error);
    throw new Error(
      `baseCommit ${JSON.stringify(baseCommit)} does not resolve to a commit in ${worktree}${
        stderr === "" ? "" : `: ${stderr}`
      }`,
    );
  }
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(resolvedBaseCommit)) {
    throw new Error(
      `baseCommit ${JSON.stringify(baseCommit)} does not resolve to a full commit OID in ${worktree}`,
    );
  }

  const indexDir = mkdtempSync(path.join(tmpdir(), "harness-evaluator-index-"));
  try {
    const indexFile = path.join(indexDir, "index");
    const env = { GIT_INDEX_FILE: indexFile };
    runGitText(worktree, ["add", "-A"], env);

    const basePaths = new Set(
      runGitText(worktree, ["ls-tree", "-r", "--name-only", "-z", resolvedBaseCommit])
        .split("\0")
        .filter((entry) => entry !== ""),
    );
    const stagedPaths = runGitText(worktree, ["ls-files", "--cached", "-z"], env)
      .split("\0")
      .filter((entry) => entry !== "");
    const excludedPaths = stagedPaths.filter(
      (entry) => !basePaths.has(entry) && isExcludedUntrackedPath(entry),
    );
    if (excludedPaths.length > 0) {
      runGitTextWithInput(
        worktree,
        ["update-index", "--force-remove", "-z", "--stdin"],
        `${excludedPaths.join("\0")}\0`,
        env,
      );
    }

    const treeHash = runGitText(worktree, ["write-tree"], env).trim();
    const patch = new Uint8Array(
      runGitBuffer(worktree, [
        "diff",
        "--binary",
        "--full-index",
        "--no-color",
        resolvedBaseCommit,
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
