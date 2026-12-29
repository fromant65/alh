import { homedir } from "node:os";
import * as path from "node:path";
import { parseConfigArgs, requireSinglePositional } from "../config/args";
import { canonicalTargetPath } from "../config/atomic";
import { listBackups, resolveBackupRoot } from "../config/backups";
import {
  readConfigDocument,
  setModel,
  setProfile,
  setProviderEnabled,
  setRole,
  type SetModelInput,
  type SetProfileInput,
  type SetProviderEnabledInput,
  type SetRoleInput,
} from "../config/management";
import { isHarnessProfileId } from "../config/profiles";
import { refreshModels } from "../config/model-discovery";
import {
  readModelsLock,
  resolveModelsCatalog,
} from "../config/models-lock";
import { installAlhOpenCodeConfig } from "../config/opencode-install";
import { restoreBackup, type RestoreBackupInput } from "../config/restore";
import { runConfigTui } from "../config/tui/runner";
import {
  CONFIG_FILE_KEYS,
  CONFIG_FILE_NAMES,
  validateCoreDir,
} from "../config/validation";
import { USAGE } from "./usage";

export { runConfigTui };

const DEFAULT_CONFIG = "~/.config/opencode/opencode.json";
const DEFAULT_CORE_DIR = path.resolve(import.meta.dir, "..", "..", "core");

function expandHome(value: string): string {
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return path.join(homedir(), value.slice(2));
  return value;
}

function resolveCoreDir(value: string | undefined): string {
  return path.resolve(expandHome(value ?? DEFAULT_CORE_DIR));
}

function writeJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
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

function parseCoreOnlyArgs(args: readonly string[]): string {
  const parsed = parseConfigArgs(args, ["--core"]);
  if (parsed.positionals.length > 0) {
    throw new Error(`unexpected argument: ${parsed.positionals[0]}`);
  }
  return resolveCoreDir(parsed.values["--core"]);
}

function runBackupsListCommand(args: readonly string[]): number {
  const parsed = parseConfigArgs(args, ["--core"], ["--all"]);
  if (parsed.positionals.length > 0) {
    throw new Error(`unexpected argument: ${parsed.positionals[0]}`);
  }
  const backupRoot = resolveBackupRoot();
  const coreDir = resolveCoreDir(parsed.values["--core"]);
  const targetPaths = parsed.switches.has("--all")
    ? undefined
    : CONFIG_FILE_KEYS.map((key) =>
        canonicalTargetPath(path.join(coreDir, CONFIG_FILE_NAMES[key])),
      );
  const backups = listBackups(
    targetPaths === undefined
      ? { backupRoot }
      : { backupRoot, targetPaths },
  );
  writeJson({ backupRoot, backups });
  return 0;
}

function runBackupsRestoreCommand(args: readonly string[]): number {
  const parsed = parseConfigArgs(
    args,
    ["--core", "--config"],
    ["--dry-run", "--no-backup"],
  );
  const id = requireSinglePositional(parsed.positionals, "backup id");
  const coreRaw = parsed.values["--core"];
  const configRaw = parsed.values["--config"];
  if (coreRaw !== undefined && configRaw !== undefined) {
    throw new Error("--core and --config cannot be combined for restore");
  }
  const input: RestoreBackupInput = {
    id,
    dryRun: parsed.switches.has("--dry-run"),
    backup: !parsed.switches.has("--no-backup"),
  };
  if (configRaw !== undefined) {
    input.configPath = path.resolve(expandHome(configRaw));
  } else {
    input.coreDir = resolveCoreDir(coreRaw);
  }
  writeJson(restoreBackup(input));
  return 0;
}

function runConfigBackupsCommand(args: readonly string[]): number {
  const subcommand = args[0];
  const rest = args.slice(1);
  if (subcommand === "list") return runBackupsListCommand(rest);
  if (subcommand === "restore") return runBackupsRestoreCommand(rest);
  if (subcommand === undefined) {
    throw new Error("unknown config backups command: (missing)");
  }
  process.stderr.write(USAGE);
  return 2;
}

function runReadConfigCommand(
  command: "roles" | "models" | "providers" | "profiles",
  args: readonly string[],
): number {
  const coreDir = parseCoreOnlyArgs(args);
  const result = readConfigDocument(coreDir, CONFIG_FILE_NAMES[command]);
  writeJson(result);
  return 0;
}

