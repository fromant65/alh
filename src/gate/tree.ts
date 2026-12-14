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

/** Run git and return raw stdout. Failures are wrapped with the command and stderr. */
function runGit(worktree: string, args: readonly string[], env?: Record<string, string>): string {
  try {
    return execFileSync("git", args, {
      cwd: worktree,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: env === undefined ? process.env : { ...process.env, ...env },
    });
  } catch (error) {
    const stderr = stderrOf(error);
    throw new Error(
      `git ${args.join(" ")} failed in ${worktree}${stderr === "" ? "" : `: ${stderr}`}`,
    );
  }
}

/** sha256 of a git tree object: the content hash of tracked + untracked
 *  non-ignored files, respecting .gitignore and never including .git/. */
export function gitTreeHash(worktree: string): string {
  const indexDir = mkdtempSync(path.join(tmpdir(), "harness-gate-index-"));
  try {
    const indexFile = path.join(indexDir, "index");
    const env = { GIT_INDEX_FILE: indexFile };
    runGit(worktree, ["add", "-A"], env);
    return runGit(worktree, ["write-tree"], env).trim();
  } finally {
    rmSync(indexDir, { recursive: true, force: true });
  }
}

/** sha256 over the sorted `path\0blob` pairs of test files in the given tree. */
export function testFilesHash(worktree: string, treeHash: string): string {
  const entries: Array<{ path: string; blob: string }> = [];

  for (const record of runGit(worktree, ["ls-tree", "-r", "-z", treeHash]).split("\0")) {
    if (record === "") continue;
    const tab = record.indexOf("\t");
    if (tab === -1) throw new Error(`unexpected git ls-tree record: ${JSON.stringify(record)}`);
    const meta = record.slice(0, tab).split(" ");
    if (meta[1] !== "blob" || meta[2] === undefined) continue;
    const file = record.slice(tab + 1);
    if (file.startsWith("tests/") || file.endsWith(".test.ts") || file.endsWith(".spec.ts")) {
      entries.push({ path: file, blob: meta[2] });
    }
  }

  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const canonical = entries.map((entry) => `${entry.path}\0${entry.blob}\n`).join("");
  return createHash("sha256").update(canonical).digest("hex");
}
