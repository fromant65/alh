import { existsSync, readFileSync, readdirSync } from "node:fs";
import {
  RUN_OUTCOMES,
  type GateResult,
  type PublishMethod,
  type RunOutcome,
} from "../ledger/events";
import { RunLog, parseEventsText, readEvents } from "../ledger/log";
import { runLogPath, runsDir, storeRoot } from "../store/paths";
import {
  parseFlags,
  requireFlag,
  requireRunId,
  resolveCwd,
  writeJson,
} from "./args";

export function assertActiveRun(log: RunLog): void {
  const runId = log.runId;
  const events = log.all();
  if (events.length === 0) {
    throw new Error(`run ${runId} has not been started`);
  }
  if (events[0]?.type !== "run_started") {
    throw new Error(`run ${runId} is not active: first event is not run_started`);
  }
  if (events.some((event) => event.type === "run_finished")) {
    throw new Error(`run ${runId} is already finished`);
  }
}

export function openActiveRun(root: string, runId: string): RunLog {
  const log = RunLog.open(root, runId);
  assertActiveRun(log);
  return log;
}

export function ledgerStartCommand(args: readonly string[]): number {
  const { flags } = parseFlags(args, ["--run", "--goal", "--cwd"]);
  const runId = requireRunId(flags);
  const goal = requireFlag(flags, "--goal");
  const cwd = resolveCwd(flags);
  const log = RunLog.open(storeRoot(cwd), runId);
  const event = log.withExclusive((locked) => {
    if (locked.all().length > 0) {
      throw new Error(`run ${runId} has already started`);
    }
    return locked.append({ type: "run_started", goal });
  });
  writeJson(event);
  return 0;
}

export function ledgerFinishCommand(args: readonly string[]): number {
  const { flags } = parseFlags(args, ["--run", "--outcome", "--cwd"]);
  const runId = requireRunId(flags);
  const rawOutcome = requireFlag(flags, "--outcome");
  if (!(RUN_OUTCOMES as readonly string[]).includes(rawOutcome)) {
    throw new Error(
      `invalid --outcome ${JSON.stringify(rawOutcome)} (expected one of: ${RUN_OUTCOMES.join(", ")})`,
    );
  }
  const outcome = rawOutcome as RunOutcome;
  const cwd = resolveCwd(flags);
  const log = RunLog.open(storeRoot(cwd), runId);
  const event = log.withExclusive((locked) => {
    const events = locked.all();
    if (events.length === 0 || events[0]?.type !== "run_started") {
      throw new Error(`run ${runId} has not been started`);
    }
    if (events.some((event) => event.type === "run_finished")) {
      throw new Error(`run ${runId} is already finished`);
    }
    return locked.append({ type: "run_finished", outcome });
  });
  writeJson(event);
  return 0;
}

export function runsCommand(args: readonly string[]): number {
  const { flags } = parseFlags(args, ["--cwd"]);
  const cwd = resolveCwd(flags);
  const root = storeRoot(cwd);
  const dir = runsDir(root);
  const runs = existsSync(dir) ? readdirSync(dir).sort() : [];
  writeJson({ store: root, runs });
  return 0;
}

export function logCommand(args: readonly string[]): number {
  const { flags } = parseFlags(args, ["--run", "--cwd"]);
  const runId = requireRunId(flags);
  const cwd = resolveCwd(flags);
  const file = runLogPath(storeRoot(cwd), runId);
  if (!existsSync(file)) {
    throw new Error(`run ${runId} not found`);
  }
  const text = readFileSync(file, "utf8");
  parseEventsText(text, runId);
  process.stdout.write(text);
  return 0;
}

interface GateStatusItem {
  task_id?: string;
  command_id: string;
  tree_hash: string;
  result: GateResult;
  seal_ref?: string;
  log_ref?: string;
}

interface LandStatusItem {
  task_id: string;
  base_commit: string;
  tree_hash: string;
  landed_commit: string;
  integration_ref: string;
}

interface PublishStatusItem {
  target_branch: string;
  landed_commit: string;
  published_commit: string;
  method: PublishMethod;
}

export function statusCommand(args: readonly string[]): number {
  const { flags } = parseFlags(args, ["--run", "--cwd"]);
  const runId = requireRunId(flags);
  const cwd = resolveCwd(flags);
  const file = runLogPath(storeRoot(cwd), runId);
  if (!existsSync(file)) {
    throw new Error(`run ${runId} not found`);
  }
  const events = readEvents(file, runId);
  const first = events[0];
  const started = first?.type === "run_started";
  const goal =
    first !== undefined && first.type === "run_started" ? first.goal : null;
  let finished: RunOutcome | null = null;
  const gates: GateStatusItem[] = [];
  const lands: LandStatusItem[] = [];
  const publishes: PublishStatusItem[] = [];

  for (const event of events) {
    switch (event.type) {
      case "run_started":
        break;
      case "gate_sealed":
        gates.push({
          ...(event.task_id !== undefined ? { task_id: event.task_id } : {}),
          command_id: event.command_id,
          tree_hash: event.tree_hash,
          result: event.result,
          ...(event.seal_ref !== undefined ? { seal_ref: event.seal_ref } : {}),
          ...(event.log_ref !== undefined ? { log_ref: event.log_ref } : {}),
        });
        break;
      case "landed":
        lands.push({
          task_id: event.task_id,
          base_commit: event.base_commit,
          tree_hash: event.tree_hash,
          landed_commit: event.landed_commit,
          integration_ref: event.integration_ref,
        });
        break;
      case "published":
        publishes.push({
          target_branch: event.target_branch,
          landed_commit: event.landed_commit,
          published_commit: event.published_commit,
          method: event.method,
        });
        break;
      case "run_finished":
        finished = event.outcome;
        break;
    }
  }

  writeJson({
    run_id: runId,
    event_count: events.length,
    started,
    goal,
    finished,
    gates,
    lands,
    publishes,
  });
  return 0;
}