function runResolvedModelsCommand(args: readonly string[]): number {
  const coreDir = parseCoreOnlyArgs(args);
  const modelsDocument = readConfigDocument(coreDir, "models.yaml").document;
  const providersDocument = readConfigDocument(coreDir, "providers.yaml").document;
  const lockState = readModelsLock(coreDir);
  const resolution = resolveModelsCatalog({
    modelsDocument,
    providersDocument,
    lock: lockState.lock ?? null,
  });
  const lock: Record<string, unknown> = {
    path: lockState.path,
    status: lockState.status,
    info: lockState.info,
    exists: lockState.exists,
    valid: lockState.valid,
    stale: lockState.stale,
  };
  if (lockState.error !== undefined) lock["error"] = lockState.error;
  if (lockState.generatedAt !== undefined) lock["generatedAt"] = lockState.generatedAt;
  if (lockState.fetchedAt !== undefined) lock["fetchedAt"] = lockState.fetchedAt;
  if (lockState.ageMs !== undefined) lock["ageMs"] = lockState.ageMs;
  if (lockState.staleAfterMs !== undefined) lock["staleAfterMs"] = lockState.staleAfterMs;
  const output: Record<string, unknown> = {
    coreDir,
    lock,
    models: resolution.models,
  };
  if (resolution.providers !== undefined) {
    output["providers"] = resolution.providers;
  }
  writeJson(output);
  return 0;
}

function runValidateConfigCommand(args: readonly string[]): number {
  const coreDir = parseCoreOnlyArgs(args);
  const result = validateCoreDir(coreDir);
  writeJson(result);
  return 0;
}

async function runRefreshModelsCommand(
  args: readonly string[],
): Promise<number> {
  const parsed = parseConfigArgs(args, ["--core"], ["--dry-run"]);
  if (parsed.positionals.length > 0) {
    throw new Error(`unexpected argument: ${parsed.positionals[0]}`);
  }
  const coreDir = resolveCoreDir(parsed.values["--core"]);
  const result = await refreshModels({
    coreDir,
    dryRun: parsed.switches.has("--dry-run"),
  });
  writeJson(result);
  return 0;
}

function runSetRoleCommand(args: readonly string[]): number {
  const parsed = parseConfigArgs(
    args,
    ["--core", "--model", "--tier", "--active"],
    ["--dry-run", "--no-backup"],
  );
  const roleId = requireSinglePositional(parsed.positionals, "role id");
  const model = parsed.values["--model"];
  const tierRaw = parsed.values["--tier"];
  const activeRaw = parsed.values["--active"];

  if (model === undefined && tierRaw === undefined && activeRaw === undefined) {
    throw new Error("set-role requires at least one of --model, --tier, or --active");
  }
  if (model !== undefined && model.trim().length === 0) {
    throw new Error("--model requires a non-empty value");
  }

  let tier: SetRoleInput["tier"];
  if (tierRaw !== undefined) {
    if (tierRaw !== "lead" && tierRaw !== "review" && tierRaw !== "exec") {
      throw new Error("--tier must be one of lead, review, exec");
    }
    tier = tierRaw;
  }

  let active: boolean | undefined;
  if (activeRaw !== undefined) {
    if (activeRaw !== "true" && activeRaw !== "false") {
      throw new Error("--active must be true or false");
    }
    active = activeRaw === "true";
  }

  const input: SetRoleInput = {
    coreDir: resolveCoreDir(parsed.values["--core"]),
    roleId,
    dryRun: parsed.switches.has("--dry-run"),
    backup: !parsed.switches.has("--no-backup"),
  };
  if (model !== undefined) input.model = model;
  if (tier !== undefined) input.tier = tier;
  if (active !== undefined) input.active = active;

  writeJson(setRole(input));
  return 0;
}

function runSetModelCommand(args: readonly string[]): number {
  const parsed = parseConfigArgs(
    args,
    ["--core", "--compaction", "--fallbacks"],
    ["--dry-run", "--no-backup", "--clear-fallbacks"],
    ["--fallbacks"],
  );
  const modelId = requireSinglePositional(parsed.positionals, "model id");
  const compaction = parsed.values["--compaction"];
  const fallbacksRaw = parsed.values["--fallbacks"];
  const clearFallbacks = parsed.switches.has("--clear-fallbacks");

  if (clearFallbacks && fallbacksRaw !== undefined) {
    throw new Error("--clear-fallbacks cannot be combined with --fallbacks");
  }
  if (
    compaction === undefined &&
    fallbacksRaw === undefined &&
    !clearFallbacks
  ) {
    throw new Error(
      "set-model requires at least one of --compaction, --fallbacks, or --clear-fallbacks",
    );
  }
  if (compaction !== undefined && compaction.trim().length === 0) {
    throw new Error("--compaction requires a non-empty value");
  }

  let fallbacks: string[] | undefined;
  if (clearFallbacks) {
    fallbacks = [];
  } else if (fallbacksRaw !== undefined) {
    const trimmed = fallbacksRaw.trim();
    if (trimmed.length === 0) {
      fallbacks = [];
    } else {
      const items = fallbacksRaw.split(",").map((item) => item.trim());
      if (items.some((item) => item.length === 0)) {
        throw new Error("--fallbacks must contain non-empty model ids");
      }
      fallbacks = items;
    }
  }

  const input: SetModelInput = {
    coreDir: resolveCoreDir(parsed.values["--core"]),
    modelId,
    dryRun: parsed.switches.has("--dry-run"),
    backup: !parsed.switches.has("--no-backup"),
  };
  if (compaction !== undefined) input.compaction = compaction;
  if (fallbacks !== undefined) input.fallbacks = fallbacks;

  writeJson(setModel(input));
  return 0;
}

