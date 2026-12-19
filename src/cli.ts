#!/usr/bin/env bun
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import {
  buildOrchestratorCharter,
  createDecideFn,
  createRunRoleFn,
  DEFAULT_ORCHESTRATOR_MODEL,
  DEFAULT_WORKER_MODEL,
  type WiringInput,
} from "./driver/wiring";
import { runBugfix, runFeature } from "./driver/feature";
import {
  createScriptedClarifyChannel,
  createTerminalClarifyChannel,
  loadScriptedRounds,
} from "./driver/clarify";
import { runDirect, type DirectRunInput } from "./driver/run";
import { readEvents } from "./ledger/log";
import { replay } from "./ledger/replay";
import { runLogPath, runsDir, storeRoot } from "./store/paths";

const HARNESS_ROOT = path.resolve(import.meta.dir, "..");
const HARNESS_CORE_DIR = path.join(HARNESS_ROOT, "core");

const USAGE = `usage: harness <command> [options]

commands:
  run --goal <text>       start a run (requires OPENCODE_API_KEY)
  runs                    list runs in the store
  status --run <id>       print replayed run state as JSON
  log --run <id>          print the raw event log

run options:
  --cwd <dir>             project root (default: cwd)
  --goal <text>           run goal (required)
  --mode <direct|feature|bugfix> run mode (default: direct)
  --spec-file <path>      verbatim request text from a file (default: goal)
  --answers <path>        scripted clarify rounds JSON (default: interactive terminal)
  --run <id>              run id (default: run-<timestamp>)
  --model <provider/model>             worker model (default: ${DEFAULT_WORKER_MODEL})
  --orchestrator-model <provider/model>  Go API model (default: ${DEFAULT_ORCHESTRATOR_MODEL})
  --risk <low|medium>     risk level (default: low)
  --profile <1m|p4-256k|current>       profile (default: 1m)
  --gate-command <cmd>    gate shell command (default: bun test)
  --constraint <text>     constraint; repeatable
  --role-timeout-ms <ms>  optional role timeout in ms (no default)

options:
  --cwd <dir>             repository directory (default: cwd)
`;

function readFlag(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  const value = args[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`missing value for ${name}`);
  }
  return value;
}

function readFlags(args: readonly string[], name: string): string[] {
  const values: string[] = [];
  for (let index = 0; index < args.length; index++) {
    if (args[index] !== name) continue;
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`missing value for ${name}`);
    }
    values.push(value);
    index += 1;
  }
  return values;
}

function choice<T extends string>(
  name: string,
  value: string,
  allowed: readonly T[],
): T {
  if (!(allowed as readonly string[]).includes(value)) {
    throw new Error(`invalid ${name} '${value}'; expected ${allowed.join(" or ")}`);
  }
  return value as T;
}

function readPositiveIntegerFlag(
  args: readonly string[],
  name: string,
): number | undefined {
  const raw = readFlag(args, name);
  if (raw === undefined) return undefined;
  if (!/^[0-9]+$/.test(raw)) {
    throw new Error(`invalid ${name} '${raw}'; expected a positive integer`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`invalid ${name} '${raw}'; expected a positive integer`);
  }
  return value;
}

