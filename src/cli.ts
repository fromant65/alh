#!/usr/bin/env bun
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import { installAlhOpenCodeConfig } from "./config/opencode-install";
import { runLogPath, runsDir, storeRoot } from "./store/paths";

const DEFAULT_CONFIG = "~/.config/opencode/opencode.json";

const USAGE = `usage: alh <command> [options]

commands:
  runs                    list runs in the store
  log --run <id>          print the raw event log
  config install-open-code [options]
                          install alh agents into the OpenCode config
                          (default config: ~/.config/opencode/opencode.json)

options:
  --cwd <dir>             repository directory (default: cwd)
  --config <path>         OpenCode config path (default: ~/.config/opencode/opencode.json)
  --core <dir>            alh core directory (default: repo core)
  --dry-run               report changes without writing or backing up
  --no-backup             skip backing up an existing config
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

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function expandHome(value: string): string {
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return path.join(homedir(), value.slice(2));
  return value;
}

function optionValue(
  args: readonly string[],
  index: number,
  flag: string,
): { value: string; nextIndex: number } {
  const arg = args[index]!;
  if (arg.startsWith(`${flag}=`)) {
    const value = arg.slice(flag.length + 1);
    if (value.length === 0) throw new Error(`${flag} requires a value`);
    return { value, nextIndex: index };
  }
  const value = args[index + 1];
  if (value === undefined || value.length === 0 || value.startsWith("--")) {
    throw new Error(`${flag} requires a value`);
  }
  return { value, nextIndex: index + 1 };
}

interface InstallOpenCodeOptions {
  configPath: string;
  coreDir: string;
  dryRun: boolean;
  backup: boolean;
}

function parseInstallOpenCodeArgs(args: readonly string[]): InstallOpenCodeOptions {
  let configPath = expandHome(DEFAULT_CONFIG);
  let coreDir = path.resolve(import.meta.dir, "..", "core");
  let dryRun = false;
  let backup = true;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--no-backup") {
      backup = false;
      continue;
    }
    if (arg === "--config" || arg.startsWith("--config=")) {
      const parsed = optionValue(args, index, "--config");
      configPath = expandHome(parsed.value);
      index = parsed.nextIndex;
      continue;
    }
    if (arg === "--core" || arg.startsWith("--core=")) {
      const parsed = optionValue(args, index, "--core");
      coreDir = expandHome(parsed.value);
      index = parsed.nextIndex;
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }

  return { configPath, coreDir, dryRun, backup };
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const command = argv[0];

  if (command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(USAGE);
    return 0;
  }

  if (command === "config") {
    const subcommand = argv[1];
    if (subcommand !== "install-open-code") {
      throw new Error(`unknown config command: ${subcommand ?? "(missing)"}`);
    }
    const options = parseInstallOpenCodeArgs(argv.slice(2));
    const result = installAlhOpenCodeConfig(options);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  }

  const cwd = path.resolve(readFlag(argv, "--cwd") ?? process.cwd());

  if (command === "runs") {
    const root = storeRoot(cwd);
    const dir = runsDir(root);
    const runs = existsSync(dir) ? readdirSync(dir).sort() : [];
    console.log(JSON.stringify({ store: root, runs }, null, 2));
    return 0;
  }

  if (command === "log") {
    const runId = readFlag(argv, "--run");
    if (runId === undefined) throw new Error("log requires --run <id>");
    const file = runLogPath(storeRoot(cwd), runId);
    process.stdout.write(existsSync(file) ? readFileSync(file) : "");
    return 0;
  }

  process.stderr.write(USAGE);
  return 2;
}

try {
  process.exitCode = await main();
} catch (error) {
  process.stderr.write(`error: ${messageOf(error)}\n`);
  process.exitCode = 1;
}
