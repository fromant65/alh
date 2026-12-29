import * as path from "node:path";
import {
  readConfigDocument,
  setModel,
  setProfile,
  setProviderEnabled,
  setRole,
  type MutationResult,
  type MutationWarning,
  type SetModelInput,
  type SetProfileInput,
  type SetProviderEnabledInput,
  type SetRoleInput,
} from "../management";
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

export interface CreateConfigTuiOptions {
  coreDir: string;
}

export interface ConfigTuiRenderOptions {
  columns?: number | undefined;
  rows?: number | undefined;
}

export interface ConfigTuiApp {
  handleKey(key: string): void;
  render(options?: ConfigTuiRenderOptions): string;
  shouldExit(): boolean;
}

type RoleTier = "lead" | "review" | "exec";
type Screen =
  | "error"
  | "home"
  | "roles"
  | "role-edit"
  | "model-picker"
  | "compaction-picker"
  | "fallbacks-checklist"
  | "models"
  | "model-edit"
  | "profiles"
  | "profile-edit"
  | "profile-model-picker"
  | "providers"
  | "provider-edit"
  | "preview"
  | "validate";

type ListScreen = "roles" | "models" | "profiles" | "providers";
type EditScreen = "role-edit" | "model-edit" | "profile-edit" | "provider-edit";

interface RoleEntry {
  id: string;
  tier: string;
  active: boolean;
  modelRef: string;
}

interface ModelEntry {
  id: string;
  provider: string;
  locality: string;
  compaction: string;
  fallbacks: string[];
  status: string;
  profile: string;
}

interface ProfileEntry {
  id: HarnessProfileId;
  models: Record<string, string>;
  addendum: string;
}

interface ProviderEntry {
  id: string;
  enabled: boolean;
  locality: string;
  dataClass: string;
  status: string;
}

interface LoadedData {
  roles: RoleEntry[];
  models: ModelEntry[];
  providers: ProviderEntry[];
  profiles: ProfileEntry[];
  activeProfile: string;
}

type PendingPreview =
  | {
      kind: "role";
      file: string;
      beforeSha256: string;
      diff: string;
      warnings: MutationWarning[];
      listScreen: "roles";
      editScreen: "role-edit";
      targetId: string;
      input: SetRoleInput;
    }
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

interface RoleStaged {
  modelRef: string;
  tier: string;
  active: boolean;
}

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

const VALID_TIERS: readonly RoleTier[] = ["lead", "review", "exec"];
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

function isRoleTier(value: string): value is RoleTier {
  return value === "lead" || value === "review" || value === "exec";
}

