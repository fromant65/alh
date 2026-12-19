import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";

const root = path.resolve(import.meta.dir, "..");
const cliPath = path.join(root, "src", "cli.ts");
const tempDirs: string[] = [];

function tempRepo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "harness-cli-run-test-"));
  tempDirs.push(dir);
  execFileSync("git", ["init", "-q", "-b", "main"], {
    cwd: dir,
    stdio: ["ignore", "pipe", "ignore"],
  });
  return dir;
}

function envWithoutApiKey(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== "OPENCODE_API_KEY") env[key] = value;
  }
  return env;
}

function runCli(
  args: readonly string[],
  options: { cwd: string; env?: Record<string, string> },
) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    cwd: options.cwd,
    env: options.env ?? process.env,
    encoding: "utf8",
  });
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("harness run", () => {
  test("--help lists the run command", () => {
    const result = runCli(["--help"], { cwd: root });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("run");
    expect(result.stdout).toContain("--goal");
  });

  test("fails closed before the run when OPENCODE_API_KEY is missing", () => {
    const repo = tempRepo();
    const result = runCli(["run", "--goal", "Create hello.txt"], {
      cwd: repo,
      env: envWithoutApiKey(),
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("OPENCODE_API_KEY");
    expect(result.stdout).toBe("");
  });

  test("--help mentions --mode", () => {
    const result = runCli(["--help"], { cwd: root });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("--mode");
    expect(result.stdout).toContain("feature");
  });

  test("--mode feature fails closed before the run when OPENCODE_API_KEY is missing", () => {
    const repo = tempRepo();
    const result = runCli(
      ["run", "--goal", "Create hello.txt", "--mode", "feature"],
      { cwd: repo, env: envWithoutApiKey() },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("OPENCODE_API_KEY");
    expect(result.stdout).toBe("");
  });

  test("invalid --mode exits 1 with an error", () => {
    const repo = tempRepo();
    const result = runCli(
      ["run", "--goal", "Create hello.txt", "--mode", "bogus"],
      { cwd: repo, env: envWithoutApiKey() },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("--mode");
    expect(result.stdout).toBe("");
  });

  test("--help mentions direct, feature, and bugfix modes", () => {
    const result = runCli(["--help"], { cwd: root });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("--mode <direct|feature|bugfix>");
    expect(result.stdout).toContain("direct");
    expect(result.stdout).toContain("feature");
    expect(result.stdout).toContain("bugfix");
  });

  test("--mode bugfix fails closed before the run when OPENCODE_API_KEY is missing", () => {
    const repo = tempRepo();
    const result = runCli(
      ["run", "--goal", "Fix the bug", "--mode", "bugfix"],
      { cwd: repo, env: envWithoutApiKey() },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("OPENCODE_API_KEY");
    expect(result.stdout).toBe("");
  });

  test("--help mentions --answers", () => {
    const result = runCli(["--help"], { cwd: root });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("--answers");
  });

  test("--answers with a missing file exits 1 naming the path before wiring", () => {
    const repo = tempRepo();
    const missing = path.join(repo, "missing-rounds.json");
    const result = runCli(
      ["run", "--goal", "Create hello.txt", "--answers", missing],
      { cwd: repo, env: envWithoutApiKey() },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(missing);
    expect(result.stdout).toBe("");
  });

  test("--answers with invalid JSON exits 1 naming the path before wiring", () => {
    const repo = tempRepo();
    const file = path.join(repo, "bad-rounds.json");
    writeFileSync(file, "{not json", "utf8");
    const result = runCli(
      ["run", "--goal", "Create hello.txt", "--answers", file],
      { cwd: repo, env: envWithoutApiKey() },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(file);
    expect(result.stdout).toBe("");
  });

  test("--help mentions --role-timeout-ms", () => {
    const result = runCli(["--help"], { cwd: root });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("--role-timeout-ms");
  });

  test("invalid --role-timeout-ms exits 1 naming the flag before wiring", () => {
    for (const invalid of ["abc", "0", "-5", "1.5", "9007199254740992"]) {
      const repo = tempRepo();
      const result = runCli(
        ["run", "--goal", "Create hello.txt", "--role-timeout-ms", invalid],
        { cwd: repo, env: envWithoutApiKey() },
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("--role-timeout-ms");
      expect(result.stderr).not.toContain("OPENCODE_API_KEY");
      expect(result.stdout).toBe("");
    }
  });
});
