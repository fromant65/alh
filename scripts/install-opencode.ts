#!/usr/bin/env bun
import { homedir } from "node:os";
import * as path from "node:path";
import { installHarnessOpenCodeConfig } from "../src/opencode/install";

const DEFAULT_CONFIG = "~/.config/opencode/opencode.json";
const DEFAULT_CORE = path.resolve(import.meta.dir, "..", "core");

interface CliOptions {
  configPath: string;
  coreDir: string;
  dryRun: boolean;
  backup: boolean;
}

function expandHome(value: string): string {
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return path.join(homedir(), value.slice(2));
  return value;
}

function flagValue(
  argv: readonly string[],
  index: number,
  inline: string | undefined,
  flag: string,
): { value: string; nextIndex: number } {
  if (inline !== undefined) {
    if (inline.length === 0) throw new Error(`${flag} requires a value`);
    return { value: inline, nextIndex: index };
  }
  const value = argv[index + 1];
  if (value === undefined) throw new Error(`${flag} requires a value`);
  return { value, nextIndex: index + 1 };
}

function parseArgs(argv: readonly string[]): CliOptions {
  let configPath = expandHome(DEFAULT_CONFIG);
  let coreDir = DEFAULT_CORE;
  let dryRun = false;
  let backup = true;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--no-backup") {
      backup = false;
      continue;
    }
    if (arg === "--config" || arg.startsWith("--config=")) {
      const inline = arg === "--config" ? undefined : arg.slice("--config=".length);
      const parsed = flagValue(argv, index, inline, "--config");
      configPath = expandHome(parsed.value);
      index = parsed.nextIndex;
      continue;
    }
    if (arg === "--core" || arg.startsWith("--core=")) {
      const inline = arg === "--core" ? undefined : arg.slice("--core=".length);
      const parsed = flagValue(argv, index, inline, "--core");
      coreDir = expandHome(parsed.value);
      index = parsed.nextIndex;
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }

  return { configPath, coreDir, dryRun, backup };
}

function main(): number {
  try {
    const options = parseArgs(process.argv.slice(2));
    const result = installHarnessOpenCodeConfig(options);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`error: ${message}\n`);
    return 1;
  }
}

process.exitCode = main();
