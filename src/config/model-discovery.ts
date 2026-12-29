import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { canonicalTargetPath, writeFileAtomic } from "./atomic";
import { readConfigDocument } from "./management";
import {
  MODELS_LOCK_VERSION,
  modelsLockPath,
  readModelsLock,
  serializeModelsLock,
  type ModelsLockCatalogMetadata,
  type ModelsLockDocument,
  type ModelsLockModel,
  type ModelsLockProvider,
} from "./models-lock";

export const DEFAULT_DISCOVERY_TIMEOUT_MS = 10_000;
export const DEFAULT_LOCAL_HTTP_TIMEOUT_MS = 3_000;
export const DEFAULT_CLOUD_HTTP_TIMEOUT_MS = 10_000;
export const DEFAULT_OPENCODE_GO_CATALOG_URL =
  "https://opencode.ai/inference/go/v1/models";
export const DEFAULT_OPENCODE_GO_CATALOG_SNAPSHOT =
  "catalog/go.catalog.json";

const MAX_ERROR_LENGTH = 240;
const MAX_CHILD_OUTPUT_CHARS = 262_144;

export type DiscoveryProviderStatus = "ok" | "partial" | "error" | "skipped";

export interface DiscoveryCommandOptions {
  timeoutMs: number;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

export interface DiscoveryCommandResult {
  exitCode: number | null;
  signal?: string | null;
  stdout?: string;
  stderr?: string;
  timedOut?: boolean;
  error?: string;
}

export type DiscoveryCommandRunner = (
  argv: readonly string[],
  options: DiscoveryCommandOptions,
) => Promise<DiscoveryCommandResult> | DiscoveryCommandResult;

export interface DiscoveryFetchInit {
  method: "GET";
  headers: Record<string, string>;
  signal?: AbortSignal;
}

export interface DiscoveryFetchResponse {
  ok?: boolean;
  status?: number;
  json?: () => Promise<unknown>;
  [key: string]: unknown;
}

export type DiscoveryFetch = (
  url: string,
  init?: DiscoveryFetchInit,
) => Promise<DiscoveryFetchResponse>;

export type DiscoveryClock =
  | (() => Date)
  | Date
  | { now(): Date };

export interface DiscoveryDependencies {
  runCommand?: DiscoveryCommandRunner;
  fetch?: DiscoveryFetch;
  now?: DiscoveryClock;
  env?: NodeJS.ProcessEnv;
  commandTimeoutMs?: number;
  catalogTimeoutMs?: number;
  httpTimeoutMs?: number;
  localHttpTimeoutMs?: number;
  cloudHttpTimeoutMs?: number;
}

export interface ModelDiscoveryOptions {
  coreDir: string;
  dryRun?: boolean;
  now?: DiscoveryClock;
  clock?: DiscoveryClock;
  runCommand?: DiscoveryCommandRunner;
  commandRunner?: DiscoveryCommandRunner;
  runner?: DiscoveryCommandRunner;
  exec?: DiscoveryCommandRunner;
  fetch?: DiscoveryFetch;
  httpFetch?: DiscoveryFetch;
  fetchImpl?: DiscoveryFetch;
  env?: NodeJS.ProcessEnv;
  commandTimeoutMs?: number;
  catalogTimeoutMs?: number;
  httpTimeoutMs?: number;
  localHttpTimeoutMs?: number;
  cloudHttpTimeoutMs?: number;
  timeoutMs?: number;
  timeouts?: {
    commandMs?: number;
    catalogMs?: number;
    httpMs?: number;
    localHttpMs?: number;
    cloudHttpMs?: number;
  };
  dependencies?: Partial<DiscoveryDependencies>;
  deps?: Partial<DiscoveryDependencies>;
}

export interface ModelDiscoveryCounts {
  providers: number;
  ok: number;
  partial: number;
  error: number;
  skipped: number;
  models: number;
  errors: number;
}

export interface ModelDiscoveryProviderResult {
  id: string;
  enabled: boolean;
  status: string;
  source?: string;
  fetched_at?: string;
  last_attempt_at?: string;
  error?: string;
  errors?: string[];
  catalog?: ModelsLockCatalogMetadata;
  observations?: Record<string, unknown>;
  model_count: number;
  model_ids: string[];
}

export interface ModelDiscoveryResult {
  ok: boolean;
  coreDir: string;
  lockPath: string;
  changed: boolean;
  dryRun: boolean;
  generatedAt: string;
  providers: Record<string, ModelDiscoveryProviderResult>;
  counts: ModelDiscoveryCounts;
}

interface NormalizedCommandResult {
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  error?: string;
}

interface CatalogModelFacts {
  display_name?: string;
  status?: string;
  capabilities?: Record<string, unknown>;
  limits?: Record<string, unknown>;
  cost?: Record<string, unknown>;
}

interface ParsedCatalog {
  models: Map<string, CatalogModelFacts>;
  fetchedAt?: string;
}

interface DiscoveredModel {
  canonicalId: string;
  providerModelId: string;
}

interface ProviderDiscoveryOutcome {
  lockProvider: ModelsLockProvider;
  summary: ModelDiscoveryProviderResult;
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

function errorCodeOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

/**
 * Bound and redact discovery errors so locks and JSON output never carry
 * control characters, secrets, raw response bodies, or absolute paths.
 */
export function sanitizeDiscoveryError(
  raw: unknown,
  maxLength = MAX_ERROR_LENGTH,
): string {
  let text = messageOf(raw)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  text = text.replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [redacted]");
  text = text.replace(/\bsk-[A-Za-z0-9_-]{4,}\b/g, "[redacted]");
  text = text.replace(
    /((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|authorization)\s*[:=]\s*)[^\s,;]+/gi,
    "$1[redacted]",
  );
  for (const [name, value] of Object.entries(process.env)) {
    if (typeof value !== "string" || value.length < 6) continue;
    if (!/(?:API_?KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH)/i.test(name)) {
      continue;
    }
    text = text.split(value).join("[redacted]");
  }
  text = text.replace(/(^|[\s(])\/(?:[^\s)]*\/)*([^\s)/]+)/g, "$1$2");
  if (text.length > maxLength) {
    text = `${text.slice(0, Math.max(0, maxLength - 3))}...`;
  }
  return text;
}

function sanitizeDiscoveryErrorWithSecrets(
  raw: unknown,
  secrets: readonly string[] = [],
  maxLength = MAX_ERROR_LENGTH,
): string {
  let text = messageOf(raw);
  for (const secret of secrets) {
    if (secret.length > 0) text = text.split(secret).join("[redacted]");
  }
  return sanitizeDiscoveryError(text, maxLength);
}

function positiveTimeout(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;
}

function resolveNow(options: ModelDiscoveryOptions): () => Date {
  const candidate =
    options.clock ??
    options.now ??
    options.dependencies?.now ??
    options.deps?.now;
  if (typeof candidate === "function") return candidate;
  if (candidate instanceof Date) return () => candidate;
  if (
    typeof candidate === "object" &&
    candidate !== null &&
    typeof candidate.now === "function"
  ) {
    return () => candidate.now();
  }
  return () => new Date();
}

function toDate(value: unknown): Date {
  if (value instanceof Date) return value;
  const date = new Date(value as string | number);
  if (!Number.isFinite(date.getTime())) {
    throw new Error("discovery clock returned an invalid date");
  }
  return date;
}

function killChildTree(child: ReturnType<typeof spawn>): void {
  const pid = child.pid;
  if (pid !== undefined && process.platform !== "win32") {
    try {
      process.kill(-pid, "SIGKILL");
      return;
    } catch {
      // Fall back to killing the direct child.
    }
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // The process may have exited just before the timeout fired.
  }
}

export const defaultCommandRunner: DiscoveryCommandRunner = (
  argv,
  options,
) =>
  new Promise<DiscoveryCommandResult>((resolve) => {
    if (argv.length === 0 || argv[0]!.length === 0) {
      resolve({
        exitCode: null,
        signal: null,
        stdout: "",
        stderr: "",
        timedOut: false,
        error: "empty command",
      });
      return;
    }
    let settled = false;
    let timedOut = false;
    let stdout = "";
    let stderr = "";
    let child: ReturnType<typeof spawn> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let killSettleTimer: ReturnType<typeof setTimeout> | undefined;

    const appendBounded = (existing: string, chunk: unknown): string => {
      if (existing.length >= MAX_CHILD_OUTPUT_CHARS) return existing;
      const text = typeof chunk === "string" ? chunk : String(chunk);
      return (existing + text).slice(0, MAX_CHILD_OUTPUT_CHARS);
    };

    const finish = (result: DiscoveryCommandResult): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      if (killSettleTimer !== undefined) clearTimeout(killSettleTimer);
      resolve(result);
    };

    try {
      child = spawn(argv[0]!, argv.slice(1), {
        cwd: options.cwd,
        env: options.env ?? process.env,
        stdio: ["ignore", "pipe", "pipe"],
        shell: false,
        detached: process.platform !== "win32",
      });
    } catch (error) {
      resolve({
        exitCode: null,
        signal: null,
        stdout: "",
        stderr: "",
        timedOut: false,
        error: errorCodeOf(error) ?? messageOf(error),
      });
      return;
    }

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: unknown) => {
      stdout = appendBounded(stdout, chunk);
    });
    child.stderr?.on("data", (chunk: unknown) => {
      stderr = appendBounded(stderr, chunk);
    });
    child.on("error", (error: unknown) => {
      finish({
        exitCode: null,
        signal: null,
        stdout,
        stderr,
        timedOut,
        error: errorCodeOf(error) ?? messageOf(error),
      });
    });
    child.on("close", (code: number | null, signal: string | null) => {
      finish({
        exitCode: code,
        signal,
        stdout,
        stderr,
        timedOut,
      });
    });

    timer = setTimeout(() => {
      timedOut = true;
      if (child !== undefined) killChildTree(child);
      killSettleTimer = setTimeout(() => {
        finish({
          exitCode: null,
          signal: null,
          stdout,
          stderr,
          timedOut: true,
        });
      }, 500);
    }, options.timeoutMs);
  });

