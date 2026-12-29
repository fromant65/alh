import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  accessSync,
  chmodSync,
  constants,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import type { ContainerCommandResult, ContainerResult } from "./container/evaluate";

export interface EvaluationInput {
  version: 1;
  run_id: string;
  task_id: string;
  image: string;
  patch_path: string;
  output_dir: string;
  timeout_ms?: number;
  container_user?: string;
  memory_mb?: number;
  cpus?: number;
  pids_limit?: number;
}

export interface EvaluatorError {
  kind: "docker" | "timeout" | "invalid_result" | "io";
  message: string;
}

export interface EvaluatorResult {
  version: 1;
  run_id: string;
  task_id: string;
  outcome: "pass" | "fail" | "gate_error";
  gate_result: "pass" | "fail" | "error";
  image: string;
  patch_sha256: string;
  started_at: string;
  ended_at: string;
  duration_ms: number;
  container: { exit_code: number | null; timed_out: boolean };
  inner?: ContainerResult;
  error?: EvaluatorError;
}

export interface DockerRunOptions {
  timeoutMs?: number;
}

export interface DockerRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
  timed_out?: boolean;
  error?: string;
}

export interface DockerRunner {
  run(args: string[], options: DockerRunOptions): DockerRunResult;
  remove?(containerName: string): void;
}

const IMAGE_DIGEST_PATTERN = /^[^\s@-][^\s@]*@sha256:[a-f0-9]{64}$/;
const CONTAINER_USER_PATTERN = /^([0-9]+):([0-9]+)$/;
const INPUT_FIELDS = new Set([
  "version",
  "run_id",
  "task_id",
  "image",
  "patch_path",
  "output_dir",
  "timeout_ms",
  "container_user",
  "memory_mb",
  "cpus",
  "pids_limit",
]);

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function isValidContainerUser(value: string): boolean {
  const match = CONTAINER_USER_PATTERN.exec(value);
  if (match === null) return false;
  const uid = Number(match[1]);
  const gid = Number(match[2]);
  return (
    Number.isSafeInteger(uid) &&
    Number.isSafeInteger(gid) &&
    uid !== 0 &&
    gid !== 0
  );
}

