import { readFileSync, statSync } from "node:fs";
import * as path from "node:path";
import { parse, parseDocument } from "yaml";
import {
  HARNESS_PROFILE_IDS,
  PROMPT_ADDENDA_ROLE_KEYS,
  isHarnessProfileId,
  isPromptAddendaRoleKey,
  normalizeProfileAddendumPath,
  resolvePromptAddendumPath,
} from "./profiles";
import {
  readModelsLock,
  resolveModelsCatalog,
  type ModelsLockDocument,
} from "./models-lock";

export const CONFIG_FILE_KEYS = ["roles", "models", "providers", "profiles"] as const;
export type ConfigFileKey = (typeof CONFIG_FILE_KEYS)[number];
export type ConfigFileName =
  | "roles.yaml"
  | "models.yaml"
  | "providers.yaml"
  | "profiles.yaml";

export const CONFIG_FILE_NAMES: Record<ConfigFileKey, ConfigFileName> = {
  roles: "roles.yaml",
  models: "models.yaml",
  providers: "providers.yaml",
  profiles: "profiles.yaml",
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
  profiles?: unknown;
}

export interface ValidateConfigOptions {
  allowedCompactionValues?: ReadonlySet<string>;
  coreDir?: string;
  modelsLock?: ModelsLockDocument;
  extraKnownModelIds?: ReadonlySet<string> | Iterable<string>;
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
  severity: ValidationFinding["severity"] = "error",
): ValidationFinding {
  const finding: ValidationFinding = {
    severity,
    code,
    file,
    message,
  };
  if (findingPath !== undefined) finding.path = findingPath;
  return finding;
}

function loadSelectableInferenceProfiles(
  coreDir: string,
): string[] | undefined {
  const profilesPath = path.join(coreDir, "policies", "profiles.yaml");
  let raw: string;
  try {
    raw = readFileSync(profilesPath, "utf8");
  } catch {
    return undefined;
  }
  let document: unknown;
  try {
    document = parse(raw);
  } catch {
    return undefined;
  }
  if (!isPlainObject(document) || !isPlainObject(document["profiles"])) {
    return undefined;
  }
  const options: string[] = [];
  for (const [key, value] of Object.entries(document["profiles"])) {
    if (!isPlainObject(value)) continue;
    if (value["kind"] === "external_manual") continue;
    if (value["selectable"] === false) continue;
    options.push(key);
  }
  return options;
}

export function loadCompactionProfileOptions(
  coreDir: string,
): string[] | undefined {
  const selectable = loadSelectableInferenceProfiles(coreDir);
  if (selectable === undefined) return undefined;
  const options: string[] = ["unprofiled"];
  for (const option of selectable) {
    if (!options.includes(option)) options.push(option);
  }
  return options;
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

    const activeDefault = catalog["active_default"];
    if (Array.isArray(activeDefault)) {
      for (let index = 0; index < activeDefault.length; index += 1) {
        const roleId: unknown = activeDefault[index];
        if (!isNonEmptyString(roleId) || !seenIds.has(roleId)) {
          const detail = isNonEmptyString(roleId)
            ? `references unknown role "${roleId}"`
            : "must be a non-empty role id";
          findings.push(
            makeFinding(
              "roles.unknown_active_default",
              file,
              `catalog.active_default[${index}] ${detail}`,
              `catalog.active_default[${index}]`,
            ),
          );
        }
      }
    }
  }
}