function cycleTier(tier: string): RoleTier {
  const index = VALID_TIERS.indexOf(tier as RoleTier);
  return VALID_TIERS[(index + 1) % VALID_TIERS.length]!;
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

  const rawRoles =
    isPlainObject(rolesDoc) && Array.isArray(rolesDoc["roles"])
      ? rolesDoc["roles"]
      : [];
  const roles: RoleEntry[] = rawRoles.map((entry, index) => {
    const record = isPlainObject(entry) ? entry : {};
    return {
      id: stringValue(record["id"], `roles[${index}]`),
      tier: stringValue(record["tier"], "lead"),
      active: record["active"] === true,
      modelRef: stringValue(record["model_ref"]),
    };
  });

  const rawModels =
    isPlainObject(modelsDoc) && Array.isArray(modelsDoc["models"])
      ? modelsDoc["models"]
      : [];
  const models: ModelEntry[] = rawModels.map((entry, index) => {
    const record = isPlainObject(entry) ? entry : {};
    const rawFallbacks = Array.isArray(record["fallbacks"])
      ? record["fallbacks"]
      : [];
    const fallbacks = rawFallbacks
      .filter((item): item is string => typeof item === "string");
    return {
      id: stringValue(record["id"], `models[${index}]`),
      provider: stringValue(record["provider"]),
      locality: stringValue(record["locality"]),
      compaction: stringValue(record["compaction"]),
      fallbacks,
      status: stringValue(record["status"]),
      profile: stringValue(record["profile"]),
    };
  });

  const rawProviders =
    isPlainObject(providersDoc) && isPlainObject(providersDoc["providers"])
      ? providersDoc["providers"]
      : {};
  const providers: ProviderEntry[] = Object.entries(rawProviders).map(
    ([id, value]) => {
      const record = isPlainObject(value) ? value : {};
      return {
        id,
        enabled: record["enabled"] === true,
        locality: stringValue(record["locality"]),
        dataClass: stringValue(record["data_class"]),
        status: stringValue(record["status"]),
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
    };
  });

  return { roles, models, providers, profiles, activeProfile };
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

  let data: LoadedData = {
    roles: [],
    models: [],
    providers: [],
    profiles: [],
    activeProfile: "",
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

  let selectedRoleId: string | null = null;
  let roleStaged: RoleStaged | null = null;
  let roleEditRow = 0;
  let modelPickerIds: string[] = [];
  let modelPickerIndex = 0;

  let selectedModelId: string | null = null;
  let modelStaged: ModelStaged | null = null;
  let modelEditRow = 0;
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

  function clearStatus(): void {
    status = "";
    statusError = false;
  }

  function setStatus(message: string, isError = false): void {
    status = message;
    statusError = isError;
  }

  function findRole(id: string | null): RoleEntry | undefined {
    if (id === null) return undefined;
    return data.roles.find((entry) => entry.id === id);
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
    modelsIndex = clamp(modelsIndex, 0, Math.max(0, data.models.length - 1));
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
    providersIndex = clamp(
      providersIndex,
      0,
      Math.max(0, data.providers.length - 1),
    );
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

  function openRoleEdit(role: RoleEntry): void {
    selectedRoleId = role.id;
    roleStaged = {
      modelRef: role.modelRef,
      tier: role.tier,
      active: role.active,
    };
    roleEditRow = 0;
    screen = "role-edit";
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
      if (pending.kind === "role") {
        result = setRole({
          ...pending.input,
          dryRun: false,
          expectedBeforeSha256: pending.beforeSha256,
        });
      } else if (pending.kind === "model") {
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

      if (pending.listScreen === "roles") {
        const nextIndex = data.roles.findIndex(
          (entry) => entry.id === pending.targetId,
        );
        rolesIndex =
          nextIndex >= 0
            ? nextIndex
            : clamp(rolesIndex, 0, Math.max(0, data.roles.length - 1));
        selectedRoleId = null;
        roleStaged = null;
        roleEditRow = 0;
      } else if (pending.listScreen === "models") {
        const nextIndex = data.models.findIndex(
          (entry) => entry.id === pending.targetId,
        );
        modelsIndex =
          nextIndex >= 0
            ? nextIndex
            : clamp(modelsIndex, 0, Math.max(0, data.models.length - 1));
        selectedModelId = null;
        modelStaged = null;
        modelEditRow = 0;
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
            : clamp(providersIndex, 0, Math.max(0, data.providers.length - 1));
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

  function beginRolePreview(): void {
    const current = findRole(selectedRoleId);
    if (current === undefined || roleStaged === null) return;
    const unchanged =
      roleStaged.modelRef === current.modelRef &&
      roleStaged.tier === current.tier &&
      roleStaged.active === current.active;
    if (unchanged) {
      setStatus("No changes");
      return;
    }
    const input: SetRoleInput = {
      coreDir,
      roleId: current.id,
      dryRun: true,
    };
    if (roleStaged.modelRef !== current.modelRef) {
      input.model = roleStaged.modelRef;
    }
    if (roleStaged.tier !== current.tier && isRoleTier(roleStaged.tier)) {
      input.tier = roleStaged.tier;
    }
    if (roleStaged.active !== current.active) {
      input.active = roleStaged.active;
    }
    try {
      const result = setRole(input);
      if (!result.changed) {
        setStatus("No changes");
        return;
      }
      openPreview({
        kind: "role",
        file: result.file,
        beforeSha256: result.beforeSha256,
        diff: result.diff,
        warnings: result.warnings ?? [],
        listScreen: "roles",
        editScreen: "role-edit",
        targetId: current.id,
        input,
      });
    } catch (error) {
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
    if (key === "ENTER") {
      const role = data.roles[rolesIndex];
      if (role !== undefined) openRoleEdit(role);
    }
  }

  function handleRoleEditKey(key: string): void {
    if (key === "ESCAPE") {
      selectedRoleId = null;
      roleStaged = null;
      roleEditRow = 0;
      screen = "roles";
      clearStatus();
      return;
    }
    if (key === "char:q") {
      exited = true;
      return;
    }
    if (isUp(key)) {
      roleEditRow = clamp(roleEditRow - 1, 0, 3);
      clearStatus();
      return;
    }
    if (isDown(key)) {
      roleEditRow = clamp(roleEditRow + 1, 0, 3);
      clearStatus();
      return;
    }
    if (key !== "ENTER") return;
    if (roleStaged === null) return;
    if (roleEditRow === 0) {
      modelPickerIds = data.models.map((entry) => entry.id);
      const currentIndex = modelPickerIds.indexOf(roleStaged.modelRef);
      modelPickerIndex = currentIndex >= 0 ? currentIndex : 0;
      screen = "model-picker";
      clearStatus();
      return;
    }
    if (roleEditRow === 1) {
      roleStaged.tier = cycleTier(roleStaged.tier);
      clearStatus();
      return;
    }
    if (roleEditRow === 2) {
      roleStaged.active = !roleStaged.active;
      clearStatus();
      return;
    }
    beginRolePreview();
  }

  function handleModelPickerKey(key: string): void {
    if (isUp(key)) {
      modelPickerIndex = clamp(
        modelPickerIndex - 1,
        0,
        Math.max(0, modelPickerIds.length - 1),
      );
      clearStatus();
      return;
    }
    if (isDown(key)) {
      modelPickerIndex = clamp(
        modelPickerIndex + 1,
        0,
        Math.max(0, modelPickerIds.length - 1),
      );
      clearStatus();
      return;
    }
    if (key === "ESCAPE") {
      screen = "role-edit";
      clearStatus();
      return;
    }
    if (key === "char:q") {
      exited = true;
      return;
    }
    if (key === "ENTER") {
      const chosen = modelPickerIds[modelPickerIndex];
      if (chosen !== undefined && roleStaged !== null) {
        roleStaged.modelRef = chosen;
        screen = "role-edit";
        clearStatus();
      }
    }
  }

  function handleModelsKey(key: string): void {
    if (isUp(key)) {
      modelsIndex = clamp(
        modelsIndex - 1,
        0,
        Math.max(0, data.models.length - 1),
      );
      clearStatus();
      return;
    }
    if (isDown(key)) {
      modelsIndex = clamp(
        modelsIndex + 1,
        0,
        Math.max(0, data.models.length - 1),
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
      const model = data.models[modelsIndex];
      if (model !== undefined) openModelEdit(model);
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
      providersIndex = clamp(
        providersIndex - 1,
        0,
        Math.max(0, data.providers.length - 1),
      );
      clearStatus();
      return;
    }
    if (isDown(key)) {
      providersIndex = clamp(
        providersIndex + 1,
        0,
        Math.max(0, data.providers.length - 1),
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
    if (screen === "role-edit") {
      handleRoleEditKey(key);
      return;
    }
    if (screen === "model-picker") {
      handleModelPickerKey(key);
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
    if (data.roles.length === 0) return [{ text: "  (no roles)" }];
    const entries = data.roles.map(
      (role) =>
        `${role.id}  tier=${role.tier}  active=${role.active}  model_ref=${role.modelRef}`,
    );
    return visibleListLines(
      buildListGroups(entries, rolesIndex, columns),
      available,
    );
  }

  function renderModelPicker(
    columns: number,
    available: number,
  ): RenderLine[] {
    if (modelPickerIds.length === 0) return [{ text: "  (no models)" }];
    const current = roleStaged?.modelRef;
    const entries = modelPickerIds.map((id) =>
      id === current ? `${id} (current)` : id,
    );
    return visibleListLines(
      buildListGroups(entries, modelPickerIndex, columns),
      available,
    );
  }

  function renderRoleEdit(available: number): RenderLine[] {
    if (roleStaged === null) return [{ text: "  (no role selected)" }];
    const lines: RenderLine[] = [
      rowLine(roleEditRow === 0, `Model: ${roleStaged.modelRef}`),
      rowLine(roleEditRow === 1, `Tier: ${roleStaged.tier}`),
      rowLine(roleEditRow === 2, `Active: ${roleStaged.active ? "true" : "false"}`),
      rowLine(roleEditRow === 3, "Preview & apply"),
    ];
    return windowLines(lines, roleEditRow, available);
  }

  function renderModels(columns: number, available: number): RenderLine[] {
    if (data.models.length === 0) return [{ text: "  (no models)" }];
    const entries = data.models.map(
      (model) =>
        `${model.id}  provider=${model.provider}  locality=${model.locality}  compaction=${model.compaction}\n` +
        `fallbacks=${model.fallbacks.length} [${model.fallbacks.join(", ")}]`,
    );
    return visibleListLines(
      buildListGroups(entries, modelsIndex, columns),
      available,
    );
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
      return position >= 0 ? `[${position + 1}] ${id}` : `[ ] ${id}`;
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
    const entries = profileModelPickerIds.map((id) =>
      id === current ? `${id} (current)` : id,
    );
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
    if (data.providers.length === 0) return [{ text: "  (no providers)" }];
    const entries = data.providers.map((provider) => {
      const statusPart =
        provider.status.length > 0 ? `  status=${provider.status}` : "";
      return (
        `${provider.id}  enabled=${provider.enabled}  locality=${provider.locality}  ` +
        `data_class=${provider.dataClass}${statusPart}`
      );
    });
    return visibleListLines(
      buildListGroups(entries, providersIndex, columns),
      available,
    );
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
      footer = "UP/DOWN/j/k move  ENTER edit  ESC back  q quit  Ctrl-C exit";
      body = renderRoles(columns, available);
    } else if (screen === "role-edit") {
      header = `alh config > Roles > Edit ${selectedRoleId ?? ""}`;
      footer = "UP/DOWN move  ENTER change  ESC cancel  q quit  Ctrl-C exit";
      body = renderRoleEdit(available);
    } else if (screen === "model-picker") {
      header = "alh config > Roles > Select model";
      footer = "UP/DOWN/j/k move  ENTER select  ESC back  q quit  Ctrl-C exit";
      body = renderModelPicker(columns, available);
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
      footer = "UP/DOWN/j/k move  ENTER edit  ESC back  q quit  Ctrl-C exit";
      body = renderModels(columns, available);
    } else if (screen === "model-edit") {
      header = `alh config > Models > Edit ${selectedModelId ?? ""}`;
      footer =
        "UP/DOWN move  ENTER choose/apply  ESC cancel  q quit  Ctrl-C exit";
      body = renderModelEdit(available);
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
      footer = "UP/DOWN/j/k move  ENTER edit  ESC back  q quit  Ctrl-C exit";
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
  };
}
