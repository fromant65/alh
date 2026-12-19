import { readFileSync } from "node:fs";
import * as path from "node:path";
import { parseDocument } from "yaml";

export const CONFIG_FILE_KEYS = ["roles", "models", "providers"] as const;
export type ConfigFileKey = (typeof CONFIG_FILE_KEYS)[number];
export type ConfigFileName = "roles.yaml" | "models.yaml" | "providers.yaml";

export const CONFIG_FILE_NAMES: Record<ConfigFileKey, ConfigFileName> = {
  roles: "roles.yaml",
  models: "models.yaml",
  providers: "providers.yaml",
};

export interface ValidationFinding {
  severity: "error" | "warning";
  code: string;
  file: ConfigFileName;
  message: string;
  path?: string;
}

export interface ConfigDocuments {
  roles?: unknown;
  models?: unknown;
  providers?: unknown;
}

export interface CoreValidationResult {
  ok: boolean;
  coreDir: string;
  files: Record<ConfigFileKey, string>;
  findings: ValidationFinding[];
}

const VALID_TIERS = new Set(["lead", "review", "exec"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function makeFinding(
  code: string,
  file: ConfigFileName,
  message: string,
  findingPath?: string,
): ValidationFinding {
  const finding: ValidationFinding = {
    severity: "error",
    code,
    file,
    message,
  };
  if (findingPath !== undefined) finding.path = findingPath;
  return finding;
}

function indexLabel(entry: Record<string, unknown>, index: number): string {
  const id = entry["id"];
  return isNonEmptyString(id) ? `role "${id}"` : `roles[${index}]`;
}

function modelLabel(entry: Record<string, unknown>, index: number): string {
  const id = entry["id"];
  return isNonEmptyString(id) ? `model "${id}"` : `models[${index}]`;
}

function validateRoles(
  root: Record<string, unknown>,
  findings: ValidationFinding[],
  knownModelIds: ReadonlySet<string> | undefined,
): void {
  const file: ConfigFileName = "roles.yaml";
  const rawRoles = root["roles"];
  if (!Array.isArray(rawRoles) || rawRoles.length === 0) {
    findings.push(
      makeFinding("roles.shape", file, "roles must be a non-empty array of objects", "roles"),
    );
    return;
  }

  const seenIds = new Set<string>();
  let activeTrueCount = 0;

  for (let index = 0; index < rawRoles.length; index += 1) {
    const entry: unknown = rawRoles[index];
    const entryPath = `roles[${index}]`;
    if (!isPlainObject(entry)) {
      findings.push(makeFinding("roles.shape", file, `${entryPath} must be an object`, entryPath));
      continue;
    }

    const label = indexLabel(entry, index);
    const id = entry["id"];
    if (!isNonEmptyString(id)) {
      findings.push(
        makeFinding(
          "roles.id",
          file,
          `${entryPath} must have a non-empty string id`,
          `${entryPath}.id`,
        ),
      );
    } else if (seenIds.has(id)) {
      findings.push(
        makeFinding(
          "roles.duplicate_id",
          file,
          `duplicate role id "${id}"`,
          `${entryPath}.id`,
        ),
      );
    } else {
      seenIds.add(id);
    }

    const tier = entry["tier"];
    if (typeof tier !== "string" || !VALID_TIERS.has(tier)) {
      findings.push(
        makeFinding(
          "roles.invalid_tier",
          file,
          `${label} tier must be one of lead, review, exec`,
          `${entryPath}.tier`,
        ),
      );
    }

    const active = entry["active"];
    if (typeof active !== "boolean") {
      findings.push(
        makeFinding(
          "roles.invalid_active",
          file,
          `${label} active must be a boolean`,
          `${entryPath}.active`,
        ),
      );
    } else if (active === true) {
      activeTrueCount += 1;
    }

    const modelRef = entry["model_ref"];
    if (!isNonEmptyString(modelRef)) {
      findings.push(
        makeFinding(
          "roles.missing_model_ref",
          file,
          `${label} must have a non-empty model_ref`,
          `${entryPath}.model_ref`,
        ),
      );
    } else if (knownModelIds !== undefined && !knownModelIds.has(modelRef)) {
      findings.push(
        makeFinding(
          "roles.unknown_model_ref",
          file,
          `${label} references unknown model "${modelRef}"`,
          `${entryPath}.model_ref`,
        ),
      );
    }
  }

  const catalog = root["catalog"];
  if (isPlainObject(catalog)) {
    const activeMin = catalog["active_min"];
    const activeMax = catalog["active_max"];
    if (typeof activeMin === "number" && activeTrueCount < activeMin) {
      findings.push(
        makeFinding(
          "roles.active_count",
          file,
          `active role count ${activeTrueCount} is below active_min ${activeMin}`,
          "catalog.active_min",
        ),
      );
    }
    if (typeof activeMax === "number" && activeTrueCount > activeMax) {
      findings.push(
        makeFinding(
          "roles.active_count",
          file,
          `active role count ${activeTrueCount} is above active_max ${activeMax}`,
          "catalog.active_max",
        ),
      );
    }
  }
}

function validateModels(
  root: Record<string, unknown>,
  findings: ValidationFinding[],
  knownProviderKeys: ReadonlySet<string> | undefined,
): void {
  const file: ConfigFileName = "models.yaml";
  const rawModels = root["models"];
  if (!Array.isArray(rawModels) || rawModels.length === 0) {
    findings.push(
      makeFinding("models.shape", file, "models must be a non-empty array of objects", "models"),
    );
    return;
  }

  const knownModelIds = new Set<string>();
  for (const entry of rawModels) {
    if (!isPlainObject(entry)) continue;
    const id = entry["id"];
    if (isNonEmptyString(id)) knownModelIds.add(id);
  }

  const seenIds = new Set<string>();
  for (let index = 0; index < rawModels.length; index += 1) {
    const entry: unknown = rawModels[index];
    const entryPath = `models[${index}]`;
    if (!isPlainObject(entry)) {
      findings.push(makeFinding("models.shape", file, `${entryPath} must be an object`, entryPath));
      continue;
    }

    const label = modelLabel(entry, index);
    const id = entry["id"];
    if (!isNonEmptyString(id)) {
      findings.push(
        makeFinding(
          "models.id",
          file,
          `${entryPath} must have a non-empty string id`,
          `${entryPath}.id`,
        ),
      );
    } else if (seenIds.has(id)) {
      findings.push(
        makeFinding(
          "models.duplicate_id",
          file,
          `duplicate model id "${id}"`,
          `${entryPath}.id`,
        ),
      );
    } else {
      seenIds.add(id);
    }

    const provider = entry["provider"];
    if (!isNonEmptyString(provider)) {
      findings.push(
        makeFinding(
          "models.unknown_provider",
          file,
          `${label} must have a non-empty provider`,
          `${entryPath}.provider`,
        ),
      );
    } else if (knownProviderKeys !== undefined && !knownProviderKeys.has(provider)) {
      findings.push(
        makeFinding(
          "models.unknown_provider",
          file,
          `${label} references unknown provider "${provider}"`,
          `${entryPath}.provider`,
        ),
      );
    }

    if (Object.prototype.hasOwnProperty.call(entry, "fallbacks")) {
      const fallbacks = entry["fallbacks"];
      if (!Array.isArray(fallbacks)) {
        findings.push(
          makeFinding(
            "models.invalid_fallbacks",
            file,
            `${label} fallbacks must be an array of non-empty strings`,
            `${entryPath}.fallbacks`,
          ),
        );
      } else {
        const seenFallbacks = new Set<string>();
        for (let fbIndex = 0; fbIndex < fallbacks.length; fbIndex += 1) {
          const fallback: unknown = fallbacks[fbIndex];
          const fallbackPath = `${entryPath}.fallbacks[${fbIndex}]`;
          if (!isNonEmptyString(fallback)) {
            findings.push(
              makeFinding(
                "models.invalid_fallbacks",
                file,
                `${label} fallbacks[${fbIndex}] must be a non-empty string`,
                fallbackPath,
              ),
            );
            continue;
          }
          if (isNonEmptyString(id) && fallback === id) {
            findings.push(
              makeFinding(
                "models.self_fallback",
                file,
                `${label} lists itself in fallbacks`,
                fallbackPath,
              ),
            );
          }
          if (!knownModelIds.has(fallback)) {
            findings.push(
              makeFinding(
                "models.unknown_fallback",
                file,
                `${label} references unknown fallback "${fallback}"`,
                fallbackPath,
              ),
            );
          }
          if (seenFallbacks.has(fallback)) {
            findings.push(
              makeFinding(
                "models.duplicate_fallback",
                file,
                `${label} lists duplicate fallback "${fallback}"`,
                fallbackPath,
              ),
            );
          } else {
            seenFallbacks.add(fallback);
          }
        }
      }
    }

    if (
      Object.prototype.hasOwnProperty.call(entry, "compaction") &&
      !isNonEmptyString(entry["compaction"])
    ) {
      findings.push(
        makeFinding(
          "models.invalid_compaction",
          file,
          `${label} compaction must be a non-empty string`,
          `${entryPath}.compaction`,
        ),
      );
    }
  }
}

function validateProviders(
  root: Record<string, unknown>,
  findings: ValidationFinding[],
): void {
  const file: ConfigFileName = "providers.yaml";
  const rawProviders = root["providers"];
  if (!isPlainObject(rawProviders)) {
    findings.push(
      makeFinding(
        "providers.shape",
        file,
        "providers must be an object map of objects",
        "providers",
      ),
    );
    return;
  }

  for (const [providerId, entry] of Object.entries(rawProviders)) {
    const entryPath = `providers.${providerId}`;
    if (!isPlainObject(entry)) {
      findings.push(
        makeFinding(
          "providers.shape",
          file,
          `provider "${providerId}" must be an object`,
          entryPath,
        ),
      );
      continue;
    }
    if (typeof entry["enabled"] !== "boolean") {
      findings.push(
        makeFinding(
          "providers.invalid_enabled",
          file,
          `provider "${providerId}" enabled must be a boolean`,
          `${entryPath}.enabled`,
        ),
      );
    }
  }
}

export function validateConfigDocuments(docs: ConfigDocuments): ValidationFinding[] {
  const findings: ValidationFinding[] = [];
  const roots: Partial<Record<ConfigFileKey, Record<string, unknown>>> = {};

  for (const key of CONFIG_FILE_KEYS) {
    const document = docs[key];
    if (document === undefined) continue;
    const file = CONFIG_FILE_NAMES[key];
    if (!isPlainObject(document)) {
      findings.push(makeFinding("config.yaml", file, `${file} root must be a mapping`));
      continue;
    }
    roots[key] = document;
    const version = document["version"];
    if (version !== 1) {
      const message =
        version === undefined
          ? "missing root version (expected 1)"
          : `root version must be 1 (found ${JSON.stringify(version)})`;
      findings.push(makeFinding("config.version", file, message, "version"));
    }
  }

  const modelsRoot = roots.models;
  const rawModels = modelsRoot?.["models"];
  let knownModelIds: Set<string> | undefined;
  if (Array.isArray(rawModels)) {
    knownModelIds = new Set<string>();
    for (const entry of rawModels) {
      if (!isPlainObject(entry)) continue;
      const id = entry["id"];
      if (isNonEmptyString(id)) knownModelIds.add(id);
    }
  }

  const providersRoot = roots.providers;
  const rawProviders = providersRoot?.["providers"];
  const knownProviderKeys = isPlainObject(rawProviders)
    ? new Set<string>(Object.keys(rawProviders))
    : undefined;

  if (roots.roles !== undefined) {
    validateRoles(roots.roles, findings, knownModelIds);
  }
  if (modelsRoot !== undefined) {
    validateModels(modelsRoot, findings, knownProviderKeys);
  }
  if (providersRoot !== undefined) {
    validateProviders(providersRoot, findings);
  }

  return findings;
}

export function validateCoreDir(coreDir: string): CoreValidationResult {
  const files: Record<ConfigFileKey, string> = {
    roles: path.join(coreDir, "roles.yaml"),
    models: path.join(coreDir, "models.yaml"),
    providers: path.join(coreDir, "providers.yaml"),
  };
  const loadFindings: ValidationFinding[] = [];
  const docs: ConfigDocuments = {};

  for (const key of CONFIG_FILE_KEYS) {
    const file = CONFIG_FILE_NAMES[key];
    const filePath = files[key];
    let raw: string;
    try {
      raw = readFileSync(filePath, "utf8");
    } catch (error) {
      loadFindings.push(
        makeFinding("config.file", file, `cannot read ${filePath}: ${messageOf(error)}`),
      );
      continue;
    }

    let document: ReturnType<typeof parseDocument>;
    try {
      document = parseDocument(raw);
    } catch (error) {
      loadFindings.push(
        makeFinding("config.yaml", file, `invalid YAML in ${filePath}: ${messageOf(error)}`),
      );
      continue;
    }
    if (document.errors.length > 0) {
      const details = document.errors.map((entry) => entry.message).join("; ");
      loadFindings.push(
        makeFinding("config.yaml", file, `invalid YAML in ${filePath}: ${details}`),
      );
      continue;
    }
    const parsed = document.toJS();
    if (!isPlainObject(parsed)) {
      loadFindings.push(
        makeFinding("config.yaml", file, `${file} root must be a mapping`),
      );
      continue;
    }
    docs[key] = parsed;
  }

  const findings = [...loadFindings, ...validateConfigDocuments(docs)];
  return {
    ok: findings.every((finding) => finding.severity !== "error"),
    coreDir,
    files,
    findings,
  };
}
