import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import * as path from "node:path";
import {
  isMap,
  isScalar,
  isSeq,
  parseDocument,
  stringify,
  type YAMLMap,
} from "yaml";
import { canonicalTargetPath, writeFileAtomic } from "./atomic";
import { createBackup, type CreateBackupInput } from "./backups";
import { unifiedDiff } from "./diff";
import { isHarnessProfileId, type HarnessProfileId } from "./profiles";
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

type YamlDoc = ReturnType<typeof parseDocument>;

export interface MutationWarning {
  code: string;
  message: string;
}

export interface MutationResult {
  changed: boolean;
  file: string;
  dryRun: boolean;
  diff: string;
  beforeSha256: string;
  afterSha256: string;
  backupPath?: string;
  warnings?: MutationWarning[];
}

export interface MutationOptions {
  coreDir: string;
  dryRun?: boolean;
  backup?: boolean;
  timestamp?: string;
  backupRoot?: string;
  expectedBeforeSha256?: string;
}

export interface ReadConfigDocumentResult {
  coreDir: string;
  path: string;
  document: unknown;
}

export interface SetRoleInput extends MutationOptions {
  roleId: string;
  model?: string;
  tier?: "lead" | "review" | "exec";
  active?: boolean;
}

export interface SetModelInput extends MutationOptions {
  modelId: string;
  compaction?: string;
  fallbacks?: string[];
}

export interface SetProviderEnabledInput extends MutationOptions {
  providerId: string;
  enabled: boolean;
}

export interface SetProfileInput extends MutationOptions {
  active?: HarnessProfileId;
  profileId?: HarnessProfileId;
  models?: Record<string, string>;
}

interface TargetContext {
  targetKey: ConfigFileKey;
  filePath: string;
  coreDir: string;
  doc: YamlDoc;
  originalBytes: Buffer;
  originalText: string;
  originalMode: number;
  dryRun: boolean;
  backup: boolean;
  timestamp: string | undefined;
  backupRoot: string | undefined;
}

interface TextEdit {
  start: number;
  end: number;
  replacement: string;
}

const VALID_TIERS = new Set(["lead", "review", "exec"]);

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseYamlDocument(filePath: string, raw: string): YamlDoc {
  let doc: YamlDoc;
  try {
    doc = parseDocument(raw);
  } catch (error) {
    throw new Error(`Invalid YAML in ${filePath}: ${messageOf(error)}`);
  }
  if (doc.errors.length > 0) {
    const details = doc.errors.map((entry) => entry.message).join("; ");
    throw new Error(`Invalid YAML in ${filePath}: ${details}`);
  }
  const parsed = doc.toJS();
  if (!isPlainObject(parsed)) {
    throw new Error(`Config ${filePath} root must be a mapping`);
  }
  return doc;
}

export function readConfigDocument(
  coreDir: string,
  fileName: ConfigFileName,
): ReadConfigDocumentResult {
  const filePath = path.join(coreDir, fileName);
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (error) {
    throw new Error(`cannot read ${filePath}: ${messageOf(error)}`);
  }
  const doc = parseYamlDocument(filePath, raw);
  return { coreDir, path: filePath, document: doc.toJS() };
}

