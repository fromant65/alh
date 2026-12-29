import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import * as path from "node:path";
import { parseDocument } from "yaml";
import { canonicalTargetPath, writeFileAtomic } from "./atomic";
import {
  createBackup,
  readBackup,
  type BackupRecord,
  type CreateBackupInput,
} from "./backups";
import { unifiedDiff } from "./diff";
import {
  CONFIG_FILE_KEYS,
  CONFIG_FILE_NAMES,
  loadCompactionProfileOptions,
  loadSelectableInferenceProfileSet,
  validateConfigDocuments,
  type ConfigDocuments,
  type ConfigFileKey,
  type ConfigFileName,
  type ValidateConfigOptions,
  type ValidationFinding,
} from "./validation";

export interface RestoreWarning {
  code: string;
  message: string;
}

export interface RestoredFrom {
  id: string;
  backupPath: string;
  targetPath: string;
}

export interface RestoreResult {
  changed: boolean;
  file: string;
  dryRun: boolean;
  diff: string;
  beforeSha256: string;
  afterSha256: string;
  restoredFrom: RestoredFrom;
  backupPath?: string;
  warnings?: RestoreWarning[];
}

export interface RestoreBackupInput {
  id: string;
  coreDir?: string;
  configPath?: string;
  dryRun?: boolean;
  backup?: boolean;
  backupRoot?: string;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

function resolveCoreTarget(
  coreDir: string,
  record: BackupRecord,
): { key: ConfigFileKey; fileName: ConfigFileName } {
  const resolvedCoreDir = path.resolve(coreDir);
  for (const key of CONFIG_FILE_KEYS) {
    const fileName = CONFIG_FILE_NAMES[key];
    const candidate = canonicalTargetPath(path.join(resolvedCoreDir, fileName));
    if (candidate === record.targetPath) {
      return { key, fileName };
    }
  }
  throw new Error(
    `backup target ${record.targetPath} does not match any core config file under ${resolvedCoreDir}`,
  );
}

function validateConfigTarget(configPath: string, record: BackupRecord): void {
  const canonicalConfigPath = canonicalTargetPath(path.resolve(configPath));
  if (canonicalConfigPath !== record.targetPath) {
    throw new Error(
      `backup target ${record.targetPath} does not match config target ${canonicalConfigPath}`,
    );
  }
}

function loadDocumentForValidation(
  coreDir: string,
  key: ConfigFileKey,
): { document?: unknown; finding?: ValidationFinding } {
  const file = CONFIG_FILE_NAMES[key];
  const filePath = path.join(coreDir, file);
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (error) {
    return {
      finding: {
        severity: "error",
        code: "config.file",
        file,
        message: `cannot read ${filePath}: ${messageOf(error)}`,
      },
    };
  }

  let doc: ReturnType<typeof parseDocument>;
  try {
    doc = parseDocument(raw);
  } catch (error) {
    return {
      finding: {
        severity: "error",
        code: "config.yaml",
        file,
        message: `invalid YAML in ${filePath}: ${messageOf(error)}`,
      },
    };
  }
  if (doc.errors.length > 0) {
    const details = doc.errors.map((entry) => entry.message).join("; ");
    return {
      finding: {
        severity: "error",
        code: "config.yaml",
        file,
        message: `invalid YAML in ${filePath}: ${details}`,
      },
    };
  }
  const parsed = doc.toJS();
  if (!isPlainObject(parsed)) {
    return {
      finding: {
        severity: "error",
        code: "config.yaml",
        file,
        message: `${file} root must be a mapping`,
      },
    };
  }
  return { document: parsed };
}

function parseYamlCandidate(fileName: ConfigFileName, raw: string): unknown {
  let doc: ReturnType<typeof parseDocument>;
  try {
    doc = parseDocument(raw);
  } catch (error) {
    throw new Error(
      `candidate validation failed: ${fileName} [config.yaml]: invalid YAML: ${messageOf(error)}`,
    );
  }
  if (doc.errors.length > 0) {
    const details = doc.errors.map((entry) => entry.message).join("; ");
    throw new Error(
      `candidate validation failed: ${fileName} [config.yaml]: invalid YAML: ${details}`,
    );
  }
  const parsed = doc.toJS();
  if (!isPlainObject(parsed)) {
    throw new Error(
      `candidate validation failed: ${fileName} [config.yaml]: ${fileName} root must be a mapping`,
    );
  }
  return parsed;
}

function validateCoreCandidate(
  coreDir: string,
  targetKey: ConfigFileKey,
  targetFileName: ConfigFileName,
  backupBytes: Buffer,
): RestoreWarning[] {
  const candidateDocument = parseYamlCandidate(
    targetFileName,
    backupBytes.toString("utf8"),
  );
  const docs: ConfigDocuments = {};
  const loadFindings: ValidationFinding[] = [];
  for (const key of CONFIG_FILE_KEYS) {
    if (key === targetKey) {
      docs[key] = candidateDocument;
      continue;
    }
    const loaded = loadDocumentForValidation(coreDir, key);
    if (loaded.document !== undefined) {
      docs[key] = loaded.document;
    } else if (loaded.finding !== undefined) {
      loadFindings.push(loaded.finding);
    }
  }
  const options: ValidateConfigOptions = { coreDir };
  const compactionOptions = loadCompactionProfileOptions(coreDir);
  if (compactionOptions !== undefined) {
    options.allowedCompactionValues = new Set(compactionOptions);
  }
  const inferenceProfiles = loadSelectableInferenceProfileSet(coreDir);
  if (inferenceProfiles !== undefined) {
    options.allowedInferenceProfiles = inferenceProfiles;
  }
  const documentFindings = validateConfigDocuments(docs, options);
  const findings = [...loadFindings, ...documentFindings];
  const errors = findings.filter((finding) => finding.severity === "error");
  if (errors.length > 0) {
    const details = errors
      .map((finding) => `${finding.file} [${finding.code}]: ${finding.message}`)
      .join("; ");
    throw new Error(`candidate validation failed: ${details}`);
  }
  return findings
    .filter((finding) => finding.severity === "warning")
    .map((finding) => ({ code: finding.code, message: finding.message }));
}

function validateJsonCandidate(backupBytes: Buffer): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(backupBytes.toString("utf8"));
  } catch {
    throw new Error("candidate validation failed: backup is not valid JSON");
  }
  if (!isPlainObject(parsed)) {
    throw new Error(
      "candidate validation failed: JSON config backup must be a plain object",
    );
  }
}

