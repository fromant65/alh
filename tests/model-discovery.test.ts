import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { stringify } from "yaml";
import {
  refreshModels,
  sanitizeDiscoveryError,
  type DiscoveryCommandRunner,
  type DiscoveryFetch,
} from "../src/config/model-discovery";
import {
  modelsLockPath,
  readModelsLock,
  resolveModelsCatalog,
} from "../src/config/models-lock";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const FIXED_NOW = new Date("2026-12-28T15:30:45.123Z");
const FIXED_ISO = FIXED_NOW.toISOString();

function makeTempDir(prefix = "alh-model-discovery-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeText(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, content);
}

function writeCore(
  options: {
    provider?: Record<string, unknown>;
    providers?: Record<string, unknown>;
    models?: unknown;
    dir?: string;
  } = {},
): string {
  const dir = options.dir ?? makeTempDir();
  const provider =
    options.provider ?? {
      type: "opencode",
      enabled: true,
      discovery: {
        method: "cli",
        command: "opencode models",
        filter_prefix: "opencode-go/",
      },
    };
  const providers =
    options.providers ?? {
      "opencode-go": provider,
    };
  writeText(
    path.join(dir, "providers.yaml"),
    stringify({ version: 1, providers }, { lineWidth: 0 }),
  );
  writeText(
    path.join(dir, "models.yaml"),
    typeof options.models === "string"
      ? options.models
      : stringify({ version: 1, models: [] }, { lineWidth: 0 }),
  );
  return dir;
}

function writeSnapshot(coreDir: string, value: unknown): string {
  const file = path.join(coreDir, "catalog", "go.catalog.json");
  writeText(
    file,
    typeof value === "string" ? value : JSON.stringify(value),
  );
  return file;
}

function runnerResult(
  stdout: string,
  overrides: Partial<{
    exitCode: number | null;
    signal: string | null;
    stderr: string;
    timedOut: boolean;
    error: string;
  }> = {},
) {
  return {
    exitCode: overrides.exitCode === undefined ? 0 : overrides.exitCode,
    signal: overrides.signal ?? null,
    stdout,
    stderr: overrides.stderr ?? "",
    timedOut: overrides.timedOut ?? false,
    ...(overrides.error === undefined ? {} : { error: overrides.error }),
  };
}

function fakeFetch(
  payload: unknown,
  calls: Array<{ url: string; init: unknown }> = [],
): DiscoveryFetch {
  return async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      json: async () => payload,
    };
  };
}

function catalogEntry(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    name: overrides["name"] ?? `${id} name`,
    capabilities: {
      tools: { supported: true },
      reasoning: { supported: true },
      structured_output: true,
    },
    modalities: { input: ["text", "image/png"], output: ["text"] },
    limit: { context: 100000, output: 10000 },
    cost: {
      text: {
        input: { price: 0.2, cache: { read: 0.01 } },
        output: { price: 0.8 },
      },
    },
    ...overrides,
  };
}

function withCatalog(
  provider: Record<string, unknown>,
  catalog: Record<string, unknown>,
): Record<string, unknown> {
  return {
    ...provider,
    discovery: {
      ...((provider["discovery"] as Record<string, unknown>) ?? {}),
      catalog,
    },
  };
}

function tempExecutable(dir: string, name: string, body: string): string {
  const file = path.join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}

function listTempFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true })
    .map((entry) => String(entry))
    .filter((entry) => entry.includes(".tmp") || entry.includes(".bak"));
}

