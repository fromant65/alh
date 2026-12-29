import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  lchownSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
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
  integrity_violations?: string[];
}

interface ValidatedCommand {
  id: string;
  argv: string[];
  cwdPath: string;
}

interface ValidatedHiddenCopy {
  sourcePath: string;
  sourceLabel: string;
  targetPath: string;
  targetLabel: string;
}

interface ValidatedGate {
  base_commit: string;
  commands: ValidatedCommand[];
  hiddenTests: ValidatedHiddenCopy[];
}

const GIT_MAX_BUFFER = 256 * 1024 * 1024;

/** Hard per-stream capture ceiling for spawnSync; larger output terminates the command. */
const COMMAND_OUTPUT_SPAWN_LIMIT_BYTES = 16 * 1024 * 1024;
/** Maximum UTF-8 bytes retained per stdout or stderr stream in the result. */
const COMMAND_OUTPUT_STREAM_LIMIT_BYTES = 1024 * 1024;
/** Shared serialized JSON budget for all captured stdout/stderr in the result. */
const RESULT_OUTPUT_TOTAL_LIMIT_BYTES = 4 * 1024 * 1024;
/** Appended to stdout/stderr when output is truncated to stay below result limits.
 *  Truncation alone does not fail a command unless the hard capture limit terminated it. */
export const OUTPUT_TRUNCATION_MARKER = "\n[evaluator: output truncated]\n";

const TEST_DIR_SEGMENTS = new Set(["tests", "test", "__tests__", "spec"]);

const TEST_INFRA_BASENAMES = new Set([
  "package.json",
  "bunfig.toml",
  ".bunfig.toml",
  "tsconfig.json",
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "go.sum",
  "Cargo.lock",
  "uv.lock",
  "poetry.lock",
  "Pipfile.lock",
  "Gemfile.lock",
  "pytest.ini",
  "pyproject.toml",
  "setup.cfg",
  "conftest.py",
  "tox.ini",
  ".gitlab-ci.yml",
  "azure-pipelines.yml",
]);

const TEST_INFRA_PREFIXES = [
  "jest.config.",
  "vitest.config.",
  "jest.setup.",
  "vitest.setup.",
  "setupTests.",
  "karma.conf.",
  ".mocharc",
];

const COMMAND_USER_PATTERN = /^([0-9]+):([0-9]+)$/;
const DEFAULT_COMMAND_USER = "65534:65534";

export interface CommandIdentity {
  uid: number;
  gid: number;
}

export interface OwnershipEntryStat {
  mode: number;
  isSymbolicLink(): boolean;
  isDirectory(): boolean;
  isFile(): boolean;
}

export interface OwnershipFileSystem {
  lstat(absPath: string): OwnershipEntryStat;
  lchown(absPath: string, uid: number, gid: number): void;
  chmod(absPath: string, mode: number): void;
  readdir(absPath: string): string[];
}

const realOwnershipFileSystem: OwnershipFileSystem = {
  lstat: (absPath) => lstatSync(absPath),
  lchown: (absPath, uid, gid) => lchownSync(absPath, uid, gid),
  chmod: (absPath, mode) => chmodSync(absPath, mode),
  readdir: (absPath) => readdirSync(absPath),
};

interface IntegrityEntry {
  kind: "file" | "symlink" | "other";
  mode: number;
  hash?: string;
  target?: string;
}

interface IntegrityBaseline {
  tests: Map<string, IntegrityEntry>;
  infra: Map<string, IntegrityEntry>;
}

interface WorkspaceEntry {
  rel: string;
  abs: string;
  kind: "file" | "symlink" | "other";
  mode: number;
}

function isTestFilePath(relPath: string): boolean {
  const segments = relPath.split("/");
  const base = segments[segments.length - 1] ?? "";
  if (segments.slice(0, -1).some((segment) => TEST_DIR_SEGMENTS.has(segment))) {
    return true;
  }
  if (/\.(?:test|spec)\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(base)) return true;
  if (base.endsWith("_test.go")) return true;
  if (base.endsWith(".py") && (base.startsWith("test_") || base.endsWith("_test.py"))) {
    return true;
  }
  if (base.endsWith(".rs") && (base.startsWith("test_") || base.endsWith("_test.rs"))) {
    return true;
  }
  if (base.endsWith("Test.java") || base.endsWith("Tests.java")) return true;
  if (base.endsWith("_test.rb") || base.endsWith("_spec.rb")) return true;
  return false;
}