function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function backupTimestamp(now: Date = new Date()): string {
  return now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function readMapValue(map: YAMLMap<unknown, unknown>, key: string): unknown {
  const value: unknown = map.get(key);
  if (isMap(value) || isSeq(value) || isScalar(value)) return value.toJSON();
  return value;
}

function findMapEntry(
  map: YAMLMap<unknown, unknown>,
  key: string,
): { found: boolean; valueNode: unknown } {
  for (const pair of map.items) {
    const keyNode: unknown = pair.key;
    if (isScalar(keyNode) && keyNode.value === key) {
      return { found: true, valueNode: pair.value };
    }
  }
  return { found: false, valueNode: undefined };
}

function getNodeRange(node: unknown, label: string): [number, number, number] {
  if (typeof node !== "object" || node === null || !("range" in node)) {
    throw new Error(`cannot determine ${label} source range`);
  }
  const rawRange = (node as { range?: unknown }).range;
  if (!Array.isArray(rawRange) || rawRange.length < 2) {
    throw new Error(`cannot determine ${label} source range`);
  }
  const start = rawRange[0];
  const valueEnd = rawRange[1];
  const nodeEnd = rawRange.length > 2 ? rawRange[2] : valueEnd;
  if (
    typeof start !== "number" ||
    typeof valueEnd !== "number" ||
    typeof nodeEnd !== "number"
  ) {
    throw new Error(`cannot determine ${label} source range`);
  }
  return [start, valueEnd, nodeEnd];
}

function applyTextEdits(original: string, edits: readonly TextEdit[]): string {
  const sorted = [...edits].sort((left, right) => {
    if (right.start !== left.start) return right.start - left.start;
    return right.end - left.end;
  });
  let result = original;
  let boundary = original.length;
  for (const edit of sorted) {
    if (
      edit.start < 0 ||
      edit.start > edit.end ||
      edit.end > boundary ||
      edit.end > original.length
    ) {
      throw new Error("overlapping or out-of-range source edits");
    }
    result =
      result.slice(0, edit.start) + edit.replacement + result.slice(edit.end);
    boundary = edit.start;
  }
  return result;
}

function detectNewline(text: string): string {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

function serializeScalar(value: string | boolean): string {
  if (typeof value === "boolean") return value ? "true" : "false";
  return stringify(value, { lineWidth: 0 }).replace(/\n$/, "");
}

function scalarReplacementEdit(
  fieldNode: unknown,
  value: string | boolean,
  originalText: string,
  label: string,
): TextEdit {
  const range = getNodeRange(fieldNode, label);
  const serialized = serializeScalar(value);
  let replacement = serialized;
  if (range[0] === range[1]) {
    const previous = range[0] > 0 ? (originalText[range[0] - 1] ?? "") : "";
    const next = originalText[range[0]] ?? "";
    const needsLeadingSpace = previous.length > 0 && !/\s/.test(previous);
    const needsTrailingSpace = next.length > 0 && !/\s/.test(next);
    replacement = `${needsLeadingSpace ? " " : ""}${serialized}${needsTrailingSpace ? " " : ""}`;
  }
  return {
    start: range[0],
    end: range[1],
    replacement,
  };
}

function mappingIndent(mapNode: unknown, originalText: string, label: string): string {
  const range = getNodeRange(mapNode, label);
  const lineStart = originalText.lastIndexOf("\n", range[0] - 1) + 1;
  return " ".repeat(Math.max(0, range[0] - lineStart));
}

function startOfNextLine(text: string, position: number): number {
  if (position > 0 && text[position - 1] === "\n") return position;
  const newlineIndex = text.indexOf("\n", position);
  if (newlineIndex === -1) return text.length;
  return newlineIndex + 1;
}

function insertionPointAfterValue(valueNode: unknown, originalText: string): number {
  if (isMap(valueNode)) {
    const lastPair = valueNode.items[valueNode.items.length - 1];
    if (lastPair !== undefined && lastPair.value !== null && lastPair.value !== undefined) {
      return insertionPointAfterValue(lastPair.value, originalText);
    }
  }
  if (isSeq(valueNode)) {
    const range = getNodeRange(valueNode, "value");
    return startOfNextLine(originalText, range[1]);
  }
  const range = getNodeRange(valueNode, "value");
  return startOfNextLine(originalText, range[1]);
}

function mappingInsertionPoint(
  mapNode: unknown,
  originalText: string,
  label: string,
): number {
  const range = getNodeRange(mapNode, label);
  if (isMap(mapNode)) {
    const lastPair = mapNode.items[mapNode.items.length - 1];
    if (lastPair !== undefined && lastPair.value !== null && lastPair.value !== undefined) {
      return insertionPointAfterValue(lastPair.value, originalText);
    }
  }
  return startOfNextLine(originalText, range[2]);
}

function fieldInsertionEdit(
  mapNode: unknown,
  key: string,
  value: string | boolean,
  originalText: string,
  label: string,
): TextEdit {
  const newline = detectNewline(originalText);
  const indent = mappingIndent(mapNode, originalText, label);
  const insertAt = mappingInsertionPoint(mapNode, originalText, label);
  const prefix = insertAt > 0 && originalText[insertAt - 1] !== "\n" ? newline : "";
  return {
    start: insertAt,
    end: insertAt,
    replacement: `${prefix}${indent}${key}: ${serializeScalar(value)}${newline}`,
  };
}

function scalarFieldEdit(
  map: YAMLMap<unknown, unknown>,
  mapNode: unknown,
  key: string,
  value: string | boolean,
  originalText: string,
  label: string,
): TextEdit {
  const entry = findMapEntry(map, key);
  if (entry.found) {
    return scalarReplacementEdit(
      entry.valueNode,
      value,
      originalText,
      `${label}.${key}`,
    );
  }
  return fieldInsertionEdit(mapNode, key, value, originalText, label);
}

function findCommentStart(text: string): number {
  for (let index = 0; index < text.length; index += 1) {
    if (
      text[index] === "#" &&
      (index === 0 || /\s/.test(text[index - 1] ?? ""))
    ) {
      return index;
    }
  }
  return -1;
}

function sequenceReplacementEdit(
  seqNode: unknown,
  items: readonly string[],
  originalText: string,
  label: string,
): TextEdit {
  const newline = detectNewline(originalText);
  const range = getNodeRange(seqNode, label);
  const originalSlice = originalText.slice(range[0], range[1]);
  if (originalSlice.trimStart().startsWith("[")) {
    const replacement = `[${items.map((item) => serializeScalar(item)).join(", ")}]`;
    return { start: range[0], end: range[1], replacement };
  }
  if (items.length === 0) {
    const seqLineStart = originalText.lastIndexOf("\n", range[0] - 1) + 1;
    if (seqLineStart > 0) {
      const keyLineEnd = seqLineStart - 1;
      const keyLineStart =
        originalText.lastIndexOf("\n", keyLineEnd - 1) + 1;
      const keyLine = originalText
        .slice(keyLineStart, keyLineEnd)
        .replace(/\r$/, "");
      const commentIndex = findCommentStart(keyLine);
      const beforeComment =
        commentIndex === -1 ? keyLine : keyLine.slice(0, commentIndex);
      const comment = commentIndex === -1 ? "" : keyLine.slice(commentIndex);
      const trimmed = beforeComment.replace(/[ \t]+$/, "");
      if (trimmed.endsWith(":")) {
        const spacing = comment.length > 0 ? " " : "";
        return {
          start: keyLineStart,
          end: range[1],
          replacement: `${trimmed} []${spacing}${comment}${newline}`,
        };
      }
    }
    return {
      start: range[0],
      end: range[1],
      replacement: `[]${newline}`,
    };
  }
  const lineStart = originalText.lastIndexOf("\n", range[0] - 1) + 1;
  const indent = " ".repeat(Math.max(0, range[0] - lineStart));
  const lines = items.map(
    (item, index) =>
      `${index === 0 ? "" : indent}- ${serializeScalar(item)}`,
  );
  return {
    start: range[0],
    end: range[1],
    replacement: `${lines.join(newline)}${newline}`,
  };
}

function sequenceInsertionEdit(
  mapNode: unknown,
  key: string,
  items: readonly string[],
  originalText: string,
  label: string,
): TextEdit {
  const newline = detectNewline(originalText);
  const indent = mappingIndent(mapNode, originalText, label);
  const insertAt = mappingInsertionPoint(mapNode, originalText, label);
  const prefix = insertAt > 0 && originalText[insertAt - 1] !== "\n" ? newline : "";
  if (items.length === 0) {
    return {
      start: insertAt,
      end: insertAt,
      replacement: `${prefix}${indent}${key}: []${newline}`,
    };
  }
  const lines = items
    .map((item) => `${indent}  - ${serializeScalar(item)}${newline}`)
    .join("");
  return {
    start: insertAt,
    end: insertAt,
    replacement: `${prefix}${indent}${key}:${newline}${lines}`,
  };
}

function loadTargetDocument(
  options: MutationOptions,
  targetKey: ConfigFileKey,
): TargetContext {
  const fileName = CONFIG_FILE_NAMES[targetKey];
  const filePath = path.join(options.coreDir, fileName);
  let originalBytes: Buffer;
  try {
    originalBytes = readFileSync(filePath);
  } catch (error) {
    throw new Error(`cannot read ${filePath}: ${messageOf(error)}`);
  }
  const actualSha256 = sha256(originalBytes);
  if (
    options.expectedBeforeSha256 !== undefined &&
    actualSha256 !== options.expectedBeforeSha256
  ) {
    throw new Error(
      `config ${filePath} changed since preview (stale baseline): ` +
        `expected sha256 ${options.expectedBeforeSha256}, actual sha256 ${actualSha256}`,
    );
  }
  const originalText = originalBytes.toString("utf8");
  const doc = parseYamlDocument(filePath, originalText);
  const originalMode = statSync(filePath).mode & 0o7777;
  return {
    targetKey,
    filePath,
    coreDir: options.coreDir,
    doc,
    originalBytes,
    originalText,
    originalMode,
    dryRun: options.dryRun === true,
    backup: options.backup !== false,
    timestamp: options.timestamp,
    backupRoot: options.backupRoot,
  };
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

  let doc: YamlDoc;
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

function validateCandidate(
  coreDir: string,
  targetKey: ConfigFileKey,
  candidateDocument: unknown,
): ValidationFinding[] {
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
  return [...loadFindings, ...documentFindings];
}

function throwValidationErrors(errors: readonly ValidationFinding[]): void {
  if (errors.length === 0) return;
  const details = errors
    .map((finding) => `${finding.file} [${finding.code}]: ${finding.message}`)
    .join("; ");
  throw new Error(`candidate validation failed: ${details}`);
}

function validationWarnings(
  findings: readonly ValidationFinding[],
): MutationWarning[] {
  return findings
    .filter((finding) => finding.severity === "warning")
    .map((finding) => ({ code: finding.code, message: finding.message }));
}

function ensureSingleTrailingNewline(text: string, newline: string): string {
  return `${text.replace(/(?:\r\n|\r|\n)+$/, "")}${newline}`;
}

function finishMutation(
  context: TargetContext,
  changed: boolean,
  edits: readonly TextEdit[],
  warnings: MutationWarning[] = [],
): MutationResult {
  if (!changed) {
    const findings = validateCandidate(
      context.coreDir,
      context.targetKey,
      context.doc.toJS(),
    );
    throwValidationErrors(
      findings.filter((finding) => finding.severity === "error"),
    );
    const allWarnings = [...warnings, ...validationWarnings(findings)];
    const hash = sha256(context.originalBytes);
    const result: MutationResult = {
      changed: false,
      file: context.filePath,
      dryRun: context.dryRun,
      diff: "",
      beforeSha256: hash,
      afterSha256: hash,
    };
    if (allWarnings.length > 0) result.warnings = allWarnings;
    return result;
  }

  const newline = detectNewline(context.originalText);
  const candidateText = ensureSingleTrailingNewline(
    applyTextEdits(context.originalText, edits),
    newline,
  );
  const candidateDoc = parseYamlDocument(context.filePath, candidateText);
  const findings = validateCandidate(
    context.coreDir,
    context.targetKey,
    candidateDoc.toJS(),
  );
  throwValidationErrors(
    findings.filter((finding) => finding.severity === "error"),
  );
  const allWarnings = [...warnings, ...validationWarnings(findings)];

  const candidateBytes = Buffer.from(candidateText, "utf8");
  const beforeSha256 = sha256(context.originalBytes);
  const afterSha256 = sha256(candidateBytes);
  const diff = unifiedDiff(context.originalText, candidateText, context.filePath);

  if (context.dryRun) {
    const result: MutationResult = {
      changed: true,
      file: context.filePath,
      dryRun: true,
      diff,
      beforeSha256,
      afterSha256,
    };
    if (allWarnings.length > 0) result.warnings = allWarnings;
    return result;
  }

  let backupPath: string | undefined;
  if (context.backup) {
    const backupInput: CreateBackupInput = {
      targetPath: context.filePath,
      bytes: context.originalBytes,
      mode: context.originalMode,
    };
    if (context.timestamp !== undefined) backupInput.timestamp = context.timestamp;
    if (context.backupRoot !== undefined) backupInput.backupRoot = context.backupRoot;
    backupPath = createBackup(backupInput).backupPath;
  }

  const writeTarget = canonicalTargetPath(context.filePath);
  writeFileAtomic(writeTarget, candidateBytes, { mode: context.originalMode });
  const writtenBytes = readFileSync(context.filePath);
  if (sha256(writtenBytes) !== afterSha256) {
    throw new Error(
      `verification failed for ${context.filePath}: written bytes do not match candidate hash`,
    );
  }

  const result: MutationResult = {
    changed: true,
    file: context.filePath,
    dryRun: false,
    diff,
    beforeSha256,
    afterSha256,
  };
  if (backupPath !== undefined) result.backupPath = backupPath;
  if (allWarnings.length > 0) result.warnings = allWarnings;
  return result;
}

function findDuplicateIds(items: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const item of items) {
    if (!isMap(item)) continue;
    const id: unknown = item.get("id");
    if (typeof id !== "string") continue;
    if (seen.has(id)) duplicates.add(id);
    else seen.add(id);
  }
  return [...duplicates];
}

function findEntryById(
  items: readonly unknown[],
  id: string,
): YAMLMap<unknown, unknown> | undefined {
  for (const item of items) {
    if (isMap(item) && item.get("id") === id) return item;
  }
  return undefined;
}

function stringArraysEqual(current: unknown, next: readonly string[]): boolean {
  return (
    Array.isArray(current) &&
    current.length === next.length &&
    next.every((value, index) => current[index] === value)
  );
}

export function setRole(input: SetRoleInput): MutationResult {
  if (
    input.model === undefined &&
    input.tier === undefined &&
    input.active === undefined
  ) {
    throw new Error("set-role requires at least one of --model, --tier, or --active");
  }
  if (input.model !== undefined && input.model.trim().length === 0) {
    throw new Error("--model requires a non-empty value");
  }
  if (input.tier !== undefined && !VALID_TIERS.has(input.tier)) {
    throw new Error("--tier must be one of lead, review, exec");
  }

  const context = loadTargetDocument(input, "roles");
  const rolesNode = context.doc.get("roles");
  if (!isSeq(rolesNode)) {
    throw new Error("roles must be an array in roles.yaml");
  }
  const duplicates = findDuplicateIds(rolesNode.items);
  if (duplicates.length > 0) {
    throw new Error(`duplicate role id in roles.yaml: ${duplicates.join(", ")}`);
  }
  const roleNode = findEntryById(rolesNode.items, input.roleId);
  if (roleNode === undefined) {
    throw new Error(`role not found: ${input.roleId}`);
  }

  const currentModel = roleNode.get("model_ref");
  const currentTier = roleNode.get("tier");
  const currentActive = roleNode.get("active");
  const edits: TextEdit[] = [];

  if (input.model !== undefined && currentModel !== input.model) {
    edits.push(
      scalarFieldEdit(
        roleNode,
        roleNode,
        "model_ref",
        input.model,
        context.originalText,
        "role",
      ),
    );
  }
  if (input.tier !== undefined && currentTier !== input.tier) {
    edits.push(
      scalarFieldEdit(
        roleNode,
        roleNode,
        "tier",
        input.tier,
        context.originalText,
        "role",
      ),
    );
  }
  if (input.active !== undefined && currentActive !== input.active) {
    edits.push(
      scalarFieldEdit(
        roleNode,
        roleNode,
        "active",
        input.active,
        context.originalText,
        "role",
      ),
    );
  }

  return finishMutation(context, edits.length > 0, edits);
}

export function setModel(input: SetModelInput): MutationResult {
  if (input.compaction === undefined && input.fallbacks === undefined) {
    throw new Error("set-model requires at least one of --compaction or --fallbacks");
  }
  if (input.compaction !== undefined && input.compaction.trim().length === 0) {
    throw new Error("--compaction requires a non-empty value");
  }

  let nextFallbacks: string[] | undefined;
  if (input.fallbacks !== undefined) {
    const rawFallbacks: unknown = input.fallbacks;
    if (!Array.isArray(rawFallbacks)) {
      throw new Error("--fallbacks must be an array of model ids");
    }
    const items = rawFallbacks as unknown[];
    if (items.some((item) => typeof item !== "string")) {
      throw new Error("--fallbacks must contain only model id strings");
    }
    nextFallbacks = items.map((item) => (item as string).trim());
    if (nextFallbacks.some((item) => item.length === 0)) {
      throw new Error("--fallbacks contains an empty model id");
    }
  }

  const context = loadTargetDocument(input, "models");
  const modelsNode = context.doc.get("models");
  if (!isSeq(modelsNode)) {
    throw new Error("models must be an array in models.yaml");
  }
  const duplicates = findDuplicateIds(modelsNode.items);
  if (duplicates.length > 0) {
    throw new Error(`duplicate model id in models.yaml: ${duplicates.join(", ")}`);
  }
  const modelNode = findEntryById(modelsNode.items, input.modelId);
  if (modelNode === undefined) {
    throw new Error(`model not found: ${input.modelId}`);
  }

  const currentCompaction = readMapValue(modelNode, "compaction");
  const currentFallbacks = readMapValue(modelNode, "fallbacks");
  const edits: TextEdit[] = [];

  if (input.compaction !== undefined && currentCompaction !== input.compaction) {
    edits.push(
      scalarFieldEdit(
        modelNode,
        modelNode,
        "compaction",
        input.compaction,
        context.originalText,
        "model",
      ),
    );
  }
  if (nextFallbacks !== undefined && !stringArraysEqual(currentFallbacks, nextFallbacks)) {
    const entry = findMapEntry(modelNode, "fallbacks");
    if (entry.found) {
      if (!isSeq(entry.valueNode)) {
        throw new Error("fallbacks must be a sequence in models.yaml");
      }
      edits.push(
        sequenceReplacementEdit(entry.valueNode, nextFallbacks, context.originalText, "fallbacks"),
      );
    } else {
      edits.push(
        sequenceInsertionEdit(
          modelNode,
          "fallbacks",
          nextFallbacks,
          context.originalText,
          "model",
        ),
      );
    }
  }

  return finishMutation(context, edits.length > 0, edits);
}

export {
  restoreBackup,
  type RestoreBackupInput,
  type RestoredFrom,
  type RestoreResult,
  type RestoreWarning,
} from "./restore";

export function setProfile(input: SetProfileInput): MutationResult {
  if (input.active === undefined && input.models === undefined) {
    throw new Error("set-profile requires an active profile or model updates");
  }
  if (input.active !== undefined && !isHarnessProfileId(input.active)) {
    throw new Error("profile id must be sequential or parallel");
  }
  if (input.models !== undefined) {
    if (input.profileId === undefined) {
      throw new Error("set-profile requires a profile id when updating models");
    }
    if (!isHarnessProfileId(input.profileId)) {
      throw new Error("profile id must be sequential or parallel");
    }
    if (!isPlainObject(input.models)) {
      throw new Error("profile models must be a mapping of role id to model_ref");
    }
  }
  if (input.profileId !== undefined && !isHarnessProfileId(input.profileId)) {
    throw new Error("profile id must be sequential or parallel");
  }

  const normalizedModels: Array<[string, string]> | undefined =
    input.models === undefined
      ? undefined
      : Object.entries(input.models).map(([roleId, modelRef]) => {
          const normalizedRoleId = roleId.trim();
          if (normalizedRoleId.length === 0) {
            throw new Error("profile model role id must be a non-empty string");
          }
          if (typeof modelRef !== "string") {
            throw new Error(`profile model_ref for role "${normalizedRoleId}" must be a string`);
          }
          const normalizedModelRef = modelRef.trim();
          if (normalizedModelRef.length === 0) {
            throw new Error(
              `profile model_ref for role "${normalizedRoleId}" must be a non-empty string`,
            );
          }
          return [normalizedRoleId, normalizedModelRef];
        });

  const context = loadTargetDocument(input, "profiles");
  const rootNode = context.doc.contents;
  if (!isMap(rootNode)) {
    throw new Error("profiles.yaml root must be a mapping");
  }
  const edits: TextEdit[] = [];

  if (input.active !== undefined) {
    const currentActive = readMapValue(rootNode, "active");
    if (currentActive !== input.active) {
      edits.push(
        scalarFieldEdit(
          rootNode,
          rootNode,
          "active",
          input.active,
          context.originalText,
          "profiles",
        ),
      );
    }
  }

  if (normalizedModels !== undefined) {
    const profilesEntry = findMapEntry(rootNode, "profiles");
    if (!profilesEntry.found || !isMap(profilesEntry.valueNode)) {
      throw new Error("profiles must be a mapping in profiles.yaml");
    }
    const profileEntry = findMapEntry(profilesEntry.valueNode, input.profileId!);
    if (!profileEntry.found) {
      throw new Error(`profile not found: ${input.profileId}`);
    }
    if (!isMap(profileEntry.valueNode)) {
      throw new Error(`profile "${input.profileId}" must be a mapping in profiles.yaml`);
    }
    const modelsEntry = findMapEntry(profileEntry.valueNode, "models");
    if (!modelsEntry.found || !isMap(modelsEntry.valueNode)) {
      throw new Error(
        `profile "${input.profileId}" models must be a mapping in profiles.yaml`,
      );
    }
    const modelsNode = modelsEntry.valueNode;
    for (const [roleId, modelRef] of normalizedModels) {
      const currentModel = readMapValue(modelsNode, roleId);
      if (currentModel !== modelRef) {
        edits.push(
          scalarFieldEdit(
            modelsNode,
            modelsNode,
            roleId,
            modelRef,
            context.originalText,
            "models",
          ),
        );
      }
    }
  }

  return finishMutation(context, edits.length > 0, edits);
}

export function setProviderEnabled(input: SetProviderEnabledInput): MutationResult {
  const context = loadTargetDocument(input, "providers");
  const providersNode = context.doc.get("providers");
  if (!isMap(providersNode)) {
    throw new Error("providers must be an object map in providers.yaml");
  }

  const seenKeys = new Set<string>();
  for (const pair of providersNode.items) {
    const key: unknown = isScalar(pair.key) ? pair.key.value : pair.key;
    if (typeof key !== "string") continue;
    if (seenKeys.has(key)) {
      throw new Error(`duplicate provider key in providers.yaml: ${key}`);
    }
    seenKeys.add(key);
  }

  const providerNode = providersNode.get(input.providerId);
  if (providerNode === undefined) {
    throw new Error(`provider not found: ${input.providerId}`);
  }
  if (!isMap(providerNode)) {
    throw new Error(
      `provider "${input.providerId}" must be an object in providers.yaml`,
    );
  }

  const currentEnabled = readMapValue(providerNode, "enabled");
  const locality = readMapValue(providerNode, "locality");
  const changed = currentEnabled !== input.enabled;
  const edits: TextEdit[] = [];
  if (changed) {
    edits.push(
      scalarFieldEdit(
        providerNode,
        providerNode,
        "enabled",
        input.enabled,
        context.originalText,
        "provider",
      ),
    );
  }

  const warnings: MutationWarning[] = [];
  if (input.enabled === true && locality === "cloud") {
    warnings.push({
      code: "provider.cloud_egress",
      message:
        `Provider "${input.providerId}" is cloud/external: enabling it allows data to leave the host. ` +
        "Policy permits cloud egress only as allowed_with_warning and has no automatic redaction.",
    });
  }

  return finishMutation(context, changed, edits, warnings);
}
