import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import * as path from "node:path";

export interface GateCommandConfig {
  id: string;
  argv: string[];
  cwd?: string;
}

export interface HiddenTestCopy {
  source: string;
  target: string;
}

export interface GateConfig {
  version: 1;
  base_commit: string;
  commands: GateCommandConfig[];
  hidden_tests?: HiddenTestCopy[];
}

export interface ContainerCommandResult {
  id: string;
  argv: string[];
  exit_code: number | null;
  started_at: string;
  ended_at: string;
  duration_ms: number;
  stdout: string;
  stderr: string;
  error?: string;
}

export interface ContainerResult {
  version: 1;
  gate: "pass" | "fail";
  apply: "applied" | "failed";
  base_commit: string;
  commands: ContainerCommandResult[];
  started_at: string;
  ended_at: string;
  duration_ms: number;
  error?: string;
}

interface ValidatedCommand {
  id: string;
  argv: string[];
  cwdPath: string;
}

interface ValidatedHiddenCopy {
  sourcePath: string;
  targetPath: string;
  targetLabel: string;
}

interface ValidatedGate {
  base_commit: string;
  commands: ValidatedCommand[];
  hiddenTests: ValidatedHiddenCopy[];
}

const GIT_MAX_BUFFER = 256 * 1024 * 1024;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveInside(
  baseDir: string,
  relPath: string,
  label: string,
  allowBase: boolean,
): string {
  if (relPath.length === 0) {
    throw new Error(`${label} must be a non-empty relative path`);
  }
  if (relPath.includes("\0")) {
    throw new Error(`${label} contains an invalid character`);
  }
  if (path.isAbsolute(relPath)) {
    throw new Error(`${label} must be a relative path: ${relPath}`);
  }
  const resolvedBase = path.resolve(baseDir);
  const resolved = path.resolve(resolvedBase, relPath);
  const relative = path.relative(resolvedBase, resolved);
  if (relative === "" || relative === ".") {
    if (allowBase) return resolved;
    throw new Error(`${label} must point inside ${baseDir}: ${relPath}`);
  }
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`${label} escapes ${baseDir}: ${relPath}`);
  }
  return resolved;
}

function hasGitSegment(relativePath: string): boolean {
  return relativePath.split(path.sep).includes(".git");
}

function parseGateConfig(
  raw: unknown,
  evaluatorDir: string,
  workspaceDir: string,
): ValidatedGate {
  if (!isRecord(raw)) {
    throw new Error("gate.json must contain a JSON object");
  }
  if (raw.version !== 1) {
    throw new Error("gate.json version must be 1");
  }
  if (
    typeof raw.base_commit !== "string" ||
    raw.base_commit.length === 0 ||
    raw.base_commit.trim() !== raw.base_commit ||
    raw.base_commit.includes("\0")
  ) {
    throw new Error("gate.json base_commit must be a non-empty commit string");
  }
  if (!Array.isArray(raw.commands) || raw.commands.length === 0) {
    throw new Error("gate.json commands must be a non-empty array");
  }

  const seenIds = new Set<string>();
  const commands: ValidatedCommand[] = [];
  for (const entry of raw.commands) {
    if (!isRecord(entry)) {
      throw new Error("gate.json command entries must be objects");
    }
    if (typeof entry.id !== "string" || entry.id.trim() === "") {
      throw new Error("gate.json command id must be a non-empty string");
    }
    if (seenIds.has(entry.id)) {
      throw new Error(`gate.json command id is duplicate: ${entry.id}`);
    }
    seenIds.add(entry.id);

    if (!Array.isArray(entry.argv) || entry.argv.length === 0) {
      throw new Error(`gate.json command ${entry.id} argv must be a non-empty array`);
    }
    const argv: string[] = [];
    for (const arg of entry.argv) {
      if (typeof arg !== "string" || arg.length === 0) {
        throw new Error(
          `gate.json command ${entry.id} argv must contain non-empty strings`,
        );
      }
      argv.push(arg);
    }

    let cwdPath = path.resolve(workspaceDir);
    if (entry.cwd !== undefined) {
      if (typeof entry.cwd !== "string" || entry.cwd.length === 0) {
        throw new Error(`gate.json command ${entry.id} cwd must be a non-empty string`);
      }
      try {
        cwdPath = resolveInside(workspaceDir, entry.cwd, `command ${entry.id} cwd`, true);
      } catch (error) {
        throw new Error(messageOf(error));
      }
    }
    commands.push({ id: entry.id, argv, cwdPath });
  }

  let hiddenTests: ValidatedHiddenCopy[] = [];
  if (raw.hidden_tests !== undefined) {
    if (!Array.isArray(raw.hidden_tests)) {
      throw new Error("gate.json hidden_tests must be an array");
    }
    hiddenTests = raw.hidden_tests.map((entry, index) => {
      if (!isRecord(entry)) {
        throw new Error(`gate.json hidden_tests[${index}] must be an object`);
      }
      if (typeof entry.source !== "string" || entry.source.length === 0) {
        throw new Error(`gate.json hidden_tests[${index}].source must be a non-empty string`);
      }
      if (typeof entry.target !== "string" || entry.target.length === 0) {
        throw new Error(`gate.json hidden_tests[${index}].target must be a non-empty string`);
      }
      const sourcePath = resolveInside(
        evaluatorDir,
        entry.source,
        `hidden_tests[${index}].source`,
        false,
      );
      let sourceReal: string;
      try {
        const sourceStat = statSync(sourcePath);
        if (!sourceStat.isFile()) {
          throw new Error("not a file");
        }
        sourceReal = realpathSync(sourcePath);
        const evaluatorReal = realpathSync(evaluatorDir);
        const sourceRel = path.relative(evaluatorReal, sourceReal);
        if (
          sourceRel === "" ||
          sourceRel === ".." ||
          sourceRel.startsWith(`..${path.sep}`) ||
          path.isAbsolute(sourceRel)
        ) {
          throw new Error("escapes evaluator directory");
        }
      } catch (error) {
        throw new Error(
          `hidden_tests[${index}].source is not a readable file inside evaluatorDir: ${entry.source} (${messageOf(error)})`,
        );
      }

      const targetPath = resolveInside(
        workspaceDir,
        entry.target,
        `hidden_tests[${index}].target`,
        false,
      );
      const targetRelative = path.relative(path.resolve(workspaceDir), targetPath);
      if (hasGitSegment(targetRelative)) {
        throw new Error(
          `hidden_tests[${index}].target must not be under .git: ${entry.target}`,
        );
      }
      return { sourcePath, targetPath, targetLabel: entry.target };
    });
  }

  return {
    base_commit: raw.base_commit,
    commands,
    hiddenTests,
  };
}

