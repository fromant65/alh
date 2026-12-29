import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { ArtifactStore } from "../src/artifacts/store";
import { sha256File } from "../src/gate/seal";
import { gitTreeHash } from "../src/gate/tree";
import { readEvents } from "../src/ledger/log";
import { runLogPath, storeRoot } from "../src/store/paths";

const root = path.resolve(import.meta.dir, "..");
const cliScript = path.join(root, "src", "cli.ts");

const tempRoots: string[] = [];

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeRoot(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "alh-cli-native-"));
  tempRoots.push(dir);
  return dir;
}

function writeFile(dir: string, rel: string, content: string | Uint8Array): void {
  const file = path.join(dir, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

interface RepoFixture {
  root: string;
  repo: string;
  base: string;
}

function initRepo(): RepoFixture {
  const repoRoot = makeRoot();
  const repo = path.join(repoRoot, "repo");
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "alh-cli-test");
  git(repo, "config", "user.email", "alh-cli@test.invalid");
  git(repo, "config", "commit.gpgsign", "false");
  writeFile(repo, "src/app.txt", "base\n");
  git(repo, "add", "src/app.txt");
  git(repo, "commit", "-qm", "initial");
  return { root: repoRoot, repo, base: git(repo, "rev-parse", "HEAD") };
}

function landEnv(repoRoot: string): Record<string, string> {
  return {
    ALH_WORKTREE_ROOT: path.join(repoRoot, "worktrees"),
    XDG_STATE_HOME: path.join(repoRoot, "state"),
  };
}

interface RunOptions {
  env?: Record<string, string>;
}

function runCli(args: readonly string[], options: RunOptions = {}) {
  return spawnSync(process.execPath, [cliScript, ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ...options.env },
  });
}

function runJson(args: readonly string[], options: RunOptions = {}): any {
  const result = runCli(args, options);
  expect(result.status).toBe(0);
  expect(result.stderr).toBe("");
  return JSON.parse(result.stdout);
}

function expectError(
  args: readonly string[],
  pattern?: RegExp,
  options: RunOptions = {},
) {
  const result = runCli(args, options);
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toMatch(/^error: /);
  if (pattern !== undefined) expect(result.stderr).toMatch(pattern);
  return result;
}

function startRun(repo: string, runId: string, goal = "test goal"): any {
  return runJson(["ledger", "start", "--run", runId, "--goal", goal, "--cwd", repo]);
}

