import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { ArtifactStore, artifactRef } from "../src/artifacts/store";
import type { NewEvent } from "../src/ledger/events";
import { RunLog, readEvents } from "../src/ledger/log";
import { runLogPath, storeRoot } from "../src/store/paths";

const projectRoot = path.resolve(import.meta.dir, "..");
const cliScript = path.join(projectRoot, "src", "cli.ts");
const tempRoots: string[] = [];

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeRoot(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "alh-landing-chain-"));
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

function divergeBranch(repo: string, branch: string, from: string): string {
  const tree = git(repo, "rev-parse", `${from}^{tree}`);
  const commit = git(repo, "commit-tree", tree, "-p", from, "-m", `diverge ${branch}`);
  git(repo, "update-ref", `refs/heads/${branch}`, commit);
  return commit;
}

function initRepo(): { root: string; repo: string; base: string } {
  const root = makeRoot();
  const repo = path.join(root, "repo");
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "alh-chain-test");
  git(repo, "config", "user.email", "alh-chain@test.invalid");
  git(repo, "config", "commit.gpgsign", "false");
  writeFile(repo, "src/app.txt", "base\n");
  git(repo, "add", "src/app.txt");
  git(repo, "commit", "-qm", "initial");
  return { root, repo, base: git(repo, "rev-parse", "HEAD") };
}

function landEnv(root: string): Record<string, string> {
  return {
    ALH_WORKTREE_ROOT: path.join(root, "worktrees"),
    XDG_STATE_HOME: path.join(root, "state"),
  };
}

function runCli(args: readonly string[], options: { env?: Record<string, string> } = {}) {
  return spawnSync(process.execPath, [cliScript, ...args], {
    cwd: projectRoot,
    encoding: "utf8",
    env: { ...process.env, ...options.env },
  });
}

function runJson(args: readonly string[], options: { env?: Record<string, string> } = {}): any {
  const result = runCli(args, options);
  expect(result.status).toBe(0);
  expect(result.stderr).toBe("");
  return JSON.parse(result.stdout);
}

function expectCliError(
  args: readonly string[],
  pattern: RegExp,
  options: { env?: Record<string, string> } = {},
) {
  const result = runCli(args, options);
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toMatch(/^error: /);
  expect(result.stderr).toMatch(pattern);
  return result;
}

function refExists(repo: string, ref: string): boolean {
  return (
    spawnSync("git", ["show-ref", "--verify", "--quiet", ref], {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "ignore", "ignore"],
    }).status === 0
  );
}

function eventTypes(repo: string, runId: string): string[] {
  return readEvents(runLogPath(storeRoot(repo), runId)).map((event) => event.type);
}

function startRun(repo: string, runId: string, goal = "chain test"): void {
  runJson(["ledger", "start", "--run", runId, "--goal", goal, "--cwd", repo]);
}

function gateRun(cwd: string, runId: string, commandId: string): any {
  return runJson([
    "gate",
    "run",
    "--run",
    runId,
    "--command-id",
    commandId,
    "--cwd",
    cwd,
    "--",
    "sh",
    "-c",
    "true",
  ]);
}

function landCli(
  repo: string,
  root: string,
  runId: string,
  taskId: string,
  base: string,
  sealPath: string,
  extra: readonly string[] = [],
): any {
  return runJson(
    [
      "land",
      "--run",
      runId,
      "--task",
      taskId,
      "--base",
      base,
      "--seal",
      sealPath,
      "--message",
      `land ${taskId}`,
      "--cwd",
      repo,
      ...extra,
    ],
    { env: landEnv(root) },
  );
}

function publishCli(
  repo: string,
  root: string,
  runId: string,
  targetBranch: string,
  commit: string,
  extra: readonly string[] = [],
): any {
  return runJson(
    [
      "publish",
      "--run",
      runId,
      "--to",
      targetBranch,
      "--commit",
      commit,
      "--cwd",
      repo,
      ...extra,
    ],
    { env: landEnv(root) },
  );
}

function appendLedger(repo: string, runId: string, events: readonly NewEvent[]): void {
  const log = RunLog.open(storeRoot(repo), runId);
  log.withExclusive((locked) => {
    for (const event of events) locked.append(event);
  });
}

