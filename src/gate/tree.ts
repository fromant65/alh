import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";

function stderrOf(error: unknown): string {
  if (typeof error !== "object" || error === null) return "";
  const stderr = (error as { stderr?: unknown }).stderr;
  if (typeof stderr === "string") return stderr.trim();
  if (stderr instanceof Uint8Array) return Buffer.from(stderr).toString("utf8").trim();
  return "";
}

/** Generous ceiling for git output: large trees blow past Node's 1 MiB default. */
const GIT_MAX_BUFFER = 256 * 1024 * 1024;

/** Run git and return raw stdout. Failures are wrapped with the command and stderr. */
function runGit(worktree: string, args: readonly string[], env?: Record<string, string>): string {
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

/** Run git and return raw bytes (used for binary blobs such as lockfiles). */
function runGitBuffer(worktree: string, args: readonly string[]): Buffer {
  try {
    const output = execFileSync("git", args, {
      cwd: worktree,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: GIT_MAX_BUFFER,
      env: process.env,
    });
    return Buffer.isBuffer(output) ? output : Buffer.from(output as Uint8Array);
  } catch (error) {
    const stderr = stderrOf(error);
    throw new Error(
      `git ${args.join(" ")} failed in ${worktree}${stderr === "" ? "" : `: ${stderr}`}`,
    );
  }
}

/** Git tree object id: `git write-tree` over tracked + untracked non-ignored
 *  files, respecting .gitignore and never including .git/. Returns 40 hex in a
 *  SHA-1 repository and 64 hex in a SHA-256 repository. This is the raw git
 *  tree id, not a SHA-256 digest of the tree contents. */
export function gitTreeHash(worktree: string): string {
  const indexDir = mkdtempSync(path.join(tmpdir(), "alh-gate-index-"));
  try {
    const indexFile = path.join(indexDir, "index");
    const env = { GIT_INDEX_FILE: indexFile };
    runGit(worktree, ["add", "-A"], env);
    return runGit(worktree, ["write-tree"], env).trim();
  } finally {
    rmSync(indexDir, { recursive: true, force: true });
  }
}

/** Pin a tree under refs/alh/gates/<treeHash> so `git gc` cannot prune it
 *  while a seal references it. The ref name is the tree id, so pinning the
 *  same tree again is idempotent. */
export function pinGateTree(worktree: string, treeHash: string): void {
  runGit(worktree, ["update-ref", `refs/alh/gates/${treeHash}`, treeHash]);
}

/** Return the object id a pinned gate ref points at, or "" when absent/invalid. */
export function pinnedGateTreeTarget(worktree: string, treeHash: string): string {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(treeHash)) return "";
  try {
    return runGit(worktree, [
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/alh/gates/${treeHash}`,
    ]).trim();
  } catch {
    return "";
  }
}

export interface TreeBlobEntry {
  path: string;
  blob: string;
}

/** List every blob in a git tree as path/blob pairs. */
export function listTreeBlobs(worktree: string, treeHash: string): TreeBlobEntry[] {
  const entries: TreeBlobEntry[] = [];
  for (const record of runGit(worktree, ["ls-tree", "-r", "-z", treeHash]).split("\0")) {
    if (record === "") continue;
    const tab = record.indexOf("\t");
    if (tab === -1) throw new Error(`unexpected git ls-tree record: ${JSON.stringify(record)}`);
    const meta = record.slice(0, tab).split(" ");
    if (meta[1] !== "blob" || meta[2] === undefined) continue;
    entries.push({ path: record.slice(tab + 1), blob: meta[2] });
  }
  return entries;
}

const TEST_DIR_SEGMENTS = new Set(["tests", "test", "__tests__", "spec"]);

function isTestFile(filePath: string): boolean {
  const segments = filePath.split("/");
  const base = segments[segments.length - 1] ?? "";
  if (segments.slice(0, -1).some((segment) => TEST_DIR_SEGMENTS.has(segment))) return true;
  if (/\.(?:test|spec)\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(base)) return true;
  if (base.endsWith("_test.go")) return true;
  if (base.endsWith(".py") && (base.startsWith("test_") || base.endsWith("_test.py"))) {
    return true;
  }
  if (base.endsWith(".rs") && (base.startsWith("test_") || base.endsWith("_test.rs"))) {
    return true;
  }
  if (base.endsWith("Test.java") || base.endsWith("Tests.java")) return true;
  if (base.endsWith("_test.rb") || base.endsWith("_spec.rb")) return true;
  return false;
}

/** sha256 over the sorted `path\0blob` pairs of test files in the given tree. */
export function testFilesHash(worktree: string, treeHash: string): string {
  const entries = listTreeBlobs(worktree, treeHash)
    .filter((entry) => isTestFile(entry.path))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const canonical = entries.map((entry) => `${entry.path}\0${entry.blob}\n`).join("");
  return createHash("sha256").update(canonical).digest("hex");
}

/** Every lockfile family covered by the default gate environment hash. */
export const LOCKFILE_NAMES: ReadonlySet<string> = new Set([
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "go.sum",
  "Cargo.lock",
  "uv.lock",
  "poetry.lock",
  "Pipfile.lock",
  "Gemfile.lock",
  "composer.lock",
  "deno.lock",
  "packages.lock.json",
  "mix.lock",
]);

/** sha256 over sorted `path\0contentSha256` pairs of all known lockfiles in
 *  the given tree. No lockfiles hashes the empty string. */
export function lockfilesHash(worktree: string, treeHash: string): string {
  const entries = listTreeBlobs(worktree, treeHash)
    .filter((entry) => LOCKFILE_NAMES.has(path.posix.basename(entry.path)))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const canonical = entries
    .map((entry) => {
      const content = runGitBuffer(worktree, ["cat-file", "blob", entry.blob]);
      return `${entry.path}\0${createHash("sha256").update(content).digest("hex")}\n`;
    })
    .join("");
  return createHash("sha256").update(canonical).digest("hex");
}