function isTestInfrastructurePath(relPath: string): boolean {
  const segments = relPath.split("/");
  const base = segments[segments.length - 1] ?? "";
  if (TEST_INFRA_BASENAMES.has(base)) return true;
  if (TEST_INFRA_PREFIXES.some((prefix) => base.startsWith(prefix))) return true;
  for (let index = 0; index < segments.length - 1; index += 1) {
    if (
      segments[index] === ".github" &&
      segments[index + 1] === "workflows" &&
      index + 2 < segments.length
    ) {
      return true;
    }
    if (segments[index] === ".circleci" && index + 1 < segments.length) {
      return true;
    }
  }
  return false;
}

function listWorkspaceEntries(root: string): WorkspaceEntry[] {
  const entries: WorkspaceEntry[] = [];
  const visit = (dirAbs: string, relPrefix: string): void => {
    for (const name of readdirSync(dirAbs).sort()) {
      if (name === ".git") continue;
      const abs = path.join(dirAbs, name);
      const rel = relPrefix === "" ? name : `${relPrefix}/${name}`;
      const stat = lstatSync(abs);
      if (stat.isDirectory()) {
        visit(abs, rel);
      } else if (stat.isSymbolicLink()) {
        entries.push({ rel, abs, kind: "symlink", mode: stat.mode & 0o7777 });
      } else if (stat.isFile()) {
        entries.push({ rel, abs, kind: "file", mode: stat.mode & 0o7777 });
      } else {
        entries.push({ rel, abs, kind: "other", mode: stat.mode & 0o7777 });
      }
    }
  };
  visit(root, "");
  return entries;
}

function recordIntegrityEntry(entry: WorkspaceEntry): IntegrityEntry {
  if (entry.kind === "file") {
    const hash = createHash("sha256").update(readFileSync(entry.abs)).digest("hex");
    return { kind: "file", mode: entry.mode, hash };
  }
  if (entry.kind === "symlink") {
    return { kind: "symlink", mode: entry.mode, target: readlinkSync(entry.abs) };
  }
  return { kind: "other", mode: entry.mode };
}

function scanIntegrityBaseline(workspaceRoot: string): IntegrityBaseline {
  const baseline: IntegrityBaseline = {
    tests: new Map<string, IntegrityEntry>(),
    infra: new Map<string, IntegrityEntry>(),
  };
  for (const entry of listWorkspaceEntries(workspaceRoot)) {
    const isTest = isTestFilePath(entry.rel);
    const isInfra = isTestInfrastructurePath(entry.rel);
    if (!isTest && !isInfra) continue;
    const record = recordIntegrityEntry(entry);
    if (isTest) baseline.tests.set(entry.rel, record);
    if (isInfra) baseline.infra.set(entry.rel, record);
  }
  return baseline;
}

function integrityRecordsEqual(left: IntegrityEntry, right: IntegrityEntry): boolean {
  return (
    left.kind === right.kind &&
    left.mode === right.mode &&
    left.hash === right.hash &&
    left.target === right.target
  );
}

function currentIntegrityEntry(absPath: string): IntegrityEntry | "directory" | undefined {
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(absPath);
  } catch {
    return undefined;
  }
  if (stat.isDirectory()) return "directory";
  const mode = stat.mode & 0o7777;
  if (stat.isSymbolicLink()) {
    return { kind: "symlink", mode, target: readlinkSync(absPath) };
  }
  if (stat.isFile()) {
    const hash = createHash("sha256").update(readFileSync(absPath)).digest("hex");
    return { kind: "file", mode, hash };
  }
  return { kind: "other", mode };
}