function expectNoLandEffects(
  repo: string,
  runId: string,
  expectedTypes: readonly string[],
): void {
  expect(refExists(repo, "refs/heads/alh/integration")).toBe(false);
  expect(refExists(repo, "refs/alh/landing/T-1")).toBe(false);
  expect(eventTypes(repo, runId)).toEqual([...expectedTypes]);
}

function setupGatedRepo(): {
  root: string;
  repo: string;
  base: string;
  env: Record<string, string>;
  gate: any;
} {
  const { root, repo, base } = initRepo();
  writeFile(repo, "src/app.txt", "changed\n");
  startRun(repo, "run-1", "gated landing");
  const gate = gateRun(repo, "run-1", "unit");
  return { root, repo, base, env: landEnv(root), gate };
}

function setupLandedRepo(): {
  root: string;
  repo: string;
  base: string;
  env: Record<string, string>;
  gate: any;
  land: any;
  seal: any;
} {
  const g = setupGatedRepo();
  const land = landCli(g.repo, g.root, "run-1", "T-1", g.base, g.gate.seal_path);
  const seal = JSON.parse(readFileSync(g.gate.seal_path, "utf8")) as any;
  return { ...g, land, seal };
}

function setupPostGateLand(): {
  root: string;
  repo: string;
  base: string;
  env: Record<string, string>;
  gate1: any;
  land1: any;
  gate2: any;
  land2: any;
} {
  const { root, repo, base } = initRepo();
  writeFile(repo, "src/app.txt", "task one\n");
  startRun(repo, "run-1", "post gate land");
  const gate1 = gateRun(repo, "run-1", "unit1");
  const land1 = landCli(repo, root, "run-1", "T-1", base, gate1.seal_path);
  const task2 = path.join(root, "task-2");
  git(repo, "worktree", "add", "-q", "-b", "task-2", task2, base);
  writeFile(task2, "second.txt", "two\n");
  const gate2 = gateRun(task2, "run-1", "unit2");
  const land2 = landCli(repo, root, "run-1", "T-2", base, gate2.seal_path, [
    "--post-gate-command",
    "echo post-land-ok",
    "--post-gate-command-id",
    "post-land",
  ]);
  return { root, repo, base, env: landEnv(root), gate1, land1, gate2, land2 };
}