function writeContainerResult(outputDir: string, result: ContainerResult): void {
  const dir = path.resolve(outputDir);
  mkdirSync(dir, { recursive: true });
  const target = path.join(dir, "result.json");
  const temp = path.join(dir, `.result.json.${process.pid}.${randomUUID()}.tmp`);
  const content = `${JSON.stringify(result, null, 2)}\n`;
  try {
    writeFileSync(temp, content, { encoding: "utf8" });
    renameSync(temp, target);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

function minimalEnvironment(envSource: Record<string, string | undefined>): Record<string, string> {
  const env: Record<string, string> = {
    HOME: "/tmp",
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    TZ: "UTC",
  };
  const pathValue = envSource.PATH ?? process.env.PATH;
  if (pathValue !== undefined) env.PATH = pathValue;
  return env;
}

function copyHiddenTest(copy: ValidatedHiddenCopy, workspaceRoot: string): void {
  const parent = path.dirname(copy.targetPath);
  mkdirSync(parent, { recursive: true });
  const realWorkspace = realpathSync(workspaceRoot);
  const realParent = realpathSync(parent);
  const parentRel = path.relative(realWorkspace, realParent);
  if (
    parentRel === ".." ||
    parentRel.startsWith(`..${path.sep}`) ||
    path.isAbsolute(parentRel) ||
    hasGitSegment(parentRel)
  ) {
    throw new Error(`hidden_tests target escapes workspace or enters .git: ${copy.targetLabel}`);
  }
  const existingLstat = lstatIfExists(copy.targetPath);
  if (existingLstat !== undefined) {
    if (existingLstat.isSymbolicLink()) {
      throw new Error(`hidden_tests target must not be a symlink: ${copy.targetLabel}`);
    }
    if (existingLstat.isDirectory()) {
      throw new Error(`hidden_tests target is a directory: ${copy.targetLabel}`);
    }
  }
  copyFileSync(copy.sourcePath, copy.targetPath);
}

function lstatIfExists(filePath: string): ReturnType<typeof lstatSync> | undefined {
  try {
    return lstatSync(filePath);
  } catch {
    return undefined;
  }
}

export function runContainerEvaluation(options?: {
  inputDir?: string;
  outputDir?: string;
  evaluatorDir?: string;
  workspaceDir?: string;
  env?: Record<string, string | undefined>;
}): ContainerResult {
  const inputDir = path.resolve(options?.inputDir ?? "/input");
  const outputDir = path.resolve(options?.outputDir ?? "/output");
  const evaluatorDir = path.resolve(options?.evaluatorDir ?? "/evaluator");
  const workspaceDir = path.resolve(options?.workspaceDir ?? "/workspace/repo");
  const envSource = options?.env ?? process.env;
  const minimalEnv = minimalEnvironment(envSource);

  const startedMs = Date.now();
  const startedAt = new Date(startedMs).toISOString();

  const gatePath = path.join(evaluatorDir, "gate.json");
  let gateRaw: unknown;
  try {
    gateRaw = JSON.parse(readFileSync(gatePath, "utf8"));
  } catch (error) {
    throw new Error(`Failed to read or parse gate.json at ${gatePath}: ${messageOf(error)}`);
  }
  const config = parseGateConfig(gateRaw, evaluatorDir, workspaceDir);

  const baseDir = path.join(evaluatorDir, "base");
  let baseStat: ReturnType<typeof statSync>;
  try {
    baseStat = statSync(baseDir);
  } catch (error) {
    throw new Error(`Failed to stat evaluator base checkout at ${baseDir}: ${messageOf(error)}`);
  }
  if (!baseStat.isDirectory()) {
    throw new Error(`Evaluator base checkout is not a directory: ${baseDir}`);
  }

  rmSync(workspaceDir, { recursive: true, force: true });
  mkdirSync(workspaceDir, { recursive: true });
  cpSync(baseDir, workspaceDir, { recursive: true });

  const headResult = spawnSync("git", ["-C", workspaceDir, "rev-parse", "HEAD"], {
    encoding: "utf8",
    maxBuffer: GIT_MAX_BUFFER,
    env: minimalEnv,
  });
  if (headResult.error !== undefined || headResult.status !== 0) {
    const detail =
      headResult.error !== undefined
        ? headResult.error.message
        : `${headResult.stderr ?? ""}${headResult.stdout ?? ""}`.trim();
    throw new Error(`Failed to read base checkout HEAD in ${workspaceDir}: ${detail}`);
  }
  const head = (headResult.stdout ?? "").trim();
  if (head !== config.base_commit) {
    throw new Error(
      `Base checkout HEAD ${head} does not match gate.json base_commit ${config.base_commit}`,
    );
  }

  const patchPath = path.join(inputDir, "patch.diff");
  let patchBytes: Buffer;
  try {
    patchBytes = readFileSync(patchPath);
  } catch (error) {
    throw new Error(`Failed to read patch at ${patchPath}: ${messageOf(error)}`);
  }

  if (patchBytes.length > 0) {
    const apply = spawnSync(
      "git",
      ["apply", "--binary", "--whitespace=nowarn", patchPath],
      {
        cwd: workspaceDir,
        encoding: "utf8",
        maxBuffer: GIT_MAX_BUFFER,
        env: minimalEnv,
      },
    );
    if (apply.error !== undefined || apply.status !== 0) {
      const excerpt = [apply.stderr ?? "", apply.stdout ?? ""]
        .map((text) => text.trim())
        .filter((text) => text !== "")
        .join("\n")
        .slice(0, 4000);
      const detail =
        apply.error !== undefined
          ? apply.error.message
          : excerpt === ""
            ? `git apply exited with status ${String(apply.status)}`
            : excerpt;
      const endedMs = Math.max(startedMs, Date.now());
      const failed: ContainerResult = {
        version: 1,
        gate: "fail",
        apply: "failed",
        base_commit: config.base_commit,
        commands: [],
        started_at: startedAt,
        ended_at: new Date(endedMs).toISOString(),
        duration_ms: endedMs - startedMs,
        error: `git apply failed: ${detail}`,
      };
      writeContainerResult(outputDir, failed);
      return failed;
    }
  }

  for (const hiddenCopy of config.hiddenTests) {
    copyHiddenTest(hiddenCopy, workspaceDir);
  }

  const commandResults: ContainerCommandResult[] = [];
  for (const command of config.commands) {
    const program = command.argv[0];
    if (program === undefined) {
      throw new Error(`gate.json command ${command.id} has no executable`);
    }
    const args = command.argv.slice(1);
    const commandStartMs = Date.now();
    const commandStartedAt = new Date(commandStartMs).toISOString();
    const result = spawnSync(program, args, {
      cwd: command.cwdPath,
      env: minimalEnv,
      encoding: "utf8",
      maxBuffer: GIT_MAX_BUFFER,
    });
    const commandEndMs = Math.max(commandStartMs, Date.now());
    const record: ContainerCommandResult = {
      id: command.id,
      argv: [...command.argv],
      exit_code: result.status ?? null,
      started_at: commandStartedAt,
      ended_at: new Date(commandEndMs).toISOString(),
      duration_ms: commandEndMs - commandStartMs,
      stdout: typeof result.stdout === "string" ? result.stdout : "",
      stderr: typeof result.stderr === "string" ? result.stderr : "",
    };
    if (result.error !== undefined) {
      record.error = result.error.message;
    }
    commandResults.push(record);
  }

  const allSucceeded = commandResults.every(
    (command) => command.exit_code === 0 && command.error === undefined,
  );
  const endedMs = Math.max(startedMs, Date.now());
  const finalResult: ContainerResult = {
    version: 1,
    gate: allSucceeded ? "pass" : "fail",
    apply: "applied",
    base_commit: config.base_commit,
    commands: commandResults,
    started_at: startedAt,
    ended_at: new Date(endedMs).toISOString(),
    duration_ms: endedMs - startedMs,
  };
  writeContainerResult(outputDir, finalResult);
  return finalResult;
}

if (import.meta.main) {
  try {
    runContainerEvaluation();
  } catch (error) {
    console.error(messageOf(error));
    process.exitCode = 1;
  }
}
