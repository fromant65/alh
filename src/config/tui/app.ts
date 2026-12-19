import * as path from "node:path";
import {
  readConfigDocument,
  setModel,
  setProviderEnabled,
  setRole,
  type MutationResult,
  type MutationWarning,
  type SetModelInput,
  type SetProviderEnabledInput,
  type SetRoleInput,
} from "../management";
import {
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
  | "models"
  | "model-edit"
  | "providers"
  | "provider-edit"
  | "preview"
  | "validate";

type ListScreen = "roles" | "models" | "providers";
type EditScreen = "role-edit" | "model-edit" | "provider-edit";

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
}

type PendingPreview =
  | {
      kind: "role";
      file: string;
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
      diff: string;
      warnings: MutationWarning[];
      listScreen: "providers";
      editScreen: "provider-edit";
      targetId: string;
      input: SetProviderEnabledInput;
    };

interface RoleStaged {
  modelRef: string;
  tier: RoleTier;
  active: boolean;
}

interface ModelStaged {
  compaction: string;
  fallbacks: string[];
}

interface ProviderStaged {
  enabled: boolean;
}

interface TextEditorState {
  field: "compaction" | "fallbacks";
  value: string;
}

const VALID_TIERS: readonly RoleTier[] = ["lead", "review", "exec"];
const HOME_MENU = ["roles", "models", "providers", "validate"] as const;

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

function toRoleTier(value: string): RoleTier {
  if (value === "lead" || value === "review" || value === "exec") return value;
  return "lead";
}

