import * as path from "node:path";
import {
  readConfigDocument,
  setModel,
  setProfile,
  setProviderEnabled,
  type MutationResult,
  type MutationWarning,
  type SetModelInput,
  type SetProfileInput,
  type SetProviderEnabledInput,
} from "../management";
import {
  refreshModels as defaultRefreshModels,
  type RefreshModelsResult,
} from "../model-discovery";
import {
  readModelsLock,
  resolveModelsCatalog,
  type ModelsLockProvider,
  type ModelsLockState,
  type ResolvedModel,
  type ResolvedModelOrigin,
  type ResolvedProviderStatus,
} from "../models-lock";
import {
  HARNESS_PROFILE_IDS,
  isHarnessProfileId,
  type HarnessProfileId,
} from "../profiles";
import {
  loadCompactionProfileOptions,
  validateCoreDir,
  type CoreValidationResult,
} from "../validation";
import { bodyRowsFor, renderFrame, wrapToWidth, type LineStyle, type RenderLine } from "./renderer";

export type ConfigTuiRefreshModels = (options: {
  coreDir: string;
}) => Promise<RefreshModelsResult> | RefreshModelsResult;

export interface CreateConfigTuiOptions {
  coreDir: string;
  refreshModels?: ConfigTuiRefreshModels | undefined;
}

export interface ConfigTuiRenderOptions {
  columns?: number | undefined;
  rows?: number | undefined;
}

export interface ConfigTuiApp {
  handleKey(key: string): void;
  render(options?: ConfigTuiRenderOptions): string;
  shouldExit(): boolean;
  onUpdate(listener: () => void): () => void;
}

type Screen =
  | "error"
  | "home"
  | "roles"
  | "compaction-picker"
  | "fallbacks-checklist"
  | "models"
  | "model-edit"
  | "model-detail"
  | "refresh-confirm"
  | "profiles"
  | "profile-edit"
  | "profile-model-picker"
  | "providers"
  | "provider-edit"
  | "preview"
  | "validate";

interface RoleEntry {
  id: string;
  tier: string;
  active: boolean;
  modelRef: string;
  purpose: string;
}

interface ModelEntry {
  id: string;
  provider: string;
  providerModelId: string;
  displayName: string;
  tierHint: string;
  locality: string;
  dataClass: string;
  compaction: string;
  fallbacks: string[];
  status: string;
  profile: string;
  origin: ResolvedModelOrigin;
  inConfig: boolean;
  inLock: boolean;
  resolved: ResolvedModel;
}

interface ProfileEntry {
  id: HarnessProfileId;
  models: Record<string, string>;
  addendum: string;
  defined: boolean;
}

interface ProviderEntry {
  id: string;
  enabled: boolean;
  locality: string;
  dataClass: string;
  status: string;
  cacheStatus: string;
  cacheSource: string;
  fetchedAt: string;
  lastAttemptAt: string;
  errors: string[];
  observations: string;
  modelCount: number;
  cloud: boolean;
}

interface LoadedData {
  roles: RoleEntry[];
  models: ModelEntry[];
  providers: ProviderEntry[];
  profiles: ProfileEntry[];
  activeProfile: string;
  lockState: ModelsLockState;
}

type PendingPreview =
  | {
      kind: "model";
      file: string;
      beforeSha256: string;
      diff: string;
      warnings: MutationWarning[];
      listScreen: "models";
      editScreen: "model-edit";
      targetId: string;
      input: SetModelInput;
    }
  | {
      kind: "provider";
      file: string;
      beforeSha256: string;
      diff: string;
      warnings: MutationWarning[];
      listScreen: "providers";
      editScreen: "provider-edit";
      targetId: string;
      input: SetProviderEnabledInput;
    }
  | {
      kind: "profile";
      file: string;
      beforeSha256: string;
      diff: string;
      warnings: MutationWarning[];
      listScreen: "profiles";
      editScreen: "profile-edit";
      targetId: HarnessProfileId;
      input: SetProfileInput;
    };

interface ModelStaged {
  compaction: string;
  fallbacks: string[];
}

interface ProviderStaged {
  enabled: boolean;
}

interface ProfileStaged {
  active: HarnessProfileId;
  models: Record<string, string>;
}

