import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { stringify } from "yaml";
import {
  DEFAULT_CLOUD_HTTP_TIMEOUT_MS,
  DEFAULT_LOCAL_HTTP_TIMEOUT_MS,
  joinDiscoveryUrl,
  refreshModels,
  type DiscoveryFetch,
  type DiscoveryFetchInit,
} from "../src/config/model-discovery";
import {
  lockDiscoveredModelIds,
  modelsLockPath,
  readModelsLock,
  resolveModelsCatalog,
  type ModelsLockDocument,
} from "../src/config/models-lock";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const FIXED_NOW = new Date("2026-12-28T15:30:45.123Z");
const FIXED_ISO = FIXED_NOW.toISOString();
const LATER_NOW = new Date("2026-12-29T10:00:00.000Z");
const LATER_ISO = LATER_NOW.toISOString();

interface FetchCall {
  url: string;
  init?: DiscoveryFetchInit | undefined;
}

function makeTempDir(prefix = "alh-http-discovery-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeText(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, content);
}

function writeCore(
  providers: Record<string, unknown>,
  models: unknown[] = [],
): string {
  const dir = makeTempDir();
  writeText(
    path.join(dir, "providers.yaml"),
    stringify({ version: 1, providers }, { lineWidth: 0 }),
  );
  writeText(
    path.join(dir, "models.yaml"),
    stringify({ version: 1, models }, { lineWidth: 0 }),
  );
  return dir;
}

function jsonResponse(payload: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  };
}

function strataConfig(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type: "openai_compatible",
    enabled: true,
    optional: false,
    locality: "local",
    data_class: "internal",
    base_url: "http://127.0.0.1:8090/v1",
    direct_urls: ["http://127.0.0.1:8080/v1"],
    auth: { mode: "none" },
    discovery: {
      method: "http",
      direct_only: true,
      origin: "http://127.0.0.1:8090",
      models_path: "/v1/models",
      props_path: "/props",
      metrics_path: "/metrics",
      preflight: ["props", "metrics"],
    },
    health: { method: "preflight", probe: "/props" },
    ...overrides,
  };
}

function llamaConfig(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type: "openai_compatible",
    enabled: true,
    optional: false,
    locality: "local",
    data_class: "internal",
    base_url: "http://127.0.0.1:9930/v1",
    auth: { mode: "none" },
    discovery: {
      method: "http",
      origin: "http://127.0.0.1:9930",
      models_path: "/v1/models",
      exposes: [
        "model_id",
        "status.value",
        "meta.n_ctx",
        "architecture.input_modalities",
      ],
    },
    ...overrides,
  };
}

function deepseekConfig(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type: "openai_compatible",
    enabled: false,
    optional: true,
    locality: "cloud",
    data_class: "external",
    base_url: "https://api.deepseek.com/v1",
    auth: { mode: "env", key_env: "DEEPSEEK_API_KEY" },
    discovery: { method: "http", models_path: "/models" },
    status: "unverified",
    ...overrides,
  };
}

function listTempFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true })
    .map((entry) => String(entry))
    .filter((entry) => entry.includes(".tmp") || entry.includes(".bak"));
}

describe("safe discovery URL joining", () => {
  test("avoids duplicate /v1 and rejects non-models or credential-bearing URLs", () => {
    expect(
      joinDiscoveryUrl("http://127.0.0.1:8080/v1", "/v1/models"),
    ).toBe("http://127.0.0.1:8080/v1/models");
    expect(
      joinDiscoveryUrl("http://127.0.0.1:8080/v1/", "/v1/models"),
    ).toBe("http://127.0.0.1:8080/v1/models");
    expect(
      joinDiscoveryUrl("https://api.deepseek.com/v1", "/models"),
    ).toBe("https://api.deepseek.com/v1/models");
    expect(
      joinDiscoveryUrl("http://127.0.0.1:9930", "/v1/models"),
    ).toBe("http://127.0.0.1:9930/v1/models");
    expect(
      joinDiscoveryUrl("http://127.0.0.1:9930/v1", "/v1/models"),
    ).toBe("http://127.0.0.1:9930/v1/models");

    expect(() => joinDiscoveryUrl("http://127.0.0.1:8080/v1", "/props")).toThrow(
      /\/models/,
    );
    expect(() =>
      joinDiscoveryUrl("http://127.0.0.1:8080/v1", "/metrics"),
    ).toThrow(/\/models/);
    expect(() =>
      joinDiscoveryUrl("http://user:secret@127.0.0.1:8080/v1", "/v1/models"),
    ).toThrow(/credentials/);
    expect(() =>
      joinDiscoveryUrl("ftp://127.0.0.1:8080/v1", "/v1/models"),
    ).toThrow(/http/);
  });
});