export function validateEvaluationInput(input: unknown): EvaluationInput {
  if (!isRecord(input)) {
    throw new Error("Invalid evaluation input: expected an object");
  }
  for (const key of Object.keys(input)) {
    if (!INPUT_FIELDS.has(key)) {
      throw new Error(`Invalid evaluation input: unknown field ${key}`);
    }
  }

  if (input.version !== 1) {
    throw new Error("Invalid evaluation input: version must be 1");
  }

  const requireNonEmpty = (field: string): string => {
    const value = input[field];
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new Error(`Invalid evaluation input: ${field} must be a non-empty string`);
    }
    return value;
  };

  const runId = requireNonEmpty("run_id");
  const taskId = requireNonEmpty("task_id");

  if (
    typeof input.image !== "string" ||
    input.image.startsWith("-") ||
    /\s/.test(input.image) ||
    !IMAGE_DIGEST_PATTERN.test(input.image)
  ) {
    throw new Error(
      "Invalid evaluation input: image must be immutable Repository@sha256:<64 lowercase hex>",
    );
  }
  const image = input.image;

  const patchPath = requireNonEmpty("patch_path");
  const resolvedPatchPath = path.resolve(patchPath);
  try {
    const patchStat = statSync(resolvedPatchPath);
    if (!patchStat.isFile()) {
      throw new Error("not a regular file");
    }
    accessSync(resolvedPatchPath, constants.R_OK);
  } catch (error) {
    throw new Error(
      `Invalid evaluation input: patch_path is not a readable file: ${patchPath} (${messageOf(error)})`,
    );
  }

  const outputDir = requireNonEmpty("output_dir");

  let timeoutMs: number | undefined;
  if (input.timeout_ms !== undefined) {
    if (
      typeof input.timeout_ms !== "number" ||
      !Number.isSafeInteger(input.timeout_ms) ||
      input.timeout_ms <= 0
    ) {
      throw new Error(
        "Invalid evaluation input: timeout_ms must be a positive safe integer",
      );
    }
    timeoutMs = input.timeout_ms;
  }

  let containerUser: string | undefined;
  if (input.container_user !== undefined) {
    if (
      typeof input.container_user !== "string" ||
      !isValidContainerUser(input.container_user)
    ) {
      throw new Error(
        "Invalid evaluation input: container_user must be a non-root numeric uid:gid",
      );
    }
    containerUser = input.container_user;
  }

  let memoryMb: number | undefined;
  if (input.memory_mb !== undefined) {
    if (
      typeof input.memory_mb !== "number" ||
      !Number.isSafeInteger(input.memory_mb) ||
      input.memory_mb <= 0
    ) {
      throw new Error("Invalid evaluation input: memory_mb must be a positive integer");
    }
    memoryMb = input.memory_mb;
  }

  let cpus: number | undefined;
  if (input.cpus !== undefined) {
    if (
      typeof input.cpus !== "number" ||
      !Number.isFinite(input.cpus) ||
      input.cpus <= 0
    ) {
      throw new Error("Invalid evaluation input: cpus must be a positive finite number");
    }
    cpus = input.cpus;
  }

  let pidsLimit: number | undefined;
  if (input.pids_limit !== undefined) {
    if (
      typeof input.pids_limit !== "number" ||
      !Number.isSafeInteger(input.pids_limit) ||
      input.pids_limit <= 0
    ) {
      throw new Error("Invalid evaluation input: pids_limit must be a positive integer");
    }
    pidsLimit = input.pids_limit;
  }

  const validated: EvaluationInput = {
    version: 1,
    run_id: runId,
    task_id: taskId,
    image,
    patch_path: patchPath,
    output_dir: outputDir,
  };
  if (timeoutMs !== undefined) validated.timeout_ms = timeoutMs;
  if (containerUser !== undefined) validated.container_user = containerUser;
  if (memoryMb !== undefined) validated.memory_mb = memoryMb;
  if (cpus !== undefined) validated.cpus = cpus;
  if (pidsLimit !== undefined) validated.pids_limit = pidsLimit;
  return validated;
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${label} must be an object`);
  return value;
}

function requireNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value;
}

function requireTimestamp(value: unknown, label: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    Number.isNaN(Date.parse(value))
  ) {
    throw new Error(`${label} must be a valid timestamp string`);
  }
  return value;
}

function requireDuration(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a non-negative finite number`);
  }
  return value;
}