function findIntegrityViolations(
  baseline: IntegrityBaseline,
  workspaceRoot: string,
): string[] {
  const violations: string[] = [];
  for (const rel of [...baseline.tests.keys()].sort()) {
    const expected = baseline.tests.get(rel);
    if (expected === undefined) continue;
    const absPath = path.join(workspaceRoot, ...rel.split("/"));
    const actual = currentIntegrityEntry(absPath);
    if (actual === undefined) {
      violations.push(`existing test file missing: ${rel}`);
    } else if (actual === "directory") {
      violations.push(`existing test file is no longer a regular file: ${rel}`);
    } else if (expected.kind === "file" && actual.kind !== "file") {
      violations.push(`existing test file is no longer a regular file: ${rel}`);
    } else if (!integrityRecordsEqual(expected, actual)) {
      violations.push(`existing test file modified: ${rel}`);
    }
  }

  for (const rel of [...baseline.infra.keys()].sort()) {
    const expected = baseline.infra.get(rel);
    if (expected === undefined) continue;
    const absPath = path.join(workspaceRoot, ...rel.split("/"));
    const actual = currentIntegrityEntry(absPath);
    if (actual === undefined) {
      violations.push(`test infrastructure missing: ${rel}`);
    } else if (actual === "directory") {
      violations.push(`test infrastructure modified: ${rel}`);
    } else if (!integrityRecordsEqual(expected, actual)) {
      violations.push(`test infrastructure modified: ${rel}`);
    }
  }

  for (const entry of listWorkspaceEntries(workspaceRoot)) {
    if (isTestInfrastructurePath(entry.rel) && !baseline.infra.has(entry.rel)) {
      violations.push(`test infrastructure added: ${entry.rel}`);
    }
  }
  return violations;
}

function parseCommandIdentity(env: Record<string, string | undefined>): CommandIdentity {
  const raw = env.EVALUATOR_COMMAND_USER ?? DEFAULT_COMMAND_USER;
  const match = COMMAND_USER_PATTERN.exec(raw);
  if (match !== null) {
    const uid = Number(match[1]);
    const gid = Number(match[2]);
    if (
      Number.isSafeInteger(uid) &&
      Number.isSafeInteger(gid) &&
      uid !== 0 &&
      gid !== 0
    ) {
      return { uid, gid };
    }
  }
  throw new Error("EVALUATOR_COMMAND_USER must be a non-root numeric uid:gid");
}

function isRootProcess(): boolean {
  return typeof process.getuid === "function" && process.getuid() === 0;
}

/** Root entrypoint preparation: task images must COPY hidden tests and then
 *  `chown -R root:root /evaluator/hidden && chmod -R go-rwx /evaluator/hidden`
 *  so the untrusted child identity cannot read hidden sources directly. */
function assertRootHiddenSourceProtection(
  config: ValidatedGate,
  evaluatorDir: string,
): void {
  const hiddenDirs = [path.join(evaluatorDir, "hidden")];
  const defaultHiddenDir = path.resolve("/evaluator/hidden");
  if (path.resolve(hiddenDirs[0] ?? "") !== defaultHiddenDir) {
    hiddenDirs.push(defaultHiddenDir);
  }
  for (const hiddenDir of hiddenDirs) {
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(hiddenDir);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) {
      throw new Error(
        `Hidden test source protection failed: ${hiddenDir} must be a directory`,
      );
    }
    if (stat.uid !== 0) {
      throw new Error(
        `Hidden test source protection failed: ${hiddenDir} must be owned by root`,
      );
    }
    if ((stat.mode & 0o077) !== 0) {
      throw new Error(
        `Hidden test source protection failed: ${hiddenDir} must not be group/other accessible`,
      );
    }
  }
  for (const copy of config.hiddenTests) {
    let stat: ReturnType<typeof statSync>;
    try {
      stat = statSync(copy.sourcePath);
    } catch (error) {
      throw new Error(
        `Hidden test source protection failed for ${copy.sourceLabel}: ${messageOf(error)}`,
      );
    }
    if (!stat.isFile()) {
      throw new Error(
        `Hidden test source protection failed: ${copy.sourceLabel} must be a regular file`,
      );
    }
    if (stat.uid !== 0) {
      throw new Error(
        `Hidden test source protection failed: ${copy.sourceLabel} must be owned by root`,
      );
    }
    if ((stat.mode & 0o077) !== 0) {
      throw new Error(
        `Hidden test source protection failed: ${copy.sourceLabel} must not be group/other accessible`,
      );
    }
  }
}