function runSetProviderEnabledCommand(args: readonly string[]): number {
  const parsed = parseConfigArgs(
    args,
    ["--core", "--enabled"],
    ["--dry-run", "--no-backup"],
  );
  const providerId = requireSinglePositional(parsed.positionals, "provider id");
  const enabledRaw = parsed.values["--enabled"];
  if (enabledRaw === undefined) {
    throw new Error("set-provider-enabled requires --enabled true|false");
  }
  if (enabledRaw !== "true" && enabledRaw !== "false") {
    throw new Error("--enabled must be true or false");
  }

  const input: SetProviderEnabledInput = {
    coreDir: resolveCoreDir(parsed.values["--core"]),
    providerId,
    enabled: enabledRaw === "true",
    dryRun: parsed.switches.has("--dry-run"),
    backup: !parsed.switches.has("--no-backup"),
  };

  writeJson(setProviderEnabled(input));
  return 0;
}

function runSetProfileCommand(args: readonly string[]): number {
  const parsed = parseConfigArgs(args, ["--core"], ["--dry-run", "--no-backup"]);
  const profileId = requireSinglePositional(parsed.positionals, "profile id");
  if (!isHarnessProfileId(profileId)) {
    throw new Error("profile id must be sequential or parallel");
  }

  const input: SetProfileInput = {
    coreDir: resolveCoreDir(parsed.values["--core"]),
    active: profileId,
    dryRun: parsed.switches.has("--dry-run"),
    backup: !parsed.switches.has("--no-backup"),
  };
  writeJson(setProfile(input));
  return 0;
}

function runSetProfileModelCommand(args: readonly string[]): number {
  const parsed = parseConfigArgs(
    args,
    ["--core", "--model"],
    ["--dry-run", "--no-backup"],
  );
  if (parsed.positionals.length === 0) {
    throw new Error("missing required profile id");
  }
  if (parsed.positionals.length === 1) {
    throw new Error("missing required role id");
  }
  if (parsed.positionals.length > 2) {
    throw new Error(
      `expected exactly 2 positional arguments (profile id, role id), got ${parsed.positionals.length}`,
    );
  }
  const profileId = parsed.positionals[0]!;
  const roleId = parsed.positionals[1]!;
  if (!isHarnessProfileId(profileId)) {
    throw new Error("profile id must be sequential or parallel");
  }
  if (roleId.trim().length === 0) {
    throw new Error("role id must be a non-empty string");
  }
  const modelRef = parsed.values["--model"];
  if (modelRef === undefined) {
    throw new Error("set-profile-model requires --model <model_ref>");
  }
  if (modelRef.trim().length === 0) {
    throw new Error("--model requires a non-empty value");
  }

  const input: SetProfileInput = {
    coreDir: resolveCoreDir(parsed.values["--core"]),
    profileId,
    models: { [roleId]: modelRef },
    dryRun: parsed.switches.has("--dry-run"),
    backup: !parsed.switches.has("--no-backup"),
  };
  writeJson(setProfile(input));
  return 0;
}

export function runConfigCommand(
  args: readonly string[],
): number | Promise<number> {
  const subcommand = args[0];
  const rest = args.slice(1);

  if (subcommand === "install-open-code") {
    const options = parseInstallOpenCodeArgs(rest);
    const result = installAlhOpenCodeConfig(options);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  }
  if (
    subcommand === "roles" ||
    subcommand === "models" ||
    subcommand === "providers" ||
    subcommand === "profiles"
  ) {
    return runReadConfigCommand(subcommand, rest);
  }
  if (subcommand === "resolved-models") {
    return runResolvedModelsCommand(rest);
  }
  if (subcommand === "refresh-models") {
    return runRefreshModelsCommand(rest);
  }
  if (subcommand === "validate") {
    return runValidateConfigCommand(rest);
  }
  if (subcommand === "backups") {
    return runConfigBackupsCommand(rest);
  }
  if (subcommand === "tui") {
    const coreDir = parseCoreOnlyArgs(rest);
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      throw new Error("config tui requires an interactive terminal (TTY)");
    }
    void runConfigTui({ coreDir }).then(
      () => {},
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        process.stderr.write(`error: ${message}\n`);
        process.exitCode = 1;
      },
    );
    return 0;
  }
  if (subcommand === "set-role") {
    return runSetRoleCommand(rest);
  }
  if (subcommand === "set-model") {
    return runSetModelCommand(rest);
  }
  if (subcommand === "set-provider-enabled") {
    return runSetProviderEnabledCommand(rest);
  }
  if (subcommand === "set-profile") {
    return runSetProfileCommand(rest);
  }
  if (subcommand === "set-profile-model") {
    return runSetProfileModelCommand(rest);
  }

  process.stderr.write(USAGE);
  return 2;
}
