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
import {
  MODELS_LOCK_STALE_AFTER_MS,
  MODELS_LOCK_VERSION,
  canonicalLockedModelId,
  lockDiscoveredModelIds,
  modelsLockPath,
  readModelsLock,
  resolveModelsCatalog,
  serializeModelsLock,
  type ModelsLockDocument,
} from "../src/config/models-lock";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "alh-models-lock-"));
  tempDirs.push(dir);
  return dir;
}

function writeLock(dir: string, value: unknown): string {
  const lockPath = modelsLockPath(dir);
  writeFileSync(lockPath, JSON.stringify(value, null, 2));
  return lockPath;
}

const NOW = new Date("2026-12-29T12:00:00Z");

function validLock(overrides: Partial<ModelsLockDocument> = {}): ModelsLockDocument {
  return {
    version: MODELS_LOCK_VERSION,
    generated_at: "2026-12-28T12:00:00Z",
    providers: {
      "opencode-go": {
        status: "ok",
        source: "provider_catalog",
        fetched_at: "2026-12-28T12:00:00Z",
        models: [
          {
            id: "deepseek-v4.1-flash",
            display_name: "Lock DeepSeek",
          },
        ],
      },
    },
    ...overrides,
  };
}

describe("models lock state reader", () => {
  test("path helper points at <coreDir>/models.lock and missing is read-only", () => {
    const dir = makeTempDir();
    expect(modelsLockPath(dir)).toBe(path.join(dir, "models.lock"));
    const beforeEntries = readdirSync(dir);
    const state = readModelsLock(dir, { now: NOW });
    expect(state.status).toBe("missing");
    expect(state.path).toBe(path.join(dir, "models.lock"));
    expect(state.exists).toBe(false);
    expect(state.valid).toBe(false);
    expect(state.stale).toBe(false);
    expect(state.lock).toBeUndefined();
    expect(state.info).toMatch(/not present/i);
    expect(existsSync(modelsLockPath(dir))).toBe(false);
    expect(readdirSync(dir)).toEqual(beforeEntries);
  });

  test("ok state parses version 1 lock and reports freshness without writes", () => {
    const dir = makeTempDir();
    const lock = validLock();
    const lockPath = writeLock(dir, lock);
    const before = readFileSync(lockPath);
    const state = readModelsLock(dir, { now: NOW });
    expect(state.status).toBe("ok");
    expect(state.valid).toBe(true);
    expect(state.stale).toBe(false);
    expect(state.exists).toBe(true);
    expect(state.path).toBe(lockPath);
    expect(state.lock).toEqual(lock);
    expect(state.generatedAt).toBe("2026-12-28T12:00:00Z");
    expect(state.fetchedAt).toBe("2026-12-28T12:00:00Z");
    expect(state.staleAfterMs).toBe(MODELS_LOCK_STALE_AFTER_MS);
    expect(state.ageMs).toBe(24 * 60 * 60 * 1000);
    expect(state.info).toMatch(/ok/i);
    expect(state.info).toContain("2026-12-28T12:00:00Z");
    expect(readFileSync(lockPath).equals(before)).toBe(true);
    expect(readdirSync(dir)).toEqual(["models.lock"]);
  });

  test("stale state is informational and based on provider fetched_at", () => {
    const dir = makeTempDir();
    const lock = validLock({
      generated_at: "2026-12-29T11:59:00Z",
      providers: {
        "opencode-go": {
          status: "ok",
          source: "provider_catalog",
          fetched_at: "2026-12-20T12:00:00Z",
          models: [{ id: "deepseek-v4.1-flash" }],
        },
      },
    });
    writeLock(dir, lock);
    const state = readModelsLock(dir, { now: NOW });
    expect(state.status).toBe("stale");
    expect(state.valid).toBe(true);
    expect(state.stale).toBe(true);
    expect(state.lock).toEqual(lock);
    expect(state.fetchedAt).toBe("2026-12-20T12:00:00Z");
    expect(state.ageMs).toBe(9 * 24 * 60 * 60 * 1000);
    expect(state.info).toMatch(/stale/i);
    expect(state.info).toMatch(/9 days|7 days/);
  });

  test("stale threshold is configurable and future timestamps are fresh", () => {
    const dir = makeTempDir();
    writeLock(dir, validLock());
    const stale = readModelsLock(dir, { now: NOW, staleAfterMs: 1000 });
    expect(stale.status).toBe("stale");
    expect(stale.stale).toBe(true);
    const future = readModelsLock(dir, {
      now: new Date("2026-12-20T00:00:00Z"),
    });
    expect(future.status).toBe("ok");
    expect(future.stale).toBe(false);
  });

  test("corrupt JSON is ignored safely with a sanitized error", () => {
    const dir = makeTempDir();
    const lockPath = modelsLockPath(dir);
    writeFileSync(lockPath, "{ not valid json\n\tat all");
    const state = readModelsLock(dir, { now: NOW });
    expect(state.status).toBe("corrupt");
    expect(state.valid).toBe(false);
    expect(state.exists).toBe(true);
    expect(state.lock).toBeUndefined();
    expect(state.error).toBeDefined();
    expect(state.error!.length).toBeLessThanOrEqual(240);
    expect(state.error!).not.toMatch(/[\u0000-\u001f\u007f]/);
    expect(state.info).toMatch(/corrupt/i);
    expect(readFileSync(lockPath, "utf8")).toBe("{ not valid json\n\tat all");
  });

  test("wrong or missing version is corrupt, with long errors truncated", () => {
    const wrongDir = makeTempDir();
    writeLock(wrongDir, {
      version: 2,
      providers: {},
    });
    const wrong = readModelsLock(wrongDir, { now: NOW });
    expect(wrong.status).toBe("corrupt");
    expect(wrong.lock).toBeUndefined();
    expect(wrong.error).toContain("unsupported version 2");
    expect(wrong.error).toContain("expected 1");

    const missingDir = makeTempDir();
    writeLock(missingDir, { providers: {} });
    const missing = readModelsLock(missingDir, { now: NOW });
    expect(missing.status).toBe("corrupt");
    expect(missing.error).toContain("missing version");

    const longDir = makeTempDir();
    writeLock(longDir, {
      version: "x".repeat(600),
      providers: {},
    });
    const long = readModelsLock(longDir, { now: NOW });
    expect(long.status).toBe("corrupt");
    expect(long.error).toBeDefined();
    expect(long.error!.length).toBeLessThanOrEqual(240);
    expect(long.info).toMatch(/corrupt/i);
  });

  test("malformed provider/model shapes are corrupt", () => {
    const cases: unknown[] = [
      { version: 1 },
      { version: 1, providers: [] },
      { version: 1, providers: { "opencode-go": [] } },
      {
        version: 1,
        providers: { "opencode-go": { models: "not-an-array" } },
      },
      {
        version: 1,
        providers: {
          "opencode-go": { models: [{ display_name: "missing id" }] },
        },
      },
      {
        version: 1,
        providers: { "opencode-go": { models: [{ id: "x", limits: [] }] } },
      },
    ];
    for (const value of cases) {
      const dir = makeTempDir();
      writeLock(dir, value);
      const state = readModelsLock(dir, { now: NOW });
      expect(state.status).toBe("corrupt");
      expect(state.valid).toBe(false);
      expect(state.lock).toBeUndefined();
      expect(state.error!.length).toBeGreaterThan(0);
    }
  });

  test("unreadable lock path is reported separately from corrupt", () => {
    const dir = makeTempDir();
    mkdirSync(modelsLockPath(dir));
    const state = readModelsLock(dir, { now: NOW });
    expect(state.status).toBe("unreadable");
    expect(state.valid).toBe(false);
    expect(state.exists).toBe(true);
    expect(state.lock).toBeUndefined();
    expect(state.info).toMatch(/unreadable/i);
    expect(state.error).toBeDefined();
    expect(state.error!).not.toMatch(/[\r\n]/);
  });

  test("serialization helper emits JSON with trailing newline and roundtrips", () => {
    const lock = validLock();
    const serialized = serializeModelsLock(lock);
    expect(serialized.endsWith("\n")).toBe(true);
    expect(JSON.parse(serialized)).toEqual(lock);
  });
});