describe("alh land seal chain verification", () => {
  test("rejects a path-traversal task id before creating refs, logs, or artifacts", () => {
    const { root, repo, base } = initRepo();
    startRun(repo, "run-1");
    const missingSeal = path.join(root, "missing.seal.json");

    expectCliError(
      [
        "land",
        "--run",
        "run-1",
        "--task",
        "../escape",
        "--base",
        base,
        "--seal",
        missingSeal,
        "--message",
        "bad task",
        "--cwd",
        repo,
      ],
      /task id|invalid/i,
      { env: landEnv(root) },
    );

    expect(existsSync(path.join(root, "escape"))).toBe(false);
    expect(existsSync(path.join(storeRoot(repo), "landing"))).toBe(false);
    expect(existsSync(path.join(storeRoot(repo), "artifacts"))).toBe(false);
    expect(eventTypes(repo, "run-1")).toEqual(["run_started"]);
    expect(
      spawnSync("git", ["for-each-ref", "--format=%(refname)", "refs/alh"], {
        cwd: repo,
        encoding: "utf8",
      }).stdout.trim(),
    ).toBe("");
  });

  test("rejects a v1 legacy seal with no side effects", () => {
    const { root, repo, base, env, gate } = setupGatedRepo();
    const v2 = JSON.parse(readFileSync(gate.seal_path, "utf8")) as any;
    const v1 = {
      version: 1,
      command_id: v2.command_id,
      tree_hash: v2.tree_hash,
      test_files_hash: v2.test_files_hash,
      env_hash: v2.env_hash,
      cache_key: v2.cache_key,
      log_sha256: v2.log_sha256,
      result: "pass",
      created_at: v2.created_at,
    };
    const v1Path = path.join(root, "legacy-v1.seal.json");
    writeFileSync(v1Path, JSON.stringify(v1, null, 2));

    expectCliError(
      [
        "land",
        "--run",
        "run-1",
        "--task",
        "T-1",
        "--base",
        base,
        "--seal",
        v1Path,
        "--message",
        "land legacy",
        "--cwd",
        repo,
      ],
      /v1|legacy|version/i,
      { env },
    );
    expectNoLandEffects(repo, "run-1", ["run_started", "gate_sealed"]);
  });

  test("rejects a fake JSON seal with a real tree hash", () => {
    const { root, repo, base, env, gate } = setupGatedRepo();
    const v2 = JSON.parse(readFileSync(gate.seal_path, "utf8")) as any;
    const forged = { ...v2, created_at: "2026-01-02T00:00:00.000Z" };
    const forgedPath = path.join(root, "forged.seal.json");
    writeFileSync(forgedPath, `${JSON.stringify(forged, null, 2)}\n`);

    expectCliError(
      [
        "land",
        "--run",
        "run-1",
        "--task",
        "T-1",
        "--base",
        base,
        "--seal",
        forgedPath,
        "--message",
        "land forged",
        "--cwd",
        repo,
      ],
      /artifact|recorded|seal/i,
      { env },
    );
    expectNoLandEffects(repo, "run-1", ["run_started", "gate_sealed"]);
  });

  test("rejects a genuine seal that is not recorded in this run ledger", () => {
    const { root, repo, base, env, gate } = setupGatedRepo();
    startRun(repo, "run-2", "other run");

    expectCliError(
      [
        "land",
        "--run",
        "run-2",
        "--task",
        "T-1",
        "--base",
        base,
        "--seal",
        gate.seal_path,
        "--message",
        "land wrong run",
        "--cwd",
        repo,
      ],
      /recorded|ledger|gate_sealed|run/i,
      { env },
    );
    expectNoLandEffects(repo, "run-2", ["run_started"]);
  });

  test("rejects missing or tampered seal and log artifacts", () => {
    const cases: Array<{
      name: string;
      mutate: (gate: any, store: ArtifactStore) => void;
      pattern: RegExp;
    }> = [
      {
        name: "missing seal",
        mutate: (gate, store) => rmSync(store.stat(gate.seal_ref).path),
        pattern: /seal.*artifact|missing|not found/i,
      },
      {
        name: "tampered seal",
        mutate: (gate, store) => writeFileSync(store.stat(gate.seal_ref).path, "{}"),
        pattern: /seal.*artifact|corrupt|hash/i,
      },
      {
        name: "missing log",
        mutate: (gate, store) => rmSync(store.stat(gate.log_ref).path),
        pattern: /log.*artifact|missing|not found/i,
      },
      {
        name: "tampered log",
        mutate: (gate, store) => writeFileSync(store.stat(gate.log_ref).path, "tampered"),
        pattern: /log.*artifact|corrupt|hash/i,
      },
    ];

    for (const entry of cases) {
      const { root, repo, base, env, gate } = setupGatedRepo();
      const store = ArtifactStore.open(storeRoot(repo));
      entry.mutate(gate, store);
      expectCliError(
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
          "land tampered",
          "--cwd",
          repo,
        ],
        entry.pattern,
        { env },
      );
      expectNoLandEffects(repo, "run-1", ["run_started", "gate_sealed"]);
    }
  });

  test("rejects gate_sealed evidence whose log_ref does not match the seal log hash", () => {
    const { root, repo, base, env, gate } = setupGatedRepo();
    const seal = JSON.parse(readFileSync(gate.seal_path, "utf8")) as any;
    const store = ArtifactStore.open(storeRoot(repo));
    const otherRef = store.putBytes(new TextEncoder().encode("other log"), {
      kind: "log",
      producer: "test",
      run_id: "run-2",
    }).ref;
    appendLedger(repo, "run-2", [
      { type: "run_started", goal: "forged" },
      {
        type: "gate_sealed",
        command_id: seal.command_id,
        tree_hash: seal.tree_hash,
        result: "pass",
        seal_ref: gate.seal_ref,
        log_ref: otherRef,
      },
    ]);

    expectCliError(
      [
        "land",
        "--run",
        "run-2",
        "--task",
        "T-1",
        "--base",
        base,
        "--seal",
        gate.seal_path,
        "--message",
        "land wrong log",
        "--cwd",
        repo,
      ],
      /log|hash|mismatch|seal/i,
      { env },
    );
    expectNoLandEffects(repo, "run-2", ["run_started", "gate_sealed"]);
  });

  test("rejects seals whose test files, env, or cache key hashes are tampered", () => {
    const mutations = [
      { field: "test_files_hash", value: "0".repeat(64), pattern: /test/i },
      { field: "env_hash", value: "1".repeat(64), pattern: /env/i },
      { field: "cache_key", value: "2".repeat(64), pattern: /cache/i },
    ] as const;

    for (const mutation of mutations) {
      const { root, repo, base, env, gate } = setupGatedRepo();
      const seal = JSON.parse(readFileSync(gate.seal_path, "utf8")) as any;
      const tampered = { ...seal, [mutation.field]: mutation.value };
      const bytes = new TextEncoder().encode(`${JSON.stringify(tampered, null, 2)}\n`);
      const store = ArtifactStore.open(storeRoot(repo));
      const tamperedRef = store.putBytes(bytes, {
        kind: "evidence",
        producer: "test",
        run_id: "run-2",
      }).ref;
      const tamperedPath = path.join(root, `tampered-${mutation.field}.seal.json`);
      writeFileSync(tamperedPath, bytes);
      appendLedger(repo, "run-2", [
        { type: "run_started", goal: "tampered" },
        {
          type: "gate_sealed",
          command_id: seal.command_id,
          tree_hash: seal.tree_hash,
          result: "pass",
          seal_ref: tamperedRef,
          log_ref: gate.log_ref,
        },
      ]);

      expectCliError(
        [
          "land",
          "--run",
          "run-2",
          "--task",
          "T-1",
          "--base",
          base,
          "--seal",
          tamperedPath,
          "--message",
          "land tampered",
          "--cwd",
          repo,
        ],
        mutation.pattern,
        { env },
      );
      expectNoLandEffects(repo, "run-2", ["run_started", "gate_sealed"]);
    }
  });

  test("rejects a seal whose tree is not pinned", () => {
    const { root, repo, base, env, gate } = setupGatedRepo();
    const treeHash = JSON.parse(readFileSync(gate.seal_path, "utf8")).tree_hash as string;
    git(repo, "update-ref", "-d", `refs/alh/gates/${treeHash}`);

    expectCliError(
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
        "land unpinned",
        "--cwd",
        repo,
      ],
      /pin|tree/i,
      { env },
    );
    expectNoLandEffects(repo, "run-1", ["run_started", "gate_sealed"]);
  });

  test("lands with post-gate evidence stored in ArtifactStore and referenced in the landed event", () => {
    const { root, repo, land2 } = setupPostGateLand();
    const postGate = land2.postGate;
    if (postGate === undefined) throw new Error("expected postGate details");
    expect(postGate.logRef).toMatch(/^artifact:\/\/sha256\/[0-9a-f]{64}$/);
    expect(postGate.sealRef).toMatch(/^artifact:\/\/sha256\/[0-9a-f]{64}$/);
    expect(postGate.logPath).toContain("post-gate");
    expect(readFileSync(postGate.logPath, "utf8")).toContain("post-land-ok");

    const store = ArtifactStore.open(storeRoot(repo));
    const logStat = store.stat(postGate.logRef);
    expect(logStat.kind).toBe("log");
    expect(logStat.producer).toBe("alh-land");
    expect(logStat.task_id).toBe("T-2");
    expect(logStat.run_id).toBe("run-1");
    expect(Buffer.from(store.get(postGate.logRef)).toString("utf8")).toBe(
      readFileSync(postGate.logPath, "utf8"),
    );
    const sealStat = store.stat(postGate.sealRef);
    expect(sealStat.kind).toBe("evidence");
    expect(sealStat.producer).toBe("alh-land");
    expect(sealStat.task_id).toBe("T-2");
    expect(sealStat.run_id).toBe("run-1");
    expect(Buffer.from(store.get(postGate.sealRef)).toString("utf8")).toBe(
      readFileSync(postGate.sealPath, "utf8"),
    );

    const events = readEvents(runLogPath(storeRoot(repo), "run-1"));
    const landed = events[events.length - 1];
    expect(landed).toMatchObject({
      type: "landed",
      task_id: "T-2",
      tree_hash: land2.treeHash,
      landed_commit: land2.landedCommit,
      post_gate_seal_ref: postGate.sealRef,
      post_gate_log_ref: postGate.logRef,
    });
  });
});

