#!/usr/bin/env bun
import { existsSync, readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { runLogPath, runsDir, storeRoot } from "./store/paths";

const USAGE = `usage: harness <command> [options]

commands:
  runs                    list runs in the store
  log --run <id>          print the raw event log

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

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const command = argv[0];

  if (command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(USAGE);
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
  process.exit(await main());
} catch (error) {
  process.stderr.write(`error: ${messageOf(error)}\n`);
  process.exit(1);
}