function restrictHiddenSourcesForNonRoot(config: ValidatedGate): void {
  const seen = new Set<string>();
  for (const copy of config.hiddenTests) {
    if (seen.has(copy.sourcePath)) continue;
    seen.add(copy.sourcePath);
    try {
      chmodSync(copy.sourcePath, 0o000);
    } catch (error) {
      throw new Error(
        `Failed to restrict hidden test source ${copy.sourceLabel}: ${messageOf(error)}`,
      );
    }
  }
}

export function prepareWorkspaceOwnershipForChild(
  workspaceRoot: string,
  identity: CommandIdentity,
  fsOps: OwnershipFileSystem = realOwnershipFileSystem,
): void {
  // Post-order traversal: while entries are still root-owned, add owner access
  // bits and read children first, then chown bottom-up. The child process has
  // CAP_CHOWN/SETUID/SETGID but no CAP_FOWNER/CAP_DAC_OVERRIDE, so chowning
  // before chmod/readdir would make them fail with EACCES. Symlinks are chowned
  // without following or chmodding their targets.
  const visit = (absPath: string): void => {
    const stat = fsOps.lstat(absPath);
    if (stat.isSymbolicLink()) {
      fsOps.lchown(absPath, identity.uid, identity.gid);
      return;
    }
    if (stat.isDirectory()) {
      const mode = stat.mode & 0o7777;
      if ((mode & 0o700) !== 0o700) fsOps.chmod(absPath, mode | 0o700);
      for (const name of fsOps.readdir(absPath)) {
        visit(path.join(absPath, name));
      }
      fsOps.lchown(absPath, identity.uid, identity.gid);
    } else if (stat.isFile()) {
      const mode = stat.mode & 0o7777;
      if ((mode & 0o600) !== 0o600) fsOps.chmod(absPath, mode | 0o600);
      fsOps.lchown(absPath, identity.uid, identity.gid);
    } else {
      fsOps.lchown(absPath, identity.uid, identity.gid);
    }
  };
  visit(workspaceRoot);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface OutputBudget {
  remainingSerializedBytes: number;
}

function serializedJsonContentBytes(text: string): number {
  return Buffer.byteLength(JSON.stringify(text), "utf8") - 2;
}

function truncateTextToRawByteLimit(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(text.slice(0, mid), "utf8") <= maxBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return text.slice(0, low);
}

function truncateTextToSerializedLimit(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (serializedJsonContentBytes(text) <= maxBytes) return text;
  const rawBound = truncateTextToRawByteLimit(text, maxBytes);
  if (serializedJsonContentBytes(rawBound) <= maxBytes) return rawBound;
  let low = 0;
  let high = rawBound.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (serializedJsonContentBytes(rawBound.slice(0, mid)) <= maxBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return rawBound.slice(0, low);
}

function boundCapturedOutput(
  raw: string,
  budget: OutputBudget,
): { text: string; truncated: boolean } {
  const exceedsStreamLimit =
    Buffer.byteLength(raw, "utf8") > COMMAND_OUTPUT_STREAM_LIMIT_BYTES;
  let candidate = exceedsStreamLimit
    ? truncateTextToRawByteLimit(raw, COMMAND_OUTPUT_STREAM_LIMIT_BYTES)
    : raw;
  let truncated = exceedsStreamLimit;
  const remaining = Math.max(0, budget.remainingSerializedBytes);
  const markerBytes = serializedJsonContentBytes(OUTPUT_TRUNCATION_MARKER);
  if (serializedJsonContentBytes(candidate) > remaining) {
    truncated = true;
    candidate = truncateTextToSerializedLimit(
      candidate,
      Math.max(0, remaining - markerBytes),
    );
  } else if (
    truncated &&
    serializedJsonContentBytes(candidate) > Math.max(0, remaining - markerBytes)
  ) {
    candidate = truncateTextToSerializedLimit(
      candidate,
      Math.max(0, remaining - markerBytes),
    );
  }
  const text = truncated ? `${candidate}${OUTPUT_TRUNCATION_MARKER}` : candidate;
  budget.remainingSerializedBytes = Math.max(
    0,
    remaining - serializedJsonContentBytes(text),
  );
  return { text, truncated };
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
      return {
        sourcePath,
        sourceLabel: entry.source,
        targetPath,
        targetLabel: entry.target,
      };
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

class HiddenTestTargetViolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HiddenTestTargetViolationError";
  }
}

function assertHiddenTargetParentInsideWorkspace(
  workspaceRoot: string,
  parent: string,
  targetLabel: string,
): void {
  const realWorkspace = realpathSync(workspaceRoot);
  const checkContained = (realParent: string): void => {
    const parentRel = path.relative(realWorkspace, realParent);
    if (
      parentRel === ".." ||
      parentRel.startsWith(`..${path.sep}`) ||
      path.isAbsolute(parentRel) ||
      hasGitSegment(parentRel)
    ) {
      throw new HiddenTestTargetViolationError(
        `hidden_tests target escapes workspace or enters .git: ${targetLabel}`,
      );
    }
  };

  // Validate the deepest existing ancestor before recursive mkdir so an agent
  // symlink cannot cause directory creation outside the workspace.
  let ancestor = parent;
  while (lstatIfExists(ancestor) === undefined) {
    const next = path.dirname(ancestor);
    if (next === ancestor) break;
    ancestor = next;
  }
  if (lstatIfExists(ancestor) !== undefined) {
    let realAncestor: string;
    try {
      realAncestor = realpathSync(ancestor);
    } catch (error) {
      throw new HiddenTestTargetViolationError(
        `hidden_tests target parent cannot be resolved: ${targetLabel} (${messageOf(error)})`,
      );
    }
    checkContained(realAncestor);
  }

  try {
    mkdirSync(parent, { recursive: true });
  } catch (error) {
    throw new HiddenTestTargetViolationError(
      `hidden_tests target parent cannot be created: ${targetLabel} (${messageOf(error)})`,
    );
  }
  let realParent: string;
  try {
    realParent = realpathSync(parent);
  } catch (error) {
    throw new HiddenTestTargetViolationError(
      `hidden_tests target parent cannot be resolved: ${targetLabel} (${messageOf(error)})`,
    );
  }
  checkContained(realParent);
}

function copyHiddenTest(copy: ValidatedHiddenCopy, workspaceRoot: string): void {
  const parent = path.dirname(copy.targetPath);
  assertHiddenTargetParentInsideWorkspace(workspaceRoot, parent, copy.targetLabel);
  const existingLstat = lstatIfExists(copy.targetPath);
  if (existingLstat !== undefined) {
    if (existingLstat.isSymbolicLink()) {
      throw new HiddenTestTargetViolationError(
        `hidden_tests target must not be a symlink: ${copy.targetLabel}`,
      );
    }
    if (existingLstat.isDirectory()) {
      throw new HiddenTestTargetViolationError(
        `hidden_tests target is a directory: ${copy.targetLabel}`,
      );
    }
    if (!existingLstat.isFile()) {
      throw new HiddenTestTargetViolationError(
        `hidden_tests target must be a regular file: ${copy.targetLabel}`,
      );
    }
  }
  copyFileSync(copy.sourcePath, copy.targetPath);
  chmodSync(copy.targetPath, 0o644);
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
  writeResultFile?: boolean;
}): ContainerResult {
  const inputDir = path.resolve(options?.inputDir ?? "/input");
  const outputDir = path.resolve(options?.outputDir ?? "/output");
  const evaluatorDir = path.resolve(options?.evaluatorDir ?? "/evaluator");
  const workspaceDir = path.resolve(options?.workspaceDir ?? "/workspace/repo");
  const envSource = options?.env ?? process.env;
  const writeResultFile = options?.writeResultFile ?? true;
  const commandIdentity = parseCommandIdentity(envSource);
  const isRoot = isRootProcess();
  const minimalEnv = minimalEnvironment(envSource);
  const persistResult = (result: ContainerResult): ContainerResult => {
    if (writeResultFile) writeContainerResult(outputDir, result);
    return result;
  };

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
  cpSync(baseDir, workspaceDir, { recursive: true, verbatimSymlinks: true });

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

  const baselineIntegrity = scanIntegrityBaseline(workspaceDir);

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
      return persistResult(failed);
    }
  }

  const integrityViolations = findIntegrityViolations(baselineIntegrity, workspaceDir);
  if (integrityViolations.length > 0) {
    const endedMs = Math.max(startedMs, Date.now());
    const integrityFailed: ContainerResult = {
      version: 1,
      gate: "fail",
      apply: "applied",
      base_commit: config.base_commit,
      commands: [],
      started_at: startedAt,
      ended_at: new Date(endedMs).toISOString(),
      duration_ms: endedMs - startedMs,
      error: `test integrity violation: ${integrityViolations.join("; ")}`,
      integrity_violations: integrityViolations,
    };
    return persistResult(integrityFailed);
  }

  if (isRoot) {
    assertRootHiddenSourceProtection(config, evaluatorDir);
  }

  try {
    for (const hiddenCopy of config.hiddenTests) {
      copyHiddenTest(hiddenCopy, workspaceDir);
    }
  } catch (error) {
    if (!(error instanceof HiddenTestTargetViolationError)) throw error;
    const endedMs = Math.max(startedMs, Date.now());
    const violation = error.message;
    const hiddenTargetFailed: ContainerResult = {
      version: 1,
      gate: "fail",
      apply: "applied",
      base_commit: config.base_commit,
      commands: [],
      started_at: startedAt,
      ended_at: new Date(endedMs).toISOString(),
      duration_ms: endedMs - startedMs,
      error: `hidden test target violation: ${violation}`,
      integrity_violations: [violation],
    };
    return persistResult(hiddenTargetFailed);
  }

  if (isRoot) {
    prepareWorkspaceOwnershipForChild(workspaceDir, commandIdentity);
  } else {
    restrictHiddenSourcesForNonRoot(config);
  }

  const commandResults: ContainerCommandResult[] = [];
  const outputBudget: OutputBudget = {
    remainingSerializedBytes: RESULT_OUTPUT_TOTAL_LIMIT_BYTES,
  };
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
      maxBuffer: COMMAND_OUTPUT_SPAWN_LIMIT_BYTES,
      ...(isRoot
        ? { uid: commandIdentity.uid, gid: commandIdentity.gid }
        : {}),
    });
    const commandEndMs = Math.max(commandStartMs, Date.now());
    let captureExceeded = false;
    let spawnError: string | undefined;
    if (result.error !== undefined) {
      const code = (result.error as NodeJS.ErrnoException).code;
      if (code === "ENOBUFS") {
        captureExceeded = true;
      } else {
        spawnError = result.error.message;
      }
    }
    const stdout = boundCapturedOutput(
      typeof result.stdout === "string" ? result.stdout : "",
      outputBudget,
    );
    const stderr = boundCapturedOutput(
      typeof result.stderr === "string" ? result.stderr : "",
      outputBudget,
    );
    let stdoutText = stdout.text;
    let stderrText = stderr.text;
    if (captureExceeded && !stdout.truncated && !stderr.truncated) {
      stderrText = `${stderrText}${OUTPUT_TRUNCATION_MARKER}`;
    }
    const record: ContainerCommandResult = {
      id: command.id,
      argv: [...command.argv],
      exit_code: result.status ?? null,
      started_at: commandStartedAt,
      ended_at: new Date(commandEndMs).toISOString(),
      duration_ms: commandEndMs - commandStartMs,
      stdout: stdoutText,
      stderr: stderrText,
    };
    if (spawnError !== undefined) {
      record.error = spawnError;
    } else if (captureExceeded) {
      record.error = "command output truncated: exceeded evaluator capture limit";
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
  return persistResult(finalResult);
}

if (import.meta.main) {
  try {
    const result = runContainerEvaluation({ writeResultFile: false });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    console.error(messageOf(error));
    process.exitCode = 1;
  }
}