async function defaultFetch(
  url: string,
  init?: DiscoveryFetchInit,
): Promise<DiscoveryFetchResponse> {
  const response = await fetch(url, init as RequestInit);
  return response as unknown as DiscoveryFetchResponse;
}

function normalizeCommandResult(
  raw: unknown,
): NormalizedCommandResult {
  const record = isPlainObject(raw) ? raw : {};
  const exitCodeCandidate =
    record["exitCode"] !== undefined
      ? record["exitCode"]
      : record["code"] !== undefined
        ? record["code"]
        : record["status"];
  const exitCode =
    typeof exitCodeCandidate === "number" ? exitCodeCandidate : null;
  const signalCandidate = record["signal"];
  const signal =
    typeof signalCandidate === "string" ? signalCandidate : null;
  const stdout = typeof record["stdout"] === "string" ? record["stdout"] : "";
  const stderr = typeof record["stderr"] === "string" ? record["stderr"] : "";
  const timedOut =
    record["timedOut"] === true || record["timeout"] === true;
  const errorCandidate = record["error"];
  const error =
    errorCandidate === undefined
      ? undefined
      : errorCandidate instanceof Error
        ? messageOf(errorCandidate)
        : String(errorCandidate);
  const normalized: NormalizedCommandResult = {
    exitCode,
    signal,
    stdout,
    stderr,
    timedOut,
  };
  if (error !== undefined) normalized.error = error;
  return normalized;
}

function safeCommandName(command: string | undefined): string {
  if (command === undefined || command.length === 0) return "command";
  const normalized = command.replace(/\\/g, "/");
  const base = path.posix.basename(normalized);
  return sanitizeDiscoveryError(base.length > 0 ? base : "command");
}

function commandFailureMessage(
  result: NormalizedCommandResult,
  argv: readonly string[],
  timeoutMs: number,
): string | undefined {
  if (result.timedOut) return `command timed out after ${timeoutMs}ms`;
  if (result.error !== undefined && result.error.length > 0) {
    if (/ENOENT|not found/i.test(result.error)) {
      return `command not found: ${safeCommandName(argv[0])}`;
    }
    if (result.error === "empty command") {
      return "missing discovery command";
    }
    return `command failed: ${sanitizeDiscoveryError(result.error)}`;
  }
  if (result.exitCode === 0) return undefined;
  if (typeof result.exitCode === "number") {
    return `command exited with code ${result.exitCode}`;
  }
  if (result.signal !== null) {
    return `command terminated by signal ${sanitizeDiscoveryError(result.signal)}`;
  }
  return "command failed";
}

/**
 * Parse a configured command into argv tokens without invoking a shell.
 * Supports single/double quotes and backslash escapes, never expansions.
 */
export function parseDiscoveryCommand(input: unknown): string[] | undefined {
  if (Array.isArray(input)) {
    if (input.length === 0) return undefined;
    const tokens: string[] = [];
    for (const item of input) {
      if (!isNonEmptyString(item)) return undefined;
      tokens.push(item.trim());
    }
    return tokens;
  }
  if (typeof input !== "string") return undefined;
  const text = input.trim();
  if (text.length === 0) return undefined;
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;
  let hasToken = false;

  for (const char of text) {
    if (escaped) {
      current += char;
      escaped = false;
      hasToken = true;
      continue;
    }
    if (char === "\\" && quote !== "'") {
      escaped = true;
      hasToken = true;
      continue;
    }
    if (quote !== null) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
        hasToken = true;
      }
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      hasToken = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    current += char;
    hasToken = true;
  }
  if (escaped || quote !== null) return undefined;
  if (hasToken) tokens.push(current);
  if (tokens.length === 0 || tokens.some((token) => token.length === 0)) {
    return undefined;
  }
  return tokens;
}

function normalizeProviderModelId(
  providerId: string,
  rawValue: string,
): string {
  let value = rawValue.trim();
  const prefix = `${providerId}/`;
  if (value.startsWith(prefix)) {
    const rest = value.slice(prefix.length);
    if (rest.length > 0) value = rest;
  }
  return value.trim();
}

function parseCliModels(
  stdout: string,
  providerId: string,
  filterPrefix: string,
): DiscoveredModel[] {
  const byCanonical = new Map<string, string>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    if (!line.startsWith(filterPrefix)) continue;
    const providerModelId = line.slice(filterPrefix.length).trim();
    if (providerModelId.length === 0) continue;
    const canonicalId = `${providerId}/${providerModelId}`;
    if (!byCanonical.has(canonicalId)) {
      byCanonical.set(canonicalId, providerModelId);
    }
  }
  return [...byCanonical.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([canonicalId, providerModelId]) => ({
      canonicalId,
      providerModelId,
    }));
}