describe("alh CLI help", () => {
  test("help lists native commands and exits 0", () => {
    const result = runCli(["--help"]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    for (const token of [
      "ledger",
      "gate",
      "artifact",
      "land",
      "publish",
      "runs",
      "log",
      "status",
      "config install-open-code",
      "--cwd",
      "--allow-env",
    ]) {
      expect(result.stdout).toContain(token);
    }
  });

  test("help documents all real command flags", () => {
    const result = runCli(["--help"]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    for (const token of [
      "artifact put --file <path> --kind <kind> --producer <name> [--run <id>] [--task <id>] [--media-type <type>]",
      "--post-gate-command",
      "--post-gate-command-id",
      "--post-gate-timeout-ms",
      "--allow-env",
      "--clear-fallbacks",
      "config backups list",
      "config backups restore",
      "--cwd",
    ]) {
      expect(result.stdout).toContain(token);
    }
  });

  test("unknown or missing command prints usage to stderr and exits 2", () => {
    for (const args of [
      ["bogus"],
      [],
      ["gate", "bogus"],
      ["ledger"],
      ["artifact"],
      ["config"],
      ["config", "bogus"],
      ["config", "backups", "bogus"],
    ]) {
      const result = runCli(args);
      expect(result.status).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("usage: alh <command> [options]");
    }
  });
});

describe("CLI argument parsing", () => {
  test("rejects duplicate flags in both syntaxes", () => {
    const { repo } = initRepo();
    expectError(
      ["ledger", "start", "--run", "run-1", "--run", "run-2", "--goal", "g", "--cwd", repo],
      /duplicate/i,
    );
    expectError(
      ["ledger", "start", "--run=run-1", "--run=run-1", "--goal=g", "--cwd", repo],
      /duplicate/i,
    );
    expectError(
      ["ledger", "start", "--run", "run-1", "--goal=g", "--goal=g", "--cwd", repo],
      /duplicate/i,
    );
    expectError(["runs", "--cwd", repo, "--cwd", repo], /duplicate/i);
  });

  test("accepts values starting with -- when they are not known options or a terminator", () => {
    const { repo } = initRepo();
    const started = runJson([
      "ledger",
      "start",
      "--run",
      "run-1",
      "--goal",
      "--fix bug",
      "--cwd",
      repo,
    ]);
    expect(started.goal).toBe("--fix bug");

    const startedEquals = runJson([
      "ledger",
      "start",
      "--run",
      "run-2",
      "--goal=--fix",
      "--cwd",
      repo,
    ]);
    expect(startedEquals.goal).toBe("--fix");
  });

  test("reports missing values when the next token is a known option or terminator", () => {
    const { repo } = initRepo();
    expectError(
      ["ledger", "start", "--run", "run-1", "--goal", "--run", "run-2", "--cwd", repo],
      /goal|requires|value/i,
    );
    expectError(
      ["ledger", "start", "--run", "run-1", "--goal", "--", "--cwd", repo],
      /goal|requires|value/i,
    );
    expectError(
      [
        "gate",
        "run",
        "--run",
        "run-1",
        "--command-id",
        "c",
        "--timeout-ms",
        "--",
        "--",
        "true",
      ],
      /timeout|requires|value/i,
    );
  });
});

describe("alh ledger", () => {
  test("start/finish round-trips v2 events and rejects invalid transitions", () => {
    const { repo } = initRepo();
    const logFile = runLogPath(storeRoot(repo), "run-1");

    const started = startRun(repo, "run-1", "ship it");
    expect(started).toMatchObject({
      v: 2,
      seq: 0,
      run_id: "run-1",
      type: "run_started",
      goal: "ship it",
    });
    expect(typeof started.ts).toBe("string");
    expect(new Date(started.ts).toISOString()).toBe(started.ts);

    const lines = readFileSync(logFile, "utf8").trimEnd().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toEqual(started);
    expect((JSON.parse(lines[0]!) as { v: number }).v).toBe(2);

    expectError(
      ["ledger", "start", "--run", "run-1", "--goal", "again", "--cwd", repo],
      /already|started/i,
    );
    expect(readEvents(logFile)).toHaveLength(1);

    expectError(
      ["ledger", "finish", "--run", "run-2", "--outcome", "done", "--cwd", repo],
      /not.*started|started/i,
    );

    startRun(repo, "run-3", "invalid outcome");
    expectError(
      ["ledger", "finish", "--run", "run-3", "--outcome", "bogus", "--cwd", repo],
      /outcome/i,
    );
    expect(readEvents(runLogPath(storeRoot(repo), "run-3")).map((e) => e.type)).toEqual([
      "run_started",
    ]);

    const finished = runJson(["ledger", "finish", "--run", "run-1", "--outcome", "done", "--cwd", repo]);
    expect(finished).toMatchObject({
      v: 2,
      seq: 1,
      run_id: "run-1",
      type: "run_finished",
      outcome: "done",
    });
    const finalLines = readFileSync(logFile, "utf8").trimEnd().split("\n");
    expect(finalLines).toHaveLength(2);
    expect(JSON.parse(finalLines[1]!)).toEqual(finished);

    expectError(
      ["ledger", "finish", "--run", "run-1", "--outcome", "failed", "--cwd", repo],
      /finished/i,
    );
    expectError(
      ["ledger", "start", "--run", "run-4", "--goal", "", "--cwd", repo],
      /goal/i,
    );
    expectError(
      ["ledger", "start", "--run", "../escape", "--goal", "g", "--cwd", repo],
      /run_id|invalid/i,
    );
  });

  test("finish waits for an in-flight gate run and appends after gate_sealed", async () => {
    const { repo } = initRepo();
    startRun(repo, "run-1", "race gate and finish");
    const marker = path.join(repo, "gate-running.marker");

    const runCliAsync = (
      args: readonly string[],
    ): Promise<{ status: number | null; stdout: string; stderr: string }> =>
      new Promise((resolve) => {
        const child = spawn(process.execPath, [cliScript, ...args], {
          cwd: root,
          env: process.env,
          stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk: Buffer) => {
          stdout += chunk.toString("utf8");
        });
        child.stderr.on("data", (chunk: Buffer) => {
          stderr += chunk.toString("utf8");
        });
        child.on("close", (status) => resolve({ status, stdout, stderr }));
      });

    const gatePromise = runCliAsync([
      "gate",
      "run",
      "--run",
      "run-1",
      "--command-id",
      "slow",
      "--cwd",
      repo,
      "--",
      "sh",
      "-c",
      `touch ${JSON.stringify(marker)}; sleep 0.35`,
    ]);

    const deadline = Date.now() + 5_000;
    while (!existsSync(marker)) {
      if (Date.now() > deadline) throw new Error("gate command did not start in time");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    const finishPromise = runCliAsync([
      "ledger",
      "finish",
      "--run",
      "run-1",
      "--outcome",
      "done",
      "--cwd",
      repo,
    ]);
    const [gate, finish] = await Promise.all([gatePromise, finishPromise]);

    expect(gate.status).toBe(0);
    expect(gate.stderr).toBe("");
    expect(finish.status).toBe(0);
    expect(finish.stderr).toBe("");

    const events = readEvents(runLogPath(storeRoot(repo), "run-1"), "run-1");
    expect(events.map((event) => event.type)).toEqual([
      "run_started",
      "gate_sealed",
      "run_finished",
    ]);
    expect(events.map((event) => event.seq)).toEqual([0, 1, 2]);
  });
});

describe("alh gate run", () => {
  test("pass persists log/seal artifacts and ledger evidence without overwriting", () => {
    const { repo } = initRepo();
    writeFile(repo, "tests/app.test.ts", "test\n");
    startRun(repo, "run-1", "gate pass");
    const tree = gitTreeHash(repo);

    const result = runCli([
      "gate",
      "run",
      "--run",
      "run-1",
      "--command-id",
      "unit.test",
      "--task",
      "T-1",
      "--cwd",
      repo,
      "--",
      "sh",
      "-c",
      "echo gate-ok",
    ]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const output = JSON.parse(result.stdout);

    expect(output).toMatchObject({
      run_id: "run-1",
      task_id: "T-1",
      command_id: "unit.test",
      outcome: "pass",
    });
    expect("reason" in output).toBe(false);
    expect(output.seal).toMatchObject({
      version: 2,
      command_id: "unit.test",
      command: ["sh", "-c", "echo gate-ok"],
      exit_code: 0,
      signal: null,
      tree_hash: tree,
      result: "pass",
    });
    expect(output.seal.tree_hash).toBe(gitTreeHash(repo));
    expect(Number.isNaN(Date.parse(output.seal.started_at))).toBe(false);
    expect(Number.isNaN(Date.parse(output.seal.ended_at))).toBe(false);
    expect(Date.parse(output.seal.ended_at)).toBeGreaterThanOrEqual(
      Date.parse(output.seal.started_at),
    );
    expect(output.seal.env_allow).toEqual([...output.seal.env_allow].sort());
    expect(new Set(output.seal.env_allow).size).toBe(output.seal.env_allow.length);
    expect(output.seal.env_allow).toContain("PATH");
    expect(path.isAbsolute(output.log_path)).toBe(true);
    expect(path.isAbsolute(output.seal_path)).toBe(true);
    expect(path.dirname(output.log_path)).toBe(
      path.join(storeRoot(repo), "runs", "run-1", "gates"),
    );
    expect(existsSync(output.log_path)).toBe(true);
    expect(existsSync(output.seal_path)).toBe(true);
    expect(readFileSync(output.log_path, "utf8")).toContain("gate-ok");
    expect(JSON.parse(readFileSync(output.seal_path, "utf8"))).toEqual(output.seal);
    expect(output.log_ref).toMatch(/^artifact:\/\/sha256\/[0-9a-f]{64}$/);
    expect(output.seal_ref).toMatch(/^artifact:\/\/sha256\/[0-9a-f]{64}$/);

    const store = ArtifactStore.open(storeRoot(repo));
    const logStat = store.stat(output.log_ref);
    expect(logStat).toMatchObject({
      kind: "log",
      producer: "alh-gate",
      run_id: "run-1",
      task_id: "T-1",
    });
    expect(Array.from(store.get(logStat.ref))).toEqual(
      Array.from(readFileSync(output.log_path)),
    );
    const sealStat = store.stat(output.seal_ref);
    expect(sealStat).toMatchObject({
      kind: "evidence",
      producer: "alh-gate",
      run_id: "run-1",
      task_id: "T-1",
    });
    expect(Buffer.from(store.get(sealStat.ref)).toString("utf8")).toBe(
      readFileSync(output.seal_path, "utf8"),
    );

    const events = readEvents(runLogPath(storeRoot(repo), "run-1"));
    expect(events.map((event) => event.type)).toEqual(["run_started", "gate_sealed"]);
    expect(events[1]).toMatchObject({
      v: 2,
      seq: 1,
      type: "gate_sealed",
      task_id: "T-1",
      command_id: "unit.test",
      tree_hash: tree,
      result: "pass",
      seal_ref: output.seal_ref,
      log_ref: output.log_ref,
    });

    const second = runJson([
      "gate",
      "run",
      "--run",
      "run-1",
      "--command-id",
      "unit.test",
      "--task",
      "T-1",
      "--cwd",
      repo,
      "--",
      "sh",
      "-c",
      "echo second-ok",
    ]);
    expect(second.outcome).toBe("pass");
    expect(second.log_path).not.toBe(output.log_path);
    expect(second.seal_path).not.toBe(output.seal_path);
    expect(readFileSync(output.log_path, "utf8")).toContain("gate-ok");
    expect(readFileSync(second.log_path, "utf8")).toContain("second-ok");
  });

  test("fail and worktree-mutating invalid outcomes still exit 0 and append gates", () => {
    const { repo } = initRepo();
    startRun(repo, "run-1", "gate outcomes");

    const failed = runJson([
      "gate",
      "run",
      "--run",
      "run-1",
      "--command-id",
      "fail.test",
      "--cwd",
      repo,
      "--",
      "sh",
      "-c",
      "echo boom; exit 7",
    ]);
    expect(failed.outcome).toBe("fail");
    expect(failed.seal.result).toBe("fail");
    expect(failed.seal.version).toBe(2);
    expect(failed.seal.command).toEqual(["sh", "-c", "echo boom; exit 7"]);
    expect(failed.seal.exit_code).toBe(7);
    expect(failed.seal.signal).toBeNull();
    expect("task_id" in failed).toBe(false);
    expect("reason" in failed).toBe(false);
    expect(readFileSync(failed.log_path, "utf8")).toContain("boom");

    const invalid = runJson([
      "gate",
      "run",
      "--run",
      "run-1",
      "--command-id",
      "mutate.test",
      "--task",
      "T-2",
      "--cwd",
      repo,
      "--",
      "sh",
      "-c",
      "echo dirty >> src/app.txt",
    ]);
    expect(invalid.outcome).toBe("invalid");
    expect(invalid.seal.result).toBe("invalid");
    expect(invalid.seal.version).toBe(2);
    expect(invalid.seal.exit_code).toBe(0);
    expect(invalid.seal.tree_hash).toBe(failed.seal.tree_hash);
    expect(invalid.reason).toMatch(/tree changed/i);
    expect(existsSync(invalid.seal_path)).toBe(true);

    const events = readEvents(runLogPath(storeRoot(repo), "run-1"));
    expect(events.map((event) => event.type)).toEqual([
      "run_started",
      "gate_sealed",
      "gate_sealed",
    ]);
    expect(events[1]).toMatchObject({
      type: "gate_sealed",
      command_id: "fail.test",
      result: "fail",
      tree_hash: failed.seal.tree_hash,
    });
    expect("task_id" in events[1]!).toBe(false);
    expect(events[2]).toMatchObject({
      type: "gate_sealed",
      task_id: "T-2",
      command_id: "mutate.test",
      result: "invalid",
      tree_hash: failed.seal.tree_hash,
    });
  });

  test("requires an active run before executing the command", () => {
    const { repo } = initRepo();
    const marker = path.join(repo, "marker-active.txt");
    const command = ["sh", "-c", `touch ${JSON.stringify(marker)}`];

    expectError(
      [
        "gate",
        "run",
        "--run",
        "never-started",
        "--command-id",
        "c",
        "--cwd",
        repo,
        "--",
        ...command,
      ],
      /started|active/i,
    );
    expect(existsSync(marker)).toBe(false);

    startRun(repo, "run-1", "finished run");
    runJson(["ledger", "finish", "--run", "run-1", "--outcome", "done", "--cwd", repo]);
    expectError(
      ["gate", "run", "--run", "run-1", "--command-id", "c", "--cwd", repo, "--", ...command],
      /finished/i,
    );
    expect(existsSync(marker)).toBe(false);
  });

  test("validates flags, timeout, and argv before running", () => {
    const { repo } = initRepo();
    startRun(repo, "run-1", "flag validation");
    const marker = path.join(repo, "marker-flags.txt");
    const command = ["--", "sh", "-c", `touch ${JSON.stringify(marker)}`];

    expectError(
      ["gate", "run", "--run", "run-1", "--command-id", "c", "--cwd", repo, "sh", "-c", "true"],
      /unexpected|argument|--/i,
    );
    expectError(
      ["gate", "run", "--run", "run-1", "--command-id", "c", "--cwd", repo, "--"],
      /command|argv|after --/i,
    );
    expectError(
      [
        "gate",
        "run",
        "--run",
        "run-1",
        "--command-id",
        "c",
        "--timeout-ms",
        "0",
        "--cwd",
        repo,
        ...command,
      ],
      /timeout|positive/i,
    );
    expectError(
      [
        "gate",
        "run",
        "--run",
        "run-1",
        "--command-id",
        "c",
        "--timeout-ms",
        "abc",
        "--cwd",
        repo,
        ...command,
      ],
      /timeout|positive/i,
    );
    expectError(
      [
        "gate",
        "run",
        "--run",
        "run-1",
        "--command-id",
        "c",
        "--timeout-ms",
        "1.5",
        "--cwd",
        repo,
        ...command,
      ],
      /timeout|positive/i,
    );
    expectError(
      ["gate", "run", "--run", "run-1", "--cwd", repo, ...command],
      /command-id|required/i,
    );
    expectError(
      [
        "gate",
        "run",
        "--run",
        "run-1",
        "--command-id",
        "c",
        "--timeout-ms",
        "--cwd",
        repo,
        ...command,
      ],
      /timeout|value/i,
    );
    expect(existsSync(marker)).toBe(false);
  });

  test("fails closed with no seal or event when the gate tree cannot be pinned", () => {
    const { root: repoRoot, repo } = initRepo();
    startRun(repo, "run-1", "pin failure");
    const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    const binDir = path.join(repoRoot, "fake-bin");
    mkdirSync(binDir, { recursive: true });
    const shim = path.join(binDir, "git");
    writeFileSync(
      shim,
      [
        "#!/bin/sh",
        'if [ "$1" = "update-ref" ]; then',
        '  echo "fake git: update-ref rejected" >&2',
        "  exit 128",
        "fi",
        `exec ${JSON.stringify(realGit)} "$@"`,
        "",
      ].join("\n"),
    );
    chmodSync(shim, 0o755);
    const env = { PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}` };

    expectError(
      [
        "gate",
        "run",
        "--run",
        "run-1",
        "--command-id",
        "pin.test",
        "--cwd",
        repo,
        "--",
        "sh",
        "-c",
        "echo should-not-run",
      ],
      /pin/i,
      { env },
    );

    expect(readEvents(runLogPath(storeRoot(repo), "run-1")).map((e) => e.type)).toEqual([
      "run_started",
    ]);
    const gatesDir = path.join(storeRoot(repo), "runs", "run-1", "gates");
    expect(existsSync(gatesDir) ? readdirSync(gatesDir) : []).toEqual([]);
  });

  test("filters child env to base, curated, and env-allowed names without leaking values", () => {
    const { repo } = initRepo();
    startRun(repo, "run-1", "env filtering");
    const gate = runJson(
      [
        "gate",
        "run",
        "--run",
        "run-1",
        "--command-id",
        "env.test",
        "--cwd",
        repo,
        "--",
        "sh",
        "-c",
        [
          'test -z "$ALH_CLI_SECRET_TOKEN"',
          'test -z "$ALH_CLI_UNLISTED"',
          'test -z "$PIP_INDEX_URL"',
          'test -z "$GOPROXY"',
          'test -z "$NPM_CONFIG_TOKEN"',
          'test -z "$ALH_GATE_ENV_ALLOW"',
          'test "$ALH_CLI_ALLOWED" = "allowed-cli-value"',
          'test "$GOPATH" = "/tmp/alh-fake-gopath-cli"',
          'test -n "$PATH"',
        ].join(" && "),
      ],
      {
        env: {
          ALH_CLI_SECRET_TOKEN: "cli-secret-xyz",
          ALH_CLI_UNLISTED: "unlisted-cli-value",
          ALH_CLI_ALLOWED: "allowed-cli-value",
          ALH_GATE_ENV_ALLOW: "ALH_CLI_ALLOWED",
          GOPATH: "/tmp/alh-fake-gopath-cli",
          PIP_INDEX_URL: "https://user:pass@example.invalid/simple",
          GOPROXY: "https://proxy.invalid",
          NPM_CONFIG_TOKEN: "npm-token-value",
        },
      },
    );

    expect(gate.outcome).toBe("pass");
    expect(gate.seal.env_allow).toEqual([...gate.seal.env_allow].sort());
    expect(new Set(gate.seal.env_allow).size).toBe(gate.seal.env_allow.length);
    expect(gate.seal.env_allow).toContain("PATH");
    expect(gate.seal.env_allow).toContain("GOPATH");
    expect(gate.seal.env_allow).toContain("ALH_CLI_ALLOWED");
    expect(gate.seal.env_allow).not.toContain("ALH_CLI_SECRET_TOKEN");
    expect(gate.seal.env_allow).not.toContain("ALH_CLI_UNLISTED");
    expect(gate.seal.env_allow).not.toContain("ALH_GATE_ENV_ALLOW");
    expect(gate.seal.env_allow).not.toContain("PIP_INDEX_URL");
    expect(gate.seal.env_allow).not.toContain("GOPROXY");
    expect(gate.seal.env_allow).not.toContain("NPM_CONFIG_TOKEN");
    expect(gate.seal.env_hash).toMatch(/^[0-9a-f]{64}$/);

    const serializedOutput = JSON.stringify(gate);
    const sealText = readFileSync(gate.seal_path, "utf8");
    for (const text of [serializedOutput, sealText]) {
      expect(text).not.toContain("cli-secret-xyz");
      expect(text).not.toContain("unlisted-cli-value");
      expect(text).not.toContain("npm-token-value");
    }
  });

  test("--allow-env accepts a comma list, passes values, and changes env_hash", () => {
    const { repo } = initRepo();
    startRun(repo, "run-1", "allow env");

    const runWithValue = (value: string, expected: string) =>
      runJson(
        [
          "gate",
          "run",
          "--run",
          "run-1",
          "--command-id",
          "env.allow",
          "--allow-env",
          "ALH_CLI_ALLOWED,ALH_CLI_EXTRA",
          "--cwd",
          repo,
          "--",
          "sh",
          "-c",
          `test "$ALH_CLI_ALLOWED" = "${expected}" && test "$ALH_CLI_EXTRA" = "extra-value" && test -z "$ALH_CLI_RUNTIME_EXTRA"`,
        ],
        {
          env: {
            ALH_CLI_ALLOWED: value,
            ALH_CLI_EXTRA: "extra-value",
            ALH_CLI_RUNTIME_EXTRA: "must-not-pass",
            ALH_GATE_ENV_ALLOW: "",
          },
        },
      );

    const valueOne = runWithValue("value-one", "value-one");
    const valueTwo = runWithValue("value-two", "value-two");
    for (const gate of [valueOne, valueTwo]) {
      expect(gate.outcome).toBe("pass");
      expect(gate.seal.env_allow).toContain("ALH_CLI_ALLOWED");
      expect(gate.seal.env_allow).toContain("ALH_CLI_EXTRA");
      expect(gate.seal.env_allow).not.toContain("ALH_CLI_RUNTIME_EXTRA");
      expect(gate.seal.env_allow).toEqual([...gate.seal.env_allow].sort());
    }
    expect(valueOne.seal.env_hash).not.toBe(valueTwo.seal.env_hash);
  });

  test("rejects invalid allow-env and ALH_GATE_ENV_ALLOW names before running", () => {
    const { root: repoRoot, repo } = initRepo();
    startRun(repo, "run-1", "invalid allow env");
    const cases: Array<{ marker: string; args: string[]; env?: Record<string, string> }> = [
      {
        marker: path.join(repoRoot, "marker-allow-flag.txt"),
        args: ["--allow-env", "1BAD"],
      },
      {
        marker: path.join(repoRoot, "marker-allow-list.txt"),
        args: ["--allow-env", "GOOD_NAME,BAD-NAME"],
      },
      {
        marker: path.join(repoRoot, "marker-allow-env.txt"),
        args: [],
        env: { ALH_GATE_ENV_ALLOW: "BAD NAME" },
      },
      {
        marker: path.join(repoRoot, "marker-allow-env-list.txt"),
        args: [],
        env: { ALH_GATE_ENV_ALLOW: "GOOD_NAME,9BAD" },
      },
    ];

    for (const testCase of cases) {
      expectError(
        [
          "gate",
          "run",
          "--run",
          "run-1",
          "--command-id",
          "env.invalid",
          ...testCase.args,
          "--cwd",
          repo,
          "--",
          "sh",
          "-c",
          `touch ${JSON.stringify(testCase.marker)}`,
        ],
        /invalid.*environment|allow-env|env/i,
        testCase.env === undefined ? {} : { env: testCase.env },
      );
      expect(existsSync(testCase.marker)).toBe(false);
    }

    expect(readEvents(runLogPath(storeRoot(repo), "run-1")).map((event) => event.type)).toEqual([
      "run_started",
    ]);
  });
});

describe("alh gate verify", () => {
  function setupGate() {
    const fixture = initRepo();
    writeFile(fixture.repo, "tests/a.test.ts", "test\n");
    startRun(fixture.repo, "run-1", "verify");
    const gate = runJson([
      "gate",
      "run",
      "--run",
      "run-1",
      "--command-id",
      "unit",
      "--task",
      "T-1",
      "--cwd",
      fixture.repo,
      "--",
      "sh",
      "-c",
      "echo ok",
    ]);
    return { ...fixture, gate };
  }

  test("re-derives all hashes plus pinned check and flags tampering", () => {
    const { root: repoRoot, repo, gate } = setupGate();
    const seal = JSON.parse(readFileSync(gate.seal_path, "utf8"));

    const valid = runJson([
      "gate",
      "verify",
      "--seal",
      path.relative(repo, gate.seal_path),
      "--log",
      path.relative(repo, gate.log_path),
      "--cwd",
      repo,
    ]);
    expect(valid.valid).toBe(true);
    expect(valid).toMatchObject({
      valid: true,
      version: 2,
      integrity_ok: true,
      passed: true,
      result: "pass",
    });
    expect(Object.keys(valid.checks).sort()).toEqual([
      "cache_key",
      "env",
      "log",
      "pinned",
      "test_files",
      "tree",
    ]);
    for (const name of [
      "tree",
      "test_files",
      "env",
      "cache_key",
      "log",
      "pinned",
    ] as const) {
      expect(valid.checks[name].ok).toBe(true);
      expect(typeof valid.checks[name].expected).toBe("string");
      expect(typeof valid.checks[name].actual).toBe("string");
      expect(valid.checks[name].expected).toBe(valid.checks[name].actual);
    }
    expect(valid.checks.tree.expected).toBe(seal.tree_hash);
    expect(valid.checks.test_files.expected).toBe(seal.test_files_hash);
    expect(valid.checks.env.expected).toBe(seal.env_hash);
    expect(valid.checks.cache_key.expected).toBe(seal.cache_key);
    expect(valid.checks.log.expected).toBe(seal.log_sha256);
    expect(valid.checks.log.actual).toBe(sha256File(gate.log_path));
    expect(valid.checks.pinned.expected).toBe(seal.tree_hash);
    expect(valid.checks.pinned.actual).toBe(seal.tree_hash);

    const originalLog = readFileSync(gate.log_path);
    writeFileSync(
      gate.log_path,
      Buffer.concat([originalLog, Buffer.from("tampered\n")]),
    );
    const badLog = runJson([
      "gate",
      "verify",
      "--seal",
      gate.seal_path,
      "--log",
      gate.log_path,
      "--cwd",
      repo,
    ]);
    expect(badLog.valid).toBe(false);
    expect(badLog.integrity_ok).toBe(false);
    expect(badLog.version).toBe(2);
    expect(badLog.result).toBe("pass");
    expect(badLog.checks.log.ok).toBe(false);
    expect(badLog.checks.log.expected).toBe(seal.log_sha256);
    expect(badLog.checks.log.actual).not.toBe(seal.log_sha256);
    expect(badLog.checks.tree.ok).toBe(true);
    expect(badLog.checks.pinned.ok).toBe(true);
    writeFileSync(gate.log_path, originalLog);

    const envSealPath = path.join(repoRoot, "env-seal.json");
    writeFileSync(
      envSealPath,
      `${JSON.stringify({ ...seal, env_hash: "0".repeat(64) }, null, 2)}\n`,
    );
    const badEnv = runJson([
      "gate",
      "verify",
      "--seal",
      envSealPath,
      "--log",
      gate.log_path,
      "--cwd",
      repo,
    ]);
    expect(badEnv.valid).toBe(false);
    expect(badEnv.integrity_ok).toBe(false);
    expect(badEnv.checks.env.ok).toBe(false);
    expect(badEnv.checks.cache_key.ok).toBe(false);
    expect(badEnv.checks.tree.ok).toBe(true);
    expect(badEnv.checks.test_files.ok).toBe(true);
    expect(badEnv.checks.log.ok).toBe(true);
    expect(badEnv.checks.pinned.ok).toBe(true);

    const testsSealPath = path.join(repoRoot, "tests-seal.json");
    writeFileSync(
      testsSealPath,
      `${JSON.stringify({ ...seal, test_files_hash: "1".repeat(64) }, null, 2)}\n`,
    );
    const badTests = runJson([
      "gate",
      "verify",
      "--seal",
      testsSealPath,
      "--log",
      gate.log_path,
      "--cwd",
      repo,
    ]);
    expect(badTests.valid).toBe(false);
    expect(badTests.integrity_ok).toBe(false);
    expect(badTests.checks.test_files.ok).toBe(false);
    expect(badTests.checks.cache_key.ok).toBe(false);
    expect(badTests.checks.tree.ok).toBe(true);
    expect(badTests.checks.pinned.ok).toBe(true);

    const cacheSealPath = path.join(repoRoot, "cache-seal.json");
    writeFileSync(
      cacheSealPath,
      `${JSON.stringify({ ...seal, cache_key: "f".repeat(64) }, null, 2)}\n`,
    );
    const badCache = runJson([
      "gate",
      "verify",
      "--seal",
      cacheSealPath,
      "--log",
      gate.log_path,
      "--cwd",
      repo,
    ]);
    expect(badCache.valid).toBe(false);
    expect(badCache.integrity_ok).toBe(false);
    expect(badCache.passed).toBe(true);
    expect(badCache.result).toBe("pass");
    expect(badCache.checks.cache_key.ok).toBe(false);
    expect(badCache.checks.tree.ok).toBe(true);
    expect(badCache.checks.test_files.ok).toBe(true);
    expect(badCache.checks.env.ok).toBe(true);
    expect(badCache.checks.log.ok).toBe(true);
    expect(badCache.checks.pinned.ok).toBe(true);
  });

  test("reports an authentic fail seal as intact but not valid", () => {
    const { repo } = initRepo();
    writeFile(repo, "tests/app.test.ts", "test\n");
    startRun(repo, "run-1", "failed verify");
    const failed = runJson([
      "gate",
      "run",
      "--run",
      "run-1",
      "--command-id",
      "unit.fail",
      "--cwd",
      repo,
      "--",
      "sh",
      "-c",
      "exit 7",
    ]);
    expect(failed.outcome).toBe("fail");
    expect(failed.seal.exit_code).toBe(7);

    const verify = runJson([
      "gate",
      "verify",
      "--seal",
      failed.seal_path,
      "--log",
      failed.log_path,
      "--cwd",
      repo,
    ]);
    expect(verify).toMatchObject({
      valid: false,
      version: 2,
      integrity_ok: true,
      passed: false,
      result: "fail",
    });
    for (const name of [
      "tree",
      "test_files",
      "env",
      "cache_key",
      "log",
      "pinned",
    ] as const) {
      expect(verify.checks[name].ok).toBe(true);
    }
  });

  test("fails integrity when the pinned gate ref is missing or points elsewhere", () => {
    const { repo, gate } = setupGate();
    const seal = JSON.parse(readFileSync(gate.seal_path, "utf8"));
    const ref = `refs/alh/gates/${seal.tree_hash}`;

    git(repo, "update-ref", "-d", ref);
    const missing = runJson([
      "gate",
      "verify",
      "--seal",
      gate.seal_path,
      "--log",
      gate.log_path,
      "--cwd",
      repo,
    ]);
    expect(missing.valid).toBe(false);
    expect(missing.integrity_ok).toBe(false);
    expect(missing.checks.pinned).toEqual({
      ok: false,
      expected: seal.tree_hash,
      actual: "",
    });
    expect(missing.checks.tree.ok).toBe(true);

    git(repo, "update-ref", ref, "HEAD");
    const moved = runJson([
      "gate",
      "verify",
      "--seal",
      gate.seal_path,
      "--log",
      gate.log_path,
      "--cwd",
      repo,
    ]);
    expect(moved.valid).toBe(false);
    expect(moved.integrity_ok).toBe(false);
    expect(moved.checks.pinned.ok).toBe(false);
    expect(moved.checks.pinned.expected).toBe(seal.tree_hash);
    expect(moved.checks.pinned.actual).not.toBe(seal.tree_hash);
    expect(moved.checks.pinned.actual).toMatch(/^[0-9a-f]{40}$/);
    expect(moved.checks.tree.ok).toBe(true);
  });

  test("returns structured JSON when the sealed tree hash is missing", () => {
    const { root: repoRoot, repo, gate } = setupGate();
    const seal = JSON.parse(readFileSync(gate.seal_path, "utf8"));
    const missingSealPath = path.join(repoRoot, "missing-tree-seal.json");
    writeFileSync(
      missingSealPath,
      `${JSON.stringify({ ...seal, tree_hash: "e".repeat(40) }, null, 2)}\n`,
    );

    const result = runJson([
      "gate",
      "verify",
      "--seal",
      missingSealPath,
      "--log",
      gate.log_path,
      "--cwd",
      repo,
    ]);
    expect(result.valid).toBe(false);
    expect(result.version).toBe(2);
    expect(result.integrity_ok).toBe(false);
    expect(result.checks.tree.ok).toBe(false);
    expect(result.checks.tree.expected).toBe("e".repeat(40));
    expect(result.checks.tree.actual).toMatch(/^[0-9a-f]{40}$/);
    expect(result.checks.test_files.ok).toBe(false);
    expect(result.checks.test_files.actual).toBe("");
    expect(result.checks.env.ok).toBe(false);
    expect(result.checks.env.actual).toBe("");
    expect(result.checks.pinned.ok).toBe(false);
    expect(result.checks.pinned.actual).toBe("");
  });

  test("inspects v1 legacy seals read-only with legacy true and valid false", () => {
    const { root: repoRoot, repo, gate } = setupGate();
    const v2 = JSON.parse(readFileSync(gate.seal_path, "utf8"));
    const v1 = {
      version: 1,
      command_id: v2.command_id,
      tree_hash: v2.tree_hash,
      test_files_hash: v2.test_files_hash,
      env_hash: v2.env_hash,
      cache_key: v2.cache_key,
      log_sha256: v2.log_sha256,
      result: v2.result,
      created_at: v2.created_at,
    };
    const v1Path = path.join(repoRoot, "legacy-v1.json");
    writeFileSync(v1Path, `${JSON.stringify(v1, null, 2)}\n`);

    const result = runJson([
      "gate",
      "verify",
      "--seal",
      v1Path,
      "--log",
      gate.log_path,
      "--cwd",
      repo,
    ]);
    expect(result.valid).toBe(false);
    expect(result.legacy).toBe(true);
    expect(result.version).toBe(1);
    expect(result.passed).toBe(true);
    expect(result.result).toBe("pass");
    expect(typeof result.integrity_ok).toBe("boolean");
    expect(Object.keys(result.checks).sort()).toEqual([
      "cache_key",
      "env",
      "log",
      "pinned",
      "test_files",
      "tree",
    ]);
    for (const name of [
      "tree",
      "test_files",
      "env",
      "cache_key",
      "log",
      "pinned",
    ] as const) {
      expect(typeof result.checks[name].ok).toBe("boolean");
      expect(typeof result.checks[name].expected).toBe("string");
      expect(typeof result.checks[name].actual).toBe("string");
    }
  });

  test("recomputes env from seal env_allow without an allow flag", () => {
    const { repo } = initRepo();
    writeFile(repo, "tests/app.test.ts", "test\n");
    startRun(repo, "run-1", "verify env");
    const gate = runJson(
      [
        "gate",
        "run",
        "--run",
        "run-1",
        "--command-id",
        "env.verify",
        "--allow-env",
        "ALH_CLI_ALLOWED",
        "--cwd",
        repo,
        "--",
        "sh",
        "-c",
        'test "$ALH_CLI_ALLOWED" = "value-one"',
      ],
      { env: { ALH_CLI_ALLOWED: "value-one", ALH_GATE_ENV_ALLOW: "" } },
    );
    expect(gate.outcome).toBe("pass");
    expect(gate.seal.env_allow).toContain("ALH_CLI_ALLOWED");

    const verifyArgs = [
      "gate",
      "verify",
      "--seal",
      gate.seal_path,
      "--log",
      gate.log_path,
      "--cwd",
      repo,
    ];
    const valid = runJson(verifyArgs, {
      env: { ALH_CLI_ALLOWED: "value-one", ALH_GATE_ENV_ALLOW: "" },
    });
    expect(valid.valid).toBe(true);
    expect(valid.integrity_ok).toBe(true);
    expect(valid.checks.env.ok).toBe(true);

    const ignoredExtra = runJson(verifyArgs, {
      env: {
        ALH_CLI_ALLOWED: "value-one",
        ALH_CLI_SECRET_TOKEN: "ignored-secret",
        ALH_GATE_ENV_ALLOW: "",
      },
    });
    expect(ignoredExtra.valid).toBe(true);
    expect(ignoredExtra.checks.env.ok).toBe(true);

    const changed = runJson(verifyArgs, {
      env: { ALH_CLI_ALLOWED: "value-two", ALH_GATE_ENV_ALLOW: "" },
    });
    expect(changed.valid).toBe(false);
    expect(changed.integrity_ok).toBe(false);
    expect(changed.passed).toBe(true);
    expect(changed.checks.env.ok).toBe(false);
    expect(changed.checks.tree.ok).toBe(true);
    expect(changed.checks.test_files.ok).toBe(true);
    expect(changed.checks.log.ok).toBe(true);
    expect(changed.checks.pinned.ok).toBe(true);

    const missing = runJson(verifyArgs, { env: { ALH_GATE_ENV_ALLOW: "" } });
    expect(missing.valid).toBe(false);
    expect(missing.integrity_ok).toBe(false);
    expect(missing.checks.env.ok).toBe(false);
  });

  test("errors on missing or malformed seal or unreadable log and reports non-repo worktree as invalid", () => {
    const { root: repoRoot, repo, gate } = setupGate();
    const seal = JSON.parse(readFileSync(gate.seal_path, "utf8"));

    const malformed = path.join(repoRoot, "malformed.json");
    writeFileSync(malformed, "{not-json");
    expectError(
      ["gate", "verify", "--seal", malformed, "--log", gate.log_path, "--cwd", repo],
      /seal|json/i,
    );

    const incomplete = { ...seal } as Record<string, unknown>;
    delete incomplete["tree_hash"];
    const missingField = path.join(repoRoot, "missing-field.json");
    writeFileSync(missingField, JSON.stringify(incomplete));
    expectError(
      ["gate", "verify", "--seal", missingField, "--log", gate.log_path, "--cwd", repo],
      /tree_hash|seal/i,
    );

    const wrongVersion = path.join(repoRoot, "wrong-version.json");
    writeFileSync(wrongVersion, JSON.stringify({ ...seal, version: 3 }));
    expectError(
      ["gate", "verify", "--seal", wrongVersion, "--log", gate.log_path, "--cwd", repo],
      /version|seal/i,
    );

    const badTreeHash = path.join(repoRoot, "bad-tree-hash.json");
    writeFileSync(badTreeHash, JSON.stringify({ ...seal, tree_hash: "not-a-tree-hash" }));
    expectError(
      ["gate", "verify", "--seal", badTreeHash, "--log", gate.log_path, "--cwd", repo],
      /tree_hash|seal/i,
    );

    const invalidResult = path.join(repoRoot, "invalid-result.json");
    writeFileSync(invalidResult, JSON.stringify({ ...seal, result: "ok" }));
    expectError(
      ["gate", "verify", "--seal", invalidResult, "--log", gate.log_path, "--cwd", repo],
      /result|seal/i,
    );

    expectError(
      [
        "gate",
        "verify",
        "--seal",
        path.join(repoRoot, "missing-seal.json"),
        "--log",
        gate.log_path,
        "--cwd",
        repo,
      ],
      /seal|ENOENT/i,
    );
    expectError(
      [
        "gate",
        "verify",
        "--seal",
        gate.seal_path,
        "--log",
        path.join(repoRoot, "missing.log"),
        "--cwd",
        repo,
      ],
      /log|ENOENT/i,
    );

    const notRepo = path.join(repoRoot, "not-repo");
    mkdirSync(notRepo);
    const notRepoResult = runJson([
      "gate",
      "verify",
      "--seal",
      gate.seal_path,
      "--log",
      gate.log_path,
      "--cwd",
      notRepo,
    ]);
    expect(notRepoResult.valid).toBe(false);
    expect(notRepoResult.version).toBe(2);
    expect(notRepoResult.integrity_ok).toBe(false);
    expect(notRepoResult.checks.tree.ok).toBe(false);
    expect(notRepoResult.checks.tree.actual).toBe("");
    expect(notRepoResult.checks.test_files.ok).toBe(false);
    expect(notRepoResult.checks.test_files.actual).toBe("");
    expect(notRepoResult.checks.env.ok).toBe(false);
    expect(notRepoResult.checks.env.actual).toBe("");
    expect(notRepoResult.checks.pinned.ok).toBe(false);
    expect(notRepoResult.checks.pinned.actual).toBe("");
    expectError(
      ["gate", "verify", "--seal", gate.seal_path, "--cwd", repo],
      /--log|required/i,
    );
    expectError(
      ["gate", "verify", "--log", gate.log_path, "--cwd", repo],
      /--seal|required/i,
    );
  });
});

describe("alh artifact", () => {
  test("put/stat/get round-trip bytes with JSON output", () => {
    const { repo } = initRepo();
    const bytes = Buffer.from([0, 1, 2, 3, 254, 255, 10, 13, 65]);
    writeFile(repo, "notes/data.bin", bytes);

    const put = runJson([
      "artifact",
      "put",
      "--file",
      "notes/data.bin",
      "--kind",
      "report",
      "--producer",
      "alh-builder",
      "--run",
      "run-1",
      "--task",
      "T-2",
      "--media-type",
      "application/octet-stream",
      "--cwd",
      repo,
    ]);
    const sha = createHash("sha256").update(bytes).digest("hex");
    expect(put).toMatchObject({
      version: 1,
      sha256: sha,
      bytes: bytes.byteLength,
      kind: "report",
      media_type: "application/octet-stream",
      producer: "alh-builder",
      run_id: "run-1",
      task_id: "T-2",
      ref: `artifact://sha256/${sha}`,
    });
    expect(path.isAbsolute(put.path)).toBe(true);
    expect(existsSync(put.path)).toBe(true);

    const stat = runJson(["artifact", "stat", "--ref", put.ref, "--cwd", repo]);
    expect(stat).toEqual(put);

    const out = runJson([
      "artifact",
      "get",
      "--ref",
      put.ref,
      "--out",
      "nested/out.bin",
      "--cwd",
      repo,
    ]);
    const outPath = path.join(repo, "nested", "out.bin");
    expect(out).toEqual({
      ref: put.ref,
      sha256: sha,
      bytes: bytes.byteLength,
      out_path: outPath,
    });
    expect(readFileSync(outPath).equals(bytes)).toBe(true);
  });

  test("rejects invalid kind, missing file, and bad refs", () => {
    const { repo } = initRepo();
    writeFile(repo, "notes/a.txt", "hello\n");

    expectError(
      [
        "artifact",
        "put",
        "--file",
        "notes/a.txt",
        "--kind",
        "bogus",
        "--producer",
        "p",
        "--cwd",
        repo,
      ],
      /kind/i,
    );
    expectError(
      [
        "artifact",
        "put",
        "--file",
        "notes/missing.txt",
        "--kind",
        "report",
        "--producer",
        "p",
        "--cwd",
        repo,
      ],
      /file|ENOENT/i,
    );
    expectError(
      ["artifact", "stat", "--ref", `artifact://sha256/${"0".repeat(64)}`, "--cwd", repo],
      /not found/i,
    );
    expectError(
      ["artifact", "stat", "--ref", "not-a-ref", "--cwd", repo],
      /ref/i,
    );
    expectError(
      [
        "artifact",
        "get",
        "--ref",
        `artifact://sha256/${"0".repeat(64)}`,
        "--out",
        "x.bin",
        "--cwd",
        repo,
      ],
      /not found/i,
    );
    expectError(
      ["artifact", "put", "--file", "notes/a.txt", "--producer", "p", "--cwd", repo],
      /kind|required/i,
    );
  });
});

describe("alh land and publish", () => {
  test("lands a verified seal and publishes a landed commit", () => {
    const { root: repoRoot, repo, base } = initRepo();
    writeFile(repo, "src/app.txt", "changed\n");
    startRun(repo, "run-1", "land flow");
    const gate = runJson([
      "gate",
      "run",
      "--run",
      "run-1",
      "--command-id",
      "unit",
      "--task",
      "T-1",
      "--cwd",
      repo,
      "--",
      "sh",
      "-c",
      "true",
    ]);
    const seal = JSON.parse(readFileSync(gate.seal_path, "utf8"));
    expect(seal.tree_hash).toBe(gitTreeHash(repo));
    const env = landEnv(repoRoot);

    const land = runJson(
      [
        "land",
        "--run",
        "run-1",
        "--task",
        "T-1",
        "--base",
        base,
        "--seal",
        gate.seal_path,
        "--message",
        "land T-1",
        "--cwd",
        repo,
      ],
      { env },
    );
    expect(land.integrationRef).toBe("refs/heads/alh/integration");
    expect(land.treeHash).toBe(seal.tree_hash);
    expect(land.reusedGate).toBe(true);
    expect("postGate" in land).toBe(false);
    expect(land.landedCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(git(repo, "rev-parse", "refs/heads/alh/integration")).toBe(land.landedCommit);
    expect(git(repo, "rev-parse", `${land.landedCommit}^{tree}`)).toBe(seal.tree_hash);
    expect(git(repo, "rev-parse", `${land.landedCommit}^`)).toBe(base);

    const ledgerFile = runLogPath(storeRoot(repo), "run-1");
    let events = readEvents(ledgerFile);
    expect(events.map((event) => event.type)).toEqual([
      "run_started",
      "gate_sealed",
      "landed",
    ]);
    expect(events[2]).toMatchObject({
      v: 2,
      seq: 2,
      type: "landed",
      task_id: "T-1",
      base_commit: base,
      tree_hash: land.treeHash,
      landed_commit: land.landedCommit,
      integration_ref: "refs/heads/alh/integration",
    });

    git(repo, "branch", "release", base);
    const countBefore = readEvents(ledgerFile).length;
    expectError(
      [
        "publish",
        "--run",
        "missing-run",
        "--to",
        "release",
        "--commit",
        land.landedCommit,
        "--cwd",
        repo,
      ],
      /started|active/i,
      { env },
    );
    expect(readEvents(ledgerFile)).toHaveLength(countBefore);
    expect(git(repo, "rev-parse", "refs/heads/release")).toBe(base);

    const published = runJson(
      [
        "publish",
        "--run",
        "run-1",
        "--to",
        "release",
        "--commit",
        land.landedCommit,
        "--cwd",
        repo,
      ],
      { env },
    );
    expect(published).toMatchObject({
      targetBranch: "release",
      targetRef: "refs/heads/release",
      publishedCommit: land.landedCommit,
      previousTip: base,
      method: "update-ref",
    });
    expect(git(repo, "rev-parse", "refs/heads/release")).toBe(land.landedCommit);

    events = readEvents(ledgerFile);
    expect(events.map((event) => event.type)).toEqual([
      "run_started",
      "gate_sealed",
      "landed",
      "published",
    ]);
    expect(events[3]).toMatchObject({
      v: 2,
      seq: 3,
      type: "published",
      target_branch: "release",
      landed_commit: land.landedCommit,
      published_commit: land.landedCommit,
      method: "update-ref",
    });

    expectError(
      [
        "publish",
        "--run",
        "run-1",
        "--to",
        "missing-branch",
        "--commit",
        land.landedCommit,
        "--cwd",
        repo,
      ],
      /branch|exist/i,
      { env },
    );
    expect(readEvents(ledgerFile)).toHaveLength(4);
  });

  test("resolves symbolic --base refs to the full OID in the ledger event", () => {
    const { root: repoRoot, repo, base } = initRepo();
    writeFile(repo, "src/app.txt", "changed\n");
    startRun(repo, "run-1", "symbolic base");
    const gate = runJson([
      "gate",
      "run",
      "--run",
      "run-1",
      "--command-id",
      "unit",
      "--cwd",
      repo,
      "--",
      "sh",
      "-c",
      "true",
    ]);
    const env = landEnv(repoRoot);

    const land = runJson(
      [
        "land",
        "--run",
        "run-1",
        "--task",
        "T-1",
        "--base",
        "main",
        "--seal",
        gate.seal_path,
        "--message",
        "land T-1",
        "--cwd",
        repo,
      ],
      { env },
    );

    expect(land.baseCommit).toBe(base);
    expect(land.reusedGate).toBe(true);
    expect(git(repo, "rev-parse", `${land.landedCommit}^`)).toBe(base);
    const events = readEvents(runLogPath(storeRoot(repo), "run-1"));
    expect(events[2]).toMatchObject({
      type: "landed",
      task_id: "T-1",
      base_commit: base,
      landed_commit: land.landedCommit,
    });
  });

  test("rejects option-like or unknown --base before landing", () => {
    const { root: repoRoot, repo, base } = initRepo();
    writeFile(repo, "src/app.txt", "changed\n");
    startRun(repo, "run-1", "bad base");
    const gate = runJson([
      "gate",
      "run",
      "--run",
      "run-1",
      "--command-id",
      "unit",
      "--cwd",
      repo,
      "--",
      "sh",
      "-c",
      "true",
    ]);
    const env = landEnv(repoRoot);
    const ledgerFile = runLogPath(storeRoot(repo), "run-1");
    const countBefore = readEvents(ledgerFile).length;

    for (const badBase of ["-n", "--help", "--output=/tmp/escaped", "does-not-exist"]) {
      expectError(
        [
          "land",
          "--run",
          "run-1",
          "--task",
          "T-1",
          "--base",
          badBase,
          "--seal",
          gate.seal_path,
          "--message",
          "land T-1",
          "--cwd",
          repo,
        ],
        /baseCommit|commit/i,
        { env },
      );
      const ref = spawnSync(
        "git",
        ["show-ref", "--verify", "--quiet", "refs/heads/alh/integration"],
        { cwd: repo, encoding: "utf8" },
      );
      expect(ref.status).not.toBe(0);
      expect(existsSync(path.join(repoRoot, "worktrees"))).toBe(false);
      expect(readEvents(ledgerFile)).toHaveLength(countBefore);
    }
    expect(base).toMatch(/^[0-9a-f]{40}$/);
  });

  test("rejects non-pass seals before landing", () => {
    const { root: repoRoot, repo, base } = initRepo();
    startRun(repo, "run-1", "failed seal");
    const failedGate = runJson([
      "gate",
      "run",
      "--run",
      "run-1",
      "--command-id",
      "fail",
      "--cwd",
      repo,
      "--",
      "sh",
      "-c",
      "exit 5",
    ]);
    expect(failedGate.outcome).toBe("fail");
    expect(JSON.parse(readFileSync(failedGate.seal_path, "utf8")).result).toBe("fail");

    expectError(
      [
        "land",
        "--run",
        "run-1",
        "--task",
        "T-1",
        "--base",
        base,
        "--seal",
        failedGate.seal_path,
        "--message",
        "land T-1",
        "--cwd",
        repo,
      ],
      /seal|pass|result/i,
      { env: landEnv(repoRoot) },
    );

    const ref = spawnSync(
      "git",
      ["show-ref", "--verify", "--quiet", "refs/heads/alh/integration"],
      { cwd: repo, encoding: "utf8" },
    );
    expect(ref.status).not.toBe(0);
    expect(readEvents(runLogPath(storeRoot(repo), "run-1")).map((e) => e.type)).toEqual([
      "run_started",
      "gate_sealed",
    ]);
  });

  test("rejects mismatched post-gate flags before landing", () => {
    const { root: repoRoot, repo, base } = initRepo();
    writeFile(repo, "src/app.txt", "changed\n");
    startRun(repo, "run-1", "post-gate flags");
    const gate = runJson([
      "gate",
      "run",
      "--run",
      "run-1",
      "--command-id",
      "unit",
      "--cwd",
      repo,
      "--",
      "sh",
      "-c",
      "true",
    ]);
    const env = landEnv(repoRoot);
    const baseArgs = [
      "land",
      "--run",
      "run-1",
      "--task",
      "T-1",
      "--base",
      base,
      "--seal",
      gate.seal_path,
      "--message",
      "land T-1",
      "--cwd",
      repo,
    ];
    const cases: string[][] = [
      ["--post-gate-command", "true"],
      ["--post-gate-command-id", "post-1"],
      ["--post-gate-timeout-ms", "1000"],
      [
        "--post-gate-command",
        "true",
        "--post-gate-command-id",
        "post-1",
        "--post-gate-timeout-ms",
        "0",
      ],
      [
        "--post-gate-command",
        "true",
        "--post-gate-command-id",
        "post-1",
        "--post-gate-timeout-ms",
        "abc",
      ],
    ];
    for (const extra of cases) {
      expectError([...baseArgs, ...extra], /post-gate|timeout|positive/i, { env });
    }
    const ref = spawnSync(
      "git",
      ["show-ref", "--verify", "--quiet", "refs/heads/alh/integration"],
      { cwd: repo, encoding: "utf8" },
    );
    expect(ref.status).not.toBe(0);
    expect(readEvents(runLogPath(storeRoot(repo), "run-1")).map((e) => e.type)).toEqual([
      "run_started",
      "gate_sealed",
    ]);
  });

  test("requires an active run before landing", () => {
    const { root: repoRoot, repo, base } = initRepo();
    writeFile(repo, "src/app.txt", "changed\n");
    startRun(repo, "setup", "inactive land");
    const gate = runJson([
      "gate",
      "run",
      "--run",
      "setup",
      "--command-id",
      "unit",
      "--cwd",
      repo,
      "--",
      "sh",
      "-c",
      "true",
    ]);
    const env = landEnv(repoRoot);
    const landArgs = (runId: string) => [
      "land",
      "--run",
      runId,
      "--task",
      "T-1",
      "--base",
      base,
      "--seal",
      gate.seal_path,
      "--message",
      "land T-1",
      "--cwd",
      repo,
    ];

    expectError(landArgs("missing-run"), /started|active/i, { env });
    runJson(["ledger", "finish", "--run", "setup", "--outcome", "done", "--cwd", repo]);
    expectError(landArgs("setup"), /finished/i, { env });

    const ref = spawnSync(
      "git",
      ["show-ref", "--verify", "--quiet", "refs/heads/alh/integration"],
      { cwd: repo, encoding: "utf8" },
    );
    expect(ref.status).not.toBe(0);
    expect(readEvents(runLogPath(storeRoot(repo), "setup")).map((e) => e.type)).toEqual([
      "run_started",
      "gate_sealed",
      "run_finished",
    ]);
  });
});

describe("alh runs, log, status", () => {
  test("reports ledger summary, raw log, and run listing", () => {
    const { root: repoRoot, repo, base } = initRepo();
    writeFile(repo, "src/app.txt", "status change\n");
    startRun(repo, "run-1", "status goal");
    const gate = runJson([
      "gate",
      "run",
      "--run",
      "run-1",
      "--command-id",
      "unit",
      "--task",
      "T-1",
      "--cwd",
      repo,
      "--",
      "sh",
      "-c",
      "true",
    ]);
    const env = landEnv(repoRoot);
    const land = runJson(
      [
        "land",
        "--run",
        "run-1",
        "--task",
        "T-1",
        "--base",
        base,
        "--seal",
        gate.seal_path,
        "--message",
        "land T-1",
        "--cwd",
        repo,
      ],
      { env },
    );
    git(repo, "branch", "release", base);
    const published = runJson(
      [
        "publish",
        "--run",
        "run-1",
        "--to",
        "release",
        "--commit",
        land.landedCommit,
        "--cwd",
        repo,
      ],
      { env },
    );
    runJson(["ledger", "finish", "--run", "run-1", "--outcome", "done", "--cwd", repo]);

    const status = runJson(["status", "--run", "run-1", "--cwd", repo]);
    expect(status).toEqual({
      run_id: "run-1",
      event_count: 5,
      started: true,
      goal: "status goal",
      finished: "done",
      gates: [
        {
          task_id: "T-1",
          command_id: "unit",
          tree_hash: gate.seal.tree_hash,
          result: "pass",
          seal_ref: gate.seal_ref,
          log_ref: gate.log_ref,
        },
      ],
      lands: [
        {
          task_id: "T-1",
          base_commit: base,
          tree_hash: land.treeHash,
          landed_commit: land.landedCommit,
          integration_ref: land.integrationRef,
        },
      ],
      publishes: [
        {
          target_branch: "release",
          landed_commit: land.landedCommit,
          published_commit: published.publishedCommit,
          method: published.method,
        },
      ],
    });

    const logFile = runLogPath(storeRoot(repo), "run-1");
    const rawLog = runCli(["log", "--run", "run-1", "--cwd", repo]);
    expect(rawLog.status).toBe(0);
    expect(rawLog.stderr).toBe("");
    expect(rawLog.stdout).toBe(readFileSync(logFile, "utf8"));

    expectError(["log", "--run", "missing-run", "--cwd", repo], /run missing-run not found/i);

    const runs = runJson(["runs", "--cwd", repo]);
    expect(runs).toEqual({ store: storeRoot(repo), runs: ["run-1"] });

    expectError(["status", "--run", "missing-run", "--cwd", repo], /run missing-run not found/i);
    expectError(["status", "--cwd", repo], /--run|required/i);
  });

  test("log validates the ledger and fails on corrupt JSONL without printing raw bytes", () => {
    const { repo } = initRepo();
    startRun(repo, "run-1", "corrupt log");
    const logFile = runLogPath(storeRoot(repo), "run-1");
    const original = readFileSync(logFile, "utf8");
    writeFileSync(logFile, `${original}{not-json}\n`);

    const result = expectError(["log", "--run", "run-1", "--cwd", repo], /ledger|json/i);
    expect(result.stdout).toBe("");
  });
});