describe("models resolver merge behavior", () => {
  const providersDocument = {
    version: 1,
    providers: {
      "opencode-go": { enabled: true, locality: "cloud", data_class: "external" },
      deepseek: { enabled: false, locality: "cloud", data_class: "external" },
      strata: { enabled: true, locality: "local", data_class: "internal" },
    },
  };

  const modelsDocument = {
    version: 1,
    models: [
      {
        id: "opencode-go/deepseek-v4.1-flash",
        provider: "opencode-go",
        provider_model_id: "deepseek-v4.1-flash",
        display_name: "Configured DeepSeek",
        tier_hint: "lead",
        locality: "cloud",
        data_class: "external",
        capabilities: {
          tools: true,
          json: false,
          source: "override",
        },
        limits: {
          context: 1234,
          source: "override",
        },
        cost: {
          known: true,
          input_per_mtok: 1,
          source: "override",
        },
        compaction: "unprofiled",
        fallbacks: ["opencode-go/hy4-flash"],
        status: "available",
      },
      {
        id: "opencode-go/hy4-flash",
        provider: "opencode-go",
        provider_model_id: "hy4-flash",
        display_name: "Configured Hy4",
        locality: "cloud",
        data_class: "external",
        capabilities: {
          tools: true,
          source: "provider_catalog",
        },
        limits: {
          context: 111,
          source: "provider_catalog",
        },
        compaction: "unprofiled",
        fallbacks: [],
        status: "available",
      },
      {
        id: "strata/strata-qwen4-1m",
        provider: "strata",
        provider_model_id: "strata-qwen4-1m",
        display_name: "Configured Qwen",
        tier_hint: "exec",
        locality: "local",
        data_class: "internal",
        profile: "1m",
        capabilities: { tools: true, source: "override" },
        limits: { context: 100, source: "override" },
        compaction: "1m",
        fallbacks: [],
        status: "available",
      },
      {
        id: "deepseek/chat",
        provider: "deepseek",
        provider_model_id: "chat",
        display_name: "Configured Disabled Provider Model",
        locality: "cloud",
        data_class: "external",
        compaction: "unprofiled",
        fallbacks: [],
        status: "available",
      },
    ],
  };

  const lockDocument: ModelsLockDocument = {
    version: 1,
    providers: {
      "opencode-go": {
        status: "ok",
        source: "provider_catalog",
        fetched_at: "2026-12-28T12:00:00Z",
        models: [
          {
            id: "opencode-go/deepseek-v4.1-flash",
            display_name: "Lock DeepSeek",
            source: "provider_catalog",
            capabilities: {
              tools: false,
              vision: true,
              source: "provider_catalog",
            },
            limits: {
              context: 9999,
              output: 1000,
              source: "provider_catalog",
            },
            cost: {
              known: true,
              input_per_mtok: 2,
              output_per_mtok: 3,
              source: "provider_catalog",
            },
            status: "available",
          },
          {
            id: "hy4-flash",
            display_name: "Lock Hy4",
            source: "provider_catalog",
            capabilities: {
              tools: false,
              json: true,
              source: "provider_catalog",
            },
            limits: {
              context: 222,
              source: "provider_catalog",
            },
          },
          {
            id: "zeta-model",
            display_name: "Zeta",
            source: "provider_catalog",
            capabilities: { reasoning: true, source: "provider_catalog" },
          },
          {
            id: "alpha-model",
            source: "provider_catalog",
          },
        ],
      },
      deepseek: {
        status: "ok",
        source: "provider_catalog",
        fetched_at: "2026-12-28T12:00:00Z",
        models: [
          {
            id: "chat",
            display_name: "Lock Disabled Chat",
            source: "provider_catalog",
            capabilities: { tools: true, source: "provider_catalog" },
          },
          { id: "other", source: "provider_catalog" },
        ],
      },
      strata: {
        status: "ok",
        source: "snapshot",
        fetched_at: "2026-12-28T12:00:00Z",
        models: [
          {
            id: "qwen-served",
            display_name: "Served Qwen",
            source: "snapshot",
            limits: { context: 500, source: "snapshot" },
          },
        ],
        observations: {
          "strata-qwen4-1m": { context: 1 },
          "strata-qwen4-256k-p4": { context: 2 },
        },
      },
    },
  };

  test("orders configured entries first, discovered-only sorted, and excludes disabled providers", () => {
    const resolved = resolveModelsCatalog({
      modelsDocument,
      providersDocument,
      lock: lockDocument,
    });
    expect(resolved.models.map((model) => model.id)).toEqual([
      "opencode-go/deepseek-v4.1-flash",
      "opencode-go/hy4-flash",
      "strata/strata-qwen4-1m",
      "deepseek/chat",
      "opencode-go/alpha-model",
      "opencode-go/zeta-model",
      "strata/qwen-served",
    ]);
    const byId = new Map(resolved.models.map((model) => [model.id, model]));
    expect(byId.has("deepseek/other")).toBe(false);
    expect(byId.get("deepseek/chat")?.origin).toBe("configured");
    expect(byId.get("deepseek/chat")?.inConfig).toBe(true);
    expect(byId.get("deepseek/chat")?.inLock).toBe(false);
    expect(byId.get("opencode-go/deepseek-v4.1-flash")?.origin).toBe("merged");
    expect(byId.get("opencode-go/alpha-model")?.origin).toBe("discovered");
    expect(byId.get("strata/qwen-served")?.origin).toBe("discovered");
    expect(resolved.providers?.["opencode-go"]).toMatchObject({
      enabled: true,
      status: "ok",
      source: "provider_catalog",
      fetched_at: "2026-12-28T12:00:00Z",
      model_count: 4,
    });
    expect(resolved.providers?.["deepseek"]?.enabled).toBe(false);
    expect(resolved.providers?.["strata"]?.status).toBe("ok");
  });

  test("applies override > lock facts > legacy configured groups per field", () => {
    const resolved = resolveModelsCatalog({
      modelsDocument,
      providersDocument,
      lock: lockDocument,
    });
    const byId = new Map(resolved.models.map((model) => [model.id, model]));

    const deepseek = byId.get("opencode-go/deepseek-v4.1-flash")!;
    expect(deepseek.display_name).toBe("Configured DeepSeek");
    expect(deepseek.capabilities).toEqual({
      tools: true,
      json: false,
      vision: true,
      source: "override",
    });
    expect(deepseek.limits).toEqual({
      context: 1234,
      output: 1000,
      source: "override",
    });
    expect(deepseek.provenance.capabilities["tools"]).toBe("override");
    expect(deepseek.provenance.capabilities["json"]).toBe("override");
    expect(deepseek.provenance.capabilities["vision"]).toBe("provider_catalog");
    expect(deepseek.provenance.capabilities["reasoning"]).toBe("unknown");
    expect(deepseek.provenance.limits["context"]).toBe("override");
    expect(deepseek.provenance.limits["output"]).toBe("provider_catalog");
    expect(deepseek.cost).toEqual({
      known: true,
      input_per_mtok: 1,
      output_per_mtok: 3,
      source: "override",
    });
    expect(deepseek.provenance.cost["input_per_mtok"]).toBe("override");
    expect(deepseek.provenance.cost["output_per_mtok"]).toBe("provider_catalog");

    const hy4 = byId.get("opencode-go/hy4-flash")!;
    expect(hy4.display_name).toBe("Configured Hy4");
    expect(hy4.capabilities).toEqual({
      tools: false,
      json: true,
      source: "provider_catalog",
    });
    expect(hy4.limits).toEqual({
      context: 222,
      source: "provider_catalog",
    });
    expect(hy4.provenance.capabilities["tools"]).toBe("provider_catalog");
    expect(hy4.provenance.limits["context"]).toBe("provider_catalog");
    expect(hy4.provenance.compaction).toBe("configured");
    expect(hy4.provenance.fallbacks).toBe("configured");
    expect(hy4.provenance.status).toBe("configured");
  });

  test("discovered-only models inherit provider policy and invent no config facts", () => {
    const resolved = resolveModelsCatalog({
      modelsDocument,
      providersDocument,
      lock: lockDocument,
    });
    const byId = new Map(resolved.models.map((model) => [model.id, model]));
    const alpha = byId.get("opencode-go/alpha-model")!;
    expect(alpha).toMatchObject({
      id: "opencode-go/alpha-model",
      provider: "opencode-go",
      provider_model_id: "alpha-model",
      display_name: "alpha-model",
      locality: "cloud",
      data_class: "external",
      origin: "discovered",
      inConfig: false,
      inLock: true,
    });
    expect("tier_hint" in alpha).toBe(false);
    expect("profile" in alpha).toBe(false);
    expect("compaction" in alpha).toBe(false);
    expect("fallbacks" in alpha).toBe(false);
    expect("capabilities" in alpha).toBe(false);
    expect("limits" in alpha).toBe(false);
    expect("cost" in alpha).toBe(false);
    expect(alpha.provenance.display_name).toBe("provider_model_id");
    expect(alpha.provenance.locality).toBe("provider_policy");
    expect(alpha.provenance.data_class).toBe("provider_policy");
    expect(alpha.provenance.tier_hint).toBe("unknown");
    expect(alpha.provenance.compaction).toBe("unknown");
    expect(alpha.provenance.fallbacks).toBe("unknown");
    expect(alpha.provenance.capabilities["tools"]).toBe("unknown");
    expect(alpha.provenance.limits["context"]).toBe("unknown");

    const zeta = byId.get("opencode-go/zeta-model")!;
    expect(zeta.display_name).toBe("Zeta");
    expect(zeta.capabilities).toEqual({
      reasoning: true,
      source: "provider_catalog",
    });
    expect(zeta.provenance.capabilities["reasoning"]).toBe("provider_catalog");
    expect(zeta.provenance.display_name).toBe("provider_catalog");

    const qwen = byId.get("strata/qwen-served")!;
    expect(qwen.locality).toBe("local");
    expect(qwen.data_class).toBe("internal");
    expect(qwen.display_name).toBe("Served Qwen");
    expect(qwen.limits).toEqual({ context: 500, source: "snapshot" });
    expect(qwen.provenance.limits["context"]).toBe("snapshot");
    expect(qwen.provenance.locality).toBe("provider_policy");
  });

  test("normalizes canonical/model/provider ids and keeps first duplicate", () => {
    const providers = {
      version: 1,
      providers: { p1: { enabled: true, locality: "cloud", data_class: "external" } },
    };
    const lock: ModelsLockDocument = {
      version: 1,
      providers: {
        p1: {
          status: "ok",
          source: "provider_catalog",
          fetched_at: "2026-12-28T12:00:00Z",
          models: [
            { id: "p1/full-id", display_name: "First Full Id" },
            { id: "  bare-id  ", display_name: "Bare" },
            {
              id: "ignored-when-provider-model-id-present",
              provider_model_id: "  explicit-id  ",
              display_name: "Explicit",
            },
            { id: "full-id", display_name: "Duplicate Full Id" },
          ],
        },
      },
    };
    const resolved = resolveModelsCatalog({
      modelsDocument: { version: 1, models: [] },
      providersDocument: providers,
      lock,
    });
    expect(resolved.models.map((model) => [model.id, model.provider_model_id])).toEqual([
      ["p1/bare-id", "bare-id"],
      ["p1/explicit-id", "explicit-id"],
      ["p1/full-id", "full-id"],
    ]);
    expect(resolved.models.find((model) => model.id === "p1/full-id")?.display_name).toBe(
      "First Full Id",
    );
    expect(resolved.models.find((model) => model.id === "p1/explicit-id")?.display_name).toBe(
      "Explicit",
    );
    expect(lockDiscoveredModelIds(lock, providers)).toEqual([
      "p1/full-id",
      "p1/bare-id",
      "p1/explicit-id",
    ]);
  });

  test("strips at most one leading provider prefix from locked model ids", () => {
    expect(canonicalLockedModelId("p1", "  p1/alpha  ")).toBe("p1/alpha");
    expect(canonicalLockedModelId("p1", "p1/p1/alpha")).toBe("p1/p1/alpha");
    expect(canonicalLockedModelId("p1", "p1/")).toBe("p1/p1/");
    expect(canonicalLockedModelId("p1", "alpha")).toBe("p1/alpha");
  });

  test("ignores non-models runtime observations and does not synthesize Strata aliases", () => {
    const providers = {
      version: 1,
      providers: {
        strata: { enabled: true, locality: "local", data_class: "internal" },
      },
    };
    const lock = {
      version: 1,
      providers: {
        strata: {
          status: "ok",
          source: "provider_catalog",
          fetched_at: "2026-12-28T12:00:00Z",
          models: [{ id: "qwen-served", display_name: "Served Qwen" }],
          observations: {
            "strata-qwen4-1m": { context: 1048576 },
            "strata/strata-qwen4-256k-p4": { context: 262144 },
          },
          profiles: {
            "1m": { model_ref: "strata/strata-qwen4-1m" },
            "p4-256k": { model_ref: "strata/strata-qwen4-256k-p4" },
          },
          runtime: {
            model_alias: "strata-qwen4-1m",
            loaded_profiles: ["strata-qwen4-1m", "strata-qwen4-256k-p4"],
          },
        },
      },
    } as ModelsLockDocument;
    const resolved = resolveModelsCatalog({
      modelsDocument: { version: 1, models: [] },
      providersDocument: providers,
      lock,
    });
    const ids = resolved.models.map((model) => model.id);
    expect(ids).toEqual(["strata/qwen-served"]);
    expect(ids).not.toContain("strata/strata-qwen4-1m");
    expect(ids).not.toContain("strata/strata-qwen4-256k-p4");
  });

  test("configured entries without lock remain resolvable and no lock omits providers", () => {
    const resolved = resolveModelsCatalog({
      modelsDocument,
      providersDocument,
      lock: null,
    });
    expect(resolved.models.map((model) => model.id)).toEqual([
      "opencode-go/deepseek-v4.1-flash",
      "opencode-go/hy4-flash",
      "strata/strata-qwen4-1m",
      "deepseek/chat",
    ]);
    expect(resolved.models.every((model) => model.origin === "configured")).toBe(true);
    expect(resolved.providers).toBeUndefined();
    expect(resolved.lockModelIds).toEqual([]);
  });
});