function readCapabilityFlag(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (isPlainObject(value) && typeof value["supported"] === "boolean") {
    return value["supported"];
  }
  return undefined;
}

function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function mapCatalogFacts(
  entry: Record<string, unknown>,
  source: "provider_catalog" | "snapshot",
): CatalogModelFacts {
  const facts: CatalogModelFacts = {};

  const name = entry["name"];
  if (isNonEmptyString(name)) {
    facts.display_name = name.trim();
  }
  const status = entry["status"];
  if (isNonEmptyString(status)) {
    facts.status = status.trim();
  }

  const rawCapabilities = isPlainObject(entry["capabilities"])
    ? entry["capabilities"]
    : undefined;
  const capabilities: Record<string, unknown> = {};
  if (rawCapabilities !== undefined) {
    const tools = readCapabilityFlag(rawCapabilities["tools"]);
    if (tools !== undefined) capabilities["tools"] = tools;
    const reasoning = readCapabilityFlag(rawCapabilities["reasoning"]);
    if (reasoning !== undefined) capabilities["reasoning"] = reasoning;
    const directJson = readCapabilityFlag(rawCapabilities["json"]);
    if (directJson !== undefined) {
      capabilities["json"] = directJson;
    } else {
      const structured = readCapabilityFlag(
        rawCapabilities["structured_output"],
      );
      if (structured !== undefined) capabilities["json"] = structured;
    }
    const directVision = readCapabilityFlag(rawCapabilities["vision"]);
    if (directVision !== undefined) capabilities["vision"] = directVision;
  }
  if (!Object.prototype.hasOwnProperty.call(capabilities, "vision")) {
    const modalities = isPlainObject(entry["modalities"])
      ? entry["modalities"]
      : undefined;
    const inputs = modalities?.["input"];
    if (Array.isArray(inputs)) {
      const stringInputs = inputs.filter(
        (item): item is string => typeof item === "string",
      );
      if (stringInputs.length === inputs.length) {
        capabilities["vision"] = stringInputs.some((item) =>
          item.toLowerCase().startsWith("image"),
        );
      }
    }
  }
  if (Object.keys(capabilities).length > 0) {
    capabilities["source"] = source;
    facts.capabilities = capabilities;
  }

  const rawLimit = isPlainObject(entry["limit"])
    ? entry["limit"]
    : isPlainObject(entry["limits"])
      ? entry["limits"]
      : undefined;
  if (rawLimit !== undefined) {
    const limits: Record<string, unknown> = {};
    const context = readFiniteNumber(rawLimit["context"]);
    if (context !== undefined) limits["context"] = context;
    const output = readFiniteNumber(rawLimit["output"]);
    if (output !== undefined) limits["output"] = output;
    if (Object.keys(limits).length > 0) {
      limits["source"] = source;
      facts.limits = limits;
    }
  }

  const rawCost = isPlainObject(entry["cost"]) ? entry["cost"] : undefined;
  if (rawCost !== undefined) {
    const costGroup = isPlainObject(rawCost["text"])
      ? rawCost["text"]
      : rawCost;
    const inputGroup = isPlainObject(costGroup["input"])
      ? costGroup["input"]
      : undefined;
    const outputGroup = isPlainObject(costGroup["output"])
      ? costGroup["output"]
      : undefined;
    const cacheGroup =
      inputGroup !== undefined && isPlainObject(inputGroup["cache"])
        ? inputGroup["cache"]
        : undefined;
    const inputPerMtok =
      readFiniteNumber(rawCost["input_per_mtok"]) ??
      readFiniteNumber(inputGroup?.["price"]) ??
      (typeof costGroup["input"] === "number"
        ? readFiniteNumber(costGroup["input"])
        : undefined);
    const cachedReadPerMtok =
      readFiniteNumber(rawCost["cached_read_per_mtok"]) ??
      readFiniteNumber(cacheGroup?.["read"]);
    const outputPerMtok =
      readFiniteNumber(rawCost["output_per_mtok"]) ??
      readFiniteNumber(outputGroup?.["price"]) ??
      (typeof costGroup["output"] === "number"
        ? readFiniteNumber(costGroup["output"])
        : undefined);
    const directKnown = rawCost["known"];
    const currencyCandidate = rawCost["currency"] ?? entry["currency"];
    const currency = isNonEmptyString(currencyCandidate)
      ? currencyCandidate.trim()
      : undefined;
    const hasRate =
      inputPerMtok !== undefined ||
      cachedReadPerMtok !== undefined ||
      outputPerMtok !== undefined;
    if (hasRate || typeof directKnown === "boolean" || currency !== undefined) {
      const cost: Record<string, unknown> = {};
      if (typeof directKnown === "boolean") {
        cost["known"] = directKnown;
      } else if (hasRate) {
        cost["known"] = true;
      }
      if (currency !== undefined) cost["currency"] = currency;
      if (inputPerMtok !== undefined) cost["input_per_mtok"] = inputPerMtok;
      if (cachedReadPerMtok !== undefined) {
        cost["cached_read_per_mtok"] = cachedReadPerMtok;
      }
      if (outputPerMtok !== undefined) cost["output_per_mtok"] = outputPerMtok;
      cost["source"] = source;
      facts.cost = cost;
    }
  }

  return facts;
}

function parseCatalogPayload(
  payload: unknown,
  providerId: string,
  source: "provider_catalog" | "snapshot",
): ParsedCatalog {
  let data: unknown[];
  let fetchedAt: string | undefined;
  if (Array.isArray(payload)) {
    data = payload;
  } else if (isPlainObject(payload)) {
    const rawData = payload["data"];
    if (!Array.isArray(rawData)) {
      throw new Error("catalog data must be an array");
    }
    data = rawData;
    const meta = payload["_meta"];
    if (isPlainObject(meta) && isNonEmptyString(meta["fetched_at"])) {
      fetchedAt = meta["fetched_at"].trim();
    }
  } else {
    throw new Error("catalog root must be an object or array");
  }

  const models = new Map<string, CatalogModelFacts>();
  for (const rawEntry of data) {
    if (!isPlainObject(rawEntry)) continue;
    const rawId = rawEntry["id"];
    if (!isNonEmptyString(rawId)) continue;
    const modelId = normalizeProviderModelId(providerId, rawId);
    if (modelId.length === 0) continue;
    if (!models.has(modelId)) {
      models.set(modelId, mapCatalogFacts(rawEntry, source));
    }
  }
  const parsed: ParsedCatalog = { models };
  if (fetchedAt !== undefined) parsed.fetchedAt = fetchedAt;
  return parsed;
}

class DiscoveryFetchFailure extends Error {}

interface FetchJsonEndpointParams {
  url: string;
  timeoutMs: number;
  fetchFn: DiscoveryFetch;
  label: string;
  headers?: Record<string, string>;
  authFailure?: boolean;
  secrets?: readonly string[];
}