function resolveWorktreeRoot(): string {
  const override = process.env.HARNESS_WORKTREE_ROOT;
  if (override !== undefined && override.length > 0) return path.resolve(override);
  const stateHome =
    process.env.XDG_STATE_HOME ?? path.join(homedir(), ".local", "state");
  return path.join(stateHome, "local-harness", "worktrees");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function runCommand(args: readonly string[], cwd: string): Promise<number> {
  const goal = readFlag(args, "--goal");
  if (goal === undefined) throw new Error("run requires --goal <text>");

  const roleTimeoutMs = readPositiveIntegerFlag(args, "--role-timeout-ms");

  const specFile = readFlag(args, "--spec-file");
  let requestText = goal;
  if (specFile !== undefined) {
    const specPath = path.resolve(cwd, specFile);
    try {
      requestText = readFileSync(specPath, "utf8");
    } catch (error) {
      throw new Error(`cannot read --spec-file ${specPath}: ${messageOf(error)}`);
    }
  }

  const runId = readFlag(args, "--run") ?? `run-${Date.now()}`;
  const workerModel = readFlag(args, "--model") ?? DEFAULT_WORKER_MODEL;
  const orchestratorModel =
    readFlag(args, "--orchestrator-model") ?? DEFAULT_ORCHESTRATOR_MODEL;
  const risk = choice("--risk", readFlag(args, "--risk") ?? "low", [
    "low",
    "medium",
  ] as const);
  const profile = choice("--profile", readFlag(args, "--profile") ?? "1m", [
    "1m",
    "p4-256k",
    "current",
  ] as const);
  const gateCommand = readFlag(args, "--gate-command") ?? "bun test";
  const constraints = readFlags(args, "--constraint");
  const mode = choice("--mode", readFlag(args, "--mode") ?? "direct", [
    "direct",
    "feature",
    "bugfix",
  ] as const);
  const answersFile = readFlag(args, "--answers");
  const clarifyChannel =
    answersFile !== undefined
      ? createScriptedClarifyChannel(
          loadScriptedRounds(path.resolve(cwd, answersFile)),
        )
      : createTerminalClarifyChannel();

  const charter = buildOrchestratorCharter(HARNESS_CORE_DIR);
  const worktreeRoot = resolveWorktreeRoot();
  const store = storeRoot(cwd);

  const wiringInput: WiringInput = {
    runId,
    projectRoot: cwd,
    storeRoot: store,
    worktreeRoot,
    workerModel,
    orchestratorModel,
    ...(roleTimeoutMs !== undefined ? { roleTimeoutMs } : {}),
    coreDir: HARNESS_CORE_DIR,
  };
  const decide = createDecideFn(wiringInput);
  const runRole = createRunRoleFn(wiringInput);

  const runInput: DirectRunInput = {
    projectRoot: cwd,
    storeRoot: store,
    worktreeRoot,
    runId,
    goal,
    requestText,
    constraints,
    charter,
    model: workerModel,
    risk,
    profile,
    requires: { min_context_tokens: 131072, slots: 1, tool_calling: true },
    commands: [{ id: "gate.dev", cmd: gateCommand, cwd: ".", timeout_s: 300 }],
    gateCommand: ["sh", "-c", gateCommand],
    gateCommandId: "gate.dev",
    decide,
    runRole,
    clarify: clarifyChannel,
    coreDir: HARNESS_CORE_DIR,
  };

  const result =
    mode === "bugfix"
      ? await runBugfix(runInput)
      : mode === "feature"
        ? await runFeature(runInput)
        : await runDirect(runInput);

  console.log(JSON.stringify(result, null, 2));
  return result.outcome === "done" ? 0 : 1;
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const command = argv[0];

  if (command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(USAGE);
    return 0;
  }

  const cwd = path.resolve(readFlag(argv, "--cwd") ?? process.cwd());

  if (command === "run") {
    return runCommand(argv, cwd);
  }

  if (command === "runs") {
    const root = storeRoot(cwd);
    const dir = runsDir(root);
    const runs = existsSync(dir) ? readdirSync(dir).sort() : [];
    console.log(JSON.stringify({ store: root, runs }, null, 2));
    return 0;
  }

  if (command === "status" || command === "log") {
    const runId = readFlag(argv, "--run");
    if (runId === undefined) throw new Error(`${command} requires --run <id>`);
    const file = runLogPath(storeRoot(cwd), runId);
    if (command === "log") {
      process.stdout.write(existsSync(file) ? readFileSync(file) : "");
      return 0;
    }
    console.log(JSON.stringify(replay(runId, readEvents(file)), null, 2));
    return 0;
  }

  process.stderr.write(USAGE);
  return 2;
}

try {
  process.exit(await main());
} catch (error) {
  process.stderr.write(`error: ${messageOf(error)}\n`);
  process.exit(1);
}