function buildResult(
  record: BackupRecord,
  options: {
    changed: boolean;
    dryRun: boolean;
    diff: string;
    beforeSha256: string;
    afterSha256: string;
    backupPath?: string;
    warnings: RestoreWarning[];
  },
): RestoreResult {
  const result: RestoreResult = {
    changed: options.changed,
    file: record.targetPath,
    dryRun: options.dryRun,
    diff: options.diff,
    beforeSha256: options.beforeSha256,
    afterSha256: options.afterSha256,
    restoredFrom: {
      id: record.id,
      backupPath: record.backupPath,
      targetPath: record.targetPath,
    },
  };
  if (options.backupPath !== undefined) result.backupPath = options.backupPath;
  if (options.warnings.length > 0) result.warnings = options.warnings;
  return result;
}

export function restoreBackup(input: RestoreBackupInput): RestoreResult {
  if (input.coreDir !== undefined && input.configPath !== undefined) {
    throw new Error("restore cannot combine --core and --config");
  }
  if (input.coreDir === undefined && input.configPath === undefined) {
    throw new Error("restore requires an explicit core directory or config path");
  }

  const readOptions: { backupRoot?: string } = {};
  if (input.backupRoot !== undefined) readOptions.backupRoot = input.backupRoot;
  const record = readBackup(input.id, readOptions);

  const isCore = input.coreDir !== undefined;
  let targetKey: ConfigFileKey | undefined;
  let targetFileName: ConfigFileName | undefined;
  if (input.coreDir !== undefined) {
    const resolved = resolveCoreTarget(input.coreDir, record);
    targetKey = resolved.key;
    targetFileName = resolved.fileName;
  } else if (input.configPath !== undefined) {
    validateConfigTarget(input.configPath, record);
  }

  let backupBytes: Buffer;
  try {
    backupBytes = readFileSync(record.backupPath);
  } catch {
    throw new Error(`backup file missing for ${record.id}`);
  }
  if (backupBytes.length !== record.bytes) {
    throw new Error(`backup metadata mismatch for ${record.id}: byte length`);
  }
  if (sha256(backupBytes) !== record.sha256) {
    throw new Error(`backup metadata mismatch for ${record.id}: sha256`);
  }

  let currentBytes: Buffer | undefined;
  let currentMode: number | undefined;
  try {
    currentBytes = readFileSync(record.targetPath);
    currentMode = statSync(record.targetPath).mode & 0o7777;
  } catch (error) {
    if (isEnoent(error)) {
      currentBytes = undefined;
      currentMode = undefined;
    } else {
      throw new Error(`cannot read ${record.targetPath}: ${messageOf(error)}`);
    }
  }

  let warnings: RestoreWarning[];
  if (isCore) {
    warnings = validateCoreCandidate(
      input.coreDir!,
      targetKey!,
      targetFileName!,
      backupBytes,
    );
  } else {
    validateJsonCandidate(backupBytes);
    warnings = [];
  }

  const beforeSha256 =
    currentBytes === undefined
      ? sha256(Buffer.alloc(0))
      : sha256(currentBytes);
  const afterSha256 = sha256(backupBytes);
  const changed =
    currentBytes === undefined || !currentBytes.equals(backupBytes);
  const diff = isCore
    ? unifiedDiff(
        currentBytes === undefined ? "" : currentBytes.toString("utf8"),
        backupBytes.toString("utf8"),
        record.targetPath,
      )
    : "";
  const dryRun = input.dryRun === true;

  if (!changed) {
    return buildResult(record, {
      changed: false,
      dryRun,
      diff,
      beforeSha256,
      afterSha256,
      warnings,
    });
  }

  if (dryRun) {
    return buildResult(record, {
      changed: true,
      dryRun: true,
      diff,
      beforeSha256,
      afterSha256,
      warnings,
    });
  }

  let safetyBackupPath: string | undefined;
  if (currentBytes !== undefined && input.backup !== false) {
    const backupInput: CreateBackupInput = {
      targetPath: record.targetPath,
      bytes: currentBytes,
      mode: currentMode ?? record.mode,
    };
    if (input.backupRoot !== undefined) backupInput.backupRoot = input.backupRoot;
    safetyBackupPath = createBackup(backupInput).backupPath;
  }

  const targetMode = currentMode ?? record.mode;
  writeFileAtomic(record.targetPath, backupBytes, { mode: targetMode });
  const writtenBytes = readFileSync(record.targetPath);
  if (
    writtenBytes.length !== record.bytes ||
    sha256(writtenBytes) !== record.sha256
  ) {
    throw new Error(
      `verification failed for ${record.targetPath}: written bytes do not match backup hash`,
    );
  }

  return buildResult(record, {
    changed: true,
    dryRun: false,
    diff,
    beforeSha256,
    afterSha256,
    ...(safetyBackupPath !== undefined ? { backupPath: safetyBackupPath } : {}),
    warnings,
  });
}