async function fetchJsonEndpoint(
  params: FetchJsonEndpointParams,
): Promise<unknown> {
  const {
    url,
    timeoutMs,
    fetchFn,
    label,
    headers,
    authFailure = false,
    secrets = [],
  } = params;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(
        new DiscoveryFetchFailure(
          `${label} fetch timed out after ${timeoutMs}ms`,
        ),
      );
    }, timeoutMs);
  });

  try {
    const requestHeaders: Record<string, string> = headers
      ? { ...headers }
      : { Accept: "application/json" };
    const responsePromise = Promise.resolve().then(() =>
      fetchFn(url, {
        method: "GET",
        headers: requestHeaders,
        signal: controller.signal,
      }),
    );
    const response = await Promise.race([responsePromise, timeoutPromise]);
    if (typeof response !== "object" || response === null) {
      throw new DiscoveryFetchFailure(`${label} fetch failed: invalid response`);
    }
    const responseRecord = response as DiscoveryFetchResponse;
    const status =
      typeof responseRecord.status === "number"
        ? responseRecord.status
        : undefined;
    const ok =
      typeof responseRecord.ok === "boolean" ? responseRecord.ok : undefined;
    if (
      ok === false ||
      (status !== undefined && (status < 200 || status >= 300))
    ) {
      if (authFailure && (status === 401 || status === 403)) {
        throw new DiscoveryFetchFailure(`auth_failed: HTTP ${status}`);
      }
      throw new DiscoveryFetchFailure(
        `${label} fetch failed: HTTP ${status ?? "error"}`,
      );
    }
    const bodyPromise = Promise.resolve().then(async () => {
      try {
        if (typeof responseRecord.json === "function") {
          return await responseRecord.json();
        }
        if (isPlainObject(responseRecord) && "data" in responseRecord) {
          return responseRecord;
        }
        throw new DiscoveryFetchFailure(
          `${label} response has no JSON body`,
        );
      } catch (error) {
        if (error instanceof DiscoveryFetchFailure) throw error;
        if (error instanceof SyntaxError) {
          throw new DiscoveryFetchFailure(`${label} parse failed`);
        }
        throw new DiscoveryFetchFailure(`${label} response unreadable`);
      }
    });
    return await Promise.race([bodyPromise, timeoutPromise]);
  } catch (error) {
    if (error instanceof DiscoveryFetchFailure) throw error;
    if (timedOut || (error instanceof Error && error.name === "AbortError")) {
      throw new DiscoveryFetchFailure(
        `${label} fetch timed out after ${timeoutMs}ms`,
      );
    }
    throw new DiscoveryFetchFailure(
      `${label} fetch failed: ${sanitizeDiscoveryErrorWithSecrets(error, secrets)}`,
    );
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function fetchCatalogPayload(
  url: string,
  timeoutMs: number,
  fetchFn: DiscoveryFetch,
): Promise<unknown> {
  return fetchJsonEndpoint({
    url,
    timeoutMs,
    fetchFn,
    label: "catalog",
  });
}

type CatalogUrlValidation =
  | { ok: true; url: string }
  | { ok: false; error: string };

function validateCatalogUrl(raw: string): CatalogUrlValidation {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return { ok: false, error: "invalid catalog url" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "catalog url must use http or https" };
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return { ok: false, error: "catalog url must not include credentials" };
  }
  return { ok: true, url: parsed.toString() };
}

type SnapshotPathValidation =
  | { ok: true; path: string; label: string }
  | { ok: false; error: string };

function isContainedRelativePath(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative.length > 0 &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function validateCatalogSnapshotPath(
  coreDir: string,
  snapshot: string,
): SnapshotPathValidation {
  const trimmed = snapshot.trim();
  if (
    trimmed.length === 0 ||
    trimmed.includes("\0") ||
    path.isAbsolute(trimmed) ||
    path.win32.isAbsolute(trimmed)
  ) {
    return { ok: false, error: "invalid snapshot path" };
  }
  const segments = trimmed
    .split(/[\\/]+/)
    .filter((segment) => segment.length > 0);
  if (segments.length === 0 || segments.some((segment) => segment === "..")) {
    return {
      ok: false,
      error: "snapshot path must stay within core directory",
    };
  }
  const root = path.resolve(coreDir);
  const resolved = path.resolve(root, trimmed);
  if (!isContainedRelativePath(root, resolved)) {
    return {
      ok: false,
      error: "snapshot path must stay within core directory",
    };
  }
  if (existsSync(resolved)) {
    const canonicalRoot = canonicalTargetPath(root);
    const canonicalSnapshot = canonicalTargetPath(resolved);
    if (!isContainedRelativePath(canonicalRoot, canonicalSnapshot)) {
      return {
        ok: false,
        error: "snapshot path must stay within core directory",
      };
    }
  }
  const label = path.relative(root, resolved).split(path.sep).join("/");
  return { ok: true, path: resolved, label };
}

/**
 * Join a configured provider endpoint with the configured models path without
 * duplicating a trailing /v1 segment. Only HTTP(S) model-list endpoints are
 * accepted; credentials, query strings, and fragments are rejected.
 */
export function joinDiscoveryUrl(baseUrl: string, modelsPath: string): string {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl.trim());
  } catch {
    throw new Error("invalid provider endpoint URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("provider endpoint must use http or https");
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new Error("provider endpoint must not include credentials");
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    throw new Error("provider endpoint must not include query or hash");
  }
  let path = modelsPath.trim();
  if (path.length === 0) throw new Error("models_path is required");
  if (path.includes("?") || path.includes("#")) {
    throw new Error("models_path must be a path without query or hash");
  }
  if (!path.startsWith("/")) path = `/${path}`;
  path = path.replace(/\/+/g, "/").replace(/\/+$/, "");
  if (path.length === 0) throw new Error("models_path is required");

  const basePath = parsed.pathname.replace(/\/+$/, "");
  if (/(?:^|\/)v1$/i.test(basePath) && /^\/v1(?:\/|$)/i.test(path)) {
    path = path.slice(3);
  }
  const joinedPath = `${basePath}${path}`;
  if (!joinedPath.toLowerCase().endsWith("/models")) {
    throw new Error("models_path must target a /models endpoint");
  }
  parsed.pathname = joinedPath;
  return parsed.toString();
}

function buildLockModels(
  discovered: readonly DiscoveredModel[],
  catalog: ParsedCatalog | undefined,
  catalogSource: "provider_catalog" | "snapshot" | undefined,
): ModelsLockModel[] {
  return discovered.map(({ canonicalId, providerModelId }) => {
    const model: ModelsLockModel = {
      id: canonicalId,
      provider_model_id: providerModelId,
    };
    const facts = catalog?.models.get(providerModelId);
    if (facts !== undefined) {
      if (facts.display_name !== undefined) {
        model.display_name = facts.display_name;
      }
      if (facts.status !== undefined) model.status = facts.status;
      if (facts.capabilities !== undefined) {
        model.capabilities = { ...facts.capabilities };
      }
      if (facts.limits !== undefined) model.limits = { ...facts.limits };
      if (facts.cost !== undefined) model.cost = { ...facts.cost };
      if (catalogSource !== undefined) model.source = catalogSource;
    }
    return model;
  });
}

function priorModels(existing: ModelsLockProvider | undefined): ModelsLockModel[] {
  if (existing === undefined || !Array.isArray(existing.models)) return [];
  return existing.models.map((model) =>
    isPlainObject(model) ? { ...model } : model,
  );
}