describe("model discovery CLI parsing and provider state", () => {
  test("filters configured prefix, normalizes once, dedupes, and sorts stdout lines", async () => {
    const dir = writeCore();
    const calls: Array<{ argv: readonly string[]; timeoutMs: number }> = [];
    const runner: DiscoveryCommandRunner = async (argv, options) => {
      calls.push({ argv, timeoutMs: options.timeoutMs });
      return runnerResult(
        [
          "other/ignored",
          "opencode-go/zeta",
          "  opencode-go/alpha  ",
          "opencode-go/alpha",
          "opencode-go/opencode-go/nested",
          "",
          "opencode-go/",
        ].join("\n"),
      );
    };

    const result = await refreshModels({
      coreDir: dir,
      now: () => FIXED_NOW,
      runCommand: runner,
      fetch: async () => {
        throw new Error("fetch must not run without catalog config");
      },
    });

    expect(calls).toEqual([{ argv: ["opencode", "models"], timeoutMs: 10_000 }]);
    expect(result.ok).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.dryRun).toBe(false);
    expect(result.generatedAt).toBe(FIXED_ISO);
    expect(result.lockPath).toBe(modelsLockPath(dir));
    expect(result.counts).toMatchObject({
      providers: 1,
      ok: 1,
      partial: 0,
      error: 0,
      skipped: 0,
      models: 3,
      errors: 0,
    });
    expect(result.providers["opencode-go"]!).toMatchObject({
      id: "opencode-go",
      enabled: true,
      status: "ok",
      fetched_at: FIXED_ISO,
      last_attempt_at: FIXED_ISO,
      model_count: 3,
      model_ids: [
        "opencode-go/alpha",
        "opencode-go/opencode-go/nested",
        "opencode-go/zeta",
      ],
    });

    const lockState = readModelsLock(dir, { now: FIXED_NOW });
    expect(lockState.valid).toBe(true);
    const provider = lockState.lock!.providers["opencode-go"]!;
    expect(provider.status).toBe("ok");
    expect(provider.error).toBeUndefined();
    expect(provider.models).toEqual([
      { id: "opencode-go/alpha", provider_model_id: "alpha" },
      {
        id: "opencode-go/opencode-go/nested",
        provider_model_id: "opencode-go/nested",
      },
      { id: "opencode-go/zeta", provider_model_id: "zeta" },
    ]);
    expect(listTempFiles(dir)).toEqual([]);
  });

  test("disabled provider is skipped without running the CLI or HTTP fetch", async () => {
    const dir = writeCore({
      provider: {
        type: "opencode",
        enabled: false,
        discovery: {
          method: "cli",
          command: "opencode models",
          filter_prefix: "opencode-go/",
          catalog: {
            url: "https://catalog.invalid/v1/models",
            snapshot: "catalog/go.catalog.json",
          },
        },
      },
    });
    let commandCalls = 0;
    let fetchCalls = 0;
    const result = await refreshModels({
      coreDir: dir,
      now: FIXED_NOW,
      runCommand: async () => {
        commandCalls += 1;
        return runnerResult("opencode-go/should-not-run\n");
      },
      fetch: async () => {
        fetchCalls += 1;
        throw new Error("fetch must not run");
      },
    });

    expect(commandCalls).toBe(0);
    expect(fetchCalls).toBe(0);
    expect(result.ok).toBe(true);
    expect(result.providers["opencode-go"]!).toMatchObject({
      enabled: false,
      status: "skipped",
      model_count: 0,
      model_ids: [],
    });
    expect(result.counts).toMatchObject({
      providers: 1,
      skipped: 1,
      models: 0,
    });
    const lockState = readModelsLock(dir, { now: FIXED_NOW });
    expect(lockState.lock!.providers["opencode-go"]).toEqual({
      status: "skipped",
      models: [],
    });
  });

  test("default runner executes argv without a shell", async () => {
    const dir = makeTempDir();
    const marker = path.join(dir, "shell-interpolation-marker");
    const script = tempExecutable(
      dir,
      "fake-opencode",
      'if [ "$1" = "models;" ]; then echo "opencode-go/shell-safe"; fi',
    );
    const coreDir = writeCore({
      provider: {
        type: "opencode",
        enabled: true,
        discovery: {
          method: "cli",
          command: `${script} models; touch ${marker} $(touch ${marker})`,
          filter_prefix: "opencode-go/",
        },
      },
    });
    const result = await refreshModels({ coreDir, now: FIXED_NOW });
    expect(result.ok).toBe(true);
    expect(result.providers["opencode-go"]!.model_ids).toEqual([
      "opencode-go/shell-safe",
    ]);
    expect(existsSync(marker)).toBe(false);
  });

  test("missing binary returns a sanitized provider error and empty models on first run", async () => {
    const dir = writeCore({
      provider: {
        type: "opencode",
        enabled: true,
        discovery: {
          method: "cli",
          command: "/definitely/not/here/alh-missing-opencode-0082 models",
          filter_prefix: "opencode-go/",
        },
      },
    });
    const result = await refreshModels({ coreDir: dir, now: FIXED_NOW });
    expect(result.ok).toBe(false);
    const provider = result.providers["opencode-go"]!;
    expect(provider.status).toBe("error");
    expect(provider.error!).toMatch(/not found/i);
    expect(provider.error).not.toContain("/definitely/not/here");
    expect(provider.model_ids).toEqual([]);
    expect(provider.model_count).toBe(0);
    expect(provider.fetched_at).toBeUndefined();
    expect(provider.last_attempt_at).toBe(FIXED_ISO);
    expect(provider.error!.length).toBeLessThanOrEqual(240);
    expect(result.counts).toMatchObject({ error: 1, models: 0, errors: 1 });

    const lockState = readModelsLock(dir, { now: FIXED_NOW });
    expect(lockState.valid).toBe(true);
    const lockProvider = lockState.lock!.providers["opencode-go"]!;
    expect(lockProvider.status).toBe("error");
    expect(lockProvider.models).toEqual([]);
    expect(lockProvider.fetched_at).toBeUndefined();
    expect(lockProvider.last_attempt_at).toBe(FIXED_ISO);
  });

  test("default runner kills timed-out children and reports timeout", async () => {
    const dir = makeTempDir();
    const pidFile = path.join(dir, "child.pid");
    const script = tempExecutable(
      dir,
      "slow-opencode",
      `echo $$ > "${pidFile}"\nsleep 10\necho opencode-go/too-late`,
    );
    const coreDir = writeCore({
      provider: {
        type: "opencode",
        enabled: true,
        discovery: {
          method: "cli",
          command: script,
          filter_prefix: "opencode-go/",
        },
      },
    });
    const started = Date.now();
    const result = await refreshModels({
      coreDir,
      now: FIXED_NOW,
      commandTimeoutMs: 80,
    });
    expect(Date.now() - started).toBeLessThan(3000);
    expect(result.ok).toBe(false);
    expect(result.providers["opencode-go"]!.status).toBe("error");
    expect(result.providers["opencode-go"]!.error).toMatch(
      /timed out after 80ms/i,
    );
    expect(result.providers["opencode-go"]!.model_count).toBe(0);

    if (existsSync(pidFile)) {
      const pid = Number(readFileSync(pidFile, "utf8").trim());
      expect(Number.isFinite(pid)).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 100));
      let alive = true;
      try {
        process.kill(pid, 0);
      } catch {
        alive = false;
      }
      expect(alive).toBe(false);
    }
  });

  test("CLI failure preserves prior valid models and fetched_at while updating attempt metadata", async () => {
    const dir = writeCore();
    const prior = {
      version: 1,
      generated_at: "2026-12-20T00:00:00Z",
      providers: {
        "opencode-go": {
          status: "ok",
          source: "provider_catalog",
          fetched_at: "2026-12-20T00:00:00Z",
          models: [
            {
              id: "opencode-go/prior-model",
              provider_model_id: "prior-model",
              display_name: "Prior Model",
              source: "provider_catalog",
              limits: { context: 1234, source: "provider_catalog" },
            },
          ],
        },
      },
    };
    writeText(modelsLockPath(dir), JSON.stringify(prior, null, 2));
    const result = await refreshModels({
      coreDir: dir,
      now: FIXED_NOW,
      runCommand: async () =>
        runnerResult("", {
          exitCode: 7,
          stderr: "Authorization: Bearer supersecret ~/private",
        }),
    });

    expect(result.ok).toBe(false);
    expect(result.changed).toBe(true);
    const provider = result.providers["opencode-go"]!;
    expect(provider.status).toBe("error");
    expect(provider.error!).toBe("command exited with code 7");
    expect(provider.fetched_at).toBe("2026-12-20T00:00:00Z");
    expect(provider.last_attempt_at).toBe(FIXED_ISO);
    expect(provider.model_count).toBe(1);
    expect(provider.model_ids).toEqual(["opencode-go/prior-model"]);

    const lockState = readModelsLock(dir, { now: FIXED_NOW });
    expect(lockState.valid).toBe(true);
    const lockProvider = lockState.lock!.providers["opencode-go"]!;
    expect(lockProvider.status).toBe("error");
    expect(lockProvider.fetched_at).toBe("2026-12-20T00:00:00Z");
    expect(lockProvider.last_attempt_at).toBe(FIXED_ISO);
    expect(lockProvider.error).toBe("command exited with code 7");
    expect(lockProvider.errors).toEqual(["command exited with code 7"]);
    expect(lockProvider.source).toBe("provider_catalog");
    expect(lockProvider.models).toEqual(prior.providers["opencode-go"].models);
    const rawLock = readFileSync(modelsLockPath(dir), "utf8");
    expect(rawLock).not.toContain("supersecret");
    expect(rawLock).not.toContain("~");
  });

  test("injected runner throw is sanitized and bounded", async () => {
    const dir = writeCore();
    const secret = "my-super-secret-value-123456";
    const result = await refreshModels({
      coreDir: dir,
      now: FIXED_NOW,
      runCommand: async () => {
        throw new Error(
          `boom Bearer ${secret} api_key=${secret} /tmp/secret/path ${"x".repeat(400)}`,
        );
      },
    });
    const provider = result.providers["opencode-go"]!;
    expect(provider.status).toBe("error");
    expect(provider.error!).not.toContain(secret);
    expect(provider.error!).not.toContain("/tmp/secret/path");
    expect(provider.error!.length).toBeLessThanOrEqual(240);
    expect(provider.error!).toMatch(/boom/i);
  });

  test("corrupt lock is ignored and overwritten by a successful refresh", async () => {
    const dir = writeCore();
    writeText(modelsLockPath(dir), "{not valid json");
    const result = await refreshModels({
      coreDir: dir,
      now: FIXED_NOW,
      runCommand: async () => runnerResult("opencode-go/fresh\n"),
    });
    expect(result.ok).toBe(true);
    expect(result.changed).toBe(true);
    const state = readModelsLock(dir, { now: FIXED_NOW });
    expect(state.valid).toBe(true);
    expect(state.lock!.providers["opencode-go"]!.models).toEqual([
      { id: "opencode-go/fresh", provider_model_id: "fresh" },
    ]);
    expect(readFileSync(modelsLockPath(dir), "utf8")).not.toBe("{not valid json");
  });
});

