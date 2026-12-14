#!/usr/bin/env bun
import { existsSync, readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { readEvents } from "./ledger/log";
import { replay } from "./ledger/replay";
import { runLogPath, runsDir, storeRoot } from "./store/paths";

const USAGE = `usage: harness <command> [options]

commands:
  runs                    list runs in the store
  status --run <id>       print replayed run state as JSON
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

function main(): number {
  const argv = process.argv.slice(2);
  const command = argv[0];
  const cwd = path.resolve(readFlag(argv, "--cwd") ?? process.cwd());
  const root = storeRoot(cwd);

  if (command === "runs") {
    const dir = runsDir(root);
    const runs = existsSync(dir) ? readdirSync(dir).sort() : [];
    console.log(JSON.stringify({ store: root, runs }, null, 2));
    return 0;
  }

  if (command === "status" || command === "log") {
    const runId = readFlag(argv, "--run");
    if (runId === undefined) throw new Error(`${command} requires --run <id>`);
    const file = runLogPath(root, runId);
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
  process.exit(main());
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`error: ${message}\n`);
  process.exit(1);
}