function providerErrorEntry(
  existing: ModelsLockProvider | undefined,
  message: string,
  generatedAt: string,
  errors?: readonly string[],
): ModelsLockProvider {
  const safeMessage = sanitizeDiscoveryError(message);
  const safeErrors = (
    errors !== undefined && errors.length > 0 ? errors : [safeMessage]
  ).map((item) => sanitizeDiscoveryError(item));
  const provider: ModelsLockProvider = {
    status: "error",
    last_attempt_at: generatedAt,
    error: safeMessage,
    errors: safeErrors,
    models: priorModels(existing),
  };
  if (existing !== undefined) {
    if (isNonEmptyString(existing.fetched_at)) {
      provider.fetched_at = existing.fetched_at;
    }
    if (isNonEmptyString(existing.source)) {
      provider.source = existing.source;
    }
    if (isNonEmptyString(existing.endpoint)) {
      provider.endpoint = existing.endpoint;
    }
    if (isPlainObject(existing.catalog)) {
      provider.catalog = { ...existing.catalog };
    }
    if (isPlainObject(existing.observations)) {
      provider.observations = { ...existing.observations };
    }
    if (isPlainObject(existing.runtime)) {
      provider.runtime = { ...existing.runtime };
    }
  }
  return provider;
}

async function discoverCliProvider(params: {
  providerId: string;
  providerConfig: Record<string, unknown>;
  existing: ModelsLockProvider | undefined;
  coreDir: string;
  generatedAt: string;
  commandTimeoutMs: number;
  catalogTimeoutMs: number;
  runCommand: DiscoveryCommandRunner;
  fetchFn: DiscoveryFetch;
}): Promise<ProviderDiscoveryOutcome> {
  const {
    providerId,
    providerConfig,
    existing,
    coreDir,
    generatedAt,
    commandTimeoutMs,
    catalogTimeoutMs,
    runCommand,
    fetchFn,
  } = params;

  const discoveryConfig = isPlainObject(providerConfig["discovery"])
    ? providerConfig["discovery"]
    : undefined;
  if (discoveryConfig === undefined) {
    const message = "missing discovery configuration";
    const lockProvider = providerErrorEntry(existing, message, generatedAt);
    return {
      lockProvider,
      summary: buildProviderSummary(providerId, true, lockProvider),
    };
  }

  const argv = parseDiscoveryCommand(discoveryConfig["command"]);
  if (argv === undefined) {
    const message = "missing or invalid discovery.command";
    const lockProvider = providerErrorEntry(existing, message, generatedAt);
    return {
      lockProvider,
      summary: buildProviderSummary(providerId, true, lockProvider),
    };
  }

  const filterPrefix = isNonEmptyString(discoveryConfig["filter_prefix"])
    ? discoveryConfig["filter_prefix"].trim()
    : `${providerId}/`;

  let commandOutcome: NormalizedCommandResult;
  try {
    commandOutcome = normalizeCommandResult(
      await runCommand(argv, { timeoutMs: commandTimeoutMs }),
    );
  } catch (error) {
    commandOutcome = {
      exitCode: null,
      signal: null,
      stdout: "",
      stderr: "",
      timedOut: false,
      error: messageOf(error),
    };
  }
  const failure = commandFailureMessage(
    commandOutcome,
    argv,
    commandTimeoutMs,
  );
  if (failure !== undefined) {
    const lockProvider = providerErrorEntry(existing, failure, generatedAt);
    return {
      lockProvider,
      summary: buildProviderSummary(providerId, true, lockProvider),
    };
  }

  const discovered = parseCliModels(
    commandOutcome.stdout,
    providerId,
    filterPrefix,
  );

  const catalogConfig = isPlainObject(discoveryConfig["catalog"])
    ? discoveryConfig["catalog"]
    : undefined;
  if (catalogConfig === undefined) {
    const lockProvider: ModelsLockProvider = {
      status: "ok",
      fetched_at: generatedAt,
      last_attempt_at: generatedAt,
      models: buildLockModels(discovered, undefined, undefined),
    };
    return {
      lockProvider,
      summary: buildProviderSummary(providerId, true, lockProvider),
    };
  }

  const rawCatalogUrl = isNonEmptyString(catalogConfig["url"])
    ? catalogConfig["url"].trim()
    : undefined;
  const snapshotConfig = isNonEmptyString(catalogConfig["snapshot"])
    ? catalogConfig["snapshot"].trim()
    : DEFAULT_OPENCODE_GO_CATALOG_SNAPSHOT;
  const catalogMetadata: ModelsLockCatalogMetadata = {
    attempted_at: generatedAt,
  };

  let catalogUrl: string | undefined;
  let liveError: string | undefined;
  if (rawCatalogUrl === undefined) {
    liveError = "catalog url not configured";
  } else {
    const validatedUrl = validateCatalogUrl(rawCatalogUrl);
    if (validatedUrl.ok) {
      catalogUrl = validatedUrl.url;
      catalogMetadata["url"] = validatedUrl.url;
    } else {
      liveError = validatedUrl.error;
    }
  }

  let snapshotPath: string | undefined;
  let snapshotError: string | undefined;
  if (snapshotConfig === undefined) {
    snapshotError = "snapshot not configured";
  } else {
    const validatedSnapshot = validateCatalogSnapshotPath(
      coreDir,
      snapshotConfig,
    );
    if (validatedSnapshot.ok) {
      snapshotPath = validatedSnapshot.path;
      catalogMetadata["snapshot"] = validatedSnapshot.label;
    } else {
      snapshotError = validatedSnapshot.error;
    }
  }

  let liveCatalog: ParsedCatalog | undefined;
  if (liveError === undefined && catalogUrl !== undefined) {
    try {
      const payload = await fetchCatalogPayload(
        catalogUrl,
        catalogTimeoutMs,
        fetchFn,
      );
      liveCatalog = parseCatalogPayload(
        payload,
        providerId,
        "provider_catalog",
      );
    } catch (error) {
      liveError = sanitizeDiscoveryError(error);
    }
  }

  if (liveCatalog !== undefined) {
    catalogMetadata["status"] = "ok";
    catalogMetadata["source"] = "provider_catalog";
    catalogMetadata["fetched_at"] = generatedAt;
    const lockProvider: ModelsLockProvider = {
      status: "ok",
      source: "provider_catalog",
      fetched_at: generatedAt,
      last_attempt_at: generatedAt,
      catalog: catalogMetadata,
      models: buildLockModels(
        discovered,
        liveCatalog,
        "provider_catalog",
      ),
    };
    return {
      lockProvider,
      summary: buildProviderSummary(providerId, true, lockProvider),
    };
  }

  const liveFailure = liveError ?? "catalog fetch failed";
  let snapshotCatalog: ParsedCatalog | undefined;
  if (snapshotError === undefined && snapshotPath !== undefined) {
    let raw: string | undefined;
    try {
      raw = readFileSync(snapshotPath, "utf8");
    } catch {
      snapshotError = "snapshot unavailable";
    }
    if (raw !== undefined) {
      try {
        const parsed: unknown = JSON.parse(raw);
        snapshotCatalog = parseCatalogPayload(parsed, providerId, "snapshot");
      } catch (error) {
        if (error instanceof SyntaxError) {
          snapshotError = "snapshot parse failed";
        } else {
          snapshotError = sanitizeDiscoveryError(
            `snapshot unavailable: ${sanitizeDiscoveryError(error)}`,
          );
        }
      }
    }
  }

  if (snapshotCatalog !== undefined) {
    catalogMetadata["status"] = "fallback";
    catalogMetadata["source"] = "snapshot";
    catalogMetadata["fetched_at"] =
      snapshotCatalog.fetchedAt ?? generatedAt;
    catalogMetadata["error"] = liveFailure;
    catalogMetadata["errors"] = [liveFailure];
    const lockProvider: ModelsLockProvider = {
      status: "partial",
      source: "snapshot",
      fetched_at: generatedAt,
      last_attempt_at: generatedAt,
      error: liveFailure,
      errors: [liveFailure],
      catalog: catalogMetadata,
      models: buildLockModels(discovered, snapshotCatalog, "snapshot"),
    };
    return {
      lockProvider,
      summary: buildProviderSummary(providerId, true, lockProvider),
    };
  }

  const snapshotFailure = snapshotError ?? "snapshot unavailable";
  const combinedError = sanitizeDiscoveryError(
    `${liveFailure}; ${snapshotFailure}`,
  );
  catalogMetadata["status"] = "unavailable";
  catalogMetadata["error"] = liveFailure;
  catalogMetadata["errors"] = [liveFailure, snapshotFailure];
  const lockProvider: ModelsLockProvider = {
    status: "partial",
    fetched_at: generatedAt,
    last_attempt_at: generatedAt,
    error: combinedError,
    errors: [liveFailure, snapshotFailure],
    catalog: catalogMetadata,
    models: buildLockModels(discovered, undefined, undefined),
  };
  return {
    lockProvider,
    summary: buildProviderSummary(providerId, true, lockProvider),
  };
}