export function validateContainerResult(value: unknown): ContainerResult {
  const record = requireRecord(value, "Container result");
  if (record.version !== 1) {
    throw new Error("Container result version must be 1");
  }
  if (record.gate !== "pass" && record.gate !== "fail") {
    throw new Error("Container result gate must be pass or fail");
  }
  if (record.apply !== "applied" && record.apply !== "failed") {
    throw new Error("Container result apply must be applied or failed");
  }
  requireNonEmptyString(record.base_commit, "Container result base_commit");
  requireTimestamp(record.started_at, "Container result started_at");
  requireTimestamp(record.ended_at, "Container result ended_at");
  requireDuration(record.duration_ms, "Container result duration_ms");
  if (record.error !== undefined && typeof record.error !== "string") {
    throw new Error("Container result error must be a string");
  }
  let integrityViolations: string[] | undefined;
  if (record.integrity_violations !== undefined) {
    if (
      !Array.isArray(record.integrity_violations) ||
      record.integrity_violations.length === 0
    ) {
      throw new Error("Container result integrity_violations must be a non-empty array");
    }
    integrityViolations = record.integrity_violations.map((entry, index) => {
      if (typeof entry !== "string" || entry.trim().length === 0) {
        throw new Error(
          `Container result integrity_violations[${index}] must be a non-empty string`,
        );
      }
      return entry;
    });
  }
  if (!Array.isArray(record.commands)) {
    throw new Error("Container result commands must be an array");
  }

  const seenIds = new Set<string>();
  const commands: ContainerCommandResult[] = record.commands.map((entry, index) => {
    const command = requireRecord(entry, `Container command[${index}]`);
    const id = requireNonEmptyString(command.id, `Container command[${index}] id`);
    if (seenIds.has(id)) {
      throw new Error(`Container command id is duplicate: ${id}`);
    }
    seenIds.add(id);
    if (!Array.isArray(command.argv) || command.argv.length === 0) {
      throw new Error(`Container command ${id} argv must be a non-empty array`);
    }
    const argv = command.argv.map((arg, argIndex) => {
      if (typeof arg !== "string" || arg.length === 0) {
        throw new Error(
          `Container command ${id} argv[${argIndex}] must be a non-empty string`,
        );
      }
      return arg;
    });
    if (
      command.exit_code !== null &&
      (typeof command.exit_code !== "number" ||
        !Number.isInteger(command.exit_code))
    ) {
      throw new Error(`Container command ${id} exit_code must be an integer or null`);
    }
    if (typeof command.stdout !== "string") {
      throw new Error(`Container command ${id} stdout must be a string`);
    }
    if (typeof command.stderr !== "string") {
      throw new Error(`Container command ${id} stderr must be a string`);
    }
    if (command.error !== undefined && typeof command.error !== "string") {
      throw new Error(`Container command ${id} error must be a string`);
    }
    const result: ContainerCommandResult = {
      id,
      argv,
      exit_code: command.exit_code as number | null,
      started_at: requireTimestamp(
        command.started_at,
        `Container command ${id} started_at`,
      ),
      ended_at: requireTimestamp(command.ended_at, `Container command ${id} ended_at`),
      duration_ms: requireDuration(command.duration_ms, `Container command ${id} duration_ms`),
      stdout: command.stdout,
      stderr: command.stderr,
    };
    if (typeof command.error === "string") result.error = command.error;
    return result;
  });

  const gate = record.gate;
  const apply = record.apply;
  if (apply === "failed") {
    if (gate !== "fail") {
      throw new Error("Container result with apply failed must have gate fail");
    }
    if (commands.length !== 0) {
      throw new Error("Container result with apply failed must have no commands");
    }
    if (typeof record.error !== "string" || record.error.trim().length === 0) {
      throw new Error("Container result with apply failed must include an error message");
    }
  } else if (gate === "pass") {
    if (record.error !== undefined) {
      throw new Error("Container result with gate pass must not include error");
    }
    if (integrityViolations !== undefined) {
      throw new Error(
        "Container result with gate pass must not include integrity_violations",
      );
    }
    if (commands.length === 0) {
      throw new Error("Container result with gate pass must include commands");
    }
    if (commands.some((command) => command.exit_code !== 0 || command.error !== undefined)) {
      throw new Error("Container result gate pass requires every command to succeed");
    }
  } else {
    if (commands.length === 0) {
      if (integrityViolations === undefined) {
        throw new Error("Container result with gate fail must include commands");
      }
    } else if (
      !commands.some(
        (command) => command.exit_code !== 0 || command.error !== undefined,
      )
    ) {
      throw new Error("Container result gate fail requires at least one failed command");
    }
  }

  return value as unknown as ContainerResult;
}