function cycleTier(tier: RoleTier): RoleTier {
  const index = VALID_TIERS.indexOf(tier);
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

function charOf(key: string): string | null {
  if (!key.startsWith("char:")) return null;
  const value = key.slice(5);
  return value.length > 0 ? value : null;
}

function isUp(key: string): boolean {
  return key === "UP" || key === "char:k";
}

function isDown(key: string): boolean {
  return key === "DOWN" || key === "char:j";
}

function dropLastChar(value: string): string {
  const chars = Array.from(value);
  chars.pop();
  return chars.join("");
}

function readLoadedData(coreDir: string): LoadedData {
  const rolesDoc = readConfigDocument(coreDir, "roles.yaml").document;
  const modelsDoc = readConfigDocument(coreDir, "models.yaml").document;
  const providersDoc = readConfigDocument(coreDir, "providers.yaml").document;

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

  return { roles, models, providers };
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

export function createConfigTui(options: CreateConfigTuiOptions): ConfigTuiApp {
  const { coreDir } = options;

  let data: LoadedData = { roles: [], models: [], providers: [] };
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
  let textEditor: TextEditorState | null = null;

  let selectedProviderId: string | null = null;
  let providerStaged: ProviderStaged | null = null;
  let providerEditRow = 0;

  let pendingPreview: PendingPreview | null = null;
  let previewScroll = 0;
  let previewMaxScroll = 0;

  let validateResult: CoreValidationResult | null = null;
  let validateScroll = 0;
  let validateMaxScroll = 0;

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

  function openProvidersScreen(): void {
    screen = "providers";
    providersIndex = clamp(
      providersIndex,
      0,
      Math.max(0, data.providers.length - 1),
    );
    clearStatus();
  }

  function openValidateScreen(): void {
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
      tier: toRoleTier(role.tier),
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
    textEditor = null;
    screen = "model-edit";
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
        result = setRole({ ...pending.input, dryRun: false });
      } else if (pending.kind === "model") {
        result = setModel({ ...pending.input, dryRun: false });
      } else {
        result = setProviderEnabled({ ...pending.input, dryRun: false });
      }

      const reloadError = reloadData();
      const fileBase = path.basename(result.file);
      const warnings = result.warnings ?? [];
      let message = result.changed
        ? `Applied ${fileBase}`
        : `No changes applied for ${fileBase}`;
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
      textEditor = null;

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
      setStatus(messageOf(error), true);
    }
  }

  function beginRolePreview(): void {
    const current = findRole(selectedRoleId);
    if (current === undefined || roleStaged === null) return;
    const unchanged =
      roleStaged.modelRef === current.modelRef &&
      roleStaged.tier === toRoleTier(current.tier) &&
      roleStaged.active === current.active;
    if (unchanged) {
      setStatus("No changes");
      return;
    }
    const input: SetRoleInput = {
      coreDir,
      roleId: current.id,
      model: roleStaged.modelRef,
      tier: roleStaged.tier,
      active: roleStaged.active,
      dryRun: true,
    };
    try {
      const result = setRole(input);
      if (!result.changed) {
        setStatus("No changes");
        return;
      }
      openPreview({
        kind: "role",
        file: result.file,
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
      compaction: modelStaged.compaction,
      fallbacks: [...modelStaged.fallbacks],
      dryRun: true,
    };
    try {
      const result = setModel(input);
      if (!result.changed) {
        setStatus("No changes");
        return;
      }
      openPreview({
        kind: "model",
        file: result.file,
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
      else if (target === "providers") openProvidersScreen();
      else openValidateScreen();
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

  function handleModelEditKey(key: string): void {
    if (textEditor !== null) {
      if (key === "ESCAPE") {
        textEditor = null;
        clearStatus();
        return;
      }
      if (key === "ENTER") {
        if (modelStaged !== null) {
          if (textEditor.field === "compaction") {
            modelStaged.compaction = textEditor.value;
          } else {
            modelStaged.fallbacks = textEditor.value
              .split(",")
              .map((item) => item.trim());
          }
        }
        textEditor = null;
        clearStatus();
        return;
      }
      if (key === "BACKSPACE") {
        textEditor.value = dropLastChar(textEditor.value);
        return;
      }
      const char = charOf(key);
      if (char !== null) {
        textEditor.value += char;
      }
      return;
    }

    if (key === "ESCAPE") {
      selectedModelId = null;
      modelStaged = null;
      modelEditRow = 0;
      textEditor = null;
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
      textEditor = { field: "compaction", value: modelStaged.compaction };
      clearStatus();
      return;
    }
    if (modelEditRow === 1) {
      textEditor = {
        field: "fallbacks",
        value: modelStaged.fallbacks.join(","),
      };
      clearStatus();
      return;
    }
    beginModelPreview();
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
      screen = "home";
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
      openValidateScreen();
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
    if (screen === "models") {
      handleModelsKey(key);
      return;
    }
    if (screen === "model-edit") {
      handleModelEditKey(key);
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

  function renderHome(columns: number): RenderLine[] {
    const lines: RenderLine[] = [
      { text: `Core: ${coreDir}` },
      { text: validationSummary(validation) },
      { text: "" },
    ];
    const labels = [
      `Roles (${data.roles.length})`,
      `Models (${data.models.length})`,
      `Providers (${data.providers.length})`,
      "Validate",
    ];
    labels.forEach((label, index) => {
      lines.push(rowLine(index === homeIndex, label));
    });
    return lines;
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

  function renderRoleEdit(): RenderLine[] {
    if (roleStaged === null) return [{ text: "  (no role selected)" }];
    return [
      rowLine(roleEditRow === 0, `Model: ${roleStaged.modelRef}`),
      rowLine(roleEditRow === 1, `Tier: ${roleStaged.tier}`),
      rowLine(roleEditRow === 2, `Active: ${roleStaged.active ? "true" : "false"}`),
      rowLine(roleEditRow === 3, "Preview & apply"),
    ];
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

  function renderModelEdit(): RenderLine[] {
    if (modelStaged === null) return [{ text: "  (no model selected)" }];
    if (textEditor !== null) {
      const label =
        textEditor.field === "compaction" ? "Compaction" : "Fallbacks";
      return [
        { text: `${label}: ${textEditor.value}_` },
        { text: "" },
        { text: "Type text; BACKSPACE delete; ENTER accept; ESC cancel." },
      ];
    }
    return [
      rowLine(modelEditRow === 0, `Compaction: ${modelStaged.compaction}`),
      rowLine(
        modelEditRow === 1,
        `Fallbacks: ${modelStaged.fallbacks.join(",")}`,
      ),
      rowLine(modelEditRow === 2, "Preview & apply"),
    ];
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

  function renderProviderEdit(): RenderLine[] {
    if (providerStaged === null) return [{ text: "  (no provider selected)" }];
    return [
      rowLine(
        providerEditRow === 0,
        `Enabled: ${providerStaged.enabled ? "true" : "false"}`,
      ),
      rowLine(providerEditRow === 1, "Preview & apply"),
    ];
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
      body = renderHome(columns);
    } else if (screen === "roles") {
      header = "alh config > Roles";
      footer = "UP/DOWN/j/k move  ENTER edit  ESC back  q quit  Ctrl-C exit";
      body = renderRoles(columns, available);
    } else if (screen === "role-edit") {
      header = `alh config > Roles > Edit ${selectedRoleId ?? ""}`;
      footer = "UP/DOWN move  ENTER change  ESC cancel  q quit  Ctrl-C exit";
      body = renderRoleEdit();
    } else if (screen === "model-picker") {
      header = "alh config > Roles > Select model";
      footer = "UP/DOWN/j/k move  ENTER select  ESC back  q quit  Ctrl-C exit";
      body = renderModelPicker(columns, available);
    } else if (screen === "models") {
      header = "alh config > Models";
      footer = "UP/DOWN/j/k move  ENTER edit  ESC back  q quit  Ctrl-C exit";
      body = renderModels(columns, available);
    } else if (screen === "model-edit") {
      header = `alh config > Models > Edit ${selectedModelId ?? ""}`;
      footer =
        textEditor !== null
          ? "Type text  BACKSPACE delete  ENTER accept  ESC cancel  Ctrl-C exit"
          : "UP/DOWN move  ENTER edit/apply  ESC cancel  q quit  Ctrl-C exit";
      body = renderModelEdit();
    } else if (screen === "providers") {
      header = "alh config > Providers";
      footer = "UP/DOWN/j/k move  ENTER edit  ESC back  q quit  Ctrl-C exit";
      body = renderProviders(columns, available);
    } else if (screen === "provider-edit") {
      header = `alh config > Providers > Edit ${selectedProviderId ?? ""}`;
      footer = "UP/DOWN move  ENTER toggle/apply  ESC cancel  q quit  Ctrl-C exit";
      body = renderProviderEdit();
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
