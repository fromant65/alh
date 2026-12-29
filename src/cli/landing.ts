import { homedir } from "node:os";
import * as path from "node:path";
import { verifyLandSealEvidence, verifyPublishChain } from "../landing/evidence";
import { assertLandingTaskId, landTask } from "../landing/land";
import { publish } from "../landing/publish";
import { RunLog } from "../ledger/log";
import { projectId, storeRoot } from "../store/paths";
import {
  parseFlags,
  parsePositiveInteger,
  requireFlag,
  requireRunId,
  resolveCwd,
  resolveFromCwd,
  writeJson,
  type FlagValues,
} from "./args";
import { assertActiveRun } from "./ledger";

interface ParsedPostGate {
  command: string[];
  commandId: string;
  timeoutMs?: number;
}

function resolveWorktreeRoot(): string {
  const override = process.env["ALH_WORKTREE_ROOT"];
  if (override !== undefined && override.length > 0) {
    return path.resolve(override);
  }
  const stateHome = process.env["XDG_STATE_HOME"];
  const base =
    stateHome !== undefined && stateHome.length > 0
      ? stateHome
      : path.join(homedir(), ".local", "state");
  return path.resolve(base, "alh", "worktrees");
}

function parsePostGate(flags: FlagValues): ParsedPostGate | undefined {
  const command = flags["--post-gate-command"];
  const commandId = flags["--post-gate-command-id"];
  const timeoutRaw = flags["--post-gate-timeout-ms"];

  if (command !== undefined && commandId === undefined) {
    throw new Error("--post-gate-command requires --post-gate-command-id");
  }
  if (commandId !== undefined && command === undefined) {
    throw new Error("--post-gate-command-id requires --post-gate-command");
  }
  if (timeoutRaw !== undefined && command === undefined) {
    throw new Error("--post-gate-timeout-ms requires --post-gate-command");
  }
  if (command === undefined || commandId === undefined) return undefined;

  const timeoutMs =
    timeoutRaw === undefined
      ? undefined
      : parsePositiveInteger(timeoutRaw, "--post-gate-timeout-ms");
  return {
    command: ["sh", "-c", command],
    commandId,
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  };
}

export function landCommand(args: readonly string[]): number {
  const { flags } = parseFlags(args, [
    "--run",
    "--task",
    "--base",
    "--seal",
    "--message",
    "--post-gate-command",
    "--post-gate-command-id",
    "--post-gate-timeout-ms",
    "--cwd",
  ]);
  const runId = requireRunId(flags);
  const taskId = requireFlag(flags, "--task");
  assertLandingTaskId(taskId);
  const baseCommit = requireFlag(flags, "--base");
  const sealFlag = requireFlag(flags, "--seal");
  const message = requireFlag(flags, "--message");
  const postGate = parsePostGate(flags);
  const cwd = resolveCwd(flags);
  const root = storeRoot(cwd);
  const log = RunLog.open(root, runId);

  return log.withExclusive((locked) => {
    assertActiveRun(locked);
    const seal = verifyLandSealEvidence({
      projectRoot: cwd,
      storeRoot: root,
      sealPath: resolveFromCwd(cwd, sealFlag),
      events: locked.all(),
    });

    const result = landTask({
      projectRoot: cwd,
      storeRoot: root,
      worktreeRoot: resolveWorktreeRoot(),
      projectId: projectId(cwd),
      baseCommit,
      verifiedTree: seal.tree_hash,
      taskId,
      message,
      runId,
      ...(postGate !== undefined ? { postGate } : {}),
    });

    locked.append({
      type: "landed",
      task_id: taskId,
      base_commit: result.baseCommit,
      tree_hash: result.treeHash,
      landed_commit: result.landedCommit,
      integration_ref: result.integrationRef,
      ...(result.postGate !== undefined
        ? {
            post_gate_seal_ref: result.postGate.sealRef,
            post_gate_log_ref: result.postGate.logRef,
          }
        : {}),
    });
    writeJson(result);
    return 0;
  });
}

export function publishCommand(args: readonly string[]): number {
  const { flags } = parseFlags(args, [
    "--run",
    "--to",
    "--commit",
    "--post-gate-command",
    "--post-gate-command-id",
    "--post-gate-timeout-ms",
    "--cwd",
  ]);
  const runId = requireRunId(flags);
  const targetBranch = requireFlag(flags, "--to");
  const commitFlag = requireFlag(flags, "--commit");
  const postGate = parsePostGate(flags);
  const cwd = resolveCwd(flags);
  const root = storeRoot(cwd);
  const log = RunLog.open(root, runId);

  return log.withExclusive((locked) => {
    assertActiveRun(locked);
    const chain = verifyPublishChain({
      projectRoot: cwd,
      storeRoot: root,
      runId,
      events: locked.all(),
      commit: commitFlag,
    });

    const result = publish({
      projectRoot: cwd,
      storeRoot: root,
      worktreeRoot: resolveWorktreeRoot(),
      projectId: projectId(cwd),
      targetBranch,
      landedCommit: chain.commit,
      runId,
      ...(postGate !== undefined ? { postGate } : {}),
    });

    locked.append({
      type: "published",
      target_branch: result.targetBranch,
      landed_commit: chain.commit,
      published_commit: result.publishedCommit,
      method: result.method,
      ...(result.postGate !== undefined
        ? {
            post_gate_seal_ref: result.postGate.sealRef,
            post_gate_log_ref: result.postGate.logRef,
          }
        : {}),
    });
    writeJson(result);
    return 0;
  });
}