function parseHttpModelsData(payload: unknown): Record<string, unknown>[] {
  let data: unknown[];
  if (Array.isArray(payload)) {
    data = payload;
  } else if (isPlainObject(payload)) {
    const rawData = payload["data"];
    if (!Array.isArray(rawData)) {
      throw new Error("models data must be an array");
    }
    data = rawData;
  } else {
    throw new Error("models root must be an object or array");
  }
  return data.filter(isPlainObject);
}

interface HttpModelItem {
  providerModelId: string;
  entry: Record<string, unknown>;
}

function extractHttpModels(
  providerId: string,
  entries: readonly Record<string, unknown>[],
): HttpModelItem[] {
  const seen = new Set<string>();
  const items: HttpModelItem[] = [];
  for (const entry of entries) {
    const rawId = entry["id"];
    if (!isNonEmptyString(rawId)) continue;
    const providerModelId = normalizeProviderModelId(providerId, rawId);
    if (providerModelId.length === 0 || seen.has(providerModelId)) continue;
    seen.add(providerModelId);
    items.push({ providerModelId, entry });
  }
  return items;
}

function observedRuntimeStatus(entry: Record<string, unknown>): string | undefined {
  const rawStatus = entry["status"];
  if (!isPlainObject(rawStatus)) return undefined;
  const value = rawStatus["value"];
  return isNonEmptyString(value) ? value.trim() : undefined;
}

function observedContextLimit(entry: Record<string, unknown>): number | undefined {
  const meta = entry["meta"];
  if (!isPlainObject(meta)) return undefined;
  const context = readFiniteNumber(meta["n_ctx"]);
  return context !== undefined && context > 0 ? context : undefined;
}

function observedVision(entry: Record<string, unknown>): boolean | undefined {
  const architecture = entry["architecture"];
  if (!isPlainObject(architecture)) return undefined;
  const modalities = architecture["input_modalities"];
  if (!Array.isArray(modalities)) return undefined;
  const hasImage = modalities.some((item) => {
    if (typeof item !== "string") return false;
    return item.trim().toLowerCase().startsWith("image");
  });
  return hasImage ? true : undefined;
}

function buildStrataObservations(
  items: readonly HttpModelItem[],
): Record<string, unknown> {
  const observations: Record<string, unknown> = {};
  for (const { providerModelId, entry } of items) {
    const observation: Record<string, unknown> = {};
    const status = observedRuntimeStatus(entry);
    if (status !== undefined) observation["runtime"] = { status };
    const context = observedContextLimit(entry);
    if (context !== undefined) {
      observation["limits"] = { context, source: "provider_catalog" };
    }
    if (observedVision(entry) === true) {
      observation["capabilities"] = { vision: true, source: "provider_catalog" };
    }
    observations[providerModelId] = observation;
  }
  return observations;
}

function buildLlamaLockModel(
  providerId: string,
  item: HttpModelItem,
): ModelsLockModel {
  const { providerModelId, entry } = item;
  const model: ModelsLockModel = {
    id: `${providerId}/${providerModelId}`,
    provider_model_id: providerModelId,
  };
  const status = observedRuntimeStatus(entry);
  if (status !== undefined) model.runtime = { status };
  let hasFacts = false;
  const context = observedContextLimit(entry);
  if (context !== undefined) {
    model.limits = { context, source: "provider_catalog" };
    hasFacts = true;
  }
  if (observedVision(entry) === true) {
    model.capabilities = { vision: true, source: "provider_catalog" };
    hasFacts = true;
  }
  if (hasFacts) model.source = "provider_catalog";
  return model;
}

function buildIdOnlyLockModel(
  providerId: string,
  providerModelId: string,
): ModelsLockModel {
  return {
    id: `${providerId}/${providerModelId}`,
    provider_model_id: providerModelId,
  };
}

interface HttpDiscoveryParams {
  providerId: string;
  providerConfig: Record<string, unknown>;
  existing: ModelsLockProvider | undefined;
  generatedAt: string;
  localHttpTimeoutMs: number;
  cloudHttpTimeoutMs: number;
  fetchFn: DiscoveryFetch;
  env: NodeJS.ProcessEnv;
}

