import { homedir } from "node:os";
import * as path from "node:path";
import { installAlhOpenCodeConfig } from "../config/opencode-install";

const DEFAULT_CONFIG = "~/.config/opencode/opencode.json";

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
  let coreDir = path.resolve(import.meta.dir, "..", "..", "core");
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

export function runConfigCommand(args: readonly string[]): number {
  const subcommand = args[0];
  if (subcommand !== "install-open-code") {
    throw new Error(`unknown config command: ${subcommand ?? "(missing)"}`);
  }
  const options = parseInstallOpenCodeArgs(args.slice(1));
  const result = installAlhOpenCodeConfig(options);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return 0;
}
