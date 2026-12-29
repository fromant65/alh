#!/usr/bin/env bun
import {
  artifactGetCommand,
  artifactPutCommand,
  artifactStatCommand,
} from "./cli/artifacts";
import { runConfigCommand } from "./cli/config";
import { gateRunCommand, gateVerifyCommand } from "./cli/gate";
import {
  ledgerFinishCommand,
  ledgerStartCommand,
  logCommand,
  runsCommand,
  statusCommand,
} from "./cli/ledger";
import { landCommand, publishCommand } from "./cli/landing";
import { USAGE } from "./cli/usage";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function dispatch(argv: readonly string[]): Promise<number> {
  const command = argv[0];
  if (command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(USAGE);
    return 0;
  }
  if (command === undefined) {
    process.stderr.write(USAGE);
    return 2;
  }
  if (command === "config") {
    return await runConfigCommand(argv.slice(1));
  }

  const subcommand = argv[1];
  if (command === "ledger") {
    if (subcommand === "start") return ledgerStartCommand(argv.slice(2));
    if (subcommand === "finish") return ledgerFinishCommand(argv.slice(2));
    process.stderr.write(USAGE);
    return 2;
  }
  if (command === "gate") {
    if (subcommand === "run") return gateRunCommand(argv.slice(2));
    if (subcommand === "verify") return gateVerifyCommand(argv.slice(2));
    process.stderr.write(USAGE);
    return 2;
  }
  if (command === "artifact") {
    if (subcommand === "put") return artifactPutCommand(argv.slice(2));
    if (subcommand === "stat") return artifactStatCommand(argv.slice(2));
    if (subcommand === "get") return artifactGetCommand(argv.slice(2));
    process.stderr.write(USAGE);
    return 2;
  }
  if (command === "runs") return runsCommand(argv.slice(1));
  if (command === "log") return logCommand(argv.slice(1));
  if (command === "status") return statusCommand(argv.slice(1));
  if (command === "land") return landCommand(argv.slice(1));
  if (command === "publish") return publishCommand(argv.slice(1));

  process.stderr.write(USAGE);
  return 2;
}

async function main(): Promise<void> {
  try {
    process.exitCode = await dispatch(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`error: ${messageOf(error)}\n`);
    process.exitCode = 1;
  }
}

void main();
