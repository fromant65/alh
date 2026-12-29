import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import * as path from "node:path";
import { ArtifactStore } from "../artifacts/store";
import { environmentHash, parseEnvAllowList, runGate } from "../gate/run";
import { gateCacheKey, readGateSeal, sha256File } from "../gate/seal";
import {
  gitTreeHash,
  pinnedGateTreeTarget,
  testFilesHash,
} from "../gate/tree";
import type { NewEvent } from "../ledger/events";
import { RunLog } from "../ledger/log";
import { runDir, storeRoot } from "../store/paths";
import {
  messageOf,
  parseFlags,
  parsePositiveInteger,
  requireFlag,
  requireRunId,
  resolveCwd,
  resolveFromCwd,
  writeJson,
} from "./args";
import { assertActiveRun } from "./ledger";

function sanitizeGateName(commandId: string): string {
  const cleaned = commandId
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^[_.-]+|[_.-]+$/g, "")
    .slice(0, 48);
  return cleaned.length > 0 ? cleaned : "gate";
}

export function gateRunCommand(args: readonly string[]): number {
  const { flags, rest } = parseFlags(
    args,
    ["--run", "--command-id", "--task", "--timeout-ms", "--allow-env", "--cwd"],
    { allowTerminator: true },
  );
  const runId = requireRunId(flags);
  const commandId = requireFlag(flags, "--command-id");
  const taskId = flags["--task"];
  const timeoutRaw = flags["--timeout-ms"];
  const timeoutMs =
    timeoutRaw === undefined
      ? undefined
      : parsePositiveInteger(timeoutRaw, "--timeout-ms");
  const allowEnvRaw = flags["--allow-env"];
  const allowEnv =
    allowEnvRaw === undefined
      ? undefined
      : parseEnvAllowList(allowEnvRaw, "--allow-env");
  if (rest === undefined) {
    throw new Error("gate run requires -- <argv...> after the options");
  }
  if (rest.length === 0) {
    throw new Error("gate run requires a non-empty argv array after --");
  }
  const cwd = resolveCwd(flags);
  const root = storeRoot(cwd);
  const log = RunLog.open(root, runId);

  return log.withExclusive((locked) => {
    assertActiveRun(locked);

    const gateName = `${String(locked.nextSeq).padStart(4, "0")}-${sanitizeGateName(commandId)}-${randomBytes(4).toString("hex")}`;
    const gatesDir = path.join(runDir(root, runId), "gates");
    const logPath = path.resolve(gatesDir, `${gateName}.log`);
    const sealPath = path.resolve(gatesDir, `${gateName}.seal.json`);

    const result = runGate({
      worktree: cwd,
      command: rest,
      commandId,
      logPath,
      sealPath,
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(allowEnv !== undefined ? { allowEnv } : {}),
    });

    if (result.seal === null) {
      throw new Error(
        `gate failed to seal: ${result.reason ?? "gate tree could not be pinned"}`,
      );
    }
    const seal = result.seal;

    const store = ArtifactStore.open(root);
    let logRef: string | undefined;
    let sealRef: string | undefined;
    if (existsSync(logPath)) {
      logRef = store.putFile(logPath, {
        kind: "log",
        producer: "alh-gate",
        run_id: runId,
        ...(taskId !== undefined ? { task_id: taskId } : {}),
      }).ref;
    }
    if (existsSync(sealPath)) {
      sealRef = store.putFile(sealPath, {
        kind: "evidence",
        producer: "alh-gate",
        run_id: runId,
        ...(taskId !== undefined ? { task_id: taskId } : {}),
      }).ref;
    }

    const eventInput: NewEvent = {
      type: "gate_sealed",
      ...(taskId !== undefined ? { task_id: taskId } : {}),
      command_id: commandId,
      tree_hash: seal.tree_hash,
      result: seal.result,
      ...(sealRef !== undefined ? { seal_ref: sealRef } : {}),
      ...(logRef !== undefined ? { log_ref: logRef } : {}),
    };
    locked.append(eventInput);

    const logExists = existsSync(logPath);
    const sealExists = existsSync(sealPath);
    writeJson({
      run_id: runId,
      ...(taskId !== undefined ? { task_id: taskId } : {}),
      command_id: commandId,
      outcome: seal.result,
      ...(result.reason !== undefined ? { reason: result.reason } : {}),
      seal,
      ...(logExists ? { log_path: logPath } : {}),
      ...(sealExists ? { seal_path: sealPath } : {}),
      ...(logRef !== undefined ? { log_ref: logRef } : {}),
      ...(sealRef !== undefined ? { seal_ref: sealRef } : {}),
    });
    return 0;
  });
}

