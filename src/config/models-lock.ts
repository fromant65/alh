import { readFileSync } from "node:fs";
import * as path from "node:path";

export const MODELS_LOCK_FILENAME = "models.lock";
export const MODELS_LOCK_VERSION = 1;
export const MODELS_LOCK_SCHEMA_VERSION = MODELS_LOCK_VERSION;
export const MODELS_LOCK_STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
export const DEFAULT_MODELS_LOCK_STALE_AFTER_MS = MODELS_LOCK_STALE_AFTER_MS;

export type ModelsLockStatus =
  | "missing"
  | "ok"
  | "stale"
  | "corrupt"
  | "unreadable";

export interface ModelsLockModel {
  id?: string;
  provider_model_id?: string;
  display_name?: string;
  status?: string;
  source?: string;
  capabilities?: Record<string, unknown>;
  limits?: Record<string, unknown>;
  cost?: Record<string, unknown>;
  runtime?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ModelsLockCatalogMetadata {
  status?: string;
  source?: string;
  fetched_at?: string;
  attempted_at?: string;
  last_attempt_at?: string;
  url?: string;
  endpoint?: string;
  snapshot?: string;
  error?: string;
  errors?: string[];
  [key: string]: unknown;
}

export interface ModelsLockProvider {
  status?: string;
  source?: string;
  fetched_at?: string;
  last_attempt_at?: string;
  endpoint?: string;
  error?: string;
  errors?: string[];
  catalog?: ModelsLockCatalogMetadata;
  models?: ModelsLockModel[];
  observations?: Record<string, unknown>;
  runtime?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ModelsLockDocument {
  version: 1;
  generated_at?: string;
  providers: Record<string, ModelsLockProvider>;
  [key: string]: unknown;
}

export interface ModelsLockState {
  status: ModelsLockStatus;
  path: string;
  info: string;
  exists: boolean;
  valid: boolean;
  stale: boolean;
  lock?: ModelsLockDocument;
  generatedAt?: string;
  fetchedAt?: string;
  ageMs?: number;
  staleAfterMs?: number;
  error?: string;
}

export interface ReadModelsLockOptions {
  now?: Date;
  staleAfterMs?: number;
}

export function modelsLockPath(coreDir: string): string {
  return path.join(coreDir, MODELS_LOCK_FILENAME);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sanitizeError(message: string, maxLength = 240): string {
  const collapsed = message
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (collapsed.length <= maxLength) return collapsed;
  return `${collapsed.slice(0, Math.max(0, maxLength - 3))}...`;
}

function parseTimestampMs(value: unknown): number | undefined {
  if (!isNonEmptyString(value)) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function optionalStringField(
  record: Record<string, unknown>,
  key: string,
  label: string,
):
  | { ok: true; value: string | undefined }
  | { ok: false; error: string } {
  const value = record[key];
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== "string") {
    return { ok: false, error: `${label}.${key} must be a string` };
  }
  return { ok: true, value };
}

function optionalObjectField(
  record: Record<string, unknown>,
  key: string,
  label: string,
):
  | { ok: true; value: Record<string, unknown> | undefined }
  | { ok: false; error: string } {
  const value = record[key];
  if (value === undefined) return { ok: true, value: undefined };
  if (!isPlainObject(value)) {
    return { ok: false, error: `${label}.${key} must be an object` };
  }
  return { ok: true, value };
}

function optionalStringArrayField(
  record: Record<string, unknown>,
  key: string,
  label: string,
):
  | { ok: true; value: string[] | undefined }
  | { ok: false; error: string } {
  const value = record[key];
  if (value === undefined) return { ok: true, value: undefined };
  if (!Array.isArray(value)) {
    return { ok: false, error: `${label}.${key} must be an array of strings` };
  }
  for (const item of value) {
    if (typeof item !== "string") {
      return { ok: false, error: `${label}.${key} must be an array of strings` };
    }
  }
  return { ok: true, value: value as string[] };
}

function validateCatalogMetadata(
  value: unknown,
  label: string,
): { ok: true } | { ok: false; error: string } {
  if (!isPlainObject(value)) {
    return { ok: false, error: `${label} must be an object` };
  }
  for (const key of [
    "status",
    "source",
    "fetched_at",
    "attempted_at",
    "last_attempt_at",
    "url",
    "endpoint",
    "snapshot",
    "error",
  ]) {
    const checked = optionalStringField(value, key, label);
    if (!checked.ok) return checked;
  }
  const errors = optionalStringArrayField(value, "errors", label);
  if (!errors.ok) return errors;
  return { ok: true };
}

function validateLockModel(
  value: unknown,
  providerId: string,
  index: number,
): { ok: true; model: ModelsLockModel } | { ok: false; error: string } {
  const label = `providers.${providerId}.models[${index}]`;
  if (!isPlainObject(value)) {
    return { ok: false, error: `${label} must be an object` };
  }
  const id = value["id"];
  const providerModelId = value["provider_model_id"];
  if (id !== undefined && typeof id !== "string") {
    return { ok: false, error: `${label}.id must be a string` };
  }
  if (providerModelId !== undefined && typeof providerModelId !== "string") {
    return {
      ok: false,
      error: `${label}.provider_model_id must be a string`,
    };
  }
  if (!isNonEmptyString(id) && !isNonEmptyString(providerModelId)) {
    return {
      ok: false,
      error: `${label} must have a non-empty id or provider_model_id`,
    };
  }
  for (const key of ["display_name", "status", "source"]) {
    const checked = optionalStringField(value, key, label);
    if (!checked.ok) return checked;
  }
  for (const key of ["capabilities", "limits", "cost", "runtime"]) {
    const checked = optionalObjectField(value, key, label);
    if (!checked.ok) return checked;
  }
  return { ok: true, model: value as ModelsLockModel };
}

function validateLockDocument(
  value: unknown,
): { ok: true; lock: ModelsLockDocument } | { ok: false; error: string } {
  if (!isPlainObject(value)) {
    return { ok: false, error: "models.lock root must be a JSON object" };
  }
  const version = value["version"];
  if (version !== MODELS_LOCK_VERSION) {
    const detail =
      version === undefined
        ? "missing version"
        : `unsupported version ${JSON.stringify(version)}`;
    return {
      ok: false,
      error: `models.lock ${detail} (expected ${MODELS_LOCK_VERSION})`,
    };
  }
  if (value["generated_at"] !== undefined && typeof value["generated_at"] !== "string") {
    return { ok: false, error: "models.lock generated_at must be a string" };
  }
  const providers = value["providers"];
  if (!isPlainObject(providers)) {
    return {
      ok: false,
      error: "models.lock providers must be an object map",
    };
  }
  for (const [providerId, providerEntry] of Object.entries(providers)) {
    const providerLabel = `providers.${providerId}`;
    if (!isPlainObject(providerEntry)) {
      return { ok: false, error: `${providerLabel} must be an object` };
    }
    for (const key of [
      "status",
      "source",
      "fetched_at",
      "last_attempt_at",
      "endpoint",
      "error",
    ]) {
      const checked = optionalStringField(providerEntry, key, providerLabel);
      if (!checked.ok) return checked;
    }
    const errors = optionalStringArrayField(providerEntry, "errors", providerLabel);
    if (!errors.ok) return errors;
    const catalogField = providerEntry["catalog"];
    if (catalogField !== undefined) {
      const checked = validateCatalogMetadata(
        catalogField,
        `${providerLabel}.catalog`,
      );
      if (!checked.ok) return checked;
    }
    for (const key of ["observations", "runtime"] as const) {
      const checked = optionalObjectField(providerEntry, key, providerLabel);
      if (!checked.ok) return checked;
    }
    const models = providerEntry["models"];
    if (models === undefined) continue;
    if (!Array.isArray(models)) {
      return {
        ok: false,
        error: `${providerLabel}.models must be an array`,
      };
    }
    for (let index = 0; index < models.length; index += 1) {
      const validated = validateLockModel(models[index], providerId, index);
      if (!validated.ok) return validated;
    }
  }
  return { ok: true, lock: value as ModelsLockDocument };
}

function freshnessTimestamp(lock: ModelsLockDocument): {
  timestamp?: string;
  ms?: number;
  source?: "provider" | "generated";
} {
  let oldestProviderMs: number | undefined;
  let oldestProviderRaw: string | undefined;
  for (const provider of Object.values(lock.providers)) {
    const raw = provider.fetched_at;
    const ms = parseTimestampMs(raw);
    if (
      ms !== undefined &&
      raw !== undefined &&
      (oldestProviderMs === undefined || ms < oldestProviderMs)
    ) {
      oldestProviderMs = ms;
      oldestProviderRaw = raw;
    }
  }
  if (oldestProviderMs !== undefined && oldestProviderRaw !== undefined) {
    return {
      timestamp: oldestProviderRaw,
      ms: oldestProviderMs,
      source: "provider",
    };
  }
  const topLevelFetchedAt = lock["fetched_at"];
  const topLevelFetchedMs = parseTimestampMs(topLevelFetchedAt);
  if (
    topLevelFetchedMs !== undefined &&
    typeof topLevelFetchedAt === "string"
  ) {
    return {
      timestamp: topLevelFetchedAt,
      ms: topLevelFetchedMs,
      source: "provider",
    };
  }
  const generatedAt = lock.generated_at;
  const generatedMs = parseTimestampMs(generatedAt);
  if (generatedMs !== undefined && generatedAt !== undefined) {
    return {
      timestamp: generatedAt,
      ms: generatedMs,
      source: "generated",
    };
  }
  return {};
}

export function readModelsLock(
  coreDir: string,
  options: ReadModelsLockOptions = {},
): ModelsLockState {
  const lockPath = modelsLockPath(coreDir);
  const staleAfterMs =
    options.staleAfterMs ?? MODELS_LOCK_STALE_AFTER_MS;
  let raw: string;
  try {
    raw = readFileSync(lockPath, "utf8");
  } catch (error) {
    const code =
      typeof error === "object" &&
      error !== null &&
      "code" in error
        ? (error as { code?: unknown }).code
        : undefined;
    if (code === "ENOENT") {
      return {
        status: "missing",
        path: lockPath,
        info: "models.lock not present (using models.yaml only)",
        exists: false,
        valid: false,
        stale: false,
      };
    }
    const detail = sanitizeError(messageOf(error));
    return {
      status: "unreadable",
      path: lockPath,
      info: `models.lock unreadable (ignored): ${detail}`,
      exists: true,
      valid: false,
      stale: false,
      error: detail,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const detail = sanitizeError(messageOf(error));
    return {
      status: "corrupt",
      path: lockPath,
      info: `models.lock corrupt (ignored): ${detail}`,
      exists: true,
      valid: false,
      stale: false,
      error: detail,
    };
  }

  const validated = validateLockDocument(parsed);
  if (!validated.ok) {
    const detail = sanitizeError(validated.error);
    return {
      status: "corrupt",
      path: lockPath,
      info: `models.lock corrupt (ignored): ${detail}`,
      exists: true,
      valid: false,
      stale: false,
      error: detail,
    };
  }

  const lock = validated.lock;
  const nowMs = (options.now ?? new Date()).getTime();
  const freshness = freshnessTimestamp(lock);
  const base: ModelsLockState = {
    status: "ok",
    path: lockPath,
    info: "models.lock ok (freshness unknown)",
    exists: true,
    valid: true,
    stale: false,
    lock,
    staleAfterMs,
  };
  if (typeof lock.generated_at === "string") {
    base.generatedAt = lock.generated_at;
  }
  if (freshness.timestamp === undefined || freshness.ms === undefined) {
    return base;
  }
  const ageMs = nowMs - freshness.ms;
  const isStale = ageMs > staleAfterMs;
  const freshnessLabel =
    freshness.source === "provider" ? "provider fetched_at" : "generated_at";
  const staleDays = Math.round(staleAfterMs / (24 * 60 * 60 * 1000));
  return {
    ...base,
    status: isStale ? "stale" : "ok",
    stale: isStale,
    fetchedAt: freshness.timestamp,
    ageMs,
    info: isStale
      ? `models.lock stale (${freshnessLabel} ${freshness.timestamp} is older than ${staleDays} days; informational only)`
      : `models.lock ok (${freshnessLabel} ${freshness.timestamp})`,
  };
}

export function readModelsLockState(
  coreDir: string,
  options: ReadModelsLockOptions = {},
): ModelsLockState {
  return readModelsLock(coreDir, options);
}

export function serializeModelsLock(lock: ModelsLockDocument): string {
  return `${JSON.stringify(lock, null, 2)}\n`;
}

export const stringifyModelsLock = serializeModelsLock;

export type ResolvedModelOrigin = "configured" | "discovered" | "merged";

export type ModelFactProvenance =
  | "override"
  | "provider_catalog"
  | "snapshot"
  | "configured"
  | "provider_policy"
  | "derived"
  | "provider_model_id"
  | "unknown"
  | (string & {});

export interface ResolvedModelProvenance {
  id: ModelFactProvenance;
  provider: ModelFactProvenance;
  provider_model_id: ModelFactProvenance;
  display_name: ModelFactProvenance;
  tier_hint: ModelFactProvenance;
  locality: ModelFactProvenance;
  data_class: ModelFactProvenance;
  profile: ModelFactProvenance;
  compaction: ModelFactProvenance;
  fallbacks: ModelFactProvenance;
  status: ModelFactProvenance;
  capabilities: Record<string, ModelFactProvenance>;
  limits: Record<string, ModelFactProvenance>;
  cost: Record<string, ModelFactProvenance>;
  [key: string]: unknown;
}

export interface ResolvedModel {
  id: string;
  provider: string;
  provider_model_id: string;
  display_name?: string;
  tier_hint?: string;
  locality?: string;
  data_class?: string;
  profile?: string;
  capabilities?: Record<string, unknown>;
  limits?: Record<string, unknown>;
  cost?: Record<string, unknown>;
  compaction?: string;
  fallbacks?: string[];
  status?: string;
  runtime?: Record<string, unknown>;
  origin: ResolvedModelOrigin;
  inConfig: boolean;
  inLock: boolean;
  provenance: ResolvedModelProvenance;
}

export interface ResolvedProviderStatus {
  enabled: boolean;
  status?: string;
  source?: string;
  fetched_at?: string;
  error?: string;
  errors?: string[];
  model_count: number;
  model_ids: string[];
}

export interface ResolvedModelsResult {
  models: ResolvedModel[];
  providers?: Record<string, ResolvedProviderStatus>;
  lockModelIds: string[];
}

export interface ResolveModelsInput {
  modelsDocument: unknown;
  providersDocument: unknown;
  lock?: ModelsLockDocument | null;
}

interface NormalizedLockModel {
  canonicalId: string;
  provider: string;
  providerModelId: string;
  model: ModelsLockModel;
  providerEntry: ModelsLockProvider;
}

const KNOWN_GROUP_FIELDS: Record<
  "capabilities" | "limits" | "cost",
  readonly string[]
> = {
  capabilities: ["tools", "json", "vision", "reasoning"],
  limits: ["context", "output"],
  cost: [
    "known",
    "currency",
    "input_per_mtok",
    "cached_read_per_mtok",
    "output_per_mtok",
  ],
};

function normalizeProviderModelId(provider: string, raw: string): string {
  const trimmed = raw.trim();
  const prefix = `${provider}/`;
  while (trimmed.startsWith(prefix) && trimmed.length > prefix.length) {
    return trimmed.slice(prefix.length);
  }
  return trimmed;
}

export function canonicalLockedModelId(
  provider: string,
  rawProviderModelId: string,
): string {
  const providerId = provider.trim();
  const providerModelId = normalizeProviderModelId(providerId, rawProviderModelId);
  return `${providerId}/${providerModelId}`;
}

function normalizeLockModel(
  providerId: string,
  entry: ModelsLockModel,
): { canonicalId: string; providerModelId: string } | undefined {
  const provider = providerId.trim();
  if (provider.length === 0) return undefined;
  const explicit = entry.provider_model_id;
  const id = entry.id;
  let providerModelId: string;
  if (isNonEmptyString(explicit)) {
    providerModelId = normalizeProviderModelId(provider, explicit);
  } else if (isNonEmptyString(id)) {
    providerModelId = normalizeProviderModelId(provider, id);
  } else {
    return undefined;
  }
  if (providerModelId.length === 0) return undefined;
  return {
    canonicalId: `${provider}/${providerModelId}`,
    providerModelId,
  };
}

function collectLockModels(
  lock: ModelsLockDocument,
): NormalizedLockModel[] {
  const result: NormalizedLockModel[] = [];
  for (const [providerId, providerEntry] of Object.entries(lock.providers)) {
    const provider = providerId.trim();
    if (provider.length === 0 || !isPlainObject(providerEntry)) continue;
    const models = Array.isArray(providerEntry.models)
      ? providerEntry.models
      : [];
    for (const rawModel of models) {
      if (!isPlainObject(rawModel)) continue;
      const model = rawModel as ModelsLockModel;
      const normalized = normalizeLockModel(provider, model);
      if (normalized === undefined) continue;
      result.push({
        canonicalId: normalized.canonicalId,
        provider,
        providerModelId: normalized.providerModelId,
        model,
        providerEntry,
      });
    }
  }
  return result;
}

function providerRecords(
  providersDocument: unknown,
): Record<string, unknown> | undefined {
  if (!isPlainObject(providersDocument)) return undefined;
  const providers = providersDocument["providers"];
  return isPlainObject(providers) ? providers : undefined;
}

function providerRecord(
  providers: Record<string, unknown> | undefined,
  providerId: string,
): Record<string, unknown> | undefined {
  if (providers === undefined) return undefined;
  const entry = providers[providerId];
  return isPlainObject(entry) ? entry : undefined;
}

function providerEnabled(
  providers: Record<string, unknown> | undefined,
  providerId: string,
): boolean {
  const entry = providerRecord(providers, providerId);
  return entry?.["enabled"] === true;
}

function configuredModels(
  modelsDocument: unknown,
): Array<{ record: Record<string, unknown>; id: string; provider: string }> {
  if (!isPlainObject(modelsDocument)) return [];
  const rawModels = modelsDocument["models"];
  if (!Array.isArray(rawModels)) return [];
  const result: Array<{
    record: Record<string, unknown>;
    id: string;
    provider: string;
  }> = [];
  for (const entry of rawModels) {
    if (!isPlainObject(entry)) continue;
    const rawId = entry["id"];
    if (!isNonEmptyString(rawId)) continue;
    const id = rawId.trim();
    if (id.length === 0) continue;
    const rawProvider = entry["provider"];
    const provider = isNonEmptyString(rawProvider)
      ? rawProvider.trim()
      : id.includes("/")
        ? id.slice(0, id.indexOf("/"))
        : "";
    result.push({ record: entry, id, provider });
  }
  return result;
}

function lockFactSource(
  lockModel: ModelsLockModel | undefined,
  lockGroup: Record<string, unknown> | undefined,
  providerEntry: ModelsLockProvider | undefined,
): string {
  const groupSource = lockGroup?.["source"];
  if (isNonEmptyString(groupSource)) return groupSource.trim();
  const modelSource = lockModel?.["source"];
  if (isNonEmptyString(modelSource)) return modelSource.trim();
  const providerSource = providerEntry?.source;
  if (isNonEmptyString(providerSource)) return providerSource.trim();
  return "provider_catalog";
}

interface MergedGroup {
  group?: Record<string, unknown>;
  provenance: Record<string, ModelFactProvenance>;
}

function mergeFactGroup(
  groupName: "capabilities" | "limits" | "cost",
  configuredGroup: Record<string, unknown> | undefined,
  lockGroup: Record<string, unknown> | undefined,
  lockModel: ModelsLockModel | undefined,
  providerEntry: ModelsLockProvider | undefined,
): MergedGroup {
  const configSource = configuredGroup?.["source"];
  const configuredSource = isNonEmptyString(configSource)
    ? configSource.trim()
    : "configured";
  const isOverride = configuredSource === "override";
  const lockSource = lockFactSource(lockModel, lockGroup, providerEntry);
  const keys: string[] = [...KNOWN_GROUP_FIELDS[groupName]];
  const addExtraKeys = (group: Record<string, unknown> | undefined): void => {
    if (group === undefined) return;
    for (const key of Object.keys(group)) {
      if (key === "source" || keys.includes(key)) continue;
      keys.push(key);
    }
  };
  addExtraKeys(configuredGroup);
  addExtraKeys(lockGroup);

  const values: Record<string, unknown> = {};
  const provenance: Record<string, ModelFactProvenance> = {};
  let hasOverride = false;
  let hasLock = false;
  let hasConfigured = false;

  for (const key of keys) {
    const hasConfig =
      configuredGroup !== undefined &&
      Object.prototype.hasOwnProperty.call(configuredGroup, key) &&
      configuredGroup[key] !== undefined;
    const hasLockValue =
      lockGroup !== undefined &&
      Object.prototype.hasOwnProperty.call(lockGroup, key) &&
      lockGroup[key] !== undefined;
    if (isOverride && hasConfig) {
      values[key] = configuredGroup![key];
      provenance[key] = "override";
      hasOverride = true;
    } else if (hasLockValue) {
      values[key] = lockGroup![key];
      provenance[key] = lockSource;
      hasLock = true;
    } else if (hasConfig) {
      values[key] = configuredGroup![key];
      provenance[key] = configuredSource;
      hasConfigured = true;
    } else {
      provenance[key] = "unknown";
    }
  }

  if (Object.keys(values).length === 0) {
    return { provenance };
  }
  const primarySource = hasOverride
    ? "override"
    : hasLock
      ? lockSource
      : hasConfigured
        ? configuredSource
        : "unknown";
  values["source"] = primarySource;
  return { group: values, provenance };
}

function copyStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item);
}

function observationRuntime(
  lockProvider: ModelsLockProvider | undefined,
  provider: string,
  configured: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  const observations = lockProvider?.observations;
  if (!isPlainObject(observations) || configured === undefined) return undefined;
  const explicit = configured["provider_model_id"];
  const rawId = isNonEmptyString(explicit)
    ? explicit
    : isNonEmptyString(configured["id"])
      ? configured["id"]
      : undefined;
  if (!isNonEmptyString(rawId)) return undefined;
  const target = normalizeProviderModelId(provider, rawId);
  if (target.length === 0) return undefined;
  for (const [key, value] of Object.entries(observations)) {
    if (!isPlainObject(value)) continue;
    if (normalizeProviderModelId(provider, key) !== target) continue;
    const runtime = value["runtime"];
    if (isPlainObject(runtime)) return { ...runtime };
  }
  return undefined;
}

function buildResolvedModel(params: {
  id: string;
  provider: string;
  configured?: Record<string, unknown>;
  lockModel?: NormalizedLockModel;
  lockProviderEntry?: ModelsLockProvider;
  providers: Record<string, unknown> | undefined;
  origin: ResolvedModelOrigin;
}): ResolvedModel {
  const { id, provider, configured, lockModel, providers, origin } = params;
  const lockEntry = lockModel?.model;
  const lockProvider = lockModel?.providerEntry ?? params.lockProviderEntry;
  const providerConfig = providerRecord(providers, provider);
  const fallbackLockSource = lockFactSource(
    lockEntry,
    undefined,
    lockProvider,
  );

  const configuredProviderModelId = configured?.["provider_model_id"];
  let providerModelId: string;
  let providerModelIdProvenance: ModelFactProvenance;
  if (isNonEmptyString(configuredProviderModelId)) {
    providerModelId = normalizeProviderModelId(
      provider,
      configuredProviderModelId,
    );
    providerModelIdProvenance = "configured";
  } else if (lockModel !== undefined) {
    providerModelId = lockModel.providerModelId;
    providerModelIdProvenance = "discovered";
  } else if (provider.length > 0 && id.startsWith(`${provider}/`)) {
    providerModelId = normalizeProviderModelId(provider, id);
    providerModelIdProvenance = "derived";
  } else {
    providerModelId = id;
    providerModelIdProvenance = "derived";
  }

  const provenance: ResolvedModelProvenance = {
    id: configured !== undefined ? "configured" : "discovered",
    provider: configured !== undefined ? "configured" : "discovered",
    provider_model_id: providerModelIdProvenance,
    display_name: "unknown",
    tier_hint: "unknown",
    locality: "unknown",
    data_class: "unknown",
    profile: "unknown",
    compaction: "unknown",
    fallbacks: "unknown",
    status: "unknown",
    capabilities: {},
    limits: {},
    cost: {},
  };

  const result: ResolvedModel = {
    id,
    provider,
    provider_model_id: providerModelId,
    origin,
    inConfig: configured !== undefined,
    inLock: lockModel !== undefined,
    provenance,
  };

  const configuredDisplayName = configured?.["display_name"];
  const lockDisplayName = lockEntry?.["display_name"];
  if (isNonEmptyString(configuredDisplayName)) {
    result.display_name = configuredDisplayName.trim();
    provenance.display_name = "configured";
  } else if (isNonEmptyString(lockDisplayName)) {
    result.display_name = lockDisplayName.trim();
    provenance.display_name = fallbackLockSource;
  } else if (origin === "discovered") {
    result.display_name = providerModelId;
    provenance.display_name = "provider_model_id";
  }

  const configuredTier = configured?.["tier_hint"];
  if (isNonEmptyString(configuredTier)) {
    result.tier_hint = configuredTier.trim();
    provenance.tier_hint = "configured";
  }

  for (const field of ["locality", "data_class"] as const) {
    const configuredValue = configured?.[field];
    const providerValue = providerConfig?.[field];
    const lockValue = lockEntry?.[field];
    if (isNonEmptyString(configuredValue)) {
      result[field] = configuredValue.trim();
      provenance[field] = "configured";
    } else if (isNonEmptyString(providerValue)) {
      result[field] = providerValue.trim();
      provenance[field] = "provider_policy";
    } else if (isNonEmptyString(lockValue)) {
      result[field] = lockValue.trim();
      provenance[field] = fallbackLockSource;
    }
  }

  const configuredProfile = configured?.["profile"];
  if (isNonEmptyString(configuredProfile)) {
    result.profile = configuredProfile.trim();
    provenance.profile = "configured";
  }

  const configuredCompaction = configured?.["compaction"];
  if (isNonEmptyString(configuredCompaction)) {
    result.compaction = configuredCompaction.trim();
    provenance.compaction = "configured";
  }

  const configuredFallbacks = copyStringArray(configured?.["fallbacks"]);
  if (configuredFallbacks !== undefined) {
    result.fallbacks = configuredFallbacks;
    provenance.fallbacks = "configured";
  }

  const configuredStatus = configured?.["status"];
  const lockStatus = lockEntry?.["status"];
  if (isNonEmptyString(configuredStatus)) {
    result.status = configuredStatus.trim();
    provenance.status = "configured";
  } else if (isNonEmptyString(lockStatus)) {
    result.status = lockStatus.trim();
    provenance.status = fallbackLockSource;
  }

  const lockRuntime = lockEntry?.["runtime"];
  if (isPlainObject(lockRuntime)) {
    result.runtime = { ...lockRuntime };
  } else {
    const observedRuntime = observationRuntime(lockProvider, provider, configured);
    if (observedRuntime !== undefined) result.runtime = observedRuntime;
  }

  for (const groupName of [
    "capabilities",
    "limits",
    "cost",
  ] as const) {
    const configuredGroupRaw = configured?.[groupName];
    const configuredGroup = isPlainObject(configuredGroupRaw)
      ? configuredGroupRaw
      : undefined;
    const lockGroupRaw = lockEntry?.[groupName];
    const lockGroup = isPlainObject(lockGroupRaw)
      ? lockGroupRaw
      : undefined;
    const merged = mergeFactGroup(
      groupName,
      configuredGroup,
      lockGroup,
      lockEntry,
      lockProvider,
    );
    provenance[groupName] = merged.provenance;
    if (merged.group !== undefined) {
      result[groupName] = merged.group;
    }
  }

  return result;
}

export function resolveModelsCatalog(
  input: ResolveModelsInput,
): ResolvedModelsResult {
  const providers = providerRecords(input.providersDocument);
  const configured = configuredModels(input.modelsDocument);
  const lock = input.lock ?? undefined;

  const enabledLockModels = new Map<string, NormalizedLockModel>();
  if (lock !== undefined) {
    for (const lockModel of collectLockModels(lock)) {
      if (!providerEnabled(providers, lockModel.provider)) continue;
      if (!enabledLockModels.has(lockModel.canonicalId)) {
        enabledLockModels.set(lockModel.canonicalId, lockModel);
      }
    }
  }

  const models: ResolvedModel[] = [];
  const seenConfigured = new Set<string>();
  const matchedLockIds = new Set<string>();

  for (const entry of configured) {
    if (seenConfigured.has(entry.id)) continue;
    seenConfigured.add(entry.id);
    let lockModel = enabledLockModels.get(entry.id);
    if (lockModel === undefined) {
      const rawProviderModelId = entry.record["provider_model_id"];
      if (isNonEmptyString(rawProviderModelId) && entry.provider.length > 0) {
        const canonical = canonicalLockedModelId(
          entry.provider,
          rawProviderModelId,
        );
        lockModel = enabledLockModels.get(canonical);
      }
    }
    if (lockModel !== undefined) {
      matchedLockIds.add(lockModel.canonicalId);
    }
    const origin: ResolvedModelOrigin =
      lockModel !== undefined ? "merged" : "configured";
    const providerKey = entry.provider.trim();
    const lockProviderEntry =
      lock !== undefined && providerKey.length > 0
        ? lock.providers[providerKey]
        : undefined;
    models.push(
      buildResolvedModel({
        id: entry.id,
        provider: entry.provider,
        configured: entry.record,
        ...(lockModel !== undefined ? { lockModel } : {}),
        ...(lockProviderEntry !== undefined ? { lockProviderEntry } : {}),
        providers,
        origin,
      }),
    );
  }

  const discoveredOnly: NormalizedLockModel[] = [];
  for (const [canonicalId, lockModel] of enabledLockModels) {
    if (seenConfigured.has(canonicalId)) continue;
    if (matchedLockIds.has(canonicalId)) continue;
    discoveredOnly.push(lockModel);
  }
  discoveredOnly.sort((left, right) =>
    left.canonicalId < right.canonicalId
      ? -1
      : left.canonicalId > right.canonicalId
        ? 1
        : 0,
  );

  for (const lockModel of discoveredOnly) {
    models.push(
      buildResolvedModel({
        id: lockModel.canonicalId,
        provider: lockModel.provider,
        lockModel,
        providers,
        origin: "discovered",
      }),
    );
  }

  const lockModelIds = [...enabledLockModels.keys()];
  const result: ResolvedModelsResult = { models, lockModelIds };
  if (lock !== undefined) {
    const providerStatuses: Record<string, ResolvedProviderStatus> = {};
    for (const [providerId, providerEntry] of Object.entries(lock.providers)) {
      const provider = providerId.trim();
      if (provider.length === 0) continue;
      const packageModels = collectLockModels({
        version: MODELS_LOCK_VERSION,
        providers: { [provider]: providerEntry },
      });
      const status: ResolvedProviderStatus = {
        enabled: providerEnabled(providers, provider),
        model_count: packageModels.length,
        model_ids: packageModels.map((entry) => entry.canonicalId),
      };
      if (isNonEmptyString(providerEntry.status)) {
        status.status = providerEntry.status.trim();
      }
      if (isNonEmptyString(providerEntry.source)) {
        status.source = providerEntry.source.trim();
      }
      if (isNonEmptyString(providerEntry.fetched_at)) {
        status.fetched_at = providerEntry.fetched_at.trim();
      }
      if (isNonEmptyString(providerEntry.error)) {
        status.error = providerEntry.error.trim();
      }
      if (Array.isArray(providerEntry.errors) && providerEntry.errors.length > 0) {
        status.errors = providerEntry.errors.filter(
          (item): item is string => typeof item === "string",
        );
      }
      providerStatuses[provider] = status;
    }
    result.providers = providerStatuses;
  }
  return result;
}

export function resolveModels(
  input: ResolveModelsInput,
): ResolvedModelsResult {
  return resolveModelsCatalog(input);
}

export function lockDiscoveredModelIds(
  lock: ModelsLockDocument | undefined,
  providersDocument: unknown,
): string[] {
  if (lock === undefined) return [];
  const providers = providerRecords(providersDocument);
  const ids = new Set<string>();
  for (const lockModel of collectLockModels(lock)) {
    if (!providerEnabled(providers, lockModel.provider)) continue;
    ids.add(lockModel.canonicalId);
  }
  return [...ids];
}