describe("strata direct-only HTTP discovery", () => {
  test("uses only direct_urls and stores physical engine observations without aliases", async () => {
    const dir = writeCore({ strata: strataConfig() });
    const calls: FetchCall[] = [];
    const fetchFn: DiscoveryFetch = async (url, init) => {
      calls.push({ url, init });
      return jsonResponse({
        object: "list",
        data: [
          {
            id: "strata-qwen4-1m",
            object: "model",
            status: { value: "loaded" },
            meta: { n_ctx: 1048576, ignored: true },
            architecture: { input_modalities: ["text", "image"] },
            extra: "never persisted",
          },
          {
            id: "strata-qwen4-256k-p4",
            object: "model",
            status: { value: "sleeping" },
            meta: { n_ctx: 262144 },
            architecture: { input_modalities: ["text"] },
          },
        ],
      });
    };

    const result = await refreshModels({
      coreDir: dir,
      now: FIXED_NOW,
      fetch: fetchFn,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("http://127.0.0.1:8080/v1/models");
    expect(calls[0]!.url).not.toContain("/v1/v1");
    expect(calls[0]!.url).not.toContain("8090");
    expect(calls[0]!.url).not.toMatch(/\/props|\/metrics/);
    expect(calls[0]!.init?.method).toBe("GET");
    expect(
      Object.keys(calls[0]!.init?.headers ?? {}).map((name) =>
        name.toLowerCase(),
      ),
    ).toEqual(["accept"]);

    expect(result.ok).toBe(true);
    expect(result.providers.strata!).toMatchObject({
      id: "strata",
      enabled: true,
      status: "ok",
      model_count: 0,
      model_ids: [],
      fetched_at: FIXED_ISO,
      last_attempt_at: FIXED_ISO,
    });
    expect(result.providers.strata!.observations).toBeDefined();
    expect(result.counts).toMatchObject({
      providers: 1,
      ok: 1,
      error: 0,
      skipped: 0,
      models: 0,
      errors: 0,
    });

    const state = readModelsLock(dir, { now: FIXED_NOW });
    expect(state.valid).toBe(true);
    const lockProvider = state.lock!.providers.strata!;
    expect(lockProvider.status).toBe("ok");
    expect(lockProvider.models).toEqual([]);
    expect(lockProvider.observations).toBeDefined();
    expect(Object.keys(lockProvider.observations ?? {}).sort()).toEqual([
      "strata-qwen4-1m",
      "strata-qwen4-256k-p4",
    ]);
    expect(lockProvider.observations!["strata-qwen4-1m"]).toEqual({
      runtime: { status: "loaded" },
      limits: { context: 1048576, source: "provider_catalog" },
      capabilities: { vision: true, source: "provider_catalog" },
    });
    expect(lockProvider.observations!["strata-qwen4-256k-p4"]).toEqual({
      runtime: { status: "sleeping" },
      limits: { context: 262144, source: "provider_catalog" },
    });
    expect(JSON.stringify(lockProvider)).not.toContain("never persisted");
    expect(listTempFiles(dir)).toEqual([]);

    const providersDocument = {
      version: 1,
      providers: {
        strata: { enabled: true, locality: "local", data_class: "internal" },
      },
    };
    const resolved = resolveModelsCatalog({
      modelsDocument: { version: 1, models: [] },
      providersDocument,
      lock: state.lock!,
    });
    expect(resolved.models).toEqual([]);
    expect(resolved.lockModelIds).toEqual([]);
    expect(lockDiscoveredModelIds(state.lock!, providersDocument)).toEqual([]);
  });

  test("attaches observation runtime only to matching configured overrides", async () => {
    const models = [
      {
        id: "strata/strata-qwen4-1m",
        provider: "strata",
        provider_model_id: "strata-qwen4-1m",
        display_name: "Qwen4 1M",
        capabilities: { tools: true, source: "override" },
        limits: { context: 1048576, source: "override" },
        status: "available",
      },
    ];
    const dir = writeCore({ strata: strataConfig() }, models);
    const result = await refreshModels({
      coreDir: dir,
      now: FIXED_NOW,
      fetch: async () =>
        jsonResponse({
          data: [
            { id: "strata-qwen4-1m", status: { value: "loaded" } },
            { id: "strata-qwen4-256k-p4", status: { value: "sleeping" } },
          ],
        }),
    });
    expect(result.ok).toBe(true);

    const state = readModelsLock(dir, { now: FIXED_NOW });
    const resolved = resolveModelsCatalog({
      modelsDocument: { version: 1, models },
      providersDocument: {
        version: 1,
        providers: {
          strata: { enabled: true, locality: "local", data_class: "internal" },
        },
      },
      lock: state.lock!,
    });
    expect(resolved.models.map((model) => model.id)).toEqual([
      "strata/strata-qwen4-1m",
    ]);
    expect(resolved.lockModelIds).toEqual([]);
    const qwen = resolved.models[0]!;
    expect(qwen.origin).toBe("configured");
    expect(qwen.inLock).toBe(false);
    expect(qwen.capabilities).toEqual({ tools: true, source: "override" });
    expect(qwen.limits).toEqual({ context: 1048576, source: "override" });
    expect(qwen.runtime).toEqual({ status: "loaded" });
    expect(resolved.models.some((model) => model.id.includes("256k"))).toBe(false);
  });

  test("failure preserves prior observations and fetched_at while reporting sanitized error", async () => {
    const dir = writeCore({ strata: strataConfig() });
    const payload = {
      data: [
        { id: "strata-qwen4-1m", status: { value: "loaded" } },
        { id: "strata-qwen4-256k-p4", status: { value: "sleeping" } },
      ],
    };
    const first = await refreshModels({
      coreDir: dir,
      now: FIXED_NOW,
      fetch: async () => jsonResponse(payload),
    });
    expect(first.ok).toBe(true);
    const priorLock = readModelsLock(dir, { now: FIXED_NOW }).lock!;
    const priorObservations = priorLock.providers.strata!.observations;

    const calls: FetchCall[] = [];
    const secret = "strata-secret-token-987654321";
    const second = await refreshModels({
      coreDir: dir,
      now: LATER_NOW,
      fetch: async (url, init) => {
        calls.push({ url, init });
        throw new Error(
          `connect failed Authorization: Bearer ${secret} /home/private/strata.sock`,
        );
      },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("http://127.0.0.1:8080/v1/models");
    expect(calls[0]!.url).not.toContain("8090");
    expect(calls[0]!.url).not.toMatch(/\/props|\/metrics/);
    expect(second.ok).toBe(false);
    const summary = second.providers.strata!;
    expect(summary.status).toBe("error");
    expect(summary.error!).toMatch(/models fetch failed/i);
    expect(summary.error!).not.toContain(secret);
    expect(summary.error!).not.toContain("/home/private");
    expect(summary.error!.length).toBeLessThanOrEqual(240);
    expect(summary.errors).toEqual([summary.error!]);
    expect(summary.fetched_at).toBe(FIXED_ISO);
    expect(summary.last_attempt_at).toBe(LATER_ISO);
    expect(summary.model_count).toBe(0);
    expect(summary.observations).toEqual(priorObservations);
    expect(second.counts).toMatchObject({
      providers: 1,
      ok: 0,
      error: 1,
      models: 0,
      errors: 1,
    });

    const lockState = readModelsLock(dir, { now: LATER_NOW });
    expect(lockState.valid).toBe(true);
    const lockProvider = lockState.lock!.providers.strata!;
    expect(lockProvider.status).toBe("error");
    expect(lockProvider.models).toEqual([]);
    expect(lockProvider.observations).toEqual(priorObservations);
    expect(lockProvider.fetched_at).toBe(FIXED_ISO);
    expect(lockProvider.last_attempt_at).toBe(LATER_ISO);
    expect(lockProvider.error).toBe(summary.error);
    const rawLock = readFileSync(modelsLockPath(dir), "utf8");
    expect(rawLock).not.toContain(secret);
    expect(rawLock).not.toContain("/home/private");
    expect(listTempFiles(dir)).toEqual([]);
  });

  test("first-run failure has no models and no observations; multiple direct URLs try each until success", async () => {
    const failingDir = writeCore({ strata: strataConfig() });
    const failed = await refreshModels({
      coreDir: failingDir,
      now: FIXED_NOW,
      fetch: async () => {
        throw new Error("direct endpoint unreachable");
      },
    });
    expect(failed.ok).toBe(false);
    expect(failed.providers.strata!.status).toBe("error");
    expect(failed.providers.strata!.model_count).toBe(0);
    expect(failed.providers.strata!.model_ids).toEqual([]);
    expect(failed.providers.strata!.observations).toBeUndefined();
    const failedLock = readModelsLock(failingDir, { now: FIXED_NOW });
    expect(failedLock.lock!.providers.strata!.models).toEqual([]);
    expect(failedLock.lock!.providers.strata!.observations).toBeUndefined();
    expect(failedLock.lock!.providers.strata!.fetched_at).toBeUndefined();

    const directUrls = [
      "http://127.0.0.1:8080/v1",
      "http://127.0.0.1:8081/v1",
    ];
    const provider = strataConfig();
    provider["direct_urls"] = directUrls;
    const multiDir = writeCore({ strata: provider });
    const calls: string[] = [];
    const recovered = await refreshModels({
      coreDir: multiDir,
      now: FIXED_NOW,
      fetch: async (url) => {
        calls.push(url);
        if (url.includes(":8080/")) throw new Error("first direct endpoint down");
        return jsonResponse({
          data: [{ id: "strata-qwen4-256k-p4", status: { value: "sleeping" } }],
        });
      },
    });
    expect(calls).toEqual([
      "http://127.0.0.1:8080/v1/models",
      "http://127.0.0.1:8081/v1/models",
    ]);
    expect(recovered.ok).toBe(true);
    expect(recovered.providers.strata!.status).toBe("ok");
    expect(recovered.providers.strata!.observations).toBeDefined();
    expect(recovered.providers.strata!.error).toBeUndefined();

    const allFailDir = writeCore({ strata: provider });
    const allFailCalls: string[] = [];
    const allFailed = await refreshModels({
      coreDir: allFailDir,
      now: FIXED_NOW,
      fetch: async (url) => {
        allFailCalls.push(url);
        throw new Error(
          url.includes(":8080/") ? "first failure" : "second failure",
        );
      },
    });
    expect(allFailCalls).toEqual([
      "http://127.0.0.1:8080/v1/models",
      "http://127.0.0.1:8081/v1/models",
    ]);
    expect(allFailed.ok).toBe(false);
    expect(allFailed.providers.strata!.status).toBe("error");
    expect(allFailed.providers.strata!.error).toMatch(/first failure/);
    expect(allFailed.providers.strata!.error).toMatch(/second failure/);
    expect(allFailed.providers.strata!.errors?.length).toBe(2);
    expect(allFailed.counts.errors).toBe(2);
  });
});

describe("llama HTTP discovery", () => {
  test("normalizes URL and maps only observed fields without inventing config facts", async () => {
    const dir = writeCore({ llama: llamaConfig() });
    const calls: FetchCall[] = [];
    const result = await refreshModels({
      coreDir: dir,
      now: FIXED_NOW,
      fetch: async (url, init) => {
        calls.push({ url, init });
        return jsonResponse({
          object: "list",
          data: [
            {
              id: "muse-glimmer-1.5",
              object: "model",
              owned_by: "llamacpp",
              status: { value: "sleeping", args: ["ignored"] },
              meta: { n_ctx: 262144, n_params: 27854794240 },
              architecture: { input_modalities: ["text", "image", "video"] },
              capabilities: { tools: true, reasoning: true, json: true },
              limit: { output: 9999 },
              cost: { input_per_mtok: 1, output_per_mtok: 2 },
            },
            {
              id: "zero-ctx",
              status: { value: "loaded" },
              meta: { n_ctx: 0 },
              architecture: { input_modalities: ["text"] },
              capabilities: { tools: true },
              limit: { context: 111, output: 222 },
              cost: { known: true },
            },
            { id: "bare-model" },
          ],
        });
      },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("http://127.0.0.1:9930/v1/models");
    expect(calls[0]!.url).not.toContain("/v1/v1");
    expect(calls[0]!.url).not.toContain("/props");
    expect(calls[0]!.init?.method).toBe("GET");
    expect(
      Object.keys(calls[0]!.init?.headers ?? {}).map((name) =>
        name.toLowerCase(),
      ),
    ).toEqual(["accept"]);

    expect(result.ok).toBe(true);
    expect(result.providers.llama!).toMatchObject({
      status: "ok",
      source: "provider_catalog",
      fetched_at: FIXED_ISO,
      model_count: 3,
      model_ids: [
        "llama/muse-glimmer-1.5",
        "llama/zero-ctx",
        "llama/bare-model",
      ],
    });

    const state = readModelsLock(dir, { now: FIXED_NOW });
    expect(state.valid).toBe(true);
    const lockProvider = state.lock!.providers.llama!;
    expect(lockProvider.status).toBe("ok");
    const byId = new Map(
      lockProvider.models!.map((model) => [model.id, model]),
    );
    const muse = byId.get("llama/muse-glimmer-1.5")!;
    expect(muse).toEqual({
      id: "llama/muse-glimmer-1.5",
      provider_model_id: "muse-glimmer-1.5",
      source: "provider_catalog",
      runtime: { status: "sleeping" },
      limits: { context: 262144, source: "provider_catalog" },
      capabilities: { vision: true, source: "provider_catalog" },
    });
    expect(muse).not.toHaveProperty("status");
    expect(muse).not.toHaveProperty("cost");
    expect(Object.keys(muse.capabilities ?? {}).sort()).toEqual([
      "source",
      "vision",
    ]);
    expect(Object.keys(muse.limits ?? {}).sort()).toEqual([
      "context",
      "source",
    ]);

    const zero = byId.get("llama/zero-ctx")!;
    expect(zero).toEqual({
      id: "llama/zero-ctx",
      provider_model_id: "zero-ctx",
      runtime: { status: "loaded" },
    });
    expect(zero).not.toHaveProperty("limits");
    expect(zero).not.toHaveProperty("capabilities");
    expect(zero).not.toHaveProperty("cost");
    expect(zero).not.toHaveProperty("status");

    const bare = byId.get("llama/bare-model")!;
    expect(bare).toEqual({
      id: "llama/bare-model",
      provider_model_id: "bare-model",
    });

    const resolved = resolveModelsCatalog({
      modelsDocument: { version: 1, models: [] },
      providersDocument: {
        version: 1,
        providers: {
          llama: { enabled: true, locality: "local", data_class: "internal" },
        },
      },
      lock: state.lock!,
    });
    const resolvedMuse = resolved.models.find(
      (model) => model.id === "llama/muse-glimmer-1.5",
    )!;
    expect(resolvedMuse.runtime).toEqual({ status: "sleeping" });
    expect(resolvedMuse.capabilities).toEqual({
      vision: true,
      source: "provider_catalog",
    });
    expect(resolvedMuse.provenance.capabilities["vision"]).toBe(
      "provider_catalog",
    );
    expect(resolvedMuse.provenance.capabilities["tools"]).toBe("unknown");
    expect(resolvedMuse.provenance.capabilities["json"]).toBe("unknown");
    expect(resolvedMuse.provenance.capabilities["reasoning"]).toBe("unknown");
    expect(resolvedMuse.limits).toEqual({
      context: 262144,
      source: "provider_catalog",
    });
    expect(resolvedMuse.provenance.limits["output"]).toBe("unknown");
    expect(resolvedMuse.cost).toBeUndefined();
    expect(resolvedMuse.status).toBeUndefined();
    expect(resolvedMuse.provenance.status).toBe("unknown");

    const resolvedZero = resolved.models.find(
      (model) => model.id === "llama/zero-ctx",
    )!;
    expect(resolvedZero.limits).toBeUndefined();
    expect(resolvedZero.capabilities).toBeUndefined();
    expect(resolvedZero.cost).toBeUndefined();
  });

  test("uses configured origin fallback when base_url is absent and preserves prior models on failure", async () => {
    const provider = llamaConfig();
    delete provider["base_url"];
    const dir = writeCore({ llama: provider });
    const calls: string[] = [];
    const first = await refreshModels({
      coreDir: dir,
      now: FIXED_NOW,
      fetch: async (url) => {
        calls.push(url);
        return jsonResponse({
          data: [
            {
              id: "muse-glimmer-1.5",
              status: { value: "sleeping" },
              meta: { n_ctx: 0 },
            },
          ],
        });
      },
    });
    expect(calls).toEqual(["http://127.0.0.1:9930/v1/models"]);
    expect(first.ok).toBe(true);
    expect(first.providers.llama!.model_ids).toEqual([
      "llama/muse-glimmer-1.5",
    ]);

    const failed = await refreshModels({
      coreDir: dir,
      now: LATER_NOW,
      fetch: async () => {
        throw new Error("llama endpoint unreachable /home/private/llama");
      },
    });
    expect(failed.ok).toBe(false);
    expect(failed.providers.llama!.status).toBe("error");
    expect(failed.providers.llama!.error).not.toContain("/home/private");
    expect(failed.providers.llama!.model_ids).toEqual([
      "llama/muse-glimmer-1.5",
    ]);
    expect(failed.providers.llama!.fetched_at).toBe(FIXED_ISO);
    expect(failed.providers.llama!.last_attempt_at).toBe(LATER_ISO);

    const lockProvider = readModelsLock(dir, { now: LATER_NOW }).lock!
      .providers.llama!;
    expect(lockProvider.status).toBe("error");
    expect(lockProvider.models).toEqual([
      {
        id: "llama/muse-glimmer-1.5",
        provider_model_id: "muse-glimmer-1.5",
        runtime: { status: "sleeping" },
      },
    ]);
    expect(lockProvider.fetched_at).toBe(FIXED_ISO);
  });
});

describe("deepseek optional cloud HTTP discovery", () => {
  test("disabled provider is skipped without env reads or fetch calls", async () => {
    const dir = writeCore({ deepseek: deepseekConfig() });
    let envReads = 0;
    const env = Object.defineProperty({}, "DEEPSEEK_API_KEY", {
      enumerable: true,
      get() {
        envReads += 1;
        return "must-not-be-read";
      },
    }) as unknown as NodeJS.ProcessEnv;
    let fetchCalls = 0;
    const result = await refreshModels({
      coreDir: dir,
      now: FIXED_NOW,
      env,
      fetch: async () => {
        fetchCalls += 1;
        throw new Error("fetch must not run for disabled deepseek");
      },
    });

    expect(envReads).toBe(0);
    expect(fetchCalls).toBe(0);
    expect(result.ok).toBe(true);
    expect(result.providers.deepseek!).toMatchObject({
      enabled: false,
      status: "skipped",
      model_count: 0,
      model_ids: [],
    });
    expect(result.counts).toMatchObject({
      providers: 1,
      ok: 0,
      error: 0,
      skipped: 1,
      models: 0,
      errors: 0,
    });
    const lock = readModelsLock(dir, { now: FIXED_NOW }).lock!;
    expect(lock.providers.deepseek).toEqual({
      status: "skipped",
      models: [],
    });
  });

  test("enabled provider with missing or empty key reports auth_missing without network", async () => {
    for (const env of [
      {},
      { DEEPSEEK_API_KEY: "" },
      { DEEPSEEK_API_KEY: "   " },
    ] satisfies NodeJS.ProcessEnv[]) {
      const dir = writeCore({
        deepseek: deepseekConfig({ enabled: true }),
      });
      let fetchCalls = 0;
      const result = await refreshModels({
        coreDir: dir,
        now: FIXED_NOW,
        env,
        fetch: async () => {
          fetchCalls += 1;
          throw new Error("fetch must not run without auth");
        },
      });

      expect(fetchCalls).toBe(0);
      expect(result.ok).toBe(false);
      const summary = result.providers.deepseek!;
      expect(summary.status).toBe("error");
      expect(summary.error!).toMatch(/auth_missing/);
      expect(summary.error!).not.toContain("Bearer");
      expect(summary.error!.length).toBeLessThanOrEqual(240);
      expect(summary.model_ids).toEqual([]);
      expect(summary.errors).toEqual([summary.error!]);
      expect(result.counts).toMatchObject({
        providers: 1,
        ok: 0,
        error: 1,
        skipped: 0,
        models: 0,
        errors: 1,
      });

      const state = readModelsLock(dir, { now: FIXED_NOW });
      expect(state.valid).toBe(true);
      const lockProvider = state.lock!.providers.deepseek!;
      expect(lockProvider.status).toBe("error");
      expect(lockProvider.error).toMatch(/auth_missing/);
      expect(lockProvider.errors).toEqual([summary.error!]);
      expect(lockProvider.models).toEqual([]);
      expect(lockProvider.fetched_at).toBeUndefined();
      expect(lockProvider.last_attempt_at).toBe(FIXED_ISO);
    }
  });

  test("sends bearer header only to injected fetch and stores unknown-fact model IDs", async () => {
    const secret = "sk-deepseek-secret-token-1234567890";
    const dir = writeCore({
      deepseek: deepseekConfig({ enabled: true }),
    });
    const calls: FetchCall[] = [];
    const result = await refreshModels({
      coreDir: dir,
      now: FIXED_NOW,
      env: { DEEPSEEK_API_KEY: secret },
      fetch: async (url, init) => {
        calls.push({ url, init });
        return jsonResponse({
          object: "list",
          data: [
            {
              id: "deepseek-chat",
              object: "model",
              owned_by: "deepseek",
              capabilities: { tools: true, reasoning: true },
              limit: { context: 128000, output: 8192 },
              cost: { input_per_mtok: 0.1, output_per_mtok: 0.2 },
            },
            {
              id: "deepseek-reasoner",
              status: { value: "available" },
              meta: { n_ctx: 65536 },
              architecture: { input_modalities: ["text", "image"] },
            },
            { id: "deepseek/deepseek-chat" },
          ],
        });
      },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.deepseek.com/v1/models");
    expect(calls[0]!.url).not.toContain("/v1/v1");
    expect(calls[0]!.init?.method).toBe("GET");
    expect(calls[0]!.init?.headers).toEqual({
      Accept: "application/json",
      Authorization: `Bearer ${secret}`,
    });

    expect(result.ok).toBe(true);
    expect(result.providers.deepseek!).toMatchObject({
      enabled: true,
      status: "ok",
      source: "provider_catalog",
      fetched_at: FIXED_ISO,
      last_attempt_at: FIXED_ISO,
      model_count: 2,
      model_ids: ["deepseek/deepseek-chat", "deepseek/deepseek-reasoner"],
    });

    const state = readModelsLock(dir, { now: FIXED_NOW });
    expect(state.valid).toBe(true);
    const lockProvider = state.lock!.providers.deepseek!;
    expect(lockProvider.models).toEqual([
      { id: "deepseek/deepseek-chat", provider_model_id: "deepseek-chat" },
      {
        id: "deepseek/deepseek-reasoner",
        provider_model_id: "deepseek-reasoner",
      },
    ]);
    expect(lockProvider.models!.every((model) => !("status" in model))).toBe(
      true,
    );
    expect(
      lockProvider.models!.every(
        (model) => !("capabilities" in model) && !("limits" in model) && !("cost" in model),
      ),
    ).toBe(true);

    const resolved = resolveModelsCatalog({
      modelsDocument: { version: 1, models: [] },
      providersDocument: {
        version: 1,
        providers: {
          deepseek: {
            enabled: true,
            locality: "cloud",
            data_class: "external",
          },
        },
      },
      lock: state.lock!,
    });
    expect(resolved.models.map((model) => model.id)).toEqual([
      "deepseek/deepseek-chat",
      "deepseek/deepseek-reasoner",
    ]);
    for (const model of resolved.models) {
      expect(model.capabilities).toBeUndefined();
      expect(model.limits).toBeUndefined();
      expect(model.cost).toBeUndefined();
      expect(model.status).toBeUndefined();
      expect(model.runtime).toBeUndefined();
      expect(model.provenance.capabilities["tools"]).toBe("unknown");
      expect(model.provenance.limits["context"]).toBe("unknown");
      expect(model.provenance.cost["known"]).toBe("unknown");
    }

    const rawLock = readFileSync(modelsLockPath(dir), "utf8");
    const outputs = [
      rawLock,
      JSON.stringify(state),
      JSON.stringify(result),
    ];
    for (const output of outputs) {
      expect(output).not.toContain(secret);
      expect(output).not.toContain("Authorization");
      expect(output).not.toContain("Bearer");
    }
    expect(listTempFiles(dir)).toEqual([]);
  });

  test("401/403 map to auth_failed; network/500/body secrets are sanitized and never persisted", async () => {
    const secret = "sk-deepseek-secret-token-abc987654321";
    const rawBodySecret = "raw-upstream-response-secret-body";

    for (const status of [401, 403]) {
      const dir = writeCore({
        deepseek: deepseekConfig({ enabled: true }),
      });
      let jsonCalled = false;
      const result = await refreshModels({
        coreDir: dir,
        now: FIXED_NOW,
        env: { DEEPSEEK_API_KEY: secret },
        fetch: async () => ({
          ok: false,
          status,
          json: async () => {
            jsonCalled = true;
            return { error: `invalid key ${secret}`, body: rawBodySecret };
          },
        }),
      });
      expect(jsonCalled).toBe(false);
      expect(result.ok).toBe(false);
      const summary = result.providers.deepseek!;
      expect(summary.status).toBe("error");
      expect(summary.error!).toMatch(/auth_failed/);
      expect(summary.error!).toMatch(new RegExp(`HTTP ${status}`));
      const lock = readModelsLock(dir, { now: FIXED_NOW }).lock!;
      const rawLock = readFileSync(modelsLockPath(dir), "utf8");
      for (const output of [
        summary.error!,
        JSON.stringify(summary),
        JSON.stringify(result),
        rawLock,
        JSON.stringify(lock),
      ]) {
        expect(output).not.toContain(secret);
        expect(output).not.toContain(rawBodySecret);
        expect(output).not.toContain("Authorization");
        expect(output).not.toContain("Bearer");
      }
    }

    const serverErrorDir = writeCore({
      deepseek: deepseekConfig({ enabled: true }),
    });
    const serverError = await refreshModels({
      coreDir: serverErrorDir,
      now: FIXED_NOW,
      env: { DEEPSEEK_API_KEY: secret },
      fetch: async () => ({
        ok: false,
        status: 500,
        json: async () => ({ body: rawBodySecret, key: secret }),
      }),
    });
    expect(serverError.ok).toBe(false);
    expect(serverError.providers.deepseek!.status).toBe("error");
    expect(serverError.providers.deepseek!.error!).toMatch(
      /models fetch failed: HTTP 500/,
    );
    expect(serverError.providers.deepseek!.error!).not.toContain(secret);
    expect(serverError.providers.deepseek!.error!).not.toContain(rawBodySecret);
    const serverErrorLockRaw = readFileSync(
      modelsLockPath(serverErrorDir),
      "utf8",
    );
    for (const output of [
      JSON.stringify(serverError),
      serverErrorLockRaw,
    ]) {
      expect(output).not.toContain(rawBodySecret);
      expect(output).not.toContain(secret);
    }

    const networkDir = writeCore({
      deepseek: deepseekConfig({ enabled: true }),
    });
    const network = await refreshModels({
      coreDir: networkDir,
      now: FIXED_NOW,
      env: { DEEPSEEK_API_KEY: secret },
      fetch: async () => {
        throw new Error(
          `socket failed Authorization: Bearer ${secret} /home/private/deepseek`,
        );
      },
    });
    expect(network.ok).toBe(false);
    const networkError = network.providers.deepseek!.error!;
    expect(networkError).toMatch(/models fetch failed/i);
    expect(networkError).not.toContain(secret);
    expect(networkError).not.toContain("/home/private");
    expect(networkError.length).toBeLessThanOrEqual(240);
    const networkRawLock = readFileSync(modelsLockPath(networkDir), "utf8");
    for (const output of [
      networkError,
      JSON.stringify(network),
      networkRawLock,
    ]) {
      expect(output).not.toContain(secret);
      expect(output).not.toContain("/home/private");
    }
  });

  test("auth failure preserves prior discovered models and fetched_at", async () => {
    const secret = "sk-deepseek-secret-token-prior-123456";
    const dir = writeCore({
      deepseek: deepseekConfig({ enabled: true }),
    });
    const first = await refreshModels({
      coreDir: dir,
      now: FIXED_NOW,
      env: { DEEPSEEK_API_KEY: secret },
      fetch: async () =>
        jsonResponse({ data: [{ id: "deepseek-chat" }] }),
    });
    expect(first.ok).toBe(true);

    const second = await refreshModels({
      coreDir: dir,
      now: LATER_NOW,
      env: { DEEPSEEK_API_KEY: secret },
      fetch: async () => ({ ok: false, status: 401, json: async () => ({}) }),
    });
    expect(second.ok).toBe(false);
    const summary = second.providers.deepseek!;
    expect(summary.status).toBe("error");
    expect(summary.error!).toMatch(/auth_failed/);
    expect(summary.model_ids).toEqual(["deepseek/deepseek-chat"]);
    expect(summary.model_count).toBe(1);
    expect(summary.fetched_at).toBe(FIXED_ISO);
    expect(summary.last_attempt_at).toBe(LATER_ISO);

    const lockProvider = readModelsLock(dir, { now: LATER_NOW }).lock!
      .providers.deepseek!;
    expect(lockProvider.status).toBe("error");
    expect(lockProvider.models).toEqual([
      { id: "deepseek/deepseek-chat", provider_model_id: "deepseek-chat" },
    ]);
    expect(lockProvider.fetched_at).toBe(FIXED_ISO);
    expect(lockProvider.last_attempt_at).toBe(LATER_ISO);
    expect(lockProvider.errors).toEqual([summary.error!]);
    expect(readFileSync(modelsLockPath(dir), "utf8")).not.toContain(secret);
  });
});

describe("HTTP discovery refresh behavior and timeout safety", () => {
  test("local timeout aborts a hanging fetch with a bounded sanitized error", async () => {
    expect(DEFAULT_LOCAL_HTTP_TIMEOUT_MS).toBe(3_000);
    expect(DEFAULT_CLOUD_HTTP_TIMEOUT_MS).toBe(10_000);

    const dir = writeCore({ strata: strataConfig() });
    let capturedSignal: AbortSignal | undefined;
    const started = Date.now();
    const result = await refreshModels({
      coreDir: dir,
      now: FIXED_NOW,
      localHttpTimeoutMs: 25,
      fetch: async (_url, init) => {
        capturedSignal = init?.signal;
        return new Promise(() => {});
      },
    });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(capturedSignal?.aborted).toBe(true);
    expect(result.ok).toBe(false);
    expect(result.providers.strata!.status).toBe("error");
    expect(result.providers.strata!.error!).toMatch(/timed out after 25ms/);
    expect(result.providers.strata!.error!.length).toBeLessThanOrEqual(240);
    expect(listTempFiles(dir)).toEqual([]);
  });

  test("combined refresh includes enabled HTTP providers, counts, lock statuses, and no temp artifacts", async () => {
    const secret = "sk-deepseek-combined-token-123456";
    const dir = writeCore({
      strata: strataConfig(),
      llama: llamaConfig(),
      deepseek: deepseekConfig({ enabled: true }),
    });
    const calls: string[] = [];
    const result = await refreshModels({
      coreDir: dir,
      now: FIXED_NOW,
      env: { DEEPSEEK_API_KEY: secret },
      fetch: async (url, init) => {
        calls.push(url);
        expect(init?.method).toBe("GET");
        if (url.startsWith("http://127.0.0.1:8080/")) {
          return jsonResponse({
            data: [{ id: "strata-qwen4-1m", status: { value: "loaded" } }],
          });
        }
        if (url.startsWith("http://127.0.0.1:9930/")) {
          return jsonResponse({ data: [{ id: "muse-glimmer-1.5" }] });
        }
        if (url === "https://api.deepseek.com/v1/models") {
          return jsonResponse({ data: [{ id: "deepseek-chat" }] });
        }
        throw new Error(`unexpected URL ${url}`);
      },
    });

    expect(calls.sort()).toEqual([
      "http://127.0.0.1:8080/v1/models",
      "http://127.0.0.1:9930/v1/models",
      "https://api.deepseek.com/v1/models",
    ]);
    expect(result.ok).toBe(true);
    expect(result.counts).toEqual({
      providers: 3,
      ok: 3,
      partial: 0,
      error: 0,
      skipped: 0,
      models: 2,
      errors: 0,
    });
    expect(result.providers.strata!).toMatchObject({
      status: "ok",
      model_count: 0,
      model_ids: [],
    });
    expect(result.providers.llama!).toMatchObject({
      status: "ok",
      model_count: 1,
      model_ids: ["llama/muse-glimmer-1.5"],
    });
    expect(result.providers.deepseek!).toMatchObject({
      status: "ok",
      model_count: 1,
      model_ids: ["deepseek/deepseek-chat"],
    });

    const state = readModelsLock(dir, { now: FIXED_NOW });
    expect(state.valid).toBe(true);
    const lockProviders = state.lock!.providers;
    expect(Object.keys(lockProviders).sort()).toEqual([
      "deepseek",
      "llama",
      "strata",
    ]);
    expect(lockProviders.strata!.models).toEqual([]);
    expect(Object.keys(lockProviders.strata!.observations ?? {})).toEqual([
      "strata-qwen4-1m",
    ]);
    expect(lockProviders.llama!.models).toHaveLength(1);
    expect(lockProviders.deepseek!.models).toHaveLength(1);

    const repeated = await refreshModels({
      coreDir: dir,
      now: FIXED_NOW,
      env: { DEEPSEEK_API_KEY: secret },
      fetch: async (url) => {
        if (url.startsWith("http://127.0.0.1:8080/")) {
          return jsonResponse({
            data: [{ id: "strata-qwen4-1m", status: { value: "loaded" } }],
          });
        }
        if (url.startsWith("http://127.0.0.1:9930/")) {
          return jsonResponse({ data: [{ id: "muse-glimmer-1.5" }] });
        }
        return jsonResponse({ data: [{ id: "deepseek-chat" }] });
      },
    });
    expect(repeated.ok).toBe(true);
    expect(repeated.changed).toBe(false);
    expect(readdirSync(dir).sort()).toEqual([
      "models.lock",
      "models.yaml",
      "providers.yaml",
    ]);
    expect(listTempFiles(dir)).toEqual([]);
    expect(existsSync(modelsLockPath(dir))).toBe(true);
  });
});