async function discoverHttpProvider(
  params: HttpDiscoveryParams,
): Promise<ProviderDiscoveryOutcome> {
  const {
    providerId,
    providerConfig,
    existing,
    generatedAt,
    localHttpTimeoutMs,
    cloudHttpTimeoutMs,
    fetchFn,
    env,
  } = params;

  const fail = (
    message: string,
    errors?: readonly string[],
  ): ProviderDiscoveryOutcome => {
    const lockProvider = providerErrorEntry(
      existing,
      message,
      generatedAt,
      errors,
    );
    return {
      lockProvider,
      summary: buildProviderSummary(providerId, true, lockProvider),
    };
  };

  const discoveryConfig = isPlainObject(providerConfig["discovery"])
    ? providerConfig["discovery"]
    : undefined;
  if (discoveryConfig === undefined) {
    return fail("missing discovery configuration");
  }
  const modelsPath = isNonEmptyString(discoveryConfig["models_path"])
    ? discoveryConfig["models_path"].trim()
    : undefined;
  if (modelsPath === undefined) {
    return fail("missing or invalid discovery.models_path");
  }

  const directOnly =
    discoveryConfig["direct_only"] === true ||
    providerConfig["direct_only"] === true;
  const rawDirectUrls = Array.isArray(providerConfig["direct_urls"])
    ? providerConfig["direct_urls"]
    : Array.isArray(discoveryConfig["direct_urls"])
      ? discoveryConfig["direct_urls"]
      : [];
  const directUrls = rawDirectUrls
    .filter(isNonEmptyString)
    .map((value) => value.trim());

  let bases: string[];
  if (directOnly) {
    if (directUrls.length === 0) {
      return fail("missing direct_urls for direct-only provider");
    }
    bases = directUrls;
  } else {
    const baseUrl = isNonEmptyString(providerConfig["base_url"])
      ? providerConfig["base_url"].trim()
      : isNonEmptyString(discoveryConfig["base_url"])
        ? discoveryConfig["base_url"].trim()
        : undefined;
    const origin = isNonEmptyString(discoveryConfig["origin"])
      ? discoveryConfig["origin"].trim()
      : isNonEmptyString(providerConfig["origin"])
        ? providerConfig["origin"].trim()
        : undefined;
    const configuredBase = baseUrl ?? origin;
    if (configuredBase !== undefined) {
      bases = [configuredBase];
    } else if (directUrls.length > 0) {
      bases = directUrls;
    } else {
      return fail("missing provider base_url or direct_urls");
    }
  }

  const locality = isNonEmptyString(providerConfig["locality"])
    ? providerConfig["locality"].trim().toLowerCase()
    : providerId === "strata" || providerId === "llama"
      ? "local"
      : "cloud";
  const timeoutMs =
    locality === "local" ? localHttpTimeoutMs : cloudHttpTimeoutMs;

  const authConfig = isPlainObject(providerConfig["auth"])
    ? providerConfig["auth"]
    : undefined;
  const authMode = isNonEmptyString(authConfig?.["mode"])
    ? authConfig["mode"].trim().toLowerCase()
    : "none";
  const headers: Record<string, string> = { Accept: "application/json" };
  const secrets: string[] = [];
  let authFailure = false;
  if (authMode === "env" || providerId === "deepseek") {
    const keyEnv = isNonEmptyString(authConfig?.["key_env"])
      ? authConfig["key_env"].trim()
      : undefined;
    if (keyEnv === undefined) {
      return fail("auth_missing: auth.key_env is not configured");
    }
    const rawKey = env[keyEnv];
    if (typeof rawKey !== "string" || rawKey.trim().length === 0) {
      return fail(
        sanitizeDiscoveryErrorWithSecrets(
          `auth_missing: environment variable ${keyEnv} is not set`,
          secrets,
        ),
      );
    }
    if (/[\r\n]/.test(rawKey)) {
      return fail(
        sanitizeDiscoveryErrorWithSecrets(
          `auth_missing: environment variable ${keyEnv} is invalid`,
          secrets,
        ),
      );
    }
    const apiKey = rawKey.trim();
    secrets.push(rawKey, apiKey);
    headers["Authorization"] = `Bearer ${apiKey}`;
    authFailure = true;
  }

  const failures: string[] = [];
  for (const base of bases) {
    let url: string;
    try {
      url = joinDiscoveryUrl(base, modelsPath);
    } catch (error) {
      failures.push(sanitizeDiscoveryErrorWithSecrets(error, secrets));
      continue;
    }
    try {
      const payload = await fetchJsonEndpoint({
        url,
        timeoutMs,
        fetchFn,
        label: "models",
        headers,
        authFailure,
        secrets,
      });
      const entries = parseHttpModelsData(payload);
      const items = extractHttpModels(providerId, entries);
      let lockProvider: ModelsLockProvider;
      if (providerId === "strata") {
        lockProvider = {
          status: "ok",
          source: "provider_catalog",
          fetched_at: generatedAt,
          last_attempt_at: generatedAt,
          models: [],
          observations: buildStrataObservations(items),
        };
      } else if (providerId === "llama") {
        lockProvider = {
          status: "ok",
          source: "provider_catalog",
          fetched_at: generatedAt,
          last_attempt_at: generatedAt,
          models: items.map((item) => buildLlamaLockModel(providerId, item)),
        };
      } else {
        lockProvider = {
          status: "ok",
          source: "provider_catalog",
          fetched_at: generatedAt,
          last_attempt_at: generatedAt,
          models: items.map((item) =>
            buildIdOnlyLockModel(providerId, item.providerModelId),
          ),
        };
      }
      return {
        lockProvider,
        summary: buildProviderSummary(providerId, true, lockProvider),
      };
    } catch (error) {
      failures.push(sanitizeDiscoveryErrorWithSecrets(error, secrets));
    }
  }

  const combined =
    failures.length === 1
      ? failures[0]!
      : sanitizeDiscoveryErrorWithSecrets(failures.join("; "), secrets);
  return fail(combined, failures);
}

function canonicalModelId(
  providerId: string,
  model: ModelsLockModel,
): string {
  const id = model.id;
  const prefix = `${providerId}/`;
  if (isNonEmptyString(id) && id.trim().startsWith(prefix)) {
    return id.trim();
  }
  const explicit = model.provider_model_id;
  const raw = isNonEmptyString(explicit)
    ? explicit
    : isNonEmptyString(id)
      ? id
      : "";
  if (raw.length === 0) return `${providerId}/`;
  const value = raw.trim();
  const stripped = value.startsWith(prefix) && value.length > prefix.length
    ? value.slice(prefix.length)
    : value;
  return `${providerId}/${stripped}`;
}

function buildProviderSummary(
  providerId: string,
  enabled: boolean,
  provider: ModelsLockProvider,
): ModelDiscoveryProviderResult {
  const models = Array.isArray(provider.models) ? provider.models : [];
  const summary: ModelDiscoveryProviderResult = {
    id: providerId,
    enabled,
    status: isNonEmptyString(provider.status)
      ? provider.status.trim()
      : "unknown",
    model_count: models.length,
    model_ids: models.map((model) => canonicalModelId(providerId, model)),
  };
  if (isNonEmptyString(provider.source)) summary.source = provider.source.trim();
  if (isNonEmptyString(provider.fetched_at)) {
    summary.fetched_at = provider.fetched_at.trim();
  }
  if (isNonEmptyString(provider.last_attempt_at)) {
    summary.last_attempt_at = provider.last_attempt_at.trim();
  }
  if (typeof provider.error === "string" && provider.error.length > 0) {
    summary.error = provider.error;
  }
  if (Array.isArray(provider.errors) && provider.errors.length > 0) {
    summary.errors = [...provider.errors];
  }
  if (isPlainObject(provider.catalog)) {
    summary.catalog = { ...provider.catalog };
  }
  if (isPlainObject(provider.observations)) {
    summary.observations = { ...provider.observations };
  }
  return summary;
}