interface SealCheck {
  ok: boolean;
  expected: string;
  actual: string;
}

interface SealChecks {
  tree: SealCheck;
  test_files: SealCheck;
  env: SealCheck;
  cache_key: SealCheck;
  log: SealCheck;
  pinned: SealCheck;
}

function safeCompute(compute: () => string): string {
  try {
    return compute();
  } catch {
    return "";
  }
}

export function gateVerifyCommand(args: readonly string[]): number {
  const { flags } = parseFlags(args, ["--seal", "--log", "--cwd"]);
  const sealFlag = requireFlag(flags, "--seal");
  const logFlag = requireFlag(flags, "--log");
  const cwd = resolveCwd(flags);
  const sealPath = resolveFromCwd(cwd, sealFlag);
  const logPath = resolveFromCwd(cwd, logFlag);

  const seal = readGateSeal(sealPath);
  let logSha256: string;
  try {
    logSha256 = sha256File(logPath);
  } catch (error) {
    throw new Error(`could not read gate log ${logPath}: ${messageOf(error)}`);
  }

  if (seal.version === 1) {
    const actualTree = safeCompute(() => gitTreeHash(cwd));
    const actualTestFiles = safeCompute(() => testFilesHash(cwd, seal.tree_hash));
    const actualEnv = safeCompute(() => environmentHash(cwd, seal.tree_hash));
    const actualCacheKey = gateCacheKey({
      treeHash: seal.tree_hash,
      testFilesHash: seal.test_files_hash,
      commandId: seal.command_id,
      envHash: seal.env_hash,
    });
    const pinnedActual = safeCompute(() => pinnedGateTreeTarget(cwd, seal.tree_hash));
    const checks: SealChecks = {
      tree: {
        ok: actualTree === seal.tree_hash,
        expected: seal.tree_hash,
        actual: actualTree,
      },
      test_files: {
        ok: actualTestFiles === seal.test_files_hash,
        expected: seal.test_files_hash,
        actual: actualTestFiles,
      },
      env: {
        ok: actualEnv === seal.env_hash,
        expected: seal.env_hash,
        actual: actualEnv,
      },
      cache_key: {
        ok: actualCacheKey === seal.cache_key,
        expected: seal.cache_key,
        actual: actualCacheKey,
      },
      log: {
        ok: logSha256 === seal.log_sha256,
        expected: seal.log_sha256,
        actual: logSha256,
      },
      pinned: {
        ok: pinnedActual === seal.tree_hash,
        expected: seal.tree_hash,
        actual: pinnedActual,
      },
    };
    const integrity_ok = Object.values(checks).every((check) => check.ok);
    const passed = seal.result === "pass";
    writeJson({
      valid: false,
      version: 1,
      legacy: true,
      integrity_ok,
      passed,
      result: seal.result,
      checks,
    });
    return 0;
  }

  const actualTree = safeCompute(() => gitTreeHash(cwd));
  const actualTestFiles = safeCompute(() => testFilesHash(cwd, seal.tree_hash));
  const actualEnv = safeCompute(() => environmentHash(cwd, seal.tree_hash, seal.env_allow));
  const actualCacheKey = gateCacheKey({
    treeHash: seal.tree_hash,
    testFilesHash: seal.test_files_hash,
    commandId: seal.command_id,
    envHash: seal.env_hash,
  });
  const pinnedActual = safeCompute(() => pinnedGateTreeTarget(cwd, seal.tree_hash));

  const checks: SealChecks = {
    tree: {
      ok: actualTree === seal.tree_hash,
      expected: seal.tree_hash,
      actual: actualTree,
    },
    test_files: {
      ok: actualTestFiles === seal.test_files_hash,
      expected: seal.test_files_hash,
      actual: actualTestFiles,
    },
    env: {
      ok: actualEnv === seal.env_hash,
      expected: seal.env_hash,
      actual: actualEnv,
    },
    cache_key: {
      ok: actualCacheKey === seal.cache_key,
      expected: seal.cache_key,
      actual: actualCacheKey,
    },
    log: {
      ok: logSha256 === seal.log_sha256,
      expected: seal.log_sha256,
      actual: logSha256,
    },
    pinned: {
      ok: pinnedActual === seal.tree_hash,
      expected: seal.tree_hash,
      actual: pinnedActual,
    },
  };

  const integrity_ok = Object.values(checks).every((check) => check.ok);
  const passed = seal.result === "pass";
  const valid = integrity_ok && passed;
  writeJson({
    valid,
    version: 2,
    integrity_ok,
    passed,
    result: seal.result,
    checks,
  });
  return 0;
}