function validateModels(
  root: Record<string, unknown>,
  findings: ValidationFinding[],
  knownProviderKeys: ReadonlySet<string> | undefined,
  allowedCompactionValues?: ReadonlySet<string>,
  extraKnownModelIds?: ReadonlySet<string>,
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
  if (extraKnownModelIds !== undefined) {
    for (const id of extraKnownModelIds) knownModelIds.add(id);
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

    if (Object.prototype.hasOwnProperty.call(entry, "compaction")) {
      const compaction = entry["compaction"];
      if (!isNonEmptyString(compaction)) {
        findings.push(
          makeFinding(
            "models.invalid_compaction",
            file,
            `${label} compaction must be a non-empty string`,
            `${entryPath}.compaction`,
          ),
        );
      } else if (
        allowedCompactionValues !== undefined &&
        !allowedCompactionValues.has(compaction)
      ) {
        findings.push(
          makeFinding(
            "models.unknown_compaction",
            file,
            `${label} compaction "${compaction}" is not an allowed profile (allowed: ${[...allowedCompactionValues].join(", ")})`,
            `${entryPath}.compaction`,
          ),
        );
      }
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

  const defaults = root["defaults"];
  if (isPlainObject(defaults)) {
    const tierProvider = defaults["tier_provider"];
    if (isPlainObject(tierProvider)) {
      for (const [tier, providerRef] of Object.entries(tierProvider)) {
        const findingPath = `defaults.tier_provider.${tier}`;
        if (
          !isNonEmptyString(providerRef) ||
          !Object.prototype.hasOwnProperty.call(rawProviders, providerRef)
        ) {
          const detail = isNonEmptyString(providerRef)
            ? `references unknown provider "${providerRef}"`
            : "must be a non-empty provider key";
          findings.push(
            makeFinding(
              "providers.unknown_tier_provider",
              file,
              `${findingPath} ${detail}`,
              findingPath,
            ),
          );
        }
      }
    }
  }
}

interface ProfilesCrossValidation {
  knownRoleIds?: ReadonlySet<string> | undefined;
  knownModelIds?: ReadonlySet<string> | undefined;
}

function validateProfiles(
  root: Record<string, unknown>,
  findings: ValidationFinding[],
  cross: ProfilesCrossValidation,
  options: ValidateConfigOptions,
): void {
  const file: ConfigFileName = "profiles.yaml";
  const rawProfiles = root["profiles"];
  if (!isPlainObject(rawProfiles)) {
    findings.push(
      makeFinding(
        "profiles.shape",
        file,
        "profiles must be an object map of profile definitions",
        "profiles",
      ),
    );
    return;
  }

  for (const profileId of HARNESS_PROFILE_IDS) {
    if (!Object.prototype.hasOwnProperty.call(rawProfiles, profileId)) {
      findings.push(
        makeFinding(
          "profiles.missing_profile",
          file,
          `profiles must define "${profileId}"`,
          `profiles.${profileId}`,
        ),
      );
    }
  }
  for (const key of Object.keys(rawProfiles)) {
    if (!isHarnessProfileId(key)) {
      findings.push(
        makeFinding(
          "profiles.unknown_profile",
          file,
          `unknown profile "${key}" (expected deep, batch, multi-session)`,
          `profiles.${key}`,
        ),
      );
    }
  }

  const active = root["active"];
  if (!isNonEmptyString(active)) {
    findings.push(
      makeFinding(
        "profiles.invalid_active",
        file,
        "active must be a non-empty profile id (expected deep, batch, multi-session)",
        "active",
      ),
    );
  } else if (!isHarnessProfileId(active)) {
    findings.push(
      makeFinding(
        "profiles.invalid_active",
        file,
        `active profile "${active}" is invalid (expected deep, batch, multi-session)`,
        "active",
      ),
    );
  } else if (!Object.prototype.hasOwnProperty.call(rawProfiles, active)) {
    findings.push(
      makeFinding(
        "profiles.invalid_active",
        file,
        `active profile "${active}" is not defined in profiles`,
        "active",
      ),
    );
  }

  for (const profileId of HARNESS_PROFILE_IDS) {
    if (!Object.prototype.hasOwnProperty.call(rawProfiles, profileId)) continue;
    const entry = rawProfiles[profileId];
    const entryPath = `profiles.${profileId}`;
    if (!isPlainObject(entry)) {
      findings.push(
        makeFinding(
          "profiles.shape",
          file,
          `profile "${profileId}" must be an object`,
          entryPath,
        ),
      );
      continue;
    }

    if (Object.prototype.hasOwnProperty.call(entry, "orchestrator_prompt_addendum")) {
      findings.push(
        makeFinding(
          "profiles.legacy_addendum",
          file,
          `profile "${profileId}" uses legacy orchestrator_prompt_addendum; migrate it to prompt_addenda with an "orchestrator" key`,
          `${entryPath}.orchestrator_prompt_addendum`,
        ),
      );
    }

    if (Object.prototype.hasOwnProperty.call(entry, "prompt_addenda")) {
      const rawAddenda = entry["prompt_addenda"];
      const addendaPath = `${entryPath}.prompt_addenda`;
      if (!isPlainObject(rawAddenda)) {
        findings.push(
          makeFinding(
            "profiles.invalid_addendum",
            file,
            `profile "${profileId}" prompt_addenda must be a mapping of role to relative path under opencode/`,
            addendaPath,
          ),
        );
      } else {
        for (const [roleId, addendum] of Object.entries(rawAddenda)) {
          const rolePath = `${addendaPath}.${roleId}`;
          if (!isPromptAddendaRoleKey(roleId)) {
            findings.push(
              makeFinding(
                "profiles.invalid_addendum",
                file,
                `profile "${profileId}" prompt_addenda role "${roleId}" is not allowed (allowed: ${PROMPT_ADDENDA_ROLE_KEYS.join(", ")})`,
                rolePath,
              ),
            );
            continue;
          }
          if (!isNonEmptyString(addendum)) {
            findings.push(
              makeFinding(
                "profiles.invalid_addendum",
                file,
                `profile "${profileId}" prompt_addenda.${roleId} must be a non-empty string`,
                rolePath,
              ),
            );
            continue;
          }
          const normalized = normalizeProfileAddendumPath(addendum);
          if (normalized === null) {
            findings.push(
              makeFinding(
                "profiles.invalid_addendum",
                file,
                `profile "${profileId}" prompt_addenda.${roleId} must be a relative file path under opencode/`,
                rolePath,
              ),
            );
            continue;
          }
          if (options.coreDir === undefined) continue;
          const addendumFile = resolvePromptAddendumPath(options.coreDir, normalized);
          if (addendumFile === null) {
            findings.push(
              makeFinding(
                "profiles.invalid_addendum",
                file,
                `profile "${profileId}" prompt_addenda.${roleId} must resolve inside opencode/ (symlink escape rejected)`,
                rolePath,
              ),
            );
            continue;
          }
          let stats: ReturnType<typeof statSync>;
          try {
            stats = statSync(addendumFile);
          } catch {
            findings.push(
              makeFinding(
                "profiles.invalid_addendum",
                file,
                `profile "${profileId}" prompt_addenda.${roleId} file is missing or unreadable: ${normalized}`,
                rolePath,
              ),
            );
            continue;
          }
          if (!stats.isFile()) {
            const kind = stats.isDirectory() ? "directory" : "special file";
            findings.push(
              makeFinding(
                "profiles.invalid_addendum",
                file,
                `profile "${profileId}" prompt_addenda.${roleId} must be a readable regular file (not a ${kind}): ${normalized}`,
                rolePath,
              ),
            );
            continue;
          }
          let content: string;
          try {
            content = readFileSync(addendumFile, "utf8");
          } catch {
            findings.push(
              makeFinding(
                "profiles.invalid_addendum",
                file,
                `profile "${profileId}" prompt_addenda.${roleId} file is missing or unreadable: ${normalized}`,
                rolePath,
              ),
            );
            continue;
          }
          if (content.trim().length === 0) {
            findings.push(
              makeFinding(
                "profiles.invalid_addendum",
                file,
                `profile "${profileId}" prompt_addenda.${roleId} file is empty: ${normalized}`,
                rolePath,
              ),
            );
          }
        }
      }
    }

    const rawModels = entry["models"];
    if (!isPlainObject(rawModels)) {
      findings.push(
        makeFinding(
          "profiles.invalid_models",
          file,
          `profile "${profileId}" models must be a mapping of role id to model_ref`,
          `${entryPath}.models`,
        ),
      );
      continue;
    }

    for (const [roleId, rawModelRef] of Object.entries(rawModels)) {
      const modelPath = `${entryPath}.models.${roleId}`;
      if (!isNonEmptyString(roleId)) {
        findings.push(
          makeFinding(
            "profiles.invalid_models",
            file,
            `profile "${profileId}" models keys must be non-empty role ids`,
            modelPath,
          ),
        );
        continue;
      }
      if (cross.knownRoleIds !== undefined && !cross.knownRoleIds.has(roleId)) {
        findings.push(
          makeFinding(
            "profiles.unknown_role",
            file,
            `profile "${profileId}" references unknown role "${roleId}"`,
            modelPath,
          ),
        );
      }
      if (!isNonEmptyString(rawModelRef)) {
        findings.push(
          makeFinding(
            "profiles.invalid_model_ref",
            file,
            `profile "${profileId}" model_ref for role "${roleId}" must be a non-empty string`,
            modelPath,
          ),
        );
        continue;
      }
      const modelRef = rawModelRef.trim();
      if (cross.knownModelIds !== undefined && !cross.knownModelIds.has(modelRef)) {
        findings.push(
          makeFinding(
            "profiles.unknown_model",
            file,
            `profile "${profileId}" role "${roleId}" references unknown model "${modelRef}"`,
            modelPath,
          ),
        );
      }
    }

  }
}

export function validateConfigDocuments(
  docs: ConfigDocuments,
  options: ValidateConfigOptions = {},
): ValidationFinding[] {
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
  const providersRoot = roots.providers;
  const rawProviders = providersRoot?.["providers"];
  const providerEntries = isPlainObject(rawProviders) ? rawProviders : undefined;
  const knownProviderKeys = providerEntries
    ? new Set<string>(Object.keys(providerEntries))
    : undefined;

  let knownModelIds: Set<string> | undefined;
  if (
    modelsRoot !== undefined ||
    options.modelsLock !== undefined ||
    options.extraKnownModelIds !== undefined
  ) {
    knownModelIds = new Set<string>();
    const resolvedModels = resolveModelsCatalog({
      modelsDocument: modelsRoot,
      providersDocument: providersRoot,
      ...(options.modelsLock !== undefined ? { lock: options.modelsLock } : {}),
    });
    for (const model of resolvedModels.models) {
      if (model.inConfig) knownModelIds.add(model.id);
    }
    for (const id of resolvedModels.lockModelIds) knownModelIds.add(id);
    if (options.extraKnownModelIds !== undefined) {
      for (const id of options.extraKnownModelIds) knownModelIds.add(id);
    }
  }

  const knownRoleIds = new Set<string>();
  const rawRoles = roots.roles?.["roles"];
  if (Array.isArray(rawRoles)) {
    for (const entry of rawRoles) {
      if (!isPlainObject(entry)) continue;
      const id = entry["id"];
      if (!isNonEmptyString(id)) continue;
      knownRoleIds.add(id);
    }
  }

  if (roots.roles !== undefined) {
    validateRoles(roots.roles, findings, knownModelIds);
  }
  if (modelsRoot !== undefined) {
    validateModels(
      modelsRoot,
      findings,
      knownProviderKeys,
      options.allowedCompactionValues,
      knownModelIds,
    );
  }
  if (providersRoot !== undefined) {
    validateProviders(providersRoot, findings);
  }
  if (roots.profiles !== undefined) {
    validateProfiles(
      roots.profiles,
      findings,
      {
        knownRoleIds: roots.roles === undefined ? undefined : knownRoleIds,
        knownModelIds,
      },
      options,
    );
  }

  return findings;
}

export function validateCoreDir(coreDir: string): CoreValidationResult {
  const files: Record<ConfigFileKey, string> = {
    roles: path.join(coreDir, "roles.yaml"),
    models: path.join(coreDir, "models.yaml"),
    providers: path.join(coreDir, "providers.yaml"),
    profiles: path.join(coreDir, "profiles.yaml"),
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

  const options: ValidateConfigOptions = { coreDir };
  const compactionOptions = loadCompactionProfileOptions(coreDir);
  if (compactionOptions !== undefined) {
    options.allowedCompactionValues = new Set(compactionOptions);
  }
  const lockState = readModelsLock(coreDir);
  if (lockState.lock !== undefined) {
    options.modelsLock = lockState.lock;
  }
  const documentFindings = validateConfigDocuments(docs, options);
  const findings = [...loadFindings, ...documentFindings];
  return {
    ok: findings.every((finding) => finding.severity !== "error"),
    coreDir,
    files,
    findings,
  };
}