export async function refreshModels(
  options: ModelDiscoveryOptions,
): Promise<ModelDiscoveryResult> {
  const coreDir = path.resolve(options.coreDir);
  const dryRun = options.dryRun === true;
  const clock = resolveNow(options);
  const generatedDate = toDate(clock());
  const generatedAt = generatedDate.toISOString();
  const timeoutFallback = DEFAULT_DISCOVERY_TIMEOUT_MS;
  const commandTimeoutMs = positiveTimeout(
    options.commandTimeoutMs ??
      options.timeouts?.commandMs ??
      options.timeoutMs ??
      options.dependencies?.commandTimeoutMs ??
      options.deps?.commandTimeoutMs,
    timeoutFallback,
  );
  const catalogTimeoutMs = positiveTimeout(
    options.catalogTimeoutMs ??
      options.timeouts?.catalogMs ??
      options.timeoutMs ??
      options.dependencies?.catalogTimeoutMs ??
      options.deps?.catalogTimeoutMs,
    timeoutFallback,
  );
  const localHttpTimeoutMs = positiveTimeout(
    options.localHttpTimeoutMs ??
      options.timeouts?.localHttpMs ??
      options.timeouts?.httpMs ??
      options.httpTimeoutMs ??
      options.dependencies?.localHttpTimeoutMs ??
      options.dependencies?.httpTimeoutMs ??
      options.deps?.localHttpTimeoutMs ??
      options.deps?.httpTimeoutMs ??
      options.timeoutMs,
    DEFAULT_LOCAL_HTTP_TIMEOUT_MS,
  );
  const cloudHttpTimeoutMs = positiveTimeout(
    options.cloudHttpTimeoutMs ??
      options.timeouts?.cloudHttpMs ??
      options.timeouts?.httpMs ??
      options.httpTimeoutMs ??
      options.dependencies?.cloudHttpTimeoutMs ??
      options.dependencies?.httpTimeoutMs ??
      options.deps?.cloudHttpTimeoutMs ??
      options.deps?.httpTimeoutMs ??
      options.timeoutMs,
    DEFAULT_CLOUD_HTTP_TIMEOUT_MS,
  );
  const runCommand: DiscoveryCommandRunner =
    options.runCommand ??
    options.commandRunner ??
    options.runner ??
    options.exec ??
    options.dependencies?.runCommand ??
    options.deps?.runCommand ??
    defaultCommandRunner;
  const fetchFn: DiscoveryFetch =
    options.fetch ??
    options.httpFetch ??
    options.fetchImpl ??
    options.dependencies?.fetch ??
    options.deps?.fetch ??
    defaultFetch;
  const env: NodeJS.ProcessEnv =
    options.env ??
    options.dependencies?.env ??
    options.deps?.env ??
    process.env;

  const lockPath = modelsLockPath(coreDir);
  const lockTargetPath = canonicalTargetPath(lockPath);
  const lockState = readModelsLock(coreDir, { now: generatedDate });
  const existingLock = lockState.lock;

  const providersDocument = readConfigDocument(
    coreDir,
    "providers.yaml",
  ).document;
  if (existsSync(path.join(coreDir, "models.yaml"))) {
    readConfigDocument(coreDir, "models.yaml");
  }
  if (!isPlainObject(providersDocument)) {
    throw new Error("providers.yaml root must be a mapping");
  }
  const rawProviders = providersDocument["providers"];
  if (!isPlainObject(rawProviders)) {
    throw new Error("providers.yaml providers must be an object map");
  }

  const lockProviders: Record<string, ModelsLockProvider> = {};
  const resultProviders: Record<string, ModelDiscoveryProviderResult> = {};

  for (const [providerId, rawProviderConfig] of Object.entries(rawProviders)) {
    if (!isPlainObject(rawProviderConfig)) {
      throw new Error(`provider "${providerId}" must be an object`);
    }
    const enabled = rawProviderConfig["enabled"] === true;
    const existingProvider = existingLock?.providers[providerId];

    if (!enabled) {
      const skipped: ModelsLockProvider = {
        status: "skipped",
        models: [],
      };
      lockProviders[providerId] = skipped;
      resultProviders[providerId] = buildProviderSummary(
        providerId,
        false,
        skipped,
      );
      continue;
    }

    const discoveryConfig = isPlainObject(rawProviderConfig["discovery"])
      ? rawProviderConfig["discovery"]
      : undefined;
    const method = isNonEmptyString(discoveryConfig?.["method"])
      ? discoveryConfig["method"].trim().toLowerCase()
      : undefined;
    const supportsHttpDiscovery =
      discoveryConfig !== undefined && method === "http";
    const supportsCliDiscovery =
      discoveryConfig !== undefined &&
      (method === "cli" ||
        (method === undefined && providerId === "opencode-go"));
    if (!supportsHttpDiscovery && !supportsCliDiscovery) {
      // Unknown/other methods preserve any existing valid lock entry rather
      // than inventing status.
      if (existingProvider !== undefined) {
        lockProviders[providerId] = existingProvider;
        resultProviders[providerId] = buildProviderSummary(
          providerId,
          true,
          existingProvider,
        );
      }
      continue;
    }

    const outcome = supportsHttpDiscovery
      ? await discoverHttpProvider({
          providerId,
          providerConfig: rawProviderConfig,
          existing: existingProvider,
          generatedAt,
          localHttpTimeoutMs,
          cloudHttpTimeoutMs,
          fetchFn,
          env,
        })
      : await discoverCliProvider({
          providerId,
          providerConfig: rawProviderConfig,
          existing: existingProvider,
          coreDir,
          generatedAt,
          commandTimeoutMs,
          catalogTimeoutMs,
          runCommand,
          fetchFn,
        });
    lockProviders[providerId] = outcome.lockProvider;
    resultProviders[providerId] = outcome.summary;
  }

  const lockDocument: ModelsLockDocument = {
    version: MODELS_LOCK_VERSION,
    generated_at: generatedAt,
    providers: lockProviders,
  };
  const serialized = serializeModelsLock(lockDocument);
  const candidateBytes = Buffer.from(serialized, "utf8");
  let existingBytes: Buffer | undefined;
  try {
    existingBytes = readFileSync(lockTargetPath);
  } catch {
    existingBytes = undefined;
  }
  const changed =
    existingBytes === undefined || !existingBytes.equals(candidateBytes);

  if (!dryRun && changed) {
    const directory = path.dirname(lockTargetPath);
    writeFileAtomic(lockTargetPath, candidateBytes, {
      createParent: !existsSync(directory),
    });
  }

  const counts: ModelDiscoveryCounts = {
    providers: 0,
    ok: 0,
    partial: 0,
    error: 0,
    skipped: 0,
    models: 0,
    errors: 0,
  };
  let hasIssues = false;
  for (const provider of Object.values(resultProviders)) {
    counts.providers += 1;
    counts.models += provider.model_count;
    if (provider.status === "ok") counts.ok += 1;
    else if (provider.status === "partial") counts.partial += 1;
    else if (provider.status === "error") counts.error += 1;
    else if (provider.status === "skipped") counts.skipped += 1;
    const providerErrors = provider.errors ?? (provider.error ? [provider.error] : []);
    counts.errors += providerErrors.length;
    if (
      provider.status === "error" ||
      provider.status === "partial" ||
      providerErrors.length > 0
    ) {
      hasIssues = true;
    }
  }

  return {
    ok: !hasIssues,
    coreDir,
    lockPath,
    changed,
    dryRun,
    generatedAt,
    providers: resultProviders,
    counts,
  };
}

export type RefreshModelsOptions = ModelDiscoveryOptions;
export type RefreshModelsResult = ModelDiscoveryResult;
export type ModelDiscoveryProvider = ModelDiscoveryProviderResult;
export const discoverModels = refreshModels;
export const runModelDiscovery = refreshModels;
export const refreshModelDiscovery = refreshModels;
export const refreshModelsLock = refreshModels;
export const discoverProviderModels = refreshModels;

export function createModelDiscovery(
  defaults: Partial<ModelDiscoveryOptions>,
): (options: ModelDiscoveryOptions) => Promise<ModelDiscoveryResult> {
  return (options) =>
    refreshModels({
      ...defaults,
      ...options,
      ...(defaults.dependencies !== undefined || options.dependencies !== undefined
        ? {
            dependencies: {
              ...defaults.dependencies,
              ...options.dependencies,
            },
          }
        : {}),
      ...(defaults.deps !== undefined || options.deps !== undefined
        ? { deps: { ...defaults.deps, ...options.deps } }
        : {}),
    });
}