function assertSafeMountPath(label: string, value: string): void {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Unsafe docker mount path for ${label}: must be non-empty`);
  }
  if (
    value.includes(",") ||
    value.includes("\n") ||
    value.includes("\r") ||
    value.includes("\0")
  ) {
    throw new Error(
      `Unsafe docker mount path for ${label}: forbidden character in path`,
    );
  }
}

export function buildDockerArgs(
  input: EvaluationInput,
  paths: { inputDir: string; outputDir?: string },
): string[] {
  assertSafeMountPath("inputDir", paths.inputDir);
  if (paths.outputDir !== undefined) {
    assertSafeMountPath("outputDir", paths.outputDir);
    if (path.resolve(paths.inputDir) === path.resolve(paths.outputDir)) {
      throw new Error("Unsafe docker mount paths: inputDir and outputDir must differ");
    }
  }
  const commandUser = input.container_user ?? "65534:65534";
  if (!isValidContainerUser(commandUser)) {
    throw new Error("Invalid container_user for docker run: must be non-root numeric uid:gid");
  }
  const containerName = `alh-eval-${randomUUID()}`;

  // The entrypoint stays root so it can read root-only hidden sources and drop
  // gate commands to EVALUATOR_COMMAND_USER. Task images must COPY hidden tests
  // and chown/chmod /evaluator/hidden to root-only before use.
  const args: string[] = [
    "run",
    "--rm",
    "--name",
    containerName,
    "--network",
    "none",
    "--read-only",
    "--cap-drop",
    "ALL",
    "--cap-add",
    "SETUID",
    "--cap-add",
    "SETGID",
    "--cap-add",
    "CHOWN",
    "--security-opt",
    "no-new-privileges",
    "--env",
    `EVALUATOR_COMMAND_USER=${commandUser}`,
    "--tmpfs",
    "/workspace:rw,nosuid,nodev,size=512m",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,size=128m",
    "--mount",
    `type=bind,source=${paths.inputDir},target=/input,readonly`,
  ];
  if (input.memory_mb !== undefined) args.push("--memory", `${input.memory_mb}m`);
  if (input.cpus !== undefined) args.push("--cpus", String(input.cpus));
  if (input.pids_limit !== undefined) args.push("--pids-limit", String(input.pids_limit));
  args.push(input.image);
  return args;
}

export const defaultDockerRunner: DockerRunner = {
  run(args: string[], options: DockerRunOptions): DockerRunResult {
    const result = spawnSync("docker", args, {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      killSignal: "SIGKILL",
      ...(options.timeoutMs !== undefined ? { timeout: options.timeoutMs } : {}),
    });
    const runResult: DockerRunResult = {
      status: result.status ?? null,
      stdout: typeof result.stdout === "string" ? result.stdout : "",
      stderr: typeof result.stderr === "string" ? result.stderr : "",
    };
    if (result.error !== undefined) {
      runResult.error = result.error.message;
      const code = (result.error as NodeJS.ErrnoException).code;
      if (code === "ETIMEDOUT") runResult.timed_out = true;
    }
    return runResult;
  },
  remove(containerName: string): void {
    if (
      typeof containerName !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(containerName)
    ) {
      throw new Error("Invalid container name for docker rm -f");
    }
    spawnSync("docker", ["rm", "-f", containerName], {
      encoding: "utf8",
      stdio: "ignore",
    });
  },
};

export function writeEvaluatorResult(result: EvaluatorResult, outputDir: string): string {
  if (typeof outputDir !== "string" || outputDir.trim().length === 0) {
    throw new Error("outputDir must be a non-empty string");
  }
  const dir = path.resolve(outputDir);
  mkdirSync(dir, { recursive: true });
  const target = path.join(dir, "evaluator_result.json");
  const temp = path.join(dir, `.evaluator_result.json.${process.pid}.${randomUUID()}.tmp`);
  const content = `${JSON.stringify(result, null, 2)}\n`;
  try {
    writeFileSync(temp, content, { encoding: "utf8" });
    renameSync(temp, target);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  return target;
}

function containerNameFromArgs(args: readonly string[]): string | undefined {
  const index = args.indexOf("--name");
  if (index === -1) return undefined;
  const name = args[index + 1];
  return typeof name === "string" && name.length > 0 ? name : undefined;
}

export function runEvaluator(
  input: EvaluationInput,
  options: {
    runner?: DockerRunner;
    dockerArgsBuilder?: typeof buildDockerArgs;
    now?: () => Date;
  } = {},
): EvaluatorResult {
  const validated = validateEvaluationInput(input);
  const runner = options.runner ?? defaultDockerRunner;
  const dockerArgsBuilder = options.dockerArgsBuilder ?? buildDockerArgs;
  const now = options.now ?? (() => new Date());
  const startedDate = now();
  let patchSha = "";
  const container: { exit_code: number | null; timed_out: boolean } = {
    exit_code: null,
    timed_out: false,
  };
  let outcome: EvaluatorResult["outcome"] = "gate_error";
  let gateResult: EvaluatorResult["gate_result"] = "error";
  let inner: ContainerResult | undefined;
  let error: EvaluatorError | undefined;
  let tempRoot: string | undefined;

  try {
    try {
      tempRoot = mkdtempSync(path.join(tmpdir(), "harness-evaluator-"));
      const inputDir = path.join(tempRoot, "input");
      mkdirSync(inputDir, { recursive: true });
      chmodSync(inputDir, 0o755);

      const patchBytes = readFileSync(path.resolve(validated.patch_path));
      patchSha = sha256Hex(patchBytes);
      const patchCopy = path.join(inputDir, "patch.diff");
      writeFileSync(patchCopy, patchBytes, { mode: 0o444 });
      chmodSync(patchCopy, 0o444);

      const args = dockerArgsBuilder(validated, { inputDir });
      const containerName = containerNameFromArgs(args);
      const dockerOptions: DockerRunOptions =
        validated.timeout_ms !== undefined ? { timeoutMs: validated.timeout_ms } : {};

      let runResult: DockerRunResult | undefined;
      let needsCleanup = false;
      try {
        runResult = runner.run(args, dockerOptions);
      } catch (runnerError) {
        needsCleanup = true;
        error = {
          kind: "docker",
          message: `Docker runner failed: ${messageOf(runnerError)}`,
        };
      }

      if (runResult !== undefined) {
        const timedOut =
          runResult.timed_out === true ||
          (typeof runResult.error === "string" && /ETIMEDOUT/.test(runResult.error));
        container.exit_code = runResult.status ?? null;
        container.timed_out = timedOut;
        if (timedOut || runResult.error !== undefined || runResult.status !== 0) {
          needsCleanup = true;
        }

        if (timedOut) {
          const detail =
            runResult.error !== undefined && runResult.error !== ""
              ? `: ${runResult.error}`
              : "";
          error = { kind: "timeout", message: `Container timed out${detail}` };
        } else if (runResult.error !== undefined) {
          error = { kind: "docker", message: `Docker run error: ${runResult.error}` };
        } else if (runResult.status !== 0) {
          const stderr = runResult.stderr.trim();
          const detail = stderr === "" ? "" : `: ${stderr.slice(0, 2000)}`;
          error = {
            kind: "docker",
            message: `Docker run exited with status ${String(runResult.status)}${detail}`,
          };
        } else {
          try {
            const rawResult = runResult.stdout;
            if (typeof rawResult !== "string" || rawResult.trim().length === 0) {
              throw new Error("container stdout result is empty");
            }
            const parsed: unknown = JSON.parse(rawResult);
            inner = validateContainerResult(parsed);
            gateResult = inner.gate;
            outcome = inner.gate === "pass" ? "pass" : "fail";
          } catch (resultError) {
            error = {
              kind: "invalid_result",
              message: `Invalid container result: ${messageOf(resultError)}`,
            };
            inner = undefined;
            gateResult = "error";
            outcome = "gate_error";
          }
        }
      }

      if (needsCleanup && containerName !== undefined) {
        // Clean exits are removed by `--rm`; timed-out/failed CLI runs need an
        // explicit `docker rm -f` because killing the CLI can orphan the container.
        try {
          runner.remove?.(containerName);
        } catch {
          // Container cleanup is best-effort and must not mask the result.
        }
      }
    } catch (setupError) {
      error = {
        kind: "io",
        message: `Evaluator I/O setup failed: ${messageOf(setupError)}`,
      };
      outcome = "gate_error";
      gateResult = "error";
      inner = undefined;
    }
  } finally {
    if (tempRoot !== undefined) {
      try {
        rmSync(tempRoot, { recursive: true, force: true });
      } catch {
        // Temp cleanup must never skip writing evaluator_result.json.
      }
    }
  }

  const endedDate = now();
  const durationMs = Math.max(0, endedDate.getTime() - startedDate.getTime());
  const result: EvaluatorResult = {
    version: 1,
    run_id: validated.run_id,
    task_id: validated.task_id,
    outcome,
    gate_result: gateResult,
    image: validated.image,
    patch_sha256: patchSha,
    started_at: startedDate.toISOString(),
    ended_at: endedDate.toISOString(),
    duration_ms: durationMs,
    container,
  };
  if (inner !== undefined) result.inner = inner;
  if (error !== undefined) result.error = error;
  writeEvaluatorResult(result, validated.output_dir);
  return result;
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 1) {
      throw new Error("Usage: bun benchmark/evaluator/run.ts <input.json>");
    }
    const inputPath = args[0];
    if (inputPath === undefined) {
      throw new Error("Missing input path");
    }
    let raw: string;
    try {
      raw = readFileSync(inputPath, "utf8");
    } catch (error) {
      throw new Error(`Failed to read input file ${inputPath}: ${messageOf(error)}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new Error(`Invalid input JSON in ${inputPath}: ${messageOf(error)}`);
    }
    const input = validateEvaluationInput(parsed);
    const result = runEvaluator(input);
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.outcome === "gate_error" ? 2 : 0;
  } catch (error) {
    console.error(messageOf(error));
    process.exitCode = 1;
  }
}