const HOME_MENU = ["roles", "models", "profiles", "providers", "validate"] as const;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown, fallback = ""): string {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return fallback;
  return String(value);
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function arraysEqual(left: readonly string[], right: readonly string[]): boolean {
  return (
    left.length === right.length &&
    left.every((entry, index) => entry === right[index])
  );
}

function sanitizeDisplayText(value: string, maxLength = 240): string {
  const collapsed = value
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (collapsed.length <= maxLength) return collapsed;
  return `${collapsed.slice(0, Math.max(0, maxLength - 3))}...`;
}

function missingLockState(coreDir: string): ModelsLockState {
  return {
    status: "missing",
    path: path.join(coreDir, "models.lock"),
    info: "models.lock not present (using models.yaml only)",
    exists: false,
    valid: false,
    stale: false,
  };
}

function safeReadModelsLock(coreDir: string): ModelsLockState {
  try {
    return readModelsLock(coreDir);
  } catch (error) {
    const detail = sanitizeDisplayText(messageOf(error));
    return {
      status: "unreadable",
      path: path.join(coreDir, "models.lock"),
      info: `models.lock unreadable (ignored): ${detail}`,
      exists: true,
      valid: false,
      stale: false,
      error: detail,
    };
  }
}

function providerCacheStatus(
  enabled: boolean,
  lockProvider: ModelsLockProvider | undefined,
  resolvedProvider: ResolvedProviderStatus | undefined,
): string {
  if (!enabled) return "skipped";
  const rawStatus = lockProvider?.status ?? resolvedProvider?.status;
  if (typeof rawStatus === "string" && rawStatus.trim().length > 0) {
    return rawStatus.trim();
  }
  return "unknown";
}

function providerErrors(
  enabled: boolean,
  status: string,
  lockProvider: ModelsLockProvider | undefined,
  resolvedProvider: ResolvedProviderStatus | undefined,
): string[] {
  if (!enabled || status === "skipped") return [];
  const collected: string[] = [];
  const add = (value: unknown): void => {
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (trimmed.length === 0) return;
    const sanitized = sanitizeDisplayText(trimmed, 240);
    if (sanitized.length > 0 && !collected.includes(sanitized)) {
      collected.push(sanitized);
    }
  };
  if (lockProvider !== undefined) {
    add(lockProvider.error);
    if (Array.isArray(lockProvider.errors)) {
      for (const entry of lockProvider.errors) add(entry);
    }
  }
  if (resolvedProvider !== undefined) {
    add(resolvedProvider.error);
    if (Array.isArray(resolvedProvider.errors)) {
      for (const entry of resolvedProvider.errors) add(entry);
    }
  }
  return collected;
}

function summarizeObservations(observations: unknown): string {
  if (!isPlainObject(observations)) return "";
  const entries = Object.entries(observations);
  if (entries.length === 0) return "";
  try {
    return sanitizeDisplayText(JSON.stringify(observations), 240);
  } catch {
    return `${entries.length} entries`;
  }
}

function isCloudProvider(id: string, locality: string): boolean {
  return (
    locality.trim().toLowerCase() === "cloud" ||
    id === "opencode-go" ||
    id === "deepseek"
  );
}

function modelOriginMarker(model: {
  inConfig: boolean;
  inLock: boolean;
}): string {
  if (model.inConfig && model.inLock) return "[override+discovered]";
  if (model.inConfig) return "[override]";
  if (model.inLock) return "[discovered]";
  return "[unknown]";
}

function formatFactValue(value: unknown): string {
  if (typeof value === "string") return sanitizeDisplayText(value, 120);
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (value === null) return "null";
  if (value === undefined) return "unknown";
  try {
    return sanitizeDisplayText(JSON.stringify(value), 120);
  } catch {
    return "unknown";
  }
}

function formatFactGroup(group: unknown): string {
  if (!isPlainObject(group)) return "unknown";
  const keys = Object.keys(group).filter((key) => key !== "source");
  if (keys.length === 0) return "unknown";
  const parts = keys.map(
    (key) => `${key}=${formatFactValue(group[key])}`,
  );
  const source =
    typeof group["source"] === "string" && group["source"].trim().length > 0
      ? ` (source=${sanitizeDisplayText(group["source"], 60)})`
      : "";
  return `${parts.join(", ")}${source}`;
}

function formatRuntime(runtime: unknown): string {
  if (!isPlainObject(runtime)) return "unknown";
  const keys = Object.keys(runtime);
  if (keys.length === 0) return "unknown";
  return keys
    .map((key) => `${key}=${formatFactValue(runtime[key])}`)
    .join(", ");
}

function normalizeKey(key: string): string {
  if (key.startsWith("char:")) return key;
  if (key.length === 1) return `char:${key}`;
  return key;
}

function isUp(key: string): boolean {
  return key === "UP" || key === "char:k";
}

function isDown(key: string): boolean {
  return key === "DOWN" || key === "char:j";
}

function profileCompactionOptions(coreDir: string): string[] {
  return loadCompactionProfileOptions(coreDir) ?? [];
}

export function compactionOptions(
  coreDir: string,
  models: readonly { compaction: string }[],
  current?: string,
): string[] {
  const options: string[] = ["unprofiled"];
  const add = (value: string): void => {
    if (value.length === 0 || options.includes(value)) return;
    options.push(value);
  };
  for (const option of profileCompactionOptions(coreDir)) add(option);
  for (const model of models) add(model.compaction);
  if (current !== undefined) add(current);
  return options;
}

function derivedLocalProfileNames(
  modelsById: readonly ModelEntry[],
  effectiveModels: ReadonlyMap<string, string>,
): string[] {
  const names: string[] = [];
  for (const modelRef of effectiveModels.values()) {
    const model = modelsById.find((entry) => entry.id === modelRef);
    const profile = model?.profile.trim() ?? "";
    if (profile.length > 0 && !names.includes(profile)) names.push(profile);
  }
  return names;
}

function derivedLocalProfileLabel(names: readonly string[]): string {
  if (names.length === 0) return "(none)";
  if (names.length === 1) return names[0]!;
  return `mixed: ${names.join(", ")}`;
}

function readLoadedData(coreDir: string): LoadedData {
  const rolesDoc = readConfigDocument(coreDir, "roles.yaml").document;
  const modelsDoc = readConfigDocument(coreDir, "models.yaml").document;
  const providersDoc = readConfigDocument(coreDir, "providers.yaml").document;
  const profilesDoc = readConfigDocument(coreDir, "profiles.yaml").document;
  const lockState = safeReadModelsLock(coreDir);
  const resolved = resolveModelsCatalog({
    modelsDocument: modelsDoc,
    providersDocument: providersDoc,
    ...(lockState.lock !== undefined ? { lock: lockState.lock } : {}),
  });

  const rawRoles =
    isPlainObject(rolesDoc) && Array.isArray(rolesDoc["roles"])
      ? rolesDoc["roles"]
      : [];
  const roles: RoleEntry[] = rawRoles.map((entry, index) => {
    const record = isPlainObject(entry) ? entry : {};
    return {
      id: stringValue(record["id"], `roles[${index}]`),
      tier: stringValue(record["tier"]),
      active: record["active"] === true,
      modelRef: stringValue(record["model_ref"]),
      purpose: stringValue(record["purpose"]),
    };
  });

  const models: ModelEntry[] = resolved.models.map((resolvedModel) => ({
    id: resolvedModel.id,
    provider: resolvedModel.provider,
    providerModelId: resolvedModel.provider_model_id,
    displayName: resolvedModel.display_name ?? "",
    tierHint: resolvedModel.tier_hint ?? "",
    locality: resolvedModel.locality ?? "",
    dataClass: resolvedModel.data_class ?? "",
    compaction: resolvedModel.compaction ?? "",
    fallbacks:
      resolvedModel.fallbacks !== undefined
        ? resolvedModel.fallbacks.filter(
            (item): item is string => typeof item === "string",
          )
        : [],
    status: resolvedModel.status ?? "",
    profile: resolvedModel.profile ?? "",
    origin: resolvedModel.origin,
    inConfig: resolvedModel.inConfig,
    inLock: resolvedModel.inLock,
    resolved: resolvedModel,
  }));

  const rawProviders =
    isPlainObject(providersDoc) && isPlainObject(providersDoc["providers"])
      ? providersDoc["providers"]
      : {};
  const providers: ProviderEntry[] = Object.entries(rawProviders).map(
    ([id, value]) => {
      const record = isPlainObject(value) ? value : {};
      const enabled = record["enabled"] === true;
      const locality = stringValue(record["locality"]);
      const dataClass = stringValue(record["data_class"]);
      const configStatus = stringValue(record["status"]);
      const lockProvider = lockState.lock?.providers[id];
      const resolvedProvider = resolved.providers?.[id];
      const cacheStatus = providerCacheStatus(
        enabled,
        lockProvider,
        resolvedProvider,
      );
      const errors = providerErrors(
        enabled,
        cacheStatus,
        lockProvider,
        resolvedProvider,
      );
      const fetchedAtRaw =
        lockProvider?.fetched_at ?? resolvedProvider?.fetched_at ?? "";
      const lastAttemptRaw = lockProvider?.last_attempt_at ?? "";
      const sourceRaw =
        lockProvider?.source ?? resolvedProvider?.source ?? "";
      const modelCount =
        resolvedProvider?.model_count ??
        (Array.isArray(lockProvider?.models) ? lockProvider.models.length : 0);
      return {
        id,
        enabled,
        locality,
        dataClass,
        status: configStatus,
        cacheStatus,
        cacheSource: sourceRaw.trim(),
        fetchedAt: fetchedAtRaw.trim(),
        lastAttemptAt: lastAttemptRaw.trim(),
        errors,
        observations: summarizeObservations(lockProvider?.observations),
        modelCount,
        cloud: isCloudProvider(id, locality),
      };
    },
  );

  const rawProfiles =
    isPlainObject(profilesDoc) && isPlainObject(profilesDoc["profiles"])
      ? profilesDoc["profiles"]
      : {};
  const activeProfile = isPlainObject(profilesDoc)
    ? stringValue(profilesDoc["active"])
    : "";
  const profiles: ProfileEntry[] = HARNESS_PROFILE_IDS.map((profileId) => {
    const rawEntry = rawProfiles[profileId];
    const record = isPlainObject(rawEntry) ? rawEntry : {};
    const rawModels = isPlainObject(record["models"]) ? record["models"] : {};
    const models: Record<string, string> = {};
    for (const [roleId, value] of Object.entries(rawModels)) {
      if (typeof value === "string") models[roleId] = value;
    }
    return {
      id: profileId,
      models,
      addendum: stringValue(record["orchestrator_prompt_addendum"]),
      defined:
        Object.prototype.hasOwnProperty.call(rawProfiles, profileId) &&
        isPlainObject(rawEntry),
    };
  });

  return { roles, models, providers, profiles, activeProfile, lockState };
}

function validationSummary(result: CoreValidationResult): string {
  if (result.ok) {
    return `Validation: ok (${result.findings.length} findings)`;
  }
  const errors = result.findings.filter(
    (finding) => finding.severity === "error",
  ).length;
  const errorLabel = `${errors} error${errors === 1 ? "" : "s"}`;
  return `Validation: errors (${errorLabel}, ${result.findings.length} findings)`;
}

function rowLine(selected: boolean, text: string): RenderLine {
  const line: RenderLine = { text: `${selected ? "> " : "  "}${text}` };
  if (selected) line.style = "selected";
  return line;
}

function styledLine(text: string, style: LineStyle): RenderLine {
  return { text, style };
}

interface ListGroup {
  lines: string[];
  selected: boolean;
}

function buildListGroups(
  entries: readonly string[],
  selectedIndex: number,
  columns: number,
): ListGroup[] {
  const innerWidth = Math.max(1, columns - 2);
  return entries.map((entry, index) => {
    const selected = index === selectedIndex;
    const wrapped = wrapToWidth(entry, innerWidth);
    const lines = wrapped.map(
      (line, lineIndex) => `${lineIndex === 0 ? (selected ? "> " : "  ") : "  "}${line}`,
    );
    return { lines, selected };
  });
}

function visibleListLines(
  groups: readonly ListGroup[],
  available: number,
): RenderLine[] {
  if (available <= 0) return [];
  const flattened: RenderLine[] = [];
  let selectedStart = 0;
  let selectedEnd = 0;
  groups.forEach((group, groupIndex) => {
    if (group.selected) selectedStart = flattened.length;
    for (const text of group.lines) {
      const line: RenderLine = { text };
      if (group.selected) line.style = "selected";
      flattened.push(line);
    }
    if (group.selected) selectedEnd = flattened.length;
  });

  if (flattened.length === 0) return [];
  if (flattened.length <= available) return flattened;

  const selectedHeight = selectedEnd - selectedStart;
  let start = 0;
  if (selectedHeight >= available) {
    start = selectedStart;
  } else if (selectedEnd > available) {
    start = selectedEnd - available;
  }
  start = clamp(start, 0, Math.max(0, flattened.length - available));
  return flattened.slice(start, start + available);
}

function windowLines(
  lines: readonly RenderLine[],
  selectedIndex: number,
  available: number,
): RenderLine[] {
  if (available <= 0) return [];
  if (lines.length <= available) return lines.slice();
  const selected = clamp(selectedIndex, 0, lines.length - 1);
  let start = 0;
  if (selected >= available) {
    start = selected - available + 1;
  }
  start = clamp(start, 0, lines.length - available);
  return lines.slice(start, start + available);
}

export function createConfigTui(options: CreateConfigTuiOptions): ConfigTuiApp {
  const { coreDir } = options;
  const refreshModelsImpl =
    options.refreshModels ??
    ((request: { coreDir: string }) => defaultRefreshModels(request));
  const updateListeners = new Set<() => void>();

  let data: LoadedData = {
    roles: [],
    models: [],
    providers: [],
    profiles: [],
    activeProfile: "",
    lockState: missingLockState(coreDir),
  };
  let validation: CoreValidationResult = validateCoreDir(coreDir);
  let loadError: string | null = null;
  let screen: Screen = "home";
  let exited = false;
  let status = "";
  let statusError = false;
  let lastColumns = 80;
  let lastRows = 24;

  let homeIndex = 0;
  let rolesIndex = 0;
  let modelsIndex = 0;
  let providersIndex = 0;

  let selectedModelId: string | null = null;
  let modelStaged: ModelStaged | null = null;
  let modelEditRow = 0;
  let modelDetailScroll = 0;
  let modelDetailMaxScroll = 0;
  let compactionPickerOptions: string[] = [];
  let compactionPickerIndex = 0;
  let fallbackChecklistIds: string[] = [];
  let fallbackChecklistSelected: string[] = [];
  let fallbackChecklistIndex = 0;

  let selectedProviderId: string | null = null;
  let providerStaged: ProviderStaged | null = null;
  let providerEditRow = 0;

  let profilesIndex = 0;
  let selectedProfileId: HarnessProfileId | null = null;
  let profileStaged: ProfileStaged | null = null;
  let profileEditRow = 0;
  let profileModelRoleId: string | null = null;
  let profileModelPickerIds: string[] = [];
  let profileModelPickerIndex = 0;

  let pendingPreview: PendingPreview | null = null;
  let previewScroll = 0;
  let previewMaxScroll = 0;

  let validateResult: CoreValidationResult | null = null;
  let validateScroll = 0;
  let validateMaxScroll = 0;
  let validateReturnScreen: "home" | "error" = "home";

  let refreshPending = false;
  let refreshToken = 0;
  let refreshReturnScreen: "models" | "providers" = "models";

  function clearStatus(): void {
    status = "";
    statusError = false;
  }

  function setStatus(message: string, isError = false): void {
    status = message;
    statusError = isError;
  }

  function notifyUpdate(): void {
    for (const listener of [...updateListeners]) {
      try {
        listener();
      } catch {
        // Update listeners must not break TUI state transitions.
      }
    }
  }

  function findModel(id: string | null): ModelEntry | undefined {
    if (id === null) return undefined;
    return data.models.find((entry) => entry.id === id);
  }

  function findProvider(id: string | null): ProviderEntry | undefined {
    if (id === null) return undefined;
    return data.providers.find((entry) => entry.id === id);
  }

  function findProfile(id: HarnessProfileId | null): ProfileEntry | undefined {
    if (id === null) return undefined;
    return data.profiles.find((entry) => entry.id === id);
  }

  function effectiveProfileModels(
    profile: ProfileEntry,
    overrides?: Record<string, string>,
  ): Map<string, string> {
    const effective = new Map<string, string>();
    for (const role of data.roles) {
      const value =
        overrides !== undefined && Object.prototype.hasOwnProperty.call(overrides, role.id)
          ? overrides[role.id]!
          : profile.models[role.id] ?? role.modelRef;
      effective.set(role.id, value);
    }
    return effective;
  }

  function activeProfileView(): {
    label: string;
    effective: Map<string, string> | null;
  } {
    const raw = data.activeProfile;
    if (raw.length === 0) {
      return { label: "unknown", effective: null };
    }
    if (isHarnessProfileId(raw)) {
      const profile = findProfile(raw);
      if (profile !== undefined && profile.defined) {
        return { label: raw, effective: effectiveProfileModels(profile) };
      }
    }
    return { label: `${raw} (unknown)`, effective: null };
  }

  function resetModelSelectorState(): void {
    compactionPickerOptions = [];
    compactionPickerIndex = 0;
    fallbackChecklistIds = [];
    fallbackChecklistSelected = [];
    fallbackChecklistIndex = 0;
  }

  function initialize(): void {
    try {
      data = readLoadedData(coreDir);
      validation = validateCoreDir(coreDir);
      loadError = null;
      screen = "home";
    } catch (error) {
      loadError = messageOf(error);
      screen = "error";
    }
  }

  initialize();

  function reloadData(): string | null {
    try {
      data = readLoadedData(coreDir);
      validation = validateCoreDir(coreDir);
      loadError = null;
      return null;
    } catch (error) {
      return messageOf(error);
    }
  }

  function openRolesScreen(): void {
    screen = "roles";
    rolesIndex = clamp(rolesIndex, 0, Math.max(0, data.roles.length - 1));
    clearStatus();
  }

  function openModelsScreen(): void {
    screen = "models";
    modelsIndex = clamp(modelsIndex, 0, data.models.length);
    clearStatus();
  }

  function openProfilesScreen(): void {
    screen = "profiles";
    profilesIndex = clamp(
      profilesIndex,
      0,
      Math.max(0, data.profiles.length - 1),
    );
    clearStatus();
  }

  function openProvidersScreen(): void {
    screen = "providers";
    providersIndex = clamp(providersIndex, 0, data.providers.length);
    clearStatus();
  }

  function openValidateScreen(
    returnScreen: "home" | "error" = "home",
  ): void {
    validateReturnScreen = returnScreen;
    validateResult = validateCoreDir(coreDir);
    validation = validateResult;
    validateScroll = 0;
    validateMaxScroll = 0;
    screen = "validate";
    clearStatus();
  }

  function openModelEdit(model: ModelEntry): void {
    selectedModelId = model.id;
    modelStaged = {
      compaction: model.compaction,
      fallbacks: [...model.fallbacks],
    };
    modelEditRow = 0;
    resetModelSelectorState();
    screen = "model-edit";
    clearStatus();
  }

  function openFallbacksChecklist(): void {
    if (modelStaged === null || selectedModelId === null) return;
    const known = new Set(data.models.map((entry) => entry.id));
    fallbackChecklistIds = data.models
      .map((entry) => entry.id)
      .filter((id) => id !== selectedModelId);
    const selected: string[] = [];
    for (const id of modelStaged.fallbacks) {
      if (id === selectedModelId) continue;
      if (!known.has(id)) continue;
      if (selected.includes(id)) continue;
      selected.push(id);
    }
    fallbackChecklistSelected = selected;
    fallbackChecklistIndex = 0;
    screen = "fallbacks-checklist";
    clearStatus();
  }

  function openProfileEdit(profile: ProfileEntry): void {
    selectedProfileId = profile.id;
    const models: Record<string, string> = {};
    for (const role of data.roles) {
      models[role.id] = profile.models[role.id] ?? role.modelRef;
    }
    const active = isHarnessProfileId(data.activeProfile)
      ? data.activeProfile
      : profile.id;
    profileStaged = { active, models };
    profileEditRow = 0;
    profileModelRoleId = null;
    profileModelPickerIds = [];
    profileModelPickerIndex = 0;
    screen = "profile-edit";
    clearStatus();
  }

  function openProfileModelPicker(roleId: string): void {
    if (profileStaged === null) return;
    profileModelRoleId = roleId;
    profileModelPickerIds = data.models.map((entry) => entry.id);
    const current = profileStaged.models[roleId] ?? "";
    const currentIndex = profileModelPickerIds.indexOf(current);
    profileModelPickerIndex = currentIndex >= 0 ? currentIndex : 0;
    screen = "profile-model-picker";
    clearStatus();
  }

  function openProviderEdit(provider: ProviderEntry): void {
    selectedProviderId = provider.id;
    providerStaged = { enabled: provider.enabled };
    providerEditRow = 0;
    screen = "provider-edit";
    clearStatus();
  }

  function openModelDetail(model: ModelEntry): void {
    selectedModelId = model.id;
    modelDetailScroll = 0;
    modelDetailMaxScroll = 0;
    screen = "model-detail";
    clearStatus();
  }

  function openRefreshConfirm(returnScreen: "models" | "providers"): void {
    refreshReturnScreen = returnScreen;
    screen = "refresh-confirm";
    clearStatus();
  }

  function isValidRefreshResult(value: unknown): value is RefreshModelsResult {
    return isPlainObject(value) && isPlainObject(value["providers"]);
  }

  function refreshCloudErrorTexts(
    result: RefreshModelsResult,
    providers: readonly ProviderEntry[],
  ): string[] {
    const rawProviders = isPlainObject(result.providers) ? result.providers : {};
    const texts: string[] = [];
    for (const [id, raw] of Object.entries(rawProviders)) {
      if (!isPlainObject(raw)) continue;
      if (raw["enabled"] === false) continue;
      const statusRaw = raw["status"];
      const status =
        typeof statusRaw === "string" && statusRaw.trim().length > 0
          ? statusRaw.trim()
          : "unknown";
      if (status === "skipped") continue;
      const errors: string[] = [];
      const add = (value: unknown): void => {
        if (typeof value !== "string") return;
        const trimmed = value.trim();
        if (trimmed.length > 0) errors.push(trimmed);
      };
      add(raw["error"]);
      if (Array.isArray(raw["errors"])) {
        for (const entry of raw["errors"]) add(entry);
      }
      const failed =
        status === "error" || status === "partial" || errors.length > 0;
      if (!failed) continue;
      const configuredProvider = providers.find((entry) => entry.id === id);
      const cloud =
        configuredProvider?.cloud === true ||
        id === "opencode-go" ||
        id === "deepseek";
      if (!cloud) continue;
      const detail =
        errors.length > 0 ? errors.join("; ") : `discovery_status=${status}`;
      const sanitized = sanitizeDisplayText(detail, 180);
      if (!texts.includes(`${id}: ${sanitized}`)) {
        texts.push(`${id}: ${sanitized}`);
      }
    }
    return texts;
  }

  function refreshCounts(result: RefreshModelsResult): {
    ok: number;
    partial: number;
    error: number;
    skipped: number;
    models: number;
    errors: number;
  } {
    const rawCounts: Record<string, unknown> = isPlainObject(result.counts)
      ? result.counts
      : {};
    const rawProviders = isPlainObject(result.providers)
      ? result.providers
      : {};
    const derived = {
      ok: 0,
      partial: 0,
      error: 0,
      skipped: 0,
      models: 0,
      errors: 0,
    };
    for (const raw of Object.values(rawProviders)) {
      if (!isPlainObject(raw)) continue;
      const status = typeof raw["status"] === "string" ? raw["status"].trim() : "";
      if (status === "ok") derived.ok += 1;
      else if (status === "partial") derived.partial += 1;
      else if (status === "error") derived.error += 1;
      else if (status === "skipped") derived.skipped += 1;
      if (typeof raw["model_count"] === "number" && Number.isFinite(raw["model_count"])) {
        derived.models += raw["model_count"];
      }
      const rawErrors = Array.isArray(raw["errors"])
        ? raw["errors"].filter((entry): entry is string => typeof entry === "string")
        : [];
      let errorCount = rawErrors.length;
      if (
        errorCount === 0 &&
        typeof raw["error"] === "string" &&
        raw["error"].trim().length > 0
      ) {
        errorCount = 1;
      }
      derived.errors += errorCount;
    }
    const pick = (key: keyof typeof derived): number => {
      const value = rawCounts[key];
      return typeof value === "number" && Number.isFinite(value)
        ? value
        : derived[key];
    };
    return {
      ok: pick("ok"),
      partial: pick("partial"),
      error: pick("error"),
      skipped: pick("skipped"),
      models: pick("models"),
      errors: pick("errors"),
    };
  }

  function summarizeRefreshResult(result: RefreshModelsResult): {
    message: string;
    isError: boolean;
  } {
    const counts = refreshCounts(result);
    const cloudErrors = refreshCloudErrorTexts(result, data.providers);
    const changed = result.changed === true;
    let message =
      `Models refreshed: ok=${counts.ok} partial=${counts.partial} ` +
      `error=${counts.error} skipped=${counts.skipped} ` +
      `models=${counts.models} errors=${counts.errors} ` +
      `changed=${changed ? "yes" : "no"}`;
    if (cloudErrors.length > 0) {
      message += ` | ${cloudErrors
        .map((entry) => `CLOUD PROVIDER ERROR ${entry}`)
        .join(" | ")}`;
    }
    const isError =
      result.ok === false ||
      cloudErrors.length > 0 ||
      counts.error > 0 ||
      counts.partial > 0;
    return { message, isError };
  }

  function clampListIndexesAfterReload(): void {
    modelsIndex = clamp(modelsIndex, 0, data.models.length);
    providersIndex = clamp(providersIndex, 0, data.providers.length);
    rolesIndex = clamp(rolesIndex, 0, Math.max(0, data.roles.length - 1));
    profilesIndex = clamp(
      profilesIndex,
      0,
      Math.max(0, data.profiles.length - 1),
    );
  }

  function finishRefreshSuccess(token: number, result: unknown): void {
    if (token !== refreshToken) return;
    refreshPending = false;
    if (exited) return;
    if (!isValidRefreshResult(result)) {
      const reloadError = reloadData();
      clampListIndexesAfterReload();
      let message = "Refresh failed: invalid refresh result";
      if (reloadError !== null) message += ` | reload error: ${reloadError}`;
      setStatus(message, true);
      notifyUpdate();
      return;
    }
    const reloadError = reloadData();
    clampListIndexesAfterReload();
    if (exited) return;
    const summary = summarizeRefreshResult(result);
    let message = summary.message;
    if (reloadError !== null) message += ` | reload error: ${reloadError}`;
    setStatus(message, summary.isError || reloadError !== null);
    notifyUpdate();
  }

  function finishRefreshFailure(token: number, error: unknown): void {
    if (token !== refreshToken) return;
    refreshPending = false;
    if (exited) return;
    const reloadError = reloadData();
    clampListIndexesAfterReload();
    if (exited) return;
    let message = `Refresh failed: ${sanitizeDisplayText(messageOf(error))}`;
    if (reloadError !== null) message += ` | reload error: ${reloadError}`;
    setStatus(message, true);
    notifyUpdate();
  }

  function startRefresh(): void {
    if (refreshPending) return;
    refreshPending = true;
    const token = ++refreshToken;
    screen = refreshReturnScreen;
    setStatus("Refreshing models...");
    let pending: Promise<RefreshModelsResult>;
    try {
      pending = Promise.resolve(refreshModelsImpl({ coreDir }));
    } catch (error) {
      pending = Promise.reject(error);
    }
    pending.then(
      (result) => finishRefreshSuccess(token, result),
      (error) => finishRefreshFailure(token, error),
    );
  }

  function previewBodyLines(columns: number): RenderLine[] {
    if (pendingPreview === null) return [];
    const lines: RenderLine[] = [];
    for (const warning of pendingPreview.warnings) {
      const wrapped = wrapToWidth(
        `WARNING [${warning.code}]: ${warning.message}`,
        columns,
      );
      for (const text of wrapped) {
        lines.push(styledLine(text, "error"));
      }
    }
    if (pendingPreview.warnings.length > 0) {
      lines.push({ text: "" });
    }
    const diffText = pendingPreview.diff.replace(/\n$/, "");
    if (diffText.length > 0) {
      for (const line of diffText.split("\n")) {
        lines.push({ text: line });
      }
    } else {
      lines.push({ text: "(no diff)" });
    }
    return lines;
  }

  function computePreviewMax(columns: number, rows: number): number {
    if (pendingPreview === null) return 0;
    const available = bodyRowsFor(columns, rows, status);
    if (available <= 0) return 0;
    const total = previewBodyLines(columns).length;
    return Math.max(0, total - available);
  }

  function validateBodyLines(columns: number): RenderLine[] {
    const result = validateResult ?? validation;
    const errors = result.findings.filter(
      (finding) => finding.severity === "error",
    ).length;
    const summary = result.ok
      ? `Result: ok (${result.findings.length} findings)`
      : `Result: errors (${errors} error${errors === 1 ? "" : "s"}, ${result.findings.length} findings)`;
    const lines: RenderLine[] = [{ text: summary }];
    if (result.findings.length === 0) {
      lines.push({ text: "No findings" });
      return lines;
    }
    for (const finding of result.findings) {
      const pathPart = finding.path ? ` (path: ${finding.path})` : "";
      const text = `${finding.severity} [${finding.code}] ${finding.file}: ${finding.message}${pathPart}`;
      for (const wrappedLine of wrapToWidth(text, columns)) {
        lines.push({ text: wrappedLine });
      }
    }
    return lines;
  }

  function computeValidateMax(columns: number, rows: number): number {
    const available = bodyRowsFor(columns, rows, status);
    if (available <= 0) return 0;
    const total = validateBodyLines(columns).length;
    return Math.max(0, total - available);
  }

  function openPreview(pending: PendingPreview): void {
    pendingPreview = pending;
    previewScroll = 0;
    previewMaxScroll = 0;
    screen = "preview";
    setStatus("Preview ready. Press y to apply or n/ESC to cancel.");
  }

  function applyPendingPreview(): void {
    if (pendingPreview === null) return;
    const pending = pendingPreview;
    try {
      let result: MutationResult;
      if (pending.kind === "model") {
        result = setModel({
          ...pending.input,
          dryRun: false,
          expectedBeforeSha256: pending.beforeSha256,
        });
      } else if (pending.kind === "provider") {
        result = setProviderEnabled({
          ...pending.input,
          dryRun: false,
          expectedBeforeSha256: pending.beforeSha256,
        });
      } else {
        result = setProfile({
          ...pending.input,
          dryRun: false,
          expectedBeforeSha256: pending.beforeSha256,
        });
      }

      const reloadError = reloadData();
      const fileBase = path.basename(result.file);
      const warnings = result.warnings ?? [];
      let message = result.changed
        ? `Applied ${fileBase}`
        : `No changes applied for ${fileBase}`;
      if (pending.kind === "profile" && result.changed) {
        message += " | provision: alh config install-open-code + new session";
      }
      if (result.backupPath !== undefined) {
        message += ` | backup: ${result.backupPath}`;
      }
      for (const warning of warnings) {
        message += ` | WARNING [${warning.code}]: ${warning.message}`;
      }
      if (reloadError !== null) {
        message += ` | reload error: ${reloadError}`;
      }

      pendingPreview = null;
      previewScroll = 0;
      previewMaxScroll = 0;
      resetModelSelectorState();

      if (pending.listScreen === "models") {
        const nextIndex = data.models.findIndex(
          (entry) => entry.id === pending.targetId,
        );
        modelsIndex =
          nextIndex >= 0
            ? nextIndex
            : clamp(modelsIndex, 0, data.models.length);
        selectedModelId = null;
        modelStaged = null;
        modelEditRow = 0;
        modelDetailScroll = 0;
        modelDetailMaxScroll = 0;
      } else if (pending.listScreen === "profiles") {
        const nextIndex = data.profiles.findIndex(
          (entry) => entry.id === pending.targetId,
        );
        profilesIndex =
          nextIndex >= 0
            ? nextIndex
            : clamp(profilesIndex, 0, Math.max(0, data.profiles.length - 1));
        selectedProfileId = null;
        profileStaged = null;
        profileEditRow = 0;
        profileModelRoleId = null;
        profileModelPickerIds = [];
        profileModelPickerIndex = 0;
      } else {
        const nextIndex = data.providers.findIndex(
          (entry) => entry.id === pending.targetId,
        );
        providersIndex =
          nextIndex >= 0
            ? nextIndex
            : clamp(providersIndex, 0, data.providers.length);
        selectedProviderId = null;
        providerStaged = null;
        providerEditRow = 0;
      }

      screen = pending.listScreen;
      setStatus(message, reloadError !== null);
    } catch (error) {
      pendingPreview = null;
      previewScroll = 0;
      previewMaxScroll = 0;
      resetModelSelectorState();
      screen = pending.editScreen;
      setStatus(messageOf(error), true);
    }
  }

  function beginModelPreview(): void {
    const current = findModel(selectedModelId);
    if (current === undefined || modelStaged === null) return;
    const unchanged =
      modelStaged.compaction === current.compaction &&
      arraysEqual(modelStaged.fallbacks, current.fallbacks);
    if (unchanged) {
      setStatus("No changes");
      return;
    }
    const input: SetModelInput = {
      coreDir,
      modelId: current.id,
      dryRun: true,
    };
    if (modelStaged.compaction !== current.compaction) {
      input.compaction = modelStaged.compaction;
    }
    if (!arraysEqual(modelStaged.fallbacks, current.fallbacks)) {
      input.fallbacks = [...modelStaged.fallbacks];
    }
    try {
      const result = setModel(input);
      if (!result.changed) {
        setStatus("No changes");
        return;
      }
      openPreview({
        kind: "model",
        file: result.file,
        beforeSha256: result.beforeSha256,
        diff: result.diff,
        warnings: result.warnings ?? [],
        listScreen: "models",
        editScreen: "model-edit",
        targetId: current.id,
        input,
      });
    } catch (error) {
      setStatus(messageOf(error), true);
    }
  }

  function beginProfilePreview(): void {
    const current = findProfile(selectedProfileId);
    if (current === undefined || profileStaged === null || selectedProfileId === null) {
      return;
    }
    const changedModels: Record<string, string> = {};
    for (const role of data.roles) {
      const staged = profileStaged.models[role.id] ?? "";
      const original = current.models[role.id] ?? role.modelRef;
      if (staged !== original) changedModels[role.id] = staged;
    }
    const activeChanged = profileStaged.active !== data.activeProfile;
    if (!activeChanged && Object.keys(changedModels).length === 0) {
      setStatus("No changes");
      return;
    }
    const input: SetProfileInput = {
      coreDir,
      dryRun: true,
    };
    if (activeChanged) input.active = profileStaged.active;
    if (Object.keys(changedModels).length > 0) {
      input.profileId = selectedProfileId;
      input.models = changedModels;
    }
    try {
      const result = setProfile(input);
      if (!result.changed) {
        setStatus("No changes");
        return;
      }
      openPreview({
        kind: "profile",
        file: result.file,
        beforeSha256: result.beforeSha256,
        diff: result.diff,
        warnings: result.warnings ?? [],
        listScreen: "profiles",
        editScreen: "profile-edit",
        targetId: selectedProfileId,
        input,
      });
    } catch (error) {
      setStatus(messageOf(error), true);
    }
  }

  function beginProviderPreview(): void {
    const current = findProvider(selectedProviderId);
    if (current === undefined || providerStaged === null) return;
    if (providerStaged.enabled === current.enabled) {
      setStatus("No changes");
      return;
    }
    const input: SetProviderEnabledInput = {
      coreDir,
      providerId: current.id,
      enabled: providerStaged.enabled,
      dryRun: true,
    };
    try {
      const result = setProviderEnabled(input);
      if (!result.changed) {
        setStatus("No changes");
        return;
      }
      openPreview({
        kind: "provider",
        file: result.file,
        beforeSha256: result.beforeSha256,
        diff: result.diff,
        warnings: result.warnings ?? [],
        listScreen: "providers",
        editScreen: "provider-edit",
        targetId: current.id,
        input,
      });
    } catch (error) {
      setStatus(messageOf(error), true);
    }
  }

  function handleHomeKey(key: string): void {
    if (isUp(key)) {
      homeIndex = clamp(homeIndex - 1, 0, HOME_MENU.length - 1);
      clearStatus();
      return;
    }
    if (isDown(key)) {
      homeIndex = clamp(homeIndex + 1, 0, HOME_MENU.length - 1);
      clearStatus();
      return;
    }
    if (key === "char:q") {
      exited = true;
      return;
    }
    if (key === "ENTER") {
      const target = HOME_MENU[homeIndex]!;
      if (target === "roles") openRolesScreen();
      else if (target === "models") openModelsScreen();
      else if (target === "profiles") openProfilesScreen();
      else if (target === "providers") openProvidersScreen();
      else openValidateScreen("home");
    }
  }

  function handleRolesKey(key: string): void {
    if (isUp(key)) {
      rolesIndex = clamp(rolesIndex - 1, 0, Math.max(0, data.roles.length - 1));
      clearStatus();
      return;
    }
    if (isDown(key)) {
      rolesIndex = clamp(rolesIndex + 1, 0, Math.max(0, data.roles.length - 1));
      clearStatus();
      return;
    }
    if (key === "ESCAPE") {
      screen = "home";
      clearStatus();
      return;
    }
    if (key === "char:q") {
      exited = true;
      return;
    }
  }

  function handleModelsKey(key: string): void {
    if (isUp(key)) {
      modelsIndex = clamp(modelsIndex - 1, 0, data.models.length);
      clearStatus();
      return;
    }
    if (isDown(key)) {
      modelsIndex = clamp(modelsIndex + 1, 0, data.models.length);
      clearStatus();
      return;
    }
    if (key === "ESCAPE") {
      screen = "home";
      clearStatus();
      return;
    }
    if (key === "char:q") {
      exited = true;
      return;
    }
    if (key === "ENTER") {
      if (modelsIndex >= data.models.length) {
        openRefreshConfirm("models");
        return;
      }
      const model = data.models[modelsIndex];
      if (model !== undefined) {
        if (model.inConfig) openModelEdit(model);
        else openModelDetail(model);
      }
    }
  }

  function handleModelDetailKey(key: string): void {
    if (key === "ESCAPE") {
      selectedModelId = null;
      modelDetailScroll = 0;
      modelDetailMaxScroll = 0;
      screen = "models";
      clearStatus();
      return;
    }
    if (key === "char:q") {
      exited = true;
      return;
    }
    if (isUp(key)) {
      modelDetailScroll = Math.max(0, modelDetailScroll - 1);
      return;
    }
    if (isDown(key)) {
      modelDetailMaxScroll = computeModelDetailMax(lastColumns, lastRows);
      modelDetailScroll = clamp(
        modelDetailScroll + 1,
        0,
        modelDetailMaxScroll,
      );
      return;
    }
  }

  function handleRefreshConfirmKey(key: string): void {
    if (key === "char:y") {
      startRefresh();
      return;
    }
    if (key === "char:n" || key === "ESCAPE") {
      screen = refreshReturnScreen;
      clearStatus();
      return;
    }
    if (key === "char:q") {
      exited = true;
    }
  }

  function handleCompactionPickerKey(key: string): void {
    if (isUp(key)) {
      compactionPickerIndex = clamp(
        compactionPickerIndex - 1,
        0,
        Math.max(0, compactionPickerOptions.length - 1),
      );
      clearStatus();
      return;
    }
    if (isDown(key)) {
      compactionPickerIndex = clamp(
        compactionPickerIndex + 1,
        0,
        Math.max(0, compactionPickerOptions.length - 1),
      );
      clearStatus();
      return;
    }
    if (key === "ESCAPE") {
      screen = "model-edit";
      clearStatus();
      return;
    }
    if (key === "char:q") {
      exited = true;
      return;
    }
    if (key === "ENTER") {
      const chosen = compactionPickerOptions[compactionPickerIndex];
      if (chosen !== undefined && modelStaged !== null) {
        modelStaged.compaction = chosen;
        screen = "model-edit";
        clearStatus();
      }
    }
  }

  function toggleFallbackChecklistCurrent(): void {
    const id = fallbackChecklistIds[fallbackChecklistIndex];
    if (id === undefined) return;
    const existing = fallbackChecklistSelected.indexOf(id);
    if (existing >= 0) {
      fallbackChecklistSelected.splice(existing, 1);
    } else {
      fallbackChecklistSelected.push(id);
    }
    clearStatus();
  }

  function handleFallbacksChecklistKey(key: string): void {
    if (isUp(key)) {
      fallbackChecklistIndex = clamp(
        fallbackChecklistIndex - 1,
        0,
        Math.max(0, fallbackChecklistIds.length - 1),
      );
      clearStatus();
      return;
    }
    if (isDown(key)) {
      fallbackChecklistIndex = clamp(
        fallbackChecklistIndex + 1,
        0,
        Math.max(0, fallbackChecklistIds.length - 1),
      );
      clearStatus();
      return;
    }
    if (key === "char: " || key === "SPACE") {
      toggleFallbackChecklistCurrent();
      return;
    }
    if (key === "ESCAPE") {
      fallbackChecklistIds = [];
      fallbackChecklistSelected = [];
      fallbackChecklistIndex = 0;
      screen = "model-edit";
      clearStatus();
      return;
    }
    if (key === "char:q") {
      exited = true;
      return;
    }
    if (key === "ENTER") {
      if (modelStaged !== null) {
        modelStaged.fallbacks = [...fallbackChecklistSelected];
      }
      screen = "model-edit";
      clearStatus();
    }
  }

  function handleModelEditKey(key: string): void {
    if (key === "ESCAPE") {
      selectedModelId = null;
      modelStaged = null;
      modelEditRow = 0;
      resetModelSelectorState();
      screen = "models";
      clearStatus();
      return;
    }
    if (key === "char:q") {
      exited = true;
      return;
    }
    if (isUp(key)) {
      modelEditRow = clamp(modelEditRow - 1, 0, 2);
      clearStatus();
      return;
    }
    if (isDown(key)) {
      modelEditRow = clamp(modelEditRow + 1, 0, 2);
      clearStatus();
      return;
    }
    if (key !== "ENTER" || modelStaged === null) return;
    if (modelEditRow === 0) {
      const current = modelStaged.compaction;
      compactionPickerOptions = compactionOptions(coreDir, data.models, current);
      const currentIndex = compactionPickerOptions.indexOf(current);
      compactionPickerIndex = currentIndex >= 0 ? currentIndex : 0;
      screen = "compaction-picker";
      clearStatus();
      return;
    }
    if (modelEditRow === 1) {
      openFallbacksChecklist();
      return;
    }
    beginModelPreview();
  }

  function handleProfilesKey(key: string): void {
    if (isUp(key)) {
      profilesIndex = clamp(
        profilesIndex - 1,
        0,
        Math.max(0, data.profiles.length - 1),
      );
      clearStatus();
      return;
    }
    if (isDown(key)) {
      profilesIndex = clamp(
        profilesIndex + 1,
        0,
        Math.max(0, data.profiles.length - 1),
      );
      clearStatus();
      return;
    }
    if (key === "ESCAPE") {
      screen = "home";
      clearStatus();
      return;
    }
    if (key === "char:q") {
      exited = true;
      return;
    }
    if (key === "ENTER") {
      const profile = data.profiles[profilesIndex];
      if (profile !== undefined) openProfileEdit(profile);
    }
  }

  function handleProfileEditKey(key: string): void {
    if (key === "ESCAPE") {
      selectedProfileId = null;
      profileStaged = null;
      profileEditRow = 0;
      profileModelRoleId = null;
      profileModelPickerIds = [];
      profileModelPickerIndex = 0;
      screen = "profiles";
      clearStatus();
      return;
    }
    if (key === "char:q") {
      exited = true;
      return;
    }
    const maxRow = data.roles.length + 1;
    if (isUp(key)) {
      profileEditRow = clamp(profileEditRow - 1, 0, maxRow);
      clearStatus();
      return;
    }
    if (isDown(key)) {
      profileEditRow = clamp(profileEditRow + 1, 0, maxRow);
      clearStatus();
      return;
    }
    if (key !== "ENTER" || profileStaged === null || selectedProfileId === null) {
      return;
    }
    if (profileEditRow === 0) {
      profileStaged.active = selectedProfileId;
      clearStatus();
      return;
    }
    const role = data.roles[profileEditRow - 1];
    if (role !== undefined) {
      openProfileModelPicker(role.id);
      return;
    }
    beginProfilePreview();
  }

  function handleProfileModelPickerKey(key: string): void {
    if (isUp(key)) {
      profileModelPickerIndex = clamp(
        profileModelPickerIndex - 1,
        0,
        Math.max(0, profileModelPickerIds.length - 1),
      );
      clearStatus();
      return;
    }
    if (isDown(key)) {
      profileModelPickerIndex = clamp(
        profileModelPickerIndex + 1,
        0,
        Math.max(0, profileModelPickerIds.length - 1),
      );
      clearStatus();
      return;
    }
    if (key === "ESCAPE") {
      screen = "profile-edit";
      clearStatus();
      return;
    }
    if (key === "char:q") {
      exited = true;
      return;
    }
    if (key === "ENTER") {
      const chosen = profileModelPickerIds[profileModelPickerIndex];
      if (
        chosen !== undefined &&
        profileStaged !== null &&
        profileModelRoleId !== null
      ) {
        profileStaged.models[profileModelRoleId] = chosen;
        screen = "profile-edit";
        clearStatus();
      }
    }
  }

  function handleProvidersKey(key: string): void {
    if (isUp(key)) {
      providersIndex = clamp(providersIndex - 1, 0, data.providers.length);
      clearStatus();
      return;
    }
    if (isDown(key)) {
      providersIndex = clamp(providersIndex + 1, 0, data.providers.length);
      clearStatus();
      return;
    }
    if (key === "ESCAPE") {
      screen = "home";
      clearStatus();
      return;
    }
    if (key === "char:q") {
      exited = true;
      return;
    }
    if (key === "ENTER") {
      if (providersIndex >= data.providers.length) {
        openRefreshConfirm("providers");
        return;
      }
      const provider = data.providers[providersIndex];
      if (provider !== undefined) openProviderEdit(provider);
    }
  }

  function handleProviderEditKey(key: string): void {
    if (key === "ESCAPE") {
      selectedProviderId = null;
      providerStaged = null;
      providerEditRow = 0;
      screen = "providers";
      clearStatus();
      return;
    }
    if (key === "char:q") {
      exited = true;
      return;
    }
    if (isUp(key)) {
      providerEditRow = clamp(providerEditRow - 1, 0, 1);
      clearStatus();
      return;
    }
    if (isDown(key)) {
      providerEditRow = clamp(providerEditRow + 1, 0, 1);
      clearStatus();
      return;
    }
    if (key !== "ENTER" || providerStaged === null) return;
    if (providerEditRow === 0) {
      providerStaged.enabled = !providerStaged.enabled;
      clearStatus();
      return;
    }
    beginProviderPreview();
  }

  function handlePreviewKey(key: string): void {
    if (pendingPreview === null) return;
    if (key === "char:q") {
      exited = true;
      return;
    }
    if (isUp(key)) {
      previewScroll = Math.max(0, previewScroll - 1);
      return;
    }
    if (isDown(key)) {
      previewMaxScroll = computePreviewMax(lastColumns, lastRows);
      previewScroll = clamp(
        previewScroll + 1,
        0,
        previewMaxScroll,
      );
      return;
    }
    if (key === "char:y") {
      applyPendingPreview();
      return;
    }
    if (key === "char:n" || key === "ESCAPE") {
      screen = pendingPreview.editScreen;
      pendingPreview = null;
      previewScroll = 0;
      previewMaxScroll = 0;
      clearStatus();
    }
  }

  function handleValidateKey(key: string): void {
    if (isUp(key)) {
      validateScroll = Math.max(0, validateScroll - 1);
      return;
    }
    if (isDown(key)) {
      validateMaxScroll = computeValidateMax(lastColumns, lastRows);
      validateScroll = clamp(
        validateScroll + 1,
        0,
        validateMaxScroll,
      );
      return;
    }
    if (key === "ESCAPE") {
      screen = validateReturnScreen;
      validateResult = null;
      clearStatus();
      return;
    }
    if (key === "char:q") {
      exited = true;
    }
  }

  function handleErrorKey(key: string): void {
    if (key === "ENTER") {
      openValidateScreen("error");
      return;
    }
    if (key === "char:q" || key === "ESCAPE") {
      exited = true;
    }
  }

  function handleKey(rawKey: string): void {
    if (exited) return;
    const key = normalizeKey(rawKey);
    if (key === "CTRL_C") {
      exited = true;
      return;
    }
    if (refreshPending) {
      if (key === "char:q") exited = true;
      return;
    }
    if (screen === "error") {
      handleErrorKey(key);
      return;
    }
    if (screen === "home") {
      handleHomeKey(key);
      return;
    }
    if (screen === "roles") {
      handleRolesKey(key);
      return;
    }
    if (screen === "compaction-picker") {
      handleCompactionPickerKey(key);
      return;
    }
    if (screen === "fallbacks-checklist") {
      handleFallbacksChecklistKey(key);
      return;
    }
    if (screen === "models") {
      handleModelsKey(key);
      return;
    }
    if (screen === "model-edit") {
      handleModelEditKey(key);
      return;
    }
    if (screen === "model-detail") {
      handleModelDetailKey(key);
      return;
    }
    if (screen === "refresh-confirm") {
      handleRefreshConfirmKey(key);
      return;
    }
    if (screen === "profiles") {
      handleProfilesKey(key);
      return;
    }
    if (screen === "profile-edit") {
      handleProfileEditKey(key);
      return;
    }
    if (screen === "profile-model-picker") {
      handleProfileModelPickerKey(key);
      return;
    }
    if (screen === "providers") {
      handleProvidersKey(key);
      return;
    }
    if (screen === "provider-edit") {
      handleProviderEditKey(key);
      return;
    }
    if (screen === "preview") {
      handlePreviewKey(key);
      return;
    }
    handleValidateKey(key);
  }

  function renderHome(columns: number, available: number): RenderLine[] {
    const lines: RenderLine[] = [
      { text: `Core: ${coreDir}` },
      { text: validationSummary(validation) },
      { text: "" },
    ];
    const labels = [
      `Roles (${data.roles.length})`,
      `Models (${data.models.length})`,
      `Profiles (${data.profiles.length})`,
      `Providers (${data.providers.length})`,
      "Validate",
    ];
    labels.forEach((label, index) => {
      lines.push(rowLine(index === homeIndex, label));
    });
    return windowLines(lines, 3 + homeIndex, available);
  }

  function renderRoles(columns: number, available: number): RenderLine[] {
    if (available <= 0) return [];
    const profileView = activeProfileView();
    const innerWidth = Math.max(1, columns - 2);
    const infoLines: RenderLine[] = wrapToWidth(
      `Active profile: ${profileView.label}`,
      innerWidth,
    ).map((text) => ({ text: `  ${text}` }));
    const infoCap = Math.max(1, available - 1);
    const shownInfo = infoLines.slice(0, Math.min(infoLines.length, infoCap));
    if (data.roles.length === 0) {
      return [...shownInfo, { text: "  (no roles)" }].slice(0, available);
    }
    const entries = data.roles.map((role) => {
      const model =
        profileView.effective?.get(role.id) ?? role.modelRef;
      const modelLabel = model.length > 0 ? model : "(none)";
      const purpose = role.purpose.trim();
      const purposeLabel = purpose.length > 0 ? purpose : "(none)";
      const tierLabel = role.tier.trim().length > 0 ? role.tier : "(none)";
      return (
        `${role.id}  tier=${tierLabel}  active=${role.active}  effective_model=${modelLabel}\n` +
        `purpose: ${purposeLabel}`
      );
    });
    const listAvailable = available - shownInfo.length;
    if (listAvailable <= 0) return shownInfo.slice(0, available);
    return [
      ...shownInfo,
      ...visibleListLines(
        buildListGroups(entries, rolesIndex, columns),
        listAvailable,
      ),
    ];
  }

  function providerEntryText(provider: ProviderEntry): string {
    const statusPart =
      provider.status.length > 0 ? `  status=${provider.status}` : "";
    const firstLine =
      `${provider.id}  enabled=${provider.enabled}  locality=${provider.locality}  ` +
      `data_class=${provider.dataClass}${statusPart}  discovery_status=${provider.cacheStatus}`;
    const detailParts: string[] = [];
    if (provider.cacheSource.length > 0) {
      detailParts.push(`source=${provider.cacheSource}`);
    }
    if (provider.fetchedAt.length > 0) {
      detailParts.push(`fetched_at=${provider.fetchedAt}`);
    }
    if (provider.lastAttemptAt.length > 0) {
      detailParts.push(`last_attempt_at=${provider.lastAttemptAt}`);
    }
    detailParts.push(`models=${provider.modelCount}`);
    const lines = [firstLine, `  ${detailParts.join("  ")}`];
    if (provider.cacheStatus === "skipped") {
      lines.push(
        provider.enabled
          ? "  skipped: discovery skipped"
          : "  skipped: provider disabled (no discovery requested)",
      );
    } else if (provider.errors.length > 0) {
      lines.push(`  errors: ${provider.errors.join("; ")}`);
    }
    if (provider.observations.length > 0) {
      lines.push(`  observations: ${provider.observations}`);
    }
    return lines.join("\n");
  }

  function cloudProviderErrorText(provider: ProviderEntry): string | undefined {
    if (!provider.cloud || !provider.enabled) return undefined;
    if (provider.cacheStatus === "skipped") return undefined;
    const failed =
      provider.cacheStatus === "error" ||
      provider.cacheStatus === "partial" ||
      provider.errors.length > 0;
    if (!failed) return undefined;
    const detail =
      provider.errors.length > 0
        ? provider.errors.join("; ")
        : `discovery_status=${provider.cacheStatus}`;
    return `${provider.id}: ${sanitizeDisplayText(detail, 240)}`;
  }

  function renderModels(columns: number, available: number): RenderLine[] {
    if (available <= 0) return [];
    const lockInfo = `models.lock: ${data.lockState.status} — ${data.lockState.info}`;
    const infoLines: RenderLine[] = wrapToWidth(lockInfo, columns).map(
      (text) => ({ text }),
    );
    if (data.models.length === 0) {
      infoLines.push({ text: "  (no models)" });
    }
    const entries = data.models.map((model) => {
      const marker = modelOriginMarker(model);
      const provider =
        model.provider.length > 0 ? model.provider : "unknown";
      const locality =
        model.locality.length > 0 ? model.locality : "unknown";
      const compaction =
        model.compaction.length > 0 ? model.compaction : "(unset)";
      return (
        `${model.id}  ${marker}  provider=${provider}  locality=${locality}  compaction=${compaction}\n` +
        `fallbacks=${model.fallbacks.length} [${model.fallbacks.join(", ")}]`
      );
    });
    entries.push("Refresh models from providers");
    const infoCap = Math.max(1, available - 1);
    const shownInfo = infoLines.slice(0, Math.min(infoLines.length, infoCap));
    const listAvailable = available - shownInfo.length;
    if (listAvailable <= 0) return shownInfo.slice(0, available);
    const listLines = visibleListLines(
      buildListGroups(entries, modelsIndex, columns),
      listAvailable,
    );
    return [...shownInfo, ...listLines].slice(0, available);
  }

  function modelDetailBodyLines(columns: number): RenderLine[] {
    const model = findModel(selectedModelId);
    if (model === undefined) return [{ text: "(model not found)" }];
    const resolved = model.resolved;
    const provenance = resolved.provenance;
    const provider =
      model.provider.length > 0 ? model.provider : "unknown";
    const providerModelId =
      model.providerModelId.length > 0 ? model.providerModelId : "unknown";
    const locality =
      model.locality.length > 0 ? model.locality : "unknown";
    const dataClass =
      model.dataClass.length > 0 ? model.dataClass : "unknown";
    const displayName =
      model.displayName.length > 0 ? model.displayName : "unknown";
    const tierHint =
      model.tierHint.length > 0 ? model.tierHint : "unknown";
    const statusLabel =
      model.status.length > 0 ? model.status : "unknown";
    const compactionLabel = !model.inConfig
      ? "(unset)"
      : model.compaction.length > 0
        ? model.compaction
        : "(unset)";
    const fallbacksLabel = !model.inConfig
      ? "(unset)"
      : model.fallbacks.length > 0
        ? model.fallbacks.join(", ")
        : "(unset)";
    const unknownFields: string[] = [];
    if (model.displayName.length === 0) unknownFields.push("display_name");
    if (model.tierHint.length === 0) unknownFields.push("tier_hint");
    if (model.locality.length === 0) unknownFields.push("locality");
    if (model.dataClass.length === 0) unknownFields.push("data_class");
    if (model.profile.length === 0) unknownFields.push("profile");
    if (!model.inConfig) {
      unknownFields.push("compaction");
      unknownFields.push("fallbacks");
    }
    if (resolved.runtime === undefined) unknownFields.push("runtime");
    const rawLines = [
      `id: ${model.id}`,
      `origin=${model.origin}  marker=${modelOriginMarker(model)}  provider=${provider}  provider_model_id=${providerModelId}`,
      `locality=${locality}  data_class=${dataClass}`,
      `display_name=${displayName} (provenance=${String(provenance.display_name)})  tier_hint=${tierHint} (provenance=${String(provenance.tier_hint)})  status=${statusLabel} (provenance=${String(provenance.status)})`,
      `compaction: ${compactionLabel}  fallbacks: ${fallbacksLabel}`,
      `provenance: id=${String(provenance.id)} provider=${String(provenance.provider)} provider_model_id=${String(provenance.provider_model_id)} locality=${String(provenance.locality)} data_class=${String(provenance.data_class)} compaction=${String(provenance.compaction)} fallbacks=${String(provenance.fallbacks)}`,
      `facts: capabilities: ${formatFactGroup(resolved.capabilities)}`,
      `limits: ${formatFactGroup(resolved.limits)}`,
      `cost: ${formatFactGroup(resolved.cost)}`,
      `runtime: ${formatRuntime(resolved.runtime)}`,
      `unknown fields: ${unknownFields.length > 0 ? unknownFields.join(", ") : "(none)"}`,
      "refresh hint: run Refresh models from providers (Models) or Check providers (Providers) to update models.lock.",
    ];
    const lines: RenderLine[] = [];
    for (const line of rawLines) {
      for (const wrapped of wrapToWidth(line, columns)) {
        lines.push({ text: wrapped });
      }
    }
    return lines;
  }

  function computeModelDetailMax(columns: number, rows: number): number {
    const available = bodyRowsFor(columns, rows, status);
    if (available <= 0) return 0;
    const total = modelDetailBodyLines(columns).length;
    return Math.max(0, total - available);
  }

  function renderCompactionPicker(
    columns: number,
    available: number,
  ): RenderLine[] {
    if (compactionPickerOptions.length === 0) {
      return [{ text: "  (no compaction options)" }];
    }
    const current = modelStaged?.compaction;
    const entries = compactionPickerOptions.map((option) =>
      option === current ? `${option} (current)` : option,
    );
    return visibleListLines(
      buildListGroups(entries, compactionPickerIndex, columns),
      available,
    );
  }

  function renderFallbacksChecklist(
    columns: number,
    available: number,
  ): RenderLine[] {
    if (fallbackChecklistIds.length === 0) return [{ text: "  (no models)" }];
    const entries = fallbackChecklistIds.map((id) => {
      const position = fallbackChecklistSelected.indexOf(id);
      const model = findModel(id);
      const marker =
        model !== undefined && !model.inConfig ? " [discovered]" : "";
      const label = `${id}${marker}`;
      return position >= 0 ? `[${position + 1}] ${label}` : `[ ] ${label}`;
    });
    return visibleListLines(
      buildListGroups(entries, fallbackChecklistIndex, columns),
      available,
    );
  }

  function renderModelEdit(available: number): RenderLine[] {
    if (modelStaged === null) return [{ text: "  (no model selected)" }];
    const fallbacks =
      modelStaged.fallbacks.length > 0
        ? modelStaged.fallbacks.join(",")
        : "(none)";
    const lines: RenderLine[] = [
      rowLine(modelEditRow === 0, `Compaction: ${modelStaged.compaction}`),
      rowLine(modelEditRow === 1, `Fallbacks: ${fallbacks}`),
      rowLine(modelEditRow === 2, "Preview & apply"),
    ];
    return windowLines(lines, modelEditRow, available);
  }

  function renderProfiles(columns: number, available: number): RenderLine[] {
    if (data.profiles.length === 0) return [{ text: "  (no profiles)" }];
    const entries = data.profiles.map((profile) => {
      const effective = effectiveProfileModels(profile);
      const localLabel = derivedLocalProfileLabel(
        derivedLocalProfileNames(data.models, effective),
      );
      const activeMark = profile.id === data.activeProfile ? " (active)" : "";
      return `${profile.id}${activeMark}  local_inference=${localLabel}  roles=${data.roles.length}`;
    });
    return visibleListLines(
      buildListGroups(entries, profilesIndex, columns),
      available,
    );
  }

  function renderProfileModelPicker(
    columns: number,
    available: number,
  ): RenderLine[] {
    if (profileModelPickerIds.length === 0) return [{ text: "  (no models)" }];
    const current =
      profileModelRoleId !== null && profileStaged !== null
        ? profileStaged.models[profileModelRoleId] ?? ""
        : "";
    const entries = profileModelPickerIds.map((id) => {
      const model = findModel(id);
      const marker =
        model !== undefined && !model.inConfig ? " [discovered]" : "";
      return id === current ? `${id}${marker} (current)` : `${id}${marker}`;
    });
    return visibleListLines(
      buildListGroups(entries, profileModelPickerIndex, columns),
      available,
    );
  }

  function renderProfileEdit(columns: number, available: number): RenderLine[] {
    if (profileStaged === null || selectedProfileId === null) {
      return [{ text: "  (no profile selected)" }];
    }
    const staged = profileStaged;
    const effective = new Map<string, string>();
    for (const role of data.roles) {
      effective.set(role.id, staged.models[role.id] ?? "");
    }
    const localLabel = derivedLocalProfileLabel(
      derivedLocalProfileNames(data.models, effective),
    );
    const infoLines: RenderLine[] = [
      ...wrapToWidth(`Local inference (derived): ${localLabel}`, columns).map(
        (text) => ({ text }),
      ),
      ...wrapToWidth(
        "Apply edits core/profiles.yaml only; provision with alh config install-open-code, then open a new session (local model reload may be required).",
        columns,
      ).map((text) => ({ text })),
    ];
    const rows: RenderLine[] = [
      rowLine(
        profileEditRow === 0,
        `Active: ${staged.active === selectedProfileId ? "yes" : "no"}`,
      ),
    ];
    data.roles.forEach((role, index) => {
      const value = staged.models[role.id] ?? "";
      rows.push(
        rowLine(
          profileEditRow === index + 1,
          `${role.id}: ${value.length > 0 ? value : "(unset)"}`,
        ),
      );
    });
    const previewRow = data.roles.length + 1;
    rows.push(rowLine(profileEditRow === previewRow, "Preview & apply"));
    return windowLines(
      [...infoLines, ...rows],
      infoLines.length + profileEditRow,
      available,
    );
  }

  function renderProviders(columns: number, available: number): RenderLine[] {
    if (available <= 0) return [];
    const banner: RenderLine[] = [];
    for (const provider of data.providers) {
      const errorText = cloudProviderErrorText(provider);
      if (errorText === undefined) continue;
      for (const text of wrapToWidth(
        `CLOUD PROVIDER ERROR ${errorText}`,
        columns,
      )) {
        banner.push(styledLine(text, "error"));
      }
    }
    const infoLines: RenderLine[] = [];
    if (data.providers.length === 0) {
      for (const text of wrapToWidth("  (no providers)", columns)) {
        infoLines.push({ text });
      }
    }
    const entries = data.providers.map((provider) => providerEntryText(provider));
    entries.push("Check providers");
    const lines: RenderLine[] = [];
    let remaining = available;
    if (banner.length > 0) {
      const cap = Math.max(1, available - 1);
      const shown = banner.slice(0, cap);
      lines.push(...shown);
      remaining -= shown.length;
    }
    if (remaining <= 0) return lines.slice(0, available);
    if (infoLines.length > 0) {
      const shownInfo = infoLines.slice(0, Math.max(0, remaining - 1));
      lines.push(...shownInfo);
      remaining -= shownInfo.length;
    }
    if (remaining <= 0) return lines.slice(0, available);
    const listLines = visibleListLines(
      buildListGroups(entries, providersIndex, columns),
      remaining,
    );
    lines.push(...listLines);
    return lines.slice(0, available);
  }

  function renderRefreshConfirm(columns: number): RenderLine[] {
    const textLines =
      refreshReturnScreen === "models"
        ? [
            "Refresh models from providers",
            "This will query enabled providers and update core/models.lock.",
            "It does not load, unload, or run local models.",
            "Press y to confirm or n/ESC to cancel.",
          ]
        : [
            "Check providers",
            "This will query enabled providers, update core/models.lock, and reload provider status.",
            "It does not load, unload, or run local models.",
            "Press y to confirm or n/ESC to cancel.",
          ];
    const lines: RenderLine[] = [];
    for (const text of textLines) {
      for (const wrapped of wrapToWidth(text, columns)) {
        lines.push({ text: wrapped });
      }
    }
    return lines;
  }

  function renderProviderEdit(available: number): RenderLine[] {
    if (providerStaged === null) return [{ text: "  (no provider selected)" }];
    const lines: RenderLine[] = [
      rowLine(
        providerEditRow === 0,
        `Enabled: ${providerStaged.enabled ? "true" : "false"}`,
      ),
      rowLine(providerEditRow === 1, "Preview & apply"),
    ];
    return windowLines(lines, providerEditRow, available);
  }

  function render(): string {
    const rawColumns = lastColumns;
    const rawRows = lastRows;
    const columns =
      Number.isFinite(rawColumns) && rawColumns >= 1
        ? Math.floor(rawColumns)
        : 80;
    const rows =
      Number.isFinite(rawRows) && rawRows >= 1 ? Math.floor(rawRows) : 24;
    const available = bodyRowsFor(columns, rows, status);

    let header = "alh config";
    let footer = "q quit  Ctrl-C exit";
    let body: RenderLine[] = [];

    if (screen === "error") {
      header = "alh config > Error";
      footer = "ENTER validate  q quit  Ctrl-C exit";
      body = [
        styledLine("Error loading configuration", "error"),
        ...wrapToWidth(loadError ?? "unknown error", columns).map((text) =>
          styledLine(text, "error"),
        ),
      ];
    } else if (screen === "home") {
      header = "alh config - Home";
      footer = "UP/DOWN/j/k move  ENTER open  q quit  Ctrl-C exit";
      body = renderHome(columns, available);
    } else if (screen === "roles") {
      header = "alh config > Roles";
      footer =
        "Read-only  UP/DOWN/j/k move  ESC back  q quit  Ctrl-C exit";
      body = renderRoles(columns, available);
    } else if (screen === "compaction-picker") {
      header = `alh config > Models > Edit ${selectedModelId ?? ""} > Compaction`;
      footer = "UP/DOWN/j/k move  ENTER select  ESC cancel  q quit  Ctrl-C exit";
      body = renderCompactionPicker(columns, available);
    } else if (screen === "fallbacks-checklist") {
      header = `alh config > Models > Edit ${selectedModelId ?? ""} > Fallbacks`;
      footer =
        "UP/DOWN/j/k move  SPACE toggle  ENTER accept  ESC cancel  q quit  Ctrl-C exit";
      body = renderFallbacksChecklist(columns, available);
    } else if (screen === "models") {
      header = "alh config > Models";
      footer =
        "UP/DOWN/j/k move  ENTER edit/detail/refresh  ESC back  q quit  Ctrl-C exit";
      body = renderModels(columns, available);
    } else if (screen === "model-edit") {
      header = `alh config > Models > Edit ${selectedModelId ?? ""}`;
      footer =
        "UP/DOWN move  ENTER choose/apply  ESC cancel  q quit  Ctrl-C exit";
      body = renderModelEdit(available);
    } else if (screen === "model-detail") {
      header = `alh config > Models > Detail ${selectedModelId ?? ""}`;
      footer = "Read-only  UP/DOWN scroll  ESC back  q quit  Ctrl-C exit";
      modelDetailMaxScroll = computeModelDetailMax(columns, rows);
      modelDetailScroll = clamp(modelDetailScroll, 0, modelDetailMaxScroll);
      const allLines = modelDetailBodyLines(columns);
      body = allLines.slice(
        modelDetailScroll,
        modelDetailScroll + available,
      );
    } else if (screen === "refresh-confirm") {
      header =
        refreshReturnScreen === "models"
          ? "alh config > Models > Refresh models"
          : "alh config > Providers > Check providers";
      footer = "y confirm  n/ESC cancel  q quit  Ctrl-C exit";
      body = renderRefreshConfirm(columns).slice(0, available);
    } else if (screen === "profiles") {
      header = "alh config > Profiles";
      footer = "UP/DOWN/j/k move  ENTER edit  ESC back  q quit  Ctrl-C exit";
      body = renderProfiles(columns, available);
    } else if (screen === "profile-edit") {
      header = `alh config > Profiles > Edit ${selectedProfileId ?? ""}`;
      footer = "UP/DOWN move  ENTER change  ESC cancel  q quit  Ctrl-C exit";
      body = renderProfileEdit(columns, available);
    } else if (screen === "profile-model-picker") {
      header = `alh config > Profiles > Edit ${selectedProfileId ?? ""} > Select model (${profileModelRoleId ?? ""})`;
      footer = "UP/DOWN/j/k move  ENTER select  ESC back  q quit  Ctrl-C exit";
      body = renderProfileModelPicker(columns, available);
    } else if (screen === "providers") {
      header = "alh config > Providers";
      footer =
        "UP/DOWN/j/k move  ENTER edit/refresh  ESC back  q quit  Ctrl-C exit";
      body = renderProviders(columns, available);
    } else if (screen === "provider-edit") {
      header = `alh config > Providers > Edit ${selectedProviderId ?? ""}`;
      footer = "UP/DOWN move  ENTER toggle/apply  ESC cancel  q quit  Ctrl-C exit";
      body = renderProviderEdit(available);
    } else if (screen === "preview") {
      header = `alh config > Preview ${pendingPreview ? path.basename(pendingPreview.file) : ""}`;
      footer = "UP/DOWN scroll  y apply  n/ESC cancel  q quit  Ctrl-C exit";
      if (pendingPreview === null) {
        body = [{ text: "(no preview)" }];
      } else {
        previewMaxScroll = computePreviewMax(columns, rows);
        previewScroll = clamp(previewScroll, 0, previewMaxScroll);
        const allLines = previewBodyLines(columns);
        body = allLines.slice(previewScroll, previewScroll + available);
      }
    } else {
      header = "alh config > Validate";
      footer = "UP/DOWN scroll  ESC back  q quit  Ctrl-C exit";
      validateMaxScroll = computeValidateMax(columns, rows);
      validateScroll = clamp(validateScroll, 0, validateMaxScroll);
      const allLines = validateBodyLines(columns);
      body = allLines.slice(validateScroll, validateScroll + available);
    }

    return (
      "\x1b[2J\x1b[H" +
      renderFrame({
        header,
        body,
        status: status.length > 0 ? status : undefined,
        statusError,
        footer,
        columns,
        rows,
      })
    );
  }

  return {
    handleKey,
    render(options?: ConfigTuiRenderOptions): string {
      lastColumns = options?.columns ?? 80;
      lastRows = options?.rows ?? 24;
      return render();
    },
    shouldExit(): boolean {
      return exited;
    },
    onUpdate(listener: () => void): () => void {
      updateListeners.add(listener);
      return () => {
        updateListeners.delete(listener);
      };
    },
  };
}
