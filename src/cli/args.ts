import * as path from "node:path";
import { assertRunId } from "../store/paths";

export type FlagValues = Record<string, string | undefined>;

export interface ParsedFlags {
  flags: FlagValues;
  rest?: string[];
}

function isKnownOptionToken(token: string, allowedSet: ReadonlySet<string>): boolean {
  if (token === "--") return true;
  const equals = token.indexOf("=");
  const name = equals === -1 ? token : token.slice(0, equals);
  return allowedSet.has(name);
}

/** Parse `--flag value` / `--flag=value` options, optionally stopping at `--`. */
export function parseFlags(
  args: readonly string[],
  allowed: readonly string[],
  options: { allowTerminator?: boolean } = {},
): ParsedFlags {
  const allowedSet = new Set(allowed);
  const flags: FlagValues = {};

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (options.allowTerminator === true && arg === "--") {
      return { flags, rest: args.slice(index + 1) };
    }
    if (!arg.startsWith("--")) {
      throw new Error(`unexpected argument: ${arg}`);
    }
    const equals = arg.indexOf("=");
    const name = equals === -1 ? arg : arg.slice(0, equals);
    if (!allowedSet.has(name)) {
      throw new Error(`unknown option: ${name}`);
    }
    if (Object.prototype.hasOwnProperty.call(flags, name)) {
      throw new Error(`duplicate option: ${name}`);
    }
    if (equals !== -1) {
      const value = arg.slice(equals + 1);
      if (value.length === 0) throw new Error(`option ${name} requires a value`);
      flags[name] = value;
      continue;
    }
    const next = args[index + 1];
    if (
      next === undefined ||
      next.length === 0 ||
      (next.startsWith("--") && isKnownOptionToken(next, allowedSet))
    ) {
      throw new Error(`option ${name} requires a value`);
    }
    flags[name] = next;
    index += 1;
  }

  return { flags };
}

export function requireFlag(flags: FlagValues, name: string): string {
  const value = flags[name];
  if (value === undefined) throw new Error(`missing required option ${name}`);
  return value;
}

export function requireRunId(flags: FlagValues): string {
  const runId = requireFlag(flags, "--run");
  assertRunId(runId);
  return runId;
}

export function optionalRunId(flags: FlagValues): string | undefined {
  const runId = flags["--run"];
  if (runId === undefined) return undefined;
  assertRunId(runId);
  return runId;
}

export function parsePositiveInteger(raw: string, flag: string): number {
  if (!/^[1-9][0-9]*$/.test(raw)) {
    throw new Error(`${flag} must be a positive integer`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${flag} must be a positive integer`);
  }
  return value;
}

export function resolveCwd(flags: FlagValues): string {
  const raw = flags["--cwd"];
  return path.resolve(raw ?? process.cwd());
}

export function resolveFromCwd(cwd: string, value: string): string {
  return path.isAbsolute(value) ? value : path.resolve(cwd, value);
}

export function writeJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