describe("alh publish chain verification", () => {
  test("rejects a commit not recorded as landed in the requested run", () => {
    const { root, repo, base, env, land } = setupLandedRepo();
    git(repo, "branch", "release", base);
    startRun(repo, "run-2", "other run");

    expectCliError(
      [
        "publish",
        "--run",
        "run-2",
        "--to",
        "release",
        "--commit",
        land.landedCommit,
        "--cwd",
        repo,
      ],
      /landed|record/i,
      { env },
    );
    expect(git(repo, "rev-parse", "refs/heads/release")).toBe(base);
    expect(eventTypes(repo, "run-2")).toEqual(["run_started"]);
  });

  test("rejects a landed event whose tree does not match the commit tree", () => {
    const { root, repo, base, env, land } = setupLandedRepo();
    git(repo, "branch", "release", base);
    const wrongTree = git(repo, "rev-parse", `${base}^{tree}`);
    expect(wrongTree).not.toBe(land.treeHash);
    appendLedger(repo, "run-2", [
      { type: "run_started", goal: "crafted" },
      {
        type: "landed",
        task_id: "T-1",
        base_commit: base,
        tree_hash: wrongTree,
        landed_commit: land.landedCommit,
        integration_ref: "refs/heads/alh/integration",
      },
    ]);

    expectCliError(
      [
        "publish",
        "--run",
        "run-2",
        "--to",
        "release",
        "--commit",
        land.landedCommit,
        "--cwd",
        repo,
      ],
      /tree|mismatch/i,
      { env },
    );
    expect(git(repo, "rev-parse", "refs/heads/release")).toBe(base);
    expect(eventTypes(repo, "run-2")).toEqual(["run_started", "landed"]);
  });

  test("rejects an unpinned tree before publishing", () => {
    const { root, repo, base, env, land } = setupLandedRepo();
    git(repo, "branch", "release", base);
    git(repo, "update-ref", "-d", `refs/alh/gates/${land.treeHash}`);

    expectCliError(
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
      /pin|tree/i,
      { env },
    );
    expect(git(repo, "rev-parse", "refs/heads/release")).toBe(base);
    expect(eventTypes(repo, "run-1")).toEqual(["run_started", "gate_sealed", "landed"]);
  });

  test("rejects missing gate and post-gate evidence", () => {
    const { root, repo, base, env, land } = setupLandedRepo();
    git(repo, "branch", "release", base);
    appendLedger(repo, "run-2", [
      { type: "run_started", goal: "no evidence" },
      {
        type: "landed",
        task_id: "T-1",
        base_commit: base,
        tree_hash: land.treeHash,
        landed_commit: land.landedCommit,
        integration_ref: "refs/heads/alh/integration",
      },
    ]);

    expectCliError(
      [
        "publish",
        "--run",
        "run-2",
        "--to",
        "release",
        "--commit",
        land.landedCommit,
        "--cwd",
        repo,
      ],
      /evidence|gate|seal/i,
      { env },
    );
    expect(git(repo, "rev-parse", "refs/heads/release")).toBe(base);
    expect(eventTypes(repo, "run-2")).toEqual(["run_started", "landed"]);
  });

  test("rejects a v1 legacy seal chain", () => {
    const { root, repo, base, env, gate, land, seal } = setupLandedRepo();
    git(repo, "branch", "release", base);
    const v1 = {
      version: 1,
      command_id: seal.command_id,
      tree_hash: seal.tree_hash,
      test_files_hash: seal.test_files_hash,
      env_hash: seal.env_hash,
      cache_key: seal.cache_key,
      log_sha256: seal.log_sha256,
      result: "pass",
      created_at: seal.created_at,
    };
    const bytes = new TextEncoder().encode(`${JSON.stringify(v1, null, 2)}\n`);
    const store = ArtifactStore.open(storeRoot(repo));
    const v1Ref = store.putBytes(bytes, {
      kind: "evidence",
      producer: "test",
      run_id: "run-2",
    }).ref;
    appendLedger(repo, "run-2", [
      { type: "run_started", goal: "legacy" },
      {
        type: "gate_sealed",
        command_id: seal.command_id,
        tree_hash: seal.tree_hash,
        result: "pass",
        seal_ref: v1Ref,
        log_ref: gate.log_ref,
      },
      {
        type: "landed",
        task_id: "T-1",
        base_commit: base,
        tree_hash: land.treeHash,
        landed_commit: land.landedCommit,
        integration_ref: "refs/heads/alh/integration",
      },
    ]);

    expectCliError(
      [
        "publish",
        "--run",
        "run-2",
        "--to",
        "release",
        "--commit",
        land.landedCommit,
        "--cwd",
        repo,
      ],
      /v1|legacy|version/i,
      { env },
    );
    expect(git(repo, "rev-parse", "refs/heads/release")).toBe(base);
    expect(eventTypes(repo, "run-2")).toEqual(["run_started", "gate_sealed", "landed"]);
  });

  test("rejects gate_sealed evidence whose seal artifact is missing", () => {
    const { root, repo, base, env, gate, land, seal } = setupLandedRepo();
    git(repo, "branch", "release", base);
    const missingRef = artifactRef("f".repeat(64));
    appendLedger(repo, "run-2", [
      { type: "run_started", goal: "missing artifact" },
      {
        type: "gate_sealed",
        command_id: seal.command_id,
        tree_hash: seal.tree_hash,
        result: "pass",
        seal_ref: missingRef,
        log_ref: gate.log_ref,
      },
      {
        type: "landed",
        task_id: "T-1",
        base_commit: base,
        tree_hash: land.treeHash,
        landed_commit: land.landedCommit,
        integration_ref: "refs/heads/alh/integration",
      },
    ]);

    expectCliError(
      [
        "publish",
        "--run",
        "run-2",
        "--to",
        "release",
        "--commit",
        land.landedCommit,
        "--cwd",
        repo,
      ],
      /artifact|missing|seal|evidence/i,
      { env },
    );
    expect(git(repo, "rev-parse", "refs/heads/release")).toBe(base);
    expect(eventTypes(repo, "run-2")).toEqual(["run_started", "gate_sealed", "landed"]);
  });

  test("rejects a landed commit that is not reachable from alh/integration", () => {
    const { root, repo, base, env, land } = setupLandedRepo();
    git(repo, "branch", "release", base);
    git(repo, "update-ref", "refs/heads/alh/integration", base);

    expectCliError(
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
      /integration|reachable|ancestor/i,
      { env },
    );
    expect(git(repo, "rev-parse", "refs/heads/release")).toBe(base);
    expect(eventTypes(repo, "run-1")).toEqual(["run_started", "gate_sealed", "landed"]);
  });

  test("verifies post-gate landed evidence and records post-gate refs in the published event", () => {
    const { root, repo, base, land2 } = setupPostGateLand();
    git(repo, "branch", "release", base);
    const releaseTip = divergeBranch(repo, "release", base);
    const published = publishCli(repo, root, "run-1", "release", land2.landedCommit, [
      "--post-gate-command",
      "echo post-publish-ok",
      "--post-gate-command-id",
      "post-publish",
    ]);
    expect(published.method).toBe("merge");
    expect(published.previousTip).toBe(releaseTip);
    const postGate = published.postGate;
    if (postGate === undefined) throw new Error("expected postGate details");
    expect(postGate.logRef).toMatch(/^artifact:\/\/sha256\/[0-9a-f]{64}$/);
    expect(postGate.sealRef).toMatch(/^artifact:\/\/sha256\/[0-9a-f]{64}$/);
    expect(postGate.logPath).toContain("post-gate");
    expect(readFileSync(postGate.logPath, "utf8")).toContain("post-publish-ok");

    const store = ArtifactStore.open(storeRoot(repo));
    const logStat = store.stat(postGate.logRef);
    expect(logStat.kind).toBe("log");
    expect(logStat.producer).toBe("alh-publish");
    expect(logStat.run_id).toBe("run-1");
    expect(logStat.task_id).toBeUndefined();
    expect(Buffer.from(store.get(postGate.logRef)).toString("utf8")).toBe(
      readFileSync(postGate.logPath, "utf8"),
    );
    const sealStat = store.stat(postGate.sealRef);
    expect(sealStat.kind).toBe("evidence");
    expect(sealStat.producer).toBe("alh-publish");
    expect(sealStat.run_id).toBe("run-1");
    expect(sealStat.task_id).toBeUndefined();
    expect(Buffer.from(store.get(postGate.sealRef)).toString("utf8")).toBe(
      readFileSync(postGate.sealPath, "utf8"),
    );

    const events = readEvents(runLogPath(storeRoot(repo), "run-1"));
    const publishedEvent = events[events.length - 1];
    expect(publishedEvent).toMatchObject({
      type: "published",
      target_branch: "release",
      landed_commit: land2.landedCommit,
      published_commit: published.publishedCommit,
      method: "merge",
      post_gate_seal_ref: postGate.sealRef,
      post_gate_log_ref: postGate.logRef,
    });
    expect(git(repo, "rev-parse", "refs/heads/release")).toBe(published.publishedCommit);
  });
});