describe("opencode-go catalog discovery", () => {
  test("live catalog maps observed facts and provenance without auth headers", async () => {
    const calls: Array<{ url: string; init: unknown }> = [];
    const fetchFn = fakeFetch(
      {
        object: "list",
        data: [
          catalogEntry("deepseek-v4.1-flash", {
            name: "DeepSeek V4.1 Flash 1017",
            capabilities: {
              tools: { supported: true },
              reasoning: { supported: true },
              structured_output: true,
            },
            modalities: {
              input: ["text", "image/jpeg", "image/png"],
              output: ["text"],
            },
            limit: { context: 1000000, output: 384000 },
            cost: {
              text: {
                input: { price: 0.15, cache: { read: 0.003 } },
                output: { price: 0.6 },
              },
            },
          }),
          catalogEntry("hy4-flash", {
            name: "Hy4 Flash",
            status: "beta",
            capabilities: {
              tools: { supported: false },
              reasoning: { supported: false },
            },
            modalities: { input: ["text"], output: ["text"] },
            limit: { context: 1048576, output: 65536 },
            cost: {
              known: true,
              currency: "USD",
              input_per_mtok: 0.07,
              output_per_mtok: 0.281,
            },
          }),
          catalogEntry("catalog-only", { name: "Catalog Only" }),
        ],
      },
      calls,
    );
    const provider = withCatalog(
      {
        type: "opencode",
        enabled: true,
        discovery: {
          method: "cli",
          command: "opencode models",
          filter_prefix: "opencode-go/",
        },
      },
      {
        url: "https://catalog.example.test/v1/models",
        snapshot: "catalog/go.catalog.json",
      },
    );
    const coreDir = writeCore({ provider });
    writeSnapshot(coreDir, {
      _meta: { fetched_at: "2026-12-01T00:00:00Z" },
      data: [catalogEntry("deepseek-v4.1-flash", { name: "Snapshot Name" })],
    });
    const result = await refreshModels({
      coreDir,
      now: FIXED_NOW,
      runCommand: async () =>
        runnerResult(
          "opencode-go/deepseek-v4.1-flash\nopencode-go/hy4-flash\nopencode-go/unknown-model\n",
        ),
      fetch: fetchFn,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://catalog.example.test/v1/models");
    const init = calls[0]!.init as {
      method: string;
      headers: Record<string, string>;
      signal?: AbortSignal;
    };
    expect(init.method).toBe("GET");
    expect(init.signal).toBeDefined();
    const headerNames = Object.keys(init.headers ?? {}).map((name) =>
      name.toLowerCase(),
    );
    expect(headerNames).toEqual(["accept"]);
    expect(headerNames).not.toContain("authorization");
    expect(headerNames).not.toContain("cookie");
    expect(headerNames).not.toContain("x-api-key");

    expect(result.ok).toBe(true);
    expect(result.providers["opencode-go"]!).toMatchObject({
      status: "ok",
      source: "provider_catalog",
      fetched_at: FIXED_ISO,
      last_attempt_at: FIXED_ISO,
      model_count: 3,
    });
    expect(result.providers["opencode-go"]!.catalog).toMatchObject({
      status: "ok",
      source: "provider_catalog",
      url: "https://catalog.example.test/v1/models",
      snapshot: "catalog/go.catalog.json",
      fetched_at: FIXED_ISO,
    });

    const state = readModelsLock(coreDir, { now: FIXED_NOW });
    const lockProvider = state.lock!.providers["opencode-go"]!;
    expect(lockProvider.source).toBe("provider_catalog");
    const lockModels = new Map(
      lockProvider.models!.map((model) => [model.provider_model_id, model]),
    );
    expect(lockModels.has("catalog-only")).toBe(false);

    const deepseek = lockModels.get("deepseek-v4.1-flash")!;
    expect(deepseek).toMatchObject({
      id: "opencode-go/deepseek-v4.1-flash",
      display_name: "DeepSeek V4.1 Flash 1017",
      source: "provider_catalog",
      capabilities: {
        tools: true,
        reasoning: true,
        json: true,
        vision: true,
        source: "provider_catalog",
      },
      limits: {
        context: 1000000,
        output: 384000,
        source: "provider_catalog",
      },
      cost: {
        known: true,
        input_per_mtok: 0.15,
        cached_read_per_mtok: 0.003,
        output_per_mtok: 0.6,
        source: "provider_catalog",
      },
    });
    expect(deepseek).not.toHaveProperty("currency");

    const hy4 = lockModels.get("hy4-flash")!;
    expect(hy4).toMatchObject({
      display_name: "Hy4 Flash",
      status: "beta",
      source: "provider_catalog",
      capabilities: {
        tools: false,
        reasoning: false,
        vision: false,
        source: "provider_catalog",
      },
      limits: {
        context: 1048576,
        output: 65536,
        source: "provider_catalog",
      },
      cost: {
        known: true,
        currency: "USD",
        input_per_mtok: 0.07,
        output_per_mtok: 0.281,
        source: "provider_catalog",
      },
    });
    expect(hy4.capabilities).not.toHaveProperty("json");

    const unknown = lockModels.get("unknown-model")!;
    expect(unknown).toEqual({
      id: "opencode-go/unknown-model",
      provider_model_id: "unknown-model",
    });
    expect(unknown).not.toHaveProperty("display_name");
    expect(unknown).not.toHaveProperty("capabilities");
    expect(unknown).not.toHaveProperty("limits");
    expect(unknown).not.toHaveProperty("cost");
    expect(unknown).not.toHaveProperty("source");
    expect(unknown).not.toHaveProperty("status");

    const resolved = resolveModelsCatalog({
      modelsDocument: { version: 1, models: [] },
      providersDocument: {
        version: 1,
        providers: {
          "opencode-go": {
            enabled: true,
            locality: "cloud",
            data_class: "external",
          },
        },
      },
      lock: state.lock!,
    });
    const resolvedDeepseek = resolved.models.find(
      (model) => model.id === "opencode-go/deepseek-v4.1-flash",
    )!;
    expect(resolvedDeepseek.provenance.capabilities["tools"]).toBe(
      "provider_catalog",
    );
    expect(resolvedDeepseek.provenance.limits["context"]).toBe(
      "provider_catalog",
    );
    expect(resolvedDeepseek.provenance.cost["input_per_mtok"]).toBe(
      "provider_catalog",
    );
    const resolvedUnknown = resolved.models.find(
      (model) => model.id === "opencode-go/unknown-model",
    )!;
    expect(resolvedUnknown.display_name).toBe("unknown-model");
    expect(resolvedUnknown.provenance.display_name).toBe("provider_model_id");
    expect(resolvedUnknown.provenance.limits["context"]).toBe("unknown");
  });

  test("live catalog failure falls back to the pinned snapshot and marks partial", async () => {
    const dir = writeCore();
    writeSnapshot(dir, {
      _meta: {
        source: "https://opencode.ai/inference/go/v1/models",
        fetched_at: "2026-12-14T10:20:38Z",
      },
      object: "list",
      data: [
        catalogEntry("snap-model", {
          name: "Snapshot Model",
          limit: { context: 200000, output: 20000 },
          cost: {
            text: {
              input: { price: 0.1, cache: { read: 0.001 } },
              output: { price: 0.4 },
            },
          },
        }),
      ],
    });
    const provider = withCatalog(
      {
        type: "opencode",
        enabled: true,
        discovery: {
          method: "cli",
          command: "opencode models",
          filter_prefix: "opencode-go/",
        },
      },
      {
        url: "https://catalog.example.test/v1/models",
        snapshot: "catalog/go.catalog.json",
      },
    );
    const coreDir = writeCore({ dir, provider });
    const result = await refreshModels({
      coreDir,
      now: FIXED_NOW,
      runCommand: async () =>
        runnerResult("opencode-go/snap-model\nopencode-go/missing-snap\n"),
      fetch: async () => {
        throw new Error(
          "catalog GET failed Authorization: Bearer topsecret /home/private",
        );
      },
    });

    expect(result.ok).toBe(false);
    const summary = result.providers["opencode-go"]!;
    expect(summary.status).toBe("partial");
    expect(summary.source).toBe("snapshot");
    expect(summary.fetched_at).toBe(FIXED_ISO);
    expect(summary.last_attempt_at).toBe(FIXED_ISO);
    expect(summary.error!).toMatch(/catalog GET failed/i);
    expect(summary.error!).not.toContain("topsecret");
    expect(summary.error!).not.toContain("/home/private");
    expect(summary.catalog).toMatchObject({
      status: "fallback",
      source: "snapshot",
      fetched_at: "2026-12-14T10:20:38Z",
      snapshot: "catalog/go.catalog.json",
    });
    expect(summary.model_count).toBe(2);
    expect(result.counts).toMatchObject({
      ok: 0,
      partial: 1,
      models: 2,
    });

    const state = readModelsLock(dir, { now: FIXED_NOW });
    expect(state.valid).toBe(true);
    const lockProvider = state.lock!.providers["opencode-go"]!;
    expect(lockProvider.status).toBe("partial");
    expect(lockProvider.source).toBe("snapshot");
    const models = new Map(
      lockProvider.models!.map((model) => [model.provider_model_id, model]),
    );
    expect(models.get("snap-model")).toMatchObject({
      display_name: "Snapshot Model",
      source: "snapshot",
      capabilities: {
        tools: true,
        reasoning: true,
        json: true,
        vision: true,
        source: "snapshot",
      },
      limits: {
        context: 200000,
        output: 20000,
        source: "snapshot",
      },
      cost: {
        known: true,
        input_per_mtok: 0.1,
        cached_read_per_mtok: 0.001,
        output_per_mtok: 0.4,
        source: "snapshot",
      },
    });
    expect(models.get("missing-snap")).toEqual({
      id: "opencode-go/missing-snap",
      provider_model_id: "missing-snap",
    });
  });

  test("snapshot failure leaves CLI models listed with absent facts and unavailable catalog info", async () => {
    for (const snapshotState of ["missing", "invalid"] as const) {
      const dir = writeCore();
      if (snapshotState === "invalid") {
        writeSnapshot(dir, "{not-json");
      }
      const provider = withCatalog(
        {
          type: "opencode",
          enabled: true,
          discovery: {
            method: "cli",
            command: "opencode models",
            filter_prefix: "opencode-go/",
          },
        },
        {
          url: "https://catalog.example.test/v1/models",
          snapshot: "catalog/go.catalog.json",
        },
      );
      const coreDir = writeCore({ dir, provider });
      const result = await refreshModels({
        coreDir,
        now: FIXED_NOW,
        runCommand: async () => runnerResult("opencode-go/no-facts\n"),
        fetch: async () => ({ ok: false, status: 503, json: async () => ({}) }),
      });

      expect(result.ok).toBe(false);
      const summary = result.providers["opencode-go"]!;
      expect(summary.status).toBe("partial");
      expect(summary.fetched_at).toBe(FIXED_ISO);
      expect(summary.error!).toMatch(/HTTP 503/);
      expect(summary.error!).toMatch(/snapshot/i);
      expect(summary.error!.length).toBeLessThanOrEqual(240);
      expect(summary.errors?.length).toBe(2);
      expect(summary.catalog).toMatchObject({
        status: "unavailable",
        url: "https://catalog.example.test/v1/models",
        snapshot: "catalog/go.catalog.json",
      });

      const state = readModelsLock(dir, { now: FIXED_NOW });
      expect(state.valid).toBe(true);
      const lockProvider = state.lock!.providers["opencode-go"]!;
      expect(lockProvider.status).toBe("partial");
      expect(lockProvider.models).toEqual([
        { id: "opencode-go/no-facts", provider_model_id: "no-facts" },
      ]);
      expect(lockProvider.source).toBeUndefined();
      expect(lockProvider.error).not.toContain("catalog/go.catalog.json");
      expect(lockProvider.catalog?.errors?.length).toBe(2);
    }
  });

  test("invalid live catalog shape falls back to snapshot", async () => {
    const dir = writeCore();
    writeSnapshot(dir, {
      data: [catalogEntry("fallback-model", { name: "Fallback Model" })],
    });
    const provider = withCatalog(
      {
        type: "opencode",
        enabled: true,
        discovery: {
          method: "cli",
          command: "opencode models",
          filter_prefix: "opencode-go/",
        },
      },
      {
        url: "https://catalog.example.test/v1/models",
        snapshot: "catalog/go.catalog.json",
      },
    );
    const coreDir = writeCore({ dir, provider });
    const result = await refreshModels({
      coreDir,
      now: FIXED_NOW,
      runCommand: async () => runnerResult("opencode-go/fallback-model\n"),
      fetch: fakeFetch({ object: "list", data: "not-an-array" }),
    });
    expect(result.ok).toBe(false);
    expect(result.providers["opencode-go"]!.status).toBe("partial");
    expect(result.providers["opencode-go"]!.error!).toMatch(/catalog data/i);
    const lockState = readModelsLock(dir, { now: FIXED_NOW });
    expect(
      lockState.lock!.providers["opencode-go"]!.models![0]!.display_name,
    ).toBe("Fallback Model");
  });
  test("rejects non-http catalog URLs without fetching and falls back to snapshot", async () => {
    const dir = writeCore();
    writeSnapshot(dir, {
      _meta: { fetched_at: "2026-12-14T10:20:38Z" },
      data: [catalogEntry("snap-model", { name: "Snapshot Model" })],
    });
    const provider = withCatalog(
      {
        type: "opencode",
        enabled: true,
        discovery: {
          method: "cli",
          command: "opencode models",
          filter_prefix: "opencode-go/",
        },
      },
      {
        url: "file:///etc/hosts",
        snapshot: "catalog/go.catalog.json",
      },
    );
    const coreDir = writeCore({ dir, provider });
    let fetchCalls = 0;
    const result = await refreshModels({
      coreDir,
      now: FIXED_NOW,
      runCommand: async () => runnerResult("opencode-go/snap-model\n"),
      fetch: async () => {
        fetchCalls += 1;
        throw new Error("fetch must not run for non-http catalog urls");
      },
    });

    expect(fetchCalls).toBe(0);
    expect(result.ok).toBe(false);
    const summary = result.providers["opencode-go"]!;
    expect(summary.status).toBe("partial");
    expect(summary.source).toBe("snapshot");
    expect(summary.error).toMatch(/catalog url/i);
    expect(summary.error).not.toContain("/etc/hosts");
    expect(summary.error).not.toContain("file:");
    expect(summary.catalog).not.toHaveProperty("url");
    expect(summary.catalog).toMatchObject({
      status: "fallback",
      source: "snapshot",
      snapshot: "catalog/go.catalog.json",
    });
    const serialized = JSON.stringify(result);
    const lockText = readFileSync(modelsLockPath(dir), "utf8");
    expect(serialized).not.toContain("/etc/hosts");
    expect(lockText).not.toContain("/etc/hosts");
    const state = readModelsLock(dir, { now: FIXED_NOW });
    expect(state.valid).toBe(true);
    expect(state.lock!.providers["opencode-go"]!.models![0]).toMatchObject({
      display_name: "Snapshot Model",
      source: "snapshot",
    });
  });

  test("rejects credential-bearing catalog URLs without fetching or leaking secrets", async () => {
    const dir = writeCore();
    writeSnapshot(dir, {
      data: [catalogEntry("cred-model", { name: "Credential Fallback" })],
    });
    const provider = withCatalog(
      {
        type: "opencode",
        enabled: true,
        discovery: {
          method: "cli",
          command: "opencode models",
          filter_prefix: "opencode-go/",
        },
      },
      {
        url: "https://alice:s3cr3t-token@catalog.example.test/v1/models",
        snapshot: "catalog/go.catalog.json",
      },
    );
    const coreDir = writeCore({ dir, provider });
    let fetchCalls = 0;
    const result = await refreshModels({
      coreDir,
      now: FIXED_NOW,
      runCommand: async () => runnerResult("opencode-go/cred-model\n"),
      fetch: async () => {
        fetchCalls += 1;
        throw new Error("fetch must not run for credential catalog urls");
      },
    });

    expect(fetchCalls).toBe(0);
    expect(result.ok).toBe(false);
    const summary = result.providers["opencode-go"]!;
    expect(summary.status).toBe("partial");
    expect(summary.source).toBe("snapshot");
    expect(summary.error).toMatch(/credential/i);
    expect(summary.catalog).not.toHaveProperty("url");
    const serialized = JSON.stringify(result);
    const lockText = readFileSync(modelsLockPath(dir), "utf8");
    for (const secret of [
      "alice",
      "s3cr3t-token",
      "catalog.example.test",
    ]) {
      expect(serialized).not.toContain(secret);
      expect(lockText).not.toContain(secret);
      expect(summary.error).not.toContain(secret);
    }
  });

  test("rejects traversal and absolute snapshot paths without reading outside coreDir", async () => {
    for (const mode of ["traversal", "absolute"] as const) {
      const outer = makeTempDir("alh-snapshot-outside-");
      const coreDir = path.join(outer, "nested", "core");
      const outsidePath = path.join(outer, "outside.json");
      writeText(
        outsidePath,
        JSON.stringify({
          data: [
            catalogEntry("outside-model", {
              name: "Outside Snapshot Name",
            }),
          ],
        }),
      );
      const snapshot =
        mode === "traversal" ? "../../outside.json" : outsidePath;
      const provider = withCatalog(
        {
          type: "opencode",
          enabled: true,
          discovery: {
            method: "cli",
            command: "opencode models",
            filter_prefix: "opencode-go/",
          },
        },
        {
          url: "https://catalog.example.test/v1/models",
          snapshot,
        },
      );
      writeCore({ dir: coreDir, provider });

      const result = await refreshModels({
        coreDir,
        now: FIXED_NOW,
        runCommand: async () => runnerResult("opencode-go/outside-model\n"),
        fetch: async () => ({
          ok: false,
          status: 503,
          json: async () => ({}),
        }),
      });

      expect(result.ok).toBe(false);
      const summary = result.providers["opencode-go"]!;
      expect(summary.status).toBe("partial");
      expect(summary.source).toBeUndefined();
      expect(summary.error).toMatch(/snapshot/i);
      expect(summary.error).not.toContain(outsidePath);
      expect(summary.error).not.toContain("outside.json");
      expect(summary.catalog).not.toHaveProperty("snapshot");
      expect(summary.model_ids).toEqual(["opencode-go/outside-model"]);
      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain("Outside Snapshot Name");
      expect(serialized).not.toContain(outsidePath);
      expect(serialized).not.toContain("outside.json");
      const lockText = readFileSync(modelsLockPath(coreDir), "utf8");
      expect(lockText).not.toContain("Outside Snapshot Name");
      expect(lockText).not.toContain(outsidePath);
      expect(lockText).not.toContain("outside.json");
      const state = readModelsLock(coreDir, { now: FIXED_NOW });
      expect(state.valid).toBe(true);
      expect(state.lock!.providers["opencode-go"]!.models).toEqual([
        { id: "opencode-go/outside-model", provider_model_id: "outside-model" },
      ]);
    }
  });
});

describe("model discovery persistence semantics", () => {
  function liveCore(
    dir: string,
    clock: Date = FIXED_NOW,
  ): Promise<Awaited<ReturnType<typeof refreshModels>>> {
    const provider = withCatalog(
      {
        type: "opencode",
        enabled: true,
        discovery: {
          method: "cli",
          command: "opencode models",
          filter_prefix: "opencode-go/",
        },
      },
      { url: "https://catalog.example.test/v1/models" },
    );
    const coreDir = writeCore({ dir, provider });
    return refreshModels({
      coreDir,
      now: clock,
      runCommand: async () => runnerResult("opencode-go/model-a\n"),
      fetch: fakeFetch({ data: [catalogEntry("model-a", { name: "Model A" })] }),
    });
  }

  test("dry-run probes but writes nothing", async () => {
    const dir = makeTempDir();
    const provider = withCatalog(
      {
        type: "opencode",
        enabled: true,
        discovery: {
          method: "cli",
          command: "opencode models",
          filter_prefix: "opencode-go/",
        },
      },
      { url: "https://catalog.example.test/v1/models" },
    );
    const coreDir = writeCore({ dir, provider });
    let commandCalls = 0;
    let fetchCalls = 0;
    const result = await refreshModels({
      coreDir,
      now: FIXED_NOW,
      dryRun: true,
      runCommand: async () => {
        commandCalls += 1;
        return runnerResult("opencode-go/model-a\n");
      },
      fetch: async (url, init) => {
        fetchCalls += 1;
        return fakeFetch({ data: [catalogEntry("model-a")] })(url, init);
      },
    });
    expect(commandCalls).toBe(1);
    expect(fetchCalls).toBe(1);
    expect(result.dryRun).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.ok).toBe(true);
    expect(existsSync(modelsLockPath(dir))).toBe(false);
    expect(readdirSync(dir).sort()).toEqual(["models.yaml", "providers.yaml"]);
    expect(listTempFiles(dir)).toEqual([]);
  });

  test("dry-run does not overwrite an existing lock", async () => {
    const dir = makeTempDir();
    const coreDir = writeCore({
      dir,
      provider: {
        type: "opencode",
        enabled: true,
        discovery: {
          method: "cli",
          command: "opencode models",
          filter_prefix: "opencode-go/",
        },
      },
    });
    const priorBytes = Buffer.from('{"version":1,"providers":{}}\n');
    writeFileSync(modelsLockPath(dir), priorBytes);
    const result = await refreshModels({
      coreDir,
      now: FIXED_NOW,
      dryRun: true,
      runCommand: async () => runnerResult("opencode-go/model-a\n"),
    });
    expect(result.changed).toBe(true);
    expect(result.dryRun).toBe(true);
    expect(readFileSync(modelsLockPath(dir)).equals(priorBytes)).toBe(true);
  });

  test("repeat discovery with fixed clock reports changed false and leaves no temp files", async () => {
    const dir = makeTempDir();
    const first = await liveCore(dir, FIXED_NOW);
    expect(first.changed).toBe(true);
    expect(first.ok).toBe(true);
    const firstBytes = readFileSync(modelsLockPath(dir));

    const second = await liveCore(dir, FIXED_NOW);
    expect(second.changed).toBe(false);
    expect(second.ok).toBe(true);
    expect(readFileSync(modelsLockPath(dir)).equals(firstBytes)).toBe(true);
    expect(readdirSync(dir).sort()).toEqual([
      "models.lock",
      "models.yaml",
      "providers.yaml",
    ]);
    expect(listTempFiles(dir)).toEqual([]);
  });

  test("refresh updates a symlinked models.lock target without replacing the symlink", async () => {
    const dir = makeTempDir();
    const targetDir = makeTempDir("alh-models-lock-target-");
    const targetPath = path.join(targetDir, "shared-models.lock");
    writeFileSync(targetPath, '{"version":1,"providers":{}}\n');
    const linkPath = modelsLockPath(dir);
    symlinkSync(targetPath, linkPath);
    const coreDir = writeCore({
      dir,
      provider: {
        type: "opencode",
        enabled: true,
        discovery: {
          method: "cli",
          command: "opencode models",
          filter_prefix: "opencode-go/",
        },
      },
    });

    const result = await refreshModels({
      coreDir,
      now: FIXED_NOW,
      runCommand: async () => runnerResult("opencode-go/model-a\n"),
    });

    expect(result.ok).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.lockPath).toBe(linkPath);
    expect(lstatSync(linkPath).isSymbolicLink()).toBe(true);
    expect(readlinkSync(linkPath)).toBe(targetPath);
    const state = readModelsLock(dir, { now: FIXED_NOW });
    expect(state.valid).toBe(true);
    expect(state.lock!.providers["opencode-go"]!.models).toEqual([
      { id: "opencode-go/model-a", provider_model_id: "model-a" },
    ]);
    expect(readFileSync(targetPath, "utf8")).toBe(
      readFileSync(linkPath, "utf8"),
    );
    expect(listTempFiles(dir)).toEqual([]);
    expect(listTempFiles(targetDir)).toEqual([]);

    const second = await refreshModels({
      coreDir,
      now: FIXED_NOW,
      runCommand: async () => runnerResult("opencode-go/model-a\n"),
    });
    expect(second.changed).toBe(false);
    expect(second.lockPath).toBe(linkPath);
    expect(lstatSync(linkPath).isSymbolicLink()).toBe(true);
    expect(readlinkSync(linkPath)).toBe(targetPath);
    expect(listTempFiles(dir)).toEqual([]);
    expect(listTempFiles(targetDir)).toEqual([]);
  });

  test("atomic write leaves no temporary files after an error", async () => {
    const dir = makeTempDir();
    const coreDir = writeCore({
      dir,
      provider: {
        type: "opencode",
        enabled: true,
        discovery: {
          method: "cli",
          command: "opencode models",
          filter_prefix: "opencode-go/",
        },
      },
    });
    const lockPath = modelsLockPath(dir);
    mkdirSync(lockPath);
    await expect(
      refreshModels({
        coreDir,
        now: FIXED_NOW,
        runCommand: async () => runnerResult("opencode-go/model-a\n"),
      }),
    ).rejects.toThrow();
    expect(existsSync(lockPath)).toBe(true);
    expect(listTempFiles(dir)).toEqual([]);
  });
});

describe("discovery error sanitization helpers", () => {
  test("sanitizer bounds control characters, secrets, and absolute paths", () => {
    const raw = `line1\nline2\tBearer secret-token api_key=abc123 /home/me/file.txt ${"z".repeat(500)}`;
    const sanitized = sanitizeDiscoveryError(raw);
    expect(sanitized.length).toBeLessThanOrEqual(240);
    expect(sanitized).not.toMatch(/[\u0000-\u001f\u007f]/);
    expect(sanitized).not.toContain("secret-token");
    expect(sanitized).not.toContain("abc123");
    expect(sanitized).not.toContain("/home/me/file.txt");
    expect(sanitized).toMatch(/line1 line2/);
  });
});
