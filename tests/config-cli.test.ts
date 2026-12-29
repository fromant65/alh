import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { PassThrough } from "node:stream";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { parse, stringify } from "yaml";
import { listBackups } from "../src/config/backups";
import { runConfigCommand } from "../src/cli/config";

const root = path.resolve(import.meta.dir, "..");
const fixturesCore = path.join(import.meta.dir, "fixtures", "core");
const cliScript = path.join(root, "src", "cli.ts");
const CONFIG_FILES = ["roles.yaml", "models.yaml", "providers.yaml", "profiles.yaml"] as const;

const tempDirs: string[] = [];
let originalStateHome: string | undefined;
let stateHome = "";

beforeEach(() => {
  originalStateHome = process.env.XDG_STATE_HOME;
  stateHome = mkdtempSync(path.join(tmpdir(), "alh-config-cli-state-"));
  tempDirs.push(stateHome);
  process.env.XDG_STATE_HOME = stateHome;
});

afterEach(() => {
  if (originalStateHome === undefined) {
    delete process.env.XDG_STATE_HOME;
  } else {
    process.env.XDG_STATE_HOME = originalStateHome;
  }
  originalStateHome = undefined;
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeCoreFixture(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "alh-config-cli-"));
  tempDirs.push(dir);
  for (const file of CONFIG_FILES) {
    copyFileSync(path.join(fixturesCore, file), path.join(dir, file));
  }
  const policiesDir = path.join(dir, "policies");
  mkdirSync(policiesDir, { recursive: true });
  copyFileSync(
    path.join(fixturesCore, "policies", "profiles.yaml"),
    path.join(policiesDir, "profiles.yaml"),
  );
  return dir;
}

function readBytes(dir: string, file: string): Buffer {
  return readFileSync(path.join(dir, file));
}

function readText(dir: string, file: string): string {
  return readFileSync(path.join(dir, file), "utf8");
}

function writeText(dir: string, file: string, content: string): void {
  writeFileSync(path.join(dir, file), content);
}

function writeLockFile(dir: string, value: unknown): void {
  writeFileSync(
    path.join(dir, "models.lock"),
    typeof value === "string" ? value : JSON.stringify(value, null, 2),
  );
}

function lockDocument(
  fetchedAt: string,
  models: Record<string, unknown[]>,
): unknown {
  const providers: Record<string, unknown> = {};
  for (const [providerId, providerModels] of Object.entries(models)) {
    providers[providerId] = {
      status: "ok",
      source: "provider_catalog",
      fetched_at: fetchedAt,
      models: providerModels,
    };
  }
  return { version: 1, providers };
}

function rewriteYaml(dir: string, file: string, mutate: (doc: any) => void): void {
  const raw = readText(dir, file);
  const doc = parse(raw) as any;
  mutate(doc);
  writeText(dir, file, stringify(doc, { lineWidth: 0 }));
}

function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function backupNames(dir: string, file: string): string[] {
  return readdirSync(dir)
    .filter((name) => name.startsWith(`${file}.bak-pre-alh-`))
    .sort();
}

function stateBackupRoot(): string {
  return path.join(stateHome, "alh", "backups");
}

function coreBackups(dir: string, file: string) {
  return listBackups({
    backupRoot: stateBackupRoot(),
    targetPaths: [path.join(dir, file)],
  });
}

function runCli(args: readonly string[]) {
  return spawnSync(process.execPath, [cliScript, ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, XDG_STATE_HOME: stateHome },
  });
}

function runConfig(args: readonly string[]) {
  return runCli(["config", ...args]);
}

function expectCliError(
  result: ReturnType<typeof spawnSync>,
  pattern?: RegExp,
): void {
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toMatch(/^error: /);
  if (pattern !== undefined) expect(result.stderr).toMatch(pattern);
}

describe("config read-only commands", () => {
  test("roles, models, providers, and profiles print { coreDir, path, document } for --core and --core=", () => {
    const dir = makeCoreFixture();
    const cases = [
      {
        command: "roles",
        file: "roles.yaml",
        check: (document: any) => {
          expect(document.version).toBe(1);
          expect(document.status).toBe("draft");
          expect(Array.isArray(document.roles)).toBe(true);
          expect(document.roles.length).toBe(10);
          const orchestrator = document.roles.find((role: any) => role.id === "orchestrator");
          expect(orchestrator.model_ref).toBe("opencode-go/deepseek-v4.1-flash");
          expect(orchestrator.active).toBe(true);
        },
      },
      {
        command: "models",
        file: "models.yaml",
        check: (document: any) => {
          expect(document.version).toBe(1);
          expect(Array.isArray(document.models)).toBe(true);
          expect(document.models.length).toBe(6);
          const model = document.models.find(
            (entry: any) => entry.id === "opencode-go/deepseek-v4.1-flash",
          );
          expect(model.provider).toBe("opencode-go");
          expect(model.compaction).toBe("unprofiled");
          expect(document.models[5].id).toBe("llama/muse-glimmer-1.5");
          const muse = document.models.find(
            (entry: any) => entry.id === "llama/muse-glimmer-1.5",
          );
          expect(muse.provider).toBe("llama");
          expect(muse.locality).toBe("local");
          expect(muse.data_class).toBe("internal");
          expect(muse.tier_hint).toBe("exec");
          expect(muse.capabilities.tools).toBe(true);
          expect(muse.capabilities.vision).toBe(true);
          expect(muse.capabilities.source).toBe("override");
          expect("json" in muse.capabilities).toBe(false);
          expect("reasoning" in muse.capabilities).toBe(false);
          expect(muse.limits.context).toBe(262144);
          expect(muse.limits.source).toBe("override");
          expect("output" in muse.limits).toBe(false);
          expect(muse.compaction).toBe("unprofiled");
          expect(muse.fallbacks).toEqual([]);
          expect(muse.status).toBe("available");
        },
      },
      {
        command: "providers",
        file: "providers.yaml",
        check: (document: any) => {
          expect(document.version).toBe(1);
          expect(document.providers["opencode-go"].enabled).toBe(true);
          expect(document.providers.strata.locality).toBe("local");
          expect(document.providers.deepseek.enabled).toBe(false);
          expect(document.providers.deepseek.locality).toBe("cloud");
          const llama = document.providers.llama;
          expect(llama.enabled).toBe(true);
          expect(llama.locality).toBe("local");
          expect(llama.data_class).toBe("internal");
          expect(llama.base_url).toBe("http://127.0.0.1:9930/v1");
          expect(llama.auth.mode).toBe("none");
          expect(llama.auth.key_env).toBeUndefined();
          expect(llama.auth.token).toBeUndefined();
          expect(llama.auth.note).not.toMatch(/sk-|api[_-]?key|bearer/i);
        },
      },
      {
        command: "profiles",
        file: "profiles.yaml",
        check: (document: any) => {
          expect(document.version).toBe(1);
          expect(document.status).toBe("draft");
          expect(document.active).toBe("deep");
          expect(Object.keys(document.profiles).sort()).toEqual([
            "batch",
            "deep",
            "multi-session",
          ]);
          expect(document.profiles.deep.models.orchestrator).toBe(
            "opencode-go/deepseek-v4.1-flash",
          );
          expect(Object.keys(document.profiles.deep.models).length).toBe(10);
          expect(document.profiles.batch.models.builder).toBe(
            "strata/strata-qwen4-256k-p4",
          );
          expect(document.profiles["multi-session"].models.builder).toBe(
            "strata/strata-qwen4-256k-p4",
          );
          expect(document.profiles["multi-session"].models.orchestrator).toBe(
            "opencode-go/deepseek-v4.1-flash",
          );
          expect(document.profiles["multi-session"].prompt_addenda).toBeUndefined();
        },
      },
    ];

    for (const testCase of cases) {
      for (const coreArgs of [
        ["--core", dir],
        [`--core=${dir}`],
      ]) {
        const result = runConfig([testCase.command, ...coreArgs]);
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        const output = JSON.parse(result.stdout) as any;
        expect(Object.keys(output).sort()).toEqual(["coreDir", "document", "path"]);
        expect(output.coreDir).toBe(dir);
        expect(output.path).toBe(path.join(dir, testCase.file));
        testCase.check(output.document);
      }
    }
  });

  test("missing files and invalid or non-mapping YAML exit 1", () => {
    const missing = makeCoreFixture();
    unlinkSync(path.join(missing, "roles.yaml"));
    expectCliError(runConfig(["roles", "--core", missing]), /roles\.yaml/i);

    const invalid = makeCoreFixture();
    writeText(invalid, "models.yaml", "models: [\n");
    expectCliError(runConfig(["models", "--core", invalid]), /models\.yaml|yaml/i);

    const nonMap = makeCoreFixture();
    writeText(nonMap, "providers.yaml", "- not-a-mapping\n");
    expectCliError(runConfig(["providers", "--core", nonMap]), /providers\.yaml|mapping|map/i);

    const missingProfiles = makeCoreFixture();
    unlinkSync(path.join(missingProfiles, "profiles.yaml"));
    expectCliError(runConfig(["profiles", "--core", missingProfiles]), /profiles\.yaml/i);
  });

  test("rejects unknown options and missing --core values", () => {
    const dir = makeCoreFixture();
    expectCliError(runConfig(["roles", "--core", dir, "--bogus"]), /unknown option/i);
    expectCliError(runConfig(["models", "--core"]), /core|requires/i);
  });
});

describe("config resolved-models", () => {
  test("missing lock returns configured models with lock status and never writes", () => {
    const dir = makeCoreFixture();
    const beforeEntries = readdirSync(dir).sort();
    const beforeFiles = new Map(
      CONFIG_FILES.map((file) => [file, readBytes(dir, file)]),
    );

    const result = runConfig(["resolved-models", "--core", dir]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const output = JSON.parse(result.stdout) as any;
    expect(Object.keys(output).sort()).toEqual(["coreDir", "lock", "models"]);
    expect(output.coreDir).toBe(dir);
    expect(output.lock).toMatchObject({
      path: path.join(dir, "models.lock"),
      status: "missing",
      exists: false,
      valid: false,
      stale: false,
    });
    expect(typeof output.lock.info).toBe("string");
    expect(output.lock.info).toMatch(/not present/i);
    expect(output.lock.lock).toBeUndefined();
    expect(output.providers).toBeUndefined();

    expect(output.models.length).toBe(6);
    expect(output.models.map((model: any) => model.id)).toEqual([
      "opencode-go/deepseek-v4.1-flash",
      "opencode-go/hy4-flash",
      "opencode-go/deepseek-v4-pro",
      "strata/strata-qwen4-1m",
      "strata/strata-qwen4-256k-p4",
      "llama/muse-glimmer-1.5",
    ]);
    for (const model of output.models) {
      expect(model.origin).toBe("configured");
      expect(model.inConfig).toBe(true);
      expect(model.inLock).toBe(false);
      expect(model.provenance).toBeDefined();
    }
    expect(output.models[0].limits.context).toBe(1000000);
    expect(output.models[0].provenance.limits.context).toBe("provider_catalog");

    expect(existsSync(path.join(dir, "models.lock"))).toBe(false);
    expect(readdirSync(dir).sort()).toEqual(beforeEntries);
    for (const file of CONFIG_FILES) {
      expect(readBytes(dir, file).equals(beforeFiles.get(file)!)).toBe(true);
      expect(backupNames(dir, file)).toEqual([]);
    }
  });

  test("valid lock merges configured + discovered models with origin, provenance, and providers", () => {
    const dir = makeCoreFixture();
    const fetchedAt = new Date(Date.now() - 60_000).toISOString();
    writeLockFile(
      dir,
      lockDocument(fetchedAt, {
        "opencode-go": [
          {
            id: "opencode-go/deepseek-v4.1-flash",
            display_name: "Lock DeepSeek",
            source: "provider_catalog",
            capabilities: {
              tools: false,
              vision: false,
              source: "provider_catalog",
            },
            limits: { context: 777777, source: "provider_catalog" },
          },
          {
            id: "future-zeta",
            display_name: "Future Zeta",
            source: "provider_catalog",
            capabilities: { tools: true, source: "provider_catalog" },
            limits: {
              context: 500000,
              output: 10000,
              source: "provider_catalog",
            },
          },
          { id: "  future-alpha  ", source: "provider_catalog" },
        ],
        deepseek: [
          { id: "disabled-model", display_name: "Disabled", source: "provider_catalog" },
        ],
      }),
    );
    const lockBefore = readBytes(dir, "models.lock");
    const beforeFiles = new Map(
      CONFIG_FILES.map((file) => [file, readBytes(dir, file)]),
    );

    const result = runConfig(["resolved-models", "--core", dir]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const output = JSON.parse(result.stdout) as any;
    expect(output.lock.status).toBe("ok");
    expect(output.lock.valid).toBe(true);
    expect(output.lock.stale).toBe(false);
    expect(output.lock.path).toBe(path.join(dir, "models.lock"));
    expect(output.lock.fetchedAt).toBe(fetchedAt);
    expect(output.providers["opencode-go"]).toMatchObject({
      enabled: true,
      status: "ok",
      source: "provider_catalog",
      fetched_at: fetchedAt,
      model_count: 3,
    });
    expect(output.providers.deepseek).toMatchObject({
      enabled: false,
      status: "ok",
      model_count: 1,
    });

    expect(output.models.map((model: any) => model.id)).toEqual([
      "opencode-go/deepseek-v4.1-flash",
      "opencode-go/hy4-flash",
      "opencode-go/deepseek-v4-pro",
      "strata/strata-qwen4-1m",
      "strata/strata-qwen4-256k-p4",
      "llama/muse-glimmer-1.5",
      "opencode-go/future-alpha",
      "opencode-go/future-zeta",
    ]);

    const merged = output.models.find(
      (model: any) => model.id === "opencode-go/deepseek-v4.1-flash",
    );
    expect(merged.origin).toBe("merged");
    expect(merged.inConfig).toBe(true);
    expect(merged.inLock).toBe(true);
    expect(merged.display_name).toBe("DeepSeek V4.1 Flash 1017");
    expect(merged.capabilities.tools).toBe(false);
    expect(merged.capabilities.vision).toBe(false);
    expect(merged.limits.context).toBe(777777);
    expect(merged.provenance.capabilities.tools).toBe("provider_catalog");
    expect(merged.provenance.limits.context).toBe("provider_catalog");

    const alpha = output.models.find(
      (model: any) => model.id === "opencode-go/future-alpha",
    );
    expect(alpha).toMatchObject({
      provider: "opencode-go",
      provider_model_id: "future-alpha",
      display_name: "future-alpha",
      locality: "cloud",
      data_class: "external",
      origin: "discovered",
      inConfig: false,
      inLock: true,
    });
    expect("tier_hint" in alpha).toBe(false);
    expect("compaction" in alpha).toBe(false);
    expect("fallbacks" in alpha).toBe(false);
    expect(alpha.provenance.display_name).toBe("provider_model_id");
    expect(alpha.provenance.locality).toBe("provider_policy");
    expect(alpha.provenance.limits.context).toBe("unknown");

    const zeta = output.models.find(
      (model: any) => model.id === "opencode-go/future-zeta",
    );
    expect(zeta.display_name).toBe("Future Zeta");
    expect(zeta.capabilities).toEqual({
      tools: true,
      source: "provider_catalog",
    });
    expect(zeta.limits).toEqual({
      context: 500000,
      output: 10000,
      source: "provider_catalog",
    });
    expect(zeta.provenance.capabilities.tools).toBe("provider_catalog");

    expect(
      output.models.some((model: any) => model.id === "deepseek/disabled-model"),
    ).toBe(false);
    expect(readBytes(dir, "models.lock").equals(lockBefore)).toBe(true);
    for (const file of CONFIG_FILES) {
      expect(readBytes(dir, file).equals(beforeFiles.get(file)!)).toBe(true);
      expect(backupNames(dir, file)).toEqual([]);
    }
  });

  test("stale lock is reported as informational and corrupt/unreadable locks are ignored", () => {
    const staleDir = makeCoreFixture();
    writeLockFile(
      staleDir,
      lockDocument("2000-01-01T00:00:00Z", {
        "opencode-go": [{ id: "stale-model", display_name: "Stale" }],
      }),
    );
    const staleResult = runConfig(["resolved-models", "--core", staleDir]);
    expect(staleResult.status).toBe(0);
    expect(staleResult.stderr).toBe("");
    const staleOutput = JSON.parse(staleResult.stdout) as any;
    expect(staleOutput.lock.status).toBe("stale");
    expect(staleOutput.lock.valid).toBe(true);
    expect(staleOutput.lock.stale).toBe(true);
    expect(staleOutput.lock.info).toMatch(/stale/i);
    expect(staleOutput.models.map((model: any) => model.id)).toContain(
      "opencode-go/stale-model",
    );
    expect(staleResult.stdout).not.toMatch(/warning|error/i);

    const corruptDir = makeCoreFixture();
    writeLockFile(corruptDir, "{broken-json");
    const corruptResult = runConfig(["resolved-models", "--core", corruptDir]);
    expect(corruptResult.status).toBe(0);
    expect(corruptResult.stderr).toBe("");
    const corruptOutput = JSON.parse(corruptResult.stdout) as any;
    expect(corruptOutput.lock).toMatchObject({
      status: "corrupt",
      valid: false,
      stale: false,
      exists: true,
    });
    expect(corruptOutput.lock.error).toBeDefined();
    expect(corruptOutput.lock.error).not.toMatch(/[\r\n]/);
    expect(corruptOutput.providers).toBeUndefined();
    expect(corruptOutput.models.length).toBe(6);
    expect(
      corruptOutput.models.every((model: any) => model.origin === "configured"),
    ).toBe(true);
    expect(readText(corruptDir, "models.lock")).toBe("{broken-json");

    const unreadableDir = makeCoreFixture();
    mkdirSync(path.join(unreadableDir, "models.lock"));
    const unreadableResult = runConfig(["resolved-models", "--core", unreadableDir]);
    expect(unreadableResult.status).toBe(0);
    const unreadableOutput = JSON.parse(unreadableResult.stdout) as any;
    expect(unreadableOutput.lock.status).toBe("unreadable");
    expect(unreadableOutput.lock.valid).toBe(false);
    expect(unreadableOutput.models.length).toBe(6);
    expect(unreadableOutput.providers).toBeUndefined();
  });

  test("validate CLI accepts discovered refs with a lock and rejects them when corrupt", () => {
    const dir = makeCoreFixture();
    writeLockFile(
      dir,
      lockDocument(new Date().toISOString(), {
        "opencode-go": [{ id: "future-model", display_name: "Future" }],
      }),
    );
    rewriteYaml(dir, "roles.yaml", (doc) => {
      doc.roles.find((role: any) => role.id === "orchestrator").model_ref =
        "opencode-go/future-model";
    });
    const valid = runConfig(["validate", "--core", dir]);
    expect(valid.status).toBe(0);
    expect(valid.stderr).toBe("");
    const validOutput = JSON.parse(valid.stdout) as any;
    expect(validOutput.ok).toBe(true);
    expect(validOutput.findings).toEqual([]);

    writeLockFile(dir, "{not-valid");
    const corrupt = runConfig(["validate", "--core", dir]);
    expect(corrupt.status).toBe(0);
    expect(corrupt.stderr).toBe("");
    const corruptOutput = JSON.parse(corrupt.stdout) as any;
    expect(corruptOutput.ok).toBe(false);
    expect(
      corruptOutput.findings.some(
        (finding: any) =>
          finding.code === "roles.unknown_model_ref" &&
          finding.message.includes("opencode-go/future-model"),
      ),
    ).toBe(true);
    expect(
      corruptOutput.findings.every((finding: any) =>
        finding.code.includes("unknown") || finding.code === "roles.unknown_model_ref",
      ),
    ).toBe(true);
  });

  test("rejects unknown options and extra arguments", () => {
    const dir = makeCoreFixture();
    expectCliError(runConfig(["resolved-models", "--core", dir, "--bogus"]), /unknown option/i);
    expectCliError(runConfig(["resolved-models", "--core", dir, "extra"]), /unexpected argument/i);
  });
});

describe("config validate", () => {
  test("a repo-copy fixture validates ok with zero findings and no writes", () => {
    const dir = makeCoreFixture();
    const before = new Map(CONFIG_FILES.map((file) => [file, readBytes(dir, file)]));

    const result = runConfig(["validate", "--core", dir]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const output = JSON.parse(result.stdout) as any;
    expect(output.ok).toBe(true);
    expect(output.coreDir).toBe(dir);
    expect(output.files).toEqual({
      roles: path.join(dir, "roles.yaml"),
      models: path.join(dir, "models.yaml"),
      providers: path.join(dir, "providers.yaml"),
      profiles: path.join(dir, "profiles.yaml"),
    });
    expect(output.findings).toEqual([]);

    for (const file of CONFIG_FILES) {
      expect(readBytes(dir, file).equals(before.get(file)!)).toBe(true);
      expect(backupNames(dir, file)).toEqual([]);
    }
  });

  interface InvalidCase {
    name: string;
    file: string;
    code: string;
    findingFile?: string;
    mutate: (dir: string) => void;
  }

  const invalidCases: InvalidCase[] = [
    {
      name: "roles shape",
      file: "roles.yaml",
      code: "roles.shape",
      mutate: (dir) => rewriteYaml(dir, "roles.yaml", (doc) => { doc.roles = []; }),
    },
    {
      name: "role id missing",
      file: "roles.yaml",
      code: "roles.id",
      mutate: (dir) => rewriteYaml(dir, "roles.yaml", (doc) => { doc.roles[0].id = ""; }),
    },
    {
      name: "duplicate role id",
      file: "roles.yaml",
      code: "roles.duplicate_id",
      mutate: (dir) => rewriteYaml(dir, "roles.yaml", (doc) => { doc.roles[1].id = doc.roles[0].id; }),
    },
    {
      name: "invalid tier",
      file: "roles.yaml",
      code: "roles.invalid_tier",
      mutate: (dir) => rewriteYaml(dir, "roles.yaml", (doc) => { doc.roles[0].tier = "boss"; }),
    },
    {
      name: "invalid active",
      file: "roles.yaml",
      code: "roles.invalid_active",
      mutate: (dir) => rewriteYaml(dir, "roles.yaml", (doc) => { doc.roles[0].active = "yes"; }),
    },
    {
      name: "missing role model_ref",
      file: "roles.yaml",
      code: "roles.missing_model_ref",
      mutate: (dir) => rewriteYaml(dir, "roles.yaml", (doc) => { delete doc.roles[0].model_ref; }),
    },
    {
      name: "unknown role model_ref",
      file: "roles.yaml",
      code: "roles.unknown_model_ref",
      mutate: (dir) => rewriteYaml(dir, "roles.yaml", (doc) => { doc.roles[0].model_ref = "opencode-go/ghost"; }),
    },
    {
      name: "active count out of bounds",
      file: "roles.yaml",
      code: "roles.active_count",
      mutate: (dir) => rewriteYaml(dir, "roles.yaml", (doc) => { doc.catalog.active_min = 6; }),
    },
    {
      name: "models shape",
      file: "models.yaml",
      code: "models.shape",
      mutate: (dir) => rewriteYaml(dir, "models.yaml", (doc) => { doc.models = {}; }),
    },
    {
      name: "model id missing",
      file: "models.yaml",
      code: "models.id",
      mutate: (dir) => rewriteYaml(dir, "models.yaml", (doc) => { doc.models[0].id = ""; }),
    },
    {
      name: "duplicate model id",
      file: "models.yaml",
      code: "models.duplicate_id",
      mutate: (dir) => rewriteYaml(dir, "models.yaml", (doc) => { doc.models[1].id = doc.models[0].id; }),
    },
    {
      name: "unknown model provider",
      file: "models.yaml",
      code: "models.unknown_provider",
      mutate: (dir) => rewriteYaml(dir, "models.yaml", (doc) => { doc.models[0].provider = "ghost-provider"; }),
    },
    {
      name: "invalid fallbacks shape",
      file: "models.yaml",
      code: "models.invalid_fallbacks",
      mutate: (dir) => rewriteYaml(dir, "models.yaml", (doc) => { doc.models[0].fallbacks = "not-an-array"; }),
    },
    {
      name: "unknown fallback",
      file: "models.yaml",
      code: "models.unknown_fallback",
      mutate: (dir) => rewriteYaml(dir, "models.yaml", (doc) => { doc.models[0].fallbacks = ["opencode-go/ghost"]; }),
    },
    {
      name: "self fallback",
      file: "models.yaml",
      code: "models.self_fallback",
      mutate: (dir) => rewriteYaml(dir, "models.yaml", (doc) => { doc.models[0].fallbacks = [doc.models[0].id]; }),
    },
    {
      name: "duplicate fallback",
      file: "models.yaml",
      code: "models.duplicate_fallback",
      mutate: (dir) => rewriteYaml(dir, "models.yaml", (doc) => {
        doc.models[0].fallbacks = [doc.models[1].id, doc.models[1].id];
      }),
    },
    {
      name: "invalid compaction",
      file: "models.yaml",
      code: "models.invalid_compaction",
      mutate: (dir) => rewriteYaml(dir, "models.yaml", (doc) => { doc.models[0].compaction = ""; }),
    },
    {
      name: "unknown compaction profile",
      file: "models.yaml",
      code: "models.unknown_compaction",
      mutate: (dir) => rewriteYaml(dir, "models.yaml", (doc) => { doc.models[0].compaction = "inventado"; }),
    },
    {
      name: "non-selectable compaction profile",
      file: "models.yaml",
      code: "models.unknown_compaction",
      mutate: (dir) => rewriteYaml(dir, "models.yaml", (doc) => { doc.models[0].compaction = "seq-256k"; }),
    },
    {
      name: "unknown active_default role",
      file: "roles.yaml",
      code: "roles.unknown_active_default",
      mutate: (dir) => rewriteYaml(dir, "roles.yaml", (doc) => {
        doc.catalog.active_default = ["orchestrator", "ghost-role"];
      }),
    },
    {
      name: "providers shape",
      file: "providers.yaml",
      code: "providers.shape",
      mutate: (dir) => rewriteYaml(dir, "providers.yaml", (doc) => { doc.providers = []; }),
    },
    {
      name: "invalid provider enabled",
      file: "providers.yaml",
      code: "providers.invalid_enabled",
      mutate: (dir) => rewriteYaml(dir, "providers.yaml", (doc) => { doc.providers.deepseek.enabled = "yes"; }),
    },
    {
      name: "unknown tier provider",
      file: "providers.yaml",
      code: "providers.unknown_tier_provider",
      mutate: (dir) => rewriteYaml(dir, "providers.yaml", (doc) => { doc.defaults.tier_provider.exec = "ghost-provider"; }),
    },
    {
      name: "wrong version",
      file: "models.yaml",
      code: "config.version",
      findingFile: "models.yaml",
      mutate: (dir) => rewriteYaml(dir, "models.yaml", (doc) => { doc.version = 2; }),
    },
    {
      name: "missing file",
      file: "models.yaml",
      code: "config.file",
      findingFile: "models.yaml",
      mutate: (dir) => unlinkSync(path.join(dir, "models.yaml")),
    },
    {
      name: "invalid YAML",
      file: "roles.yaml",
      code: "config.yaml",
      findingFile: "roles.yaml",
      mutate: (dir) => writeText(dir, "roles.yaml", "roles: [\n"),
    },
    {
      name: "non-mapping root",
      file: "providers.yaml",
      code: "config.yaml",
      findingFile: "providers.yaml",
      mutate: (dir) => writeText(dir, "providers.yaml", "[]\n"),
    },
  ];

  for (const testCase of invalidCases) {
    test(`reports ${testCase.code} (${testCase.name}) with exit 0 and no writes`, () => {
      const dir = makeCoreFixture();
      testCase.mutate(dir);
      const before = new Map(
        CONFIG_FILES.filter((file) => existsSync(path.join(dir, file))).map((file) => [
          file,
          readBytes(dir, file),
        ]),
      );

      const result = runConfig(["validate", "--core", dir]);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      const output = JSON.parse(result.stdout) as any;
      expect(output.ok).toBe(false);
      expect(Array.isArray(output.findings)).toBe(true);
      const matches = output.findings.filter(
        (finding: any) =>
          finding.code === testCase.code &&
          finding.severity === "error" &&
          (testCase.findingFile === undefined || finding.file === testCase.findingFile),
      );
      expect(matches.length).toBeGreaterThan(0);
      for (const finding of output.findings) {
        expect(["error", "warning"]).toContain(finding.severity);
        expect(typeof finding.code).toBe("string");
        expect(CONFIG_FILES).toContain(finding.file);
        expect(typeof finding.message).toBe("string");
        expect(finding.message.length).toBeGreaterThan(0);
      }

      for (const file of CONFIG_FILES) {
        if (before.has(file)) {
          expect(readBytes(dir, file).equals(before.get(file)!)).toBe(true);
        }
        expect(backupNames(dir, file)).toEqual([]);
      }
    });
  }

  test("missing policies/profiles.yaml skips compaction profile value checks", () => {
    const dir = makeCoreFixture();
    rmSync(path.join(dir, "policies"), { recursive: true, force: true });
    rewriteYaml(dir, "models.yaml", (doc) => {
      doc.models[0].compaction = "inventado";
    });

    const result = runConfig(["validate", "--core", dir]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const output = JSON.parse(result.stdout) as any;
    expect(output.ok).toBe(true);
    expect(
      output.findings.some(
        (finding: any) =>
          finding.code === "models.unknown_compaction" ||
          finding.code === "models.invalid_compaction",
      ),
    ).toBe(false);
  });

  test("reports cross-validation paths for unknown active_default and tier_provider", () => {
    const dir = makeCoreFixture();
    rewriteYaml(dir, "roles.yaml", (doc) => {
      doc.catalog.active_default.push("ghost-role");
    });
    rewriteYaml(dir, "providers.yaml", (doc) => {
      doc.defaults.tier_provider.review = "ghost-provider";
    });

    const result = runConfig(["validate", "--core", dir]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const output = JSON.parse(result.stdout) as any;
    expect(output.ok).toBe(false);
    const roleFinding = output.findings.find(
      (finding: any) => finding.code === "roles.unknown_active_default",
    );
    expect(roleFinding).toBeDefined();
    expect(roleFinding.severity).toBe("error");
    expect(roleFinding.file).toBe("roles.yaml");
    expect(roleFinding.path).toBe("catalog.active_default[4]");
    expect(roleFinding.message).toContain("ghost-role");

    const providerFinding = output.findings.find(
      (finding: any) => finding.code === "providers.unknown_tier_provider",
    );
    expect(providerFinding).toBeDefined();
    expect(providerFinding.severity).toBe("error");
    expect(providerFinding.file).toBe("providers.yaml");
    expect(providerFinding.path).toBe("defaults.tier_provider.review");
    expect(providerFinding.message).toContain("ghost-provider");
  });

  test("local model with cloud fallback no longer emits a validation warning", () => {
    const dir = makeCoreFixture();
    rewriteYaml(dir, "models.yaml", (doc) => {
      const local = doc.models.find(
        (entry: any) => entry.id === "strata/strata-qwen4-1m",
      );
      local.fallbacks = [
        ...local.fallbacks,
        "opencode-go/deepseek-v4.1-flash",
      ];
    });

    const result = runConfig(["validate", "--core", dir]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const output = JSON.parse(result.stdout) as any;
    expect(output.ok).toBe(true);
    expect(output.findings).toEqual([]);
  });

  test("active role using a disabled provider no longer emits a validation warning", () => {
    const dir = makeCoreFixture();
    rewriteYaml(dir, "providers.yaml", (doc) => {
      doc.providers["opencode-go"].enabled = false;
    });

    const result = runConfig(["validate", "--core", dir]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const output = JSON.parse(result.stdout) as any;
    expect(output.ok).toBe(true);
    expect(output.findings).toEqual([]);
  });

  test("rejects unknown options and missing --core values with exit 1", () => {
    const dir = makeCoreFixture();
    expectCliError(runConfig(["validate", "--core", dir, "--bogus"]), /unknown option/i);
    expectCliError(runConfig(["validate", "--core"]), /core|requires/i);
  });
});

describe("config set-role", () => {
  test("dry-run returns diff and hashes without writing or backing up", () => {
    const dir = makeCoreFixture();
    const beforeBytes = readBytes(dir, "roles.yaml");
    const beforeText = readText(dir, "roles.yaml");

    const result = runConfig([
      "set-role",
      "orchestrator",
      "--model",
      "opencode-go/hy4-flash",
      "--dry-run",
      `--core=${dir}`,
    ]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const output = JSON.parse(result.stdout) as any;
    expect(output.changed).toBe(true);
    expect(output.dryRun).toBe(true);
    expect(output.file).toBe(path.join(dir, "roles.yaml"));
    expect(output.diff).toContain("--- a/roles.yaml\n+++ b/roles.yaml\n");
    expect(output.diff).toMatch(/^-    model_ref: opencode-go\/deepseek-v4\.1-flash$/m);
    expect(output.diff).toMatch(/^\+    model_ref: opencode-go\/hy4-flash$/m);
    expect(output.beforeSha256).toBe(sha256(beforeBytes));
    expect(output.afterSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(output.afterSha256).not.toBe(output.beforeSha256);
    expect("backupPath" in output).toBe(false);
    expect(readText(dir, "roles.yaml")).toBe(beforeText);
    expect(readBytes(dir, "roles.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "roles.yaml")).toEqual([]);
  });

  test("real apply backs up exact original bytes and changes only the requested field", () => {
    const dir = makeCoreFixture();
    const rolesPath = path.join(dir, "roles.yaml");
    const beforeBytes = readBytes(dir, "roles.yaml");
    const beforeText = readText(dir, "roles.yaml");
    const original = parse(beforeText) as any;

    const result = runConfig([
      "set-role",
      "orchestrator",
      "--model",
      "opencode-go/hy4-flash",
      "--core",
      dir,
    ]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const output = JSON.parse(result.stdout) as any;
    expect(output.changed).toBe(true);
    expect(output.dryRun).toBe(false);
    expect(output.file).toBe(rolesPath);
    expect(output.diff).toContain("--- a/roles.yaml\n+++ b/roles.yaml\n");

    expect(typeof output.backupPath).toBe("string");
    expect(output.backupPath.startsWith(`${stateBackupRoot()}${path.sep}`)).toBe(true);
    expect(path.dirname(output.backupPath).startsWith(stateBackupRoot())).toBe(true);
    expect(path.basename(output.backupPath)).toMatch(/\.bak$/);
    expect(existsSync(output.backupPath)).toBe(true);
    expect(readFileSync(output.backupPath).equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "roles.yaml")).toEqual([]);
    expect(coreBackups(dir, "roles.yaml").length).toBe(1);

    const afterBytes = readBytes(dir, "roles.yaml");
    const afterText = readText(dir, "roles.yaml");
    expect(output.beforeSha256).toBe(sha256(beforeBytes));
    expect(output.afterSha256).toBe(sha256(afterBytes));
    expect(output.afterSha256).not.toBe(output.beforeSha256);

    const beforeLines = beforeText.split("\n");
    const afterLines = afterText.split("\n");
    expect(afterLines.length).toBe(beforeLines.length);
    const changedLines = beforeLines
      .map((line, index) => (line === afterLines[index] ? -1 : index))
      .filter((index) => index !== -1);
    expect(changedLines.length).toBe(1);
    expect(afterLines[changedLines[0]!]).toBe("    model_ref: opencode-go/hy4-flash");
    expect(afterText.startsWith("# core/roles.yaml\n# Catálogo de roles")).toBe(true);

    const updated = parse(afterText) as any;
    expect(updated.roles.find((role: any) => role.id === "orchestrator")).toEqual({
      ...original.roles.find((role: any) => role.id === "orchestrator"),
      model_ref: "opencode-go/hy4-flash",
    });
    const expected = JSON.parse(JSON.stringify(original));
    expected.roles.find((role: any) => role.id === "orchestrator").model_ref =
      "opencode-go/hy4-flash";
    expect(updated).toEqual(expected);
    expect(
      updated.roles.find((role: any) => role.id === "orchestrator").model_ref_source,
    ).toBe("default");
  });

  test("setting the same value again is a no-op with no additional backup", () => {
    const dir = makeCoreFixture();
    const first = runConfig([
      "set-role",
      "orchestrator",
      "--model",
      "opencode-go/hy4-flash",
      "--core",
      dir,
    ]);
    expect(first.status).toBe(0);
    const firstOutput = JSON.parse(first.stdout) as any;
    expect(firstOutput.changed).toBe(true);
    expect(backupNames(dir, "roles.yaml")).toEqual([]);
    expect(coreBackups(dir, "roles.yaml").length).toBe(1);
    const afterFirst = readBytes(dir, "roles.yaml");

    const second = runConfig([
      "set-role",
      "orchestrator",
      "--model",
      "opencode-go/hy4-flash",
      "--core",
      dir,
    ]);
    expect(second.status).toBe(0);
    expect(second.stderr).toBe("");
    const output = JSON.parse(second.stdout) as any;
    expect(output.changed).toBe(false);
    expect(output.dryRun).toBe(false);
    expect(output.diff).toBe("");
    expect(output.file).toBe(path.join(dir, "roles.yaml"));
    expect(output.beforeSha256).toBe(sha256(afterFirst));
    expect(output.afterSha256).toBe(output.beforeSha256);
    expect("backupPath" in output).toBe(false);
    expect(readBytes(dir, "roles.yaml").equals(afterFirst)).toBe(true);
    expect(backupNames(dir, "roles.yaml")).toEqual([]);
    expect(coreBackups(dir, "roles.yaml").length).toBe(1);
  });

  test("supports tier and active updates with mixed flag order and --flag=value", () => {
    const dir = makeCoreFixture();
    const beforeBytes = readBytes(dir, "roles.yaml");
    const dryRun = runConfig([
      "set-role",
      "--active=false",
      "--tier=review",
      "orchestrator",
      "--dry-run",
      `--core=${dir}`,
    ]);
    expect(dryRun.status).toBe(0);
    expect(dryRun.stderr).toBe("");
    const dryRunOutput = JSON.parse(dryRun.stdout) as any;
    expect(dryRunOutput.changed).toBe(true);
    expect(dryRunOutput.dryRun).toBe(true);
    expect(dryRunOutput.diff).toMatch(/^-    tier: lead$/m);
    expect(dryRunOutput.diff).toMatch(/^\+    tier: review$/m);
    expect(dryRunOutput.diff).toMatch(/^-    active: true$/m);
    expect(dryRunOutput.diff).toMatch(/^\+    active: false$/m);
    expect(readBytes(dir, "roles.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "roles.yaml")).toEqual([]);

    const real = runConfig([
      "set-role",
      "architect",
      "--tier",
      "review",
      "--active",
      "true",
      "--core",
      dir,
    ]);
    expect(real.status).toBe(0);
    expect(real.stderr).toBe("");
    const realOutput = JSON.parse(real.stdout) as any;
    expect(realOutput.changed).toBe(true);
    expect(backupNames(dir, "roles.yaml")).toEqual([]);
    const backup = coreBackups(dir, "roles.yaml");
    expect(backup.length).toBe(1);
    expect(readFileSync(backup[0]!.backupPath).equals(beforeBytes)).toBe(true);

    const updated = parse(readText(dir, "roles.yaml")) as any;
    const architect = updated.roles.find((role: any) => role.id === "architect");
    expect(architect.tier).toBe("review");
    expect(architect.active).toBe(true);
    expect(architect.model_ref).toBe("opencode-go/deepseek-v4.1-flash");
  });

  test("candidate validation rejects an unknown model without writing or backup", () => {
    const dir = makeCoreFixture();
    const beforeBytes = readBytes(dir, "roles.yaml");
    const result = runConfig([
      "set-role",
      "builder",
      "--model",
      "opencode-go/does-not-exist",
      "--core",
      dir,
    ]);
    expectCliError(result, /unknown model|roles\.unknown_model_ref/i);
    expect(readBytes(dir, "roles.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "roles.yaml")).toEqual([]);
  });

  test("candidate validation rejects active_count violations without writing or backup", () => {
    const dir = makeCoreFixture();
    const first = runConfig([
      "set-role",
      "orchestrator",
      "--active",
      "false",
      "--core",
      dir,
    ]);
    expect(first.status).toBe(0);
    const afterFirst = readBytes(dir, "roles.yaml");
    const backupsAfterFirst = coreBackups(dir, "roles.yaml");
    expect(backupsAfterFirst.length).toBe(1);
    expect(backupNames(dir, "roles.yaml")).toEqual([]);

    const rejected = runConfig([
      "set-role",
      "builder",
      "--active",
      "false",
      "--core",
      dir,
    ]);
    expectCliError(rejected, /active|count|roles\.active_count/i);
    expect(readBytes(dir, "roles.yaml").equals(afterFirst)).toBe(true);
    expect(backupNames(dir, "roles.yaml")).toEqual([]);
    expect(coreBackups(dir, "roles.yaml")).toEqual(backupsAfterFirst);
  });

  test("rejects missing role, missing flags, invalid values, and extra arguments", () => {
    const cases: Array<{ args: string[]; pattern: RegExp }> = [
      { args: ["set-role", "ghost", "--tier", "lead"], pattern: /not found|role/i },
      { args: ["set-role", "orchestrator"], pattern: /at least one|required|flag/i },
      { args: ["set-role", "orchestrator", "--tier", "boss"], pattern: /tier/i },
      { args: ["set-role", "orchestrator", "--active", "yes"], pattern: /active|boolean/i },
      {
        args: ["set-role", "orchestrator", "builder", "--tier", "lead"],
        pattern: /positional|argument|role id|unexpected/i,
      },
      { args: ["set-role", "orchestrator", "--bogus"], pattern: /unknown option/i },
      { args: ["set-role", "orchestrator", "--model="], pattern: /model|value/i },
    ];

    for (const testCase of cases) {
      const dir = makeCoreFixture();
      const beforeBytes = readBytes(dir, "roles.yaml");
      expectCliError(
        runConfig([...testCase.args, "--core", dir]),
        testCase.pattern,
      );
      expect(readBytes(dir, "roles.yaml").equals(beforeBytes)).toBe(true);
      expect(backupNames(dir, "roles.yaml")).toEqual([]);
    }
  });

  test("rejects duplicate role ids in the target document", () => {
    const dir = makeCoreFixture();
    rewriteYaml(dir, "roles.yaml", (doc) => {
      doc.roles[1].id = doc.roles[0].id;
    });
    const beforeBytes = readBytes(dir, "roles.yaml");
    expectCliError(
      runConfig(["set-role", "orchestrator", "--tier", "lead", "--core", dir]),
      /duplicate role id/i,
    );
    expect(readBytes(dir, "roles.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "roles.yaml")).toEqual([]);
  });
});

describe("config set-model", () => {
  test("dry-run previews compaction and ordered fallbacks without writing or backup", () => {
    const dir = makeCoreFixture();
    const beforeBytes = readBytes(dir, "models.yaml");

    const result = runConfig([
      "set-model",
      "opencode-go/deepseek-v4.1-flash",
      "--compaction",
      "1m",
      "--fallbacks",
      "opencode-go/hy4-flash, opencode-go/deepseek-v4-pro",
      "--dry-run",
      "--core",
      dir,
    ]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const output = JSON.parse(result.stdout) as any;
    expect(output.changed).toBe(true);
    expect(output.dryRun).toBe(true);
    expect(output.file).toBe(path.join(dir, "models.yaml"));
    expect(output.diff).toContain("--- a/models.yaml\n+++ b/models.yaml\n");
    expect(output.diff).toMatch(/^-    compaction: unprofiled$/m);
    expect(output.diff).toMatch(/^\+    compaction: 1m$/m);
    expect(output.diff).toMatch(/^[-+]      - opencode-go\/deepseek-v4-pro$/m);
    expect(output.diff).toMatch(/^[ -]      - opencode-go\/hy4-flash$/m);
    expect(output.beforeSha256).toBe(sha256(beforeBytes));
    expect(output.afterSha256).not.toBe(output.beforeSha256);
    expect("backupPath" in output).toBe(false);
    expect(readBytes(dir, "models.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "models.yaml")).toEqual([]);
  });

  test("real apply replaces compaction and fallbacks in order with diff and backup", () => {
    const dir = makeCoreFixture();
    const modelsPath = path.join(dir, "models.yaml");
    const beforeBytes = readBytes(dir, "models.yaml");
    const beforeText = readText(dir, "models.yaml");
    const original = parse(beforeText) as any;
    const targetId = "opencode-go/deepseek-v4.1-flash";

    const result = runConfig([
      "set-model",
      targetId,
      "--compaction",
      "1m",
      "--fallbacks",
      "opencode-go/hy4-flash, opencode-go/deepseek-v4-pro",
      "--core",
      dir,
    ]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const output = JSON.parse(result.stdout) as any;
    expect(output.changed).toBe(true);
    expect(output.dryRun).toBe(false);
    expect(output.file).toBe(modelsPath);
    expect(output.diff).toContain("--- a/models.yaml\n+++ b/models.yaml\n");
    expect(output.diff).toMatch(/^-    compaction: unprofiled$/m);
    expect(output.diff).toMatch(/^\+    compaction: 1m$/m);
    expect(output.diff).toMatch(/^[-+]      - opencode-go\/deepseek-v4-pro$/m);
    expect(output.diff).toMatch(/^[ -]      - opencode-go\/hy4-flash$/m);

    expect(typeof output.backupPath).toBe("string");
    expect(output.backupPath.startsWith(`${stateBackupRoot()}${path.sep}`)).toBe(true);
    expect(path.dirname(output.backupPath).startsWith(stateBackupRoot())).toBe(true);
    expect(path.basename(output.backupPath)).toMatch(/\.bak$/);
    expect(readFileSync(output.backupPath).equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "models.yaml")).toEqual([]);
    expect(coreBackups(dir, "models.yaml").length).toBe(1);

    const afterBytes = readBytes(dir, "models.yaml");
    const afterText = readText(dir, "models.yaml");
    expect(output.beforeSha256).toBe(sha256(beforeBytes));
    expect(output.afterSha256).toBe(sha256(afterBytes));

    const updated = parse(afterText) as any;
    const model = updated.models.find((entry: any) => entry.id === targetId);
    expect(model.compaction).toBe("1m");
    expect(model.fallbacks).toEqual([
      "opencode-go/hy4-flash",
      "opencode-go/deepseek-v4-pro",
    ]);

    const expected = JSON.parse(JSON.stringify(original));
    const expectedModel = expected.models.find((entry: any) => entry.id === targetId);
    expectedModel.compaction = "1m";
    expectedModel.fallbacks = [
      "opencode-go/hy4-flash",
      "opencode-go/deepseek-v4-pro",
    ];
    expect(updated).toEqual(expected);
    expect(afterText).toContain("# core/models.yaml");
    expect(afterText).toContain("# explícito, fechado y registrado");
  });

  test("unchanged values are a no-op with empty diff and no backup", () => {
    const dir = makeCoreFixture();
    const beforeBytes = readBytes(dir, "models.yaml");
    const result = runConfig([
      "set-model",
      "opencode-go/deepseek-v4.1-flash",
      "--compaction",
      "unprofiled",
      "--fallbacks",
      "opencode-go/deepseek-v4-pro,opencode-go/hy4-flash",
      "--core",
      dir,
    ]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const output = JSON.parse(result.stdout) as any;
    expect(output.changed).toBe(false);
    expect(output.dryRun).toBe(false);
    expect(output.diff).toBe("");
    expect(output.beforeSha256).toBe(sha256(beforeBytes));
    expect(output.afterSha256).toBe(output.beforeSha256);
    expect("backupPath" in output).toBe(false);
    expect(readBytes(dir, "models.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "models.yaml")).toEqual([]);
  });

  test("rejects invalid fallbacks, empty items, and empty compaction without writes", () => {
    const cases: Array<{ name: string; args: string[]; pattern: RegExp }> = [
      {
        name: "unknown fallback",
        args: [
          "set-model",
          "opencode-go/deepseek-v4.1-flash",
          "--fallbacks",
          "opencode-go/nope",
        ],
        pattern: /unknown fallback|models\.unknown_fallback/i,
      },
      {
        name: "self fallback",
        args: [
          "set-model",
          "opencode-go/deepseek-v4.1-flash",
          "--fallbacks",
          "opencode-go/deepseek-v4.1-flash",
        ],
        pattern: /self|models\.self_fallback/i,
      },
      {
        name: "duplicate fallback",
        args: [
          "set-model",
          "opencode-go/deepseek-v4.1-flash",
          "--fallbacks",
          "opencode-go/hy4-flash,opencode-go/hy4-flash",
        ],
        pattern: /duplicate|models\.duplicate_fallback/i,
      },
      {
        name: "empty fallback item",
        args: [
          "set-model",
          "opencode-go/deepseek-v4.1-flash",
          "--fallbacks",
          "opencode-go/hy4-flash,",
        ],
        pattern: /fallback|empty/i,
      },
      {
        name: "empty compaction",
        args: ["set-model", "opencode-go/deepseek-v4.1-flash", "--compaction", "   "],
        pattern: /compaction|empty/i,
      },
    ];

    for (const testCase of cases) {
      const dir = makeCoreFixture();
      const beforeBytes = readBytes(dir, "models.yaml");
      expectCliError(
        runConfig([...testCase.args, "--core", dir]),
        testCase.pattern,
      );
      expect(readBytes(dir, "models.yaml").equals(beforeBytes)).toBe(true);
      expect(backupNames(dir, "models.yaml")).toEqual([]);
    }
  });

  test("rejects unknown models, missing flags, unknown options, and extra arguments", () => {
    const cases: Array<{ args: string[]; pattern: RegExp }> = [
      {
        args: ["set-model", "ghost-model", "--compaction", "x"],
        pattern: /not found|model/i,
      },
      {
        args: ["set-model", "opencode-go/deepseek-v4.1-flash"],
        pattern: /at least one|required|flag/i,
      },
      {
        args: ["set-model", "opencode-go/deepseek-v4.1-flash", "--bogus", "x"],
        pattern: /unknown option/i,
      },
      {
        args: [
          "set-model",
          "opencode-go/deepseek-v4.1-flash",
          "--compaction",
          "x",
          "extra",
        ],
        pattern: /positional|argument|model id|unexpected/i,
      },
    ];

    for (const testCase of cases) {
      const dir = makeCoreFixture();
      const beforeBytes = readBytes(dir, "models.yaml");
      expectCliError(
        runConfig([...testCase.args, "--core", dir]),
        testCase.pattern,
      );
      expect(readBytes(dir, "models.yaml").equals(beforeBytes)).toBe(true);
      expect(backupNames(dir, "models.yaml")).toEqual([]);
    }
  });

  test("rejects duplicate model ids in the target document", () => {
    const dir = makeCoreFixture();
    rewriteYaml(dir, "models.yaml", (doc) => {
      doc.models[1].id = doc.models[0].id;
    });
    const beforeBytes = readBytes(dir, "models.yaml");
    expectCliError(
      runConfig([
        "set-model",
        "opencode-go/deepseek-v4.1-flash",
        "--compaction",
        "x",
        "--core",
        dir,
      ]),
      /duplicate model id/i,
    );
    expect(readBytes(dir, "models.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "models.yaml")).toEqual([]);
  });

  test("--clear-fallbacks and --fallbacks \"\" write [] as valid YAML and preserve comments", () => {
    const clearDir = makeCoreFixture();
    const clearBeforeBytes = readBytes(clearDir, "models.yaml");
    const clearBeforeText = readText(clearDir, "models.yaml");
    const clearComments = clearBeforeText
      .split("\n")
      .filter((line) => line.includes("#"));
    const clearResult = runConfig([
      "set-model",
      "opencode-go/deepseek-v4.1-flash",
      "--clear-fallbacks",
      "--core",
      clearDir,
    ]);
    expect(clearResult.status).toBe(0);
    expect(clearResult.stderr).toBe("");
    const clearOutput = JSON.parse(clearResult.stdout) as any;
    expect(clearOutput.changed).toBe(true);
    expect(clearOutput.diff).toMatch(/^-    fallbacks:$/m);
    expect(clearOutput.diff).toMatch(/^\+    fallbacks: \[\]$/m);
    expect(typeof clearOutput.backupPath).toBe("string");
    expect(clearOutput.backupPath.startsWith(`${stateBackupRoot()}${path.sep}`)).toBe(true);
    expect(readFileSync(clearOutput.backupPath).equals(clearBeforeBytes)).toBe(true);
    expect(backupNames(clearDir, "models.yaml")).toEqual([]);
    const clearUpdated = parse(readText(clearDir, "models.yaml")) as any;
    const cleared = clearUpdated.models.find(
      (entry: any) => entry.id === "opencode-go/deepseek-v4.1-flash",
    );
    expect(Array.isArray(cleared.fallbacks)).toBe(true);
    expect(cleared.fallbacks).toEqual([]);
    expect(cleared.compaction).toBe("unprofiled");
    expect(cleared.status).toBe("available");
    expect(
      readText(clearDir, "models.yaml")
        .split("\n")
        .filter((line) => line.includes("#")),
    ).toEqual(clearComments);

    const emptyArgDir = makeCoreFixture();
    const emptyArgBefore = readBytes(emptyArgDir, "models.yaml");
    const emptyArgResult = runConfig([
      "set-model",
      "opencode-go/hy4-flash",
      "--fallbacks",
      "",
      "--core",
      emptyArgDir,
    ]);
    expect(emptyArgResult.status).toBe(0);
    expect(emptyArgResult.stderr).toBe("");
    const emptyArgOutput = JSON.parse(emptyArgResult.stdout) as any;
    expect(emptyArgOutput.changed).toBe(true);
    expect(typeof emptyArgOutput.backupPath).toBe("string");
    expect(emptyArgOutput.backupPath.startsWith(`${stateBackupRoot()}${path.sep}`)).toBe(true);
    expect(readFileSync(emptyArgOutput.backupPath).equals(emptyArgBefore)).toBe(true);
    expect(backupNames(emptyArgDir, "models.yaml")).toEqual([]);
    const emptyArgUpdated = parse(readText(emptyArgDir, "models.yaml")) as any;
    const emptyArgModel = emptyArgUpdated.models.find(
      (entry: any) => entry.id === "opencode-go/hy4-flash",
    );
    expect(Array.isArray(emptyArgModel.fallbacks)).toBe(true);
    expect(emptyArgModel.fallbacks).toEqual([]);

    const inlineDir = makeCoreFixture();
    const inlineText = readText(inlineDir, "models.yaml");
    const inlineSource = inlineText.replace(
      "    fallbacks:\n      - opencode-go/deepseek-v4-pro\n      - opencode-go/hy4-flash\n",
      "    fallbacks: [opencode-go/deepseek-v4-pro, opencode-go/hy4-flash]\n",
    );
    expect(inlineSource).not.toBe(inlineText);
    writeText(inlineDir, "models.yaml", inlineSource);
    const inlineComments = inlineSource
      .split("\n")
      .filter((line) => line.includes("#"));
    const inlineResult = runConfig([
      "set-model",
      "opencode-go/deepseek-v4.1-flash",
      "--clear-fallbacks",
      "--core",
      inlineDir,
    ]);
    expect(inlineResult.status).toBe(0);
    expect(inlineResult.stderr).toBe("");
    const inlineOutput = JSON.parse(inlineResult.stdout) as any;
    expect(inlineOutput.changed).toBe(true);
    expect(inlineOutput.diff).toMatch(
      /^-    fallbacks: \[opencode-go\/deepseek-v4-pro, opencode-go\/hy4-flash\]$/m,
    );
    expect(inlineOutput.diff).toMatch(/^\+    fallbacks: \[\]$/m);
    const inlineUpdated = parse(readText(inlineDir, "models.yaml")) as any;
    expect(
      inlineUpdated.models.find(
        (entry: any) => entry.id === "opencode-go/deepseek-v4.1-flash",
      ).fallbacks,
    ).toEqual([]);
    expect(
      readText(inlineDir, "models.yaml")
        .split("\n")
        .filter((line) => line.includes("#")),
    ).toEqual(inlineComments);
  });

  test("rejects --clear-fallbacks together with --fallbacks without writes", () => {
    const dir = makeCoreFixture();
    const beforeBytes = readBytes(dir, "models.yaml");
    expectCliError(
      runConfig([
        "set-model",
        "opencode-go/deepseek-v4.1-flash",
        "--clear-fallbacks",
        "--fallbacks",
        "opencode-go/hy4-flash",
        "--core",
        dir,
      ]),
      /clear-fallbacks|fallbacks|combined|together/i,
    );
    expect(readBytes(dir, "models.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "models.yaml")).toEqual([]);
  });

  test("rejects unknown and non-selectable compaction profiles without writes", () => {
    for (const value of ["inventado", "seq-256k"]) {
      const dir = makeCoreFixture();
      const beforeBytes = readBytes(dir, "models.yaml");
      expectCliError(
        runConfig([
          "set-model",
          "opencode-go/deepseek-v4.1-flash",
          "--compaction",
          value,
          "--core",
          dir,
        ]),
        /unknown_compaction|not an allowed|profile/i,
      );
      expect(readBytes(dir, "models.yaml").equals(beforeBytes)).toBe(true);
      expect(backupNames(dir, "models.yaml")).toEqual([]);
    }
  });

  test("local model with cloud fallback previews and applies without warnings", () => {
    const previewDir = makeCoreFixture();
    const previewBefore = readBytes(previewDir, "models.yaml");
    const preview = runConfig([
      "set-model",
      "strata/strata-qwen4-1m",
      "--fallbacks",
      "opencode-go/deepseek-v4.1-flash",
      "--dry-run",
      "--core",
      previewDir,
    ]);
    expect(preview.status).toBe(0);
    expect(preview.stderr).toBe("");
    const previewOutput = JSON.parse(preview.stdout) as any;
    expect(previewOutput.changed).toBe(true);
    expect(previewOutput.warnings ?? []).toEqual([]);
    expect("backupPath" in previewOutput).toBe(false);
    expect(readBytes(previewDir, "models.yaml").equals(previewBefore)).toBe(true);
    expect(backupNames(previewDir, "models.yaml")).toEqual([]);

    const applyDir = makeCoreFixture();
    const apply = runConfig([
      "set-model",
      "strata/strata-qwen4-1m",
      "--fallbacks",
      "opencode-go/deepseek-v4.1-flash",
      "--core",
      applyDir,
    ]);
    expect(apply.status).toBe(0);
    expect(apply.stderr).toBe("");
    const applyOutput = JSON.parse(apply.stdout) as any;
    expect(applyOutput.changed).toBe(true);
    expect(applyOutput.warnings ?? []).toEqual([]);
    expect(typeof applyOutput.backupPath).toBe("string");
    expect(applyOutput.backupPath.startsWith(`${stateBackupRoot()}${path.sep}`)).toBe(true);
    expect(backupNames(applyDir, "models.yaml")).toEqual([]);
    const updated = parse(readText(applyDir, "models.yaml")) as any;
    expect(
      updated.models.find(
        (entry: any) => entry.id === "strata/strata-qwen4-1m",
      ).fallbacks,
    ).toEqual(["opencode-go/deepseek-v4.1-flash"]);
  });

  test("fallbacks within the same locality also emit no warnings", () => {
    const localDir = makeCoreFixture();
    const local = runConfig([
      "set-model",
      "strata/strata-qwen4-1m",
      "--fallbacks",
      "llama/muse-glimmer-1.5",
      "--dry-run",
      "--core",
      localDir,
    ]);
    expect(local.status).toBe(0);
    const localOutput = JSON.parse(local.stdout) as any;
    expect(localOutput.changed).toBe(true);
    expect(localOutput.warnings ?? []).toEqual([]);

    const cloudDir = makeCoreFixture();
    const cloud = runConfig([
      "set-model",
      "opencode-go/deepseek-v4.1-flash",
      "--fallbacks",
      "opencode-go/hy4-flash",
      "--dry-run",
      "--core",
      cloudDir,
    ]);
    expect(cloud.status).toBe(0);
    const cloudOutput = JSON.parse(cloud.stdout) as any;
    expect(cloudOutput.changed).toBe(true);
    expect(cloudOutput.warnings ?? []).toEqual([]);
  });

  test("no-op mutation validates current config and throws on pre-existing errors", () => {
    const dir = makeCoreFixture();
    rewriteYaml(dir, "roles.yaml", (doc) => {
      doc.catalog.active_min = 99;
    });
    const beforeRoles = readBytes(dir, "roles.yaml");
    const beforeModels = readBytes(dir, "models.yaml");
    const beforeProviders = readBytes(dir, "providers.yaml");

    expectCliError(
      runConfig([
        "set-role",
        "orchestrator",
        "--model",
        "opencode-go/deepseek-v4.1-flash",
        "--core",
        dir,
      ]),
      /validation|active_count|active role count/i,
    );
    expect(readBytes(dir, "roles.yaml").equals(beforeRoles)).toBe(true);
    expect(backupNames(dir, "roles.yaml")).toEqual([]);

    expectCliError(
      runConfig([
        "set-model",
        "opencode-go/deepseek-v4.1-flash",
        "--compaction",
        "unprofiled",
        "--core",
        dir,
      ]),
      /validation|active_count|active role count/i,
    );
    expect(readBytes(dir, "models.yaml").equals(beforeModels)).toBe(true);
    expect(backupNames(dir, "models.yaml")).toEqual([]);

    expectCliError(
      runConfig([
        "set-provider-enabled",
        "deepseek",
        "--enabled",
        "false",
        "--core",
        dir,
      ]),
      /validation|active_count|active role count/i,
    );
    expect(readBytes(dir, "providers.yaml").equals(beforeProviders)).toBe(true);
    expect(backupNames(dir, "providers.yaml")).toEqual([]);
  });
});

describe("config set-provider-enabled", () => {
  test("enabling cloud deepseek warns, updates only enabled, backs up, and never prints secrets", () => {
    const dir = makeCoreFixture();
    const providersPath = path.join(dir, "providers.yaml");
    const originalWithSecret = readText(dir, "providers.yaml").replace(
      "      key_env: DEEPSEEK_API_KEY\n",
      '      key_env: DEEPSEEK_API_KEY\n      token: "super-secret-value-should-not-print"\n',
    );
    expect(originalWithSecret).toContain("super-secret-value-should-not-print");
    writeText(dir, "providers.yaml", originalWithSecret);
    const beforeBytes = readBytes(dir, "providers.yaml");
    const original = parse(originalWithSecret) as any;

    const result = runConfig([
      "set-provider-enabled",
      "deepseek",
      "--enabled",
      "true",
      "--core",
      dir,
    ]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const output = JSON.parse(result.stdout) as any;
    expect(output.changed).toBe(true);
    expect(output.dryRun).toBe(false);
    expect(output.file).toBe(providersPath);
    expect(output.diff).toContain("--- a/providers.yaml\n+++ b/providers.yaml\n");
    expect(output.diff).toMatch(/^-    enabled: false$/m);
    expect(output.diff).toMatch(/^\+    enabled: true$/m);
    expect(Array.isArray(output.warnings)).toBe(true);
    const warning = output.warnings.find(
      (entry: any) => entry.code === "provider.cloud_egress",
    );
    expect(warning).toBeDefined();
    expect(warning.message).toMatch(/cloud|external/i);
    expect(warning.message).toMatch(/host/i);
    expect(warning.message).toMatch(/allowed_with_warning/i);
    expect(warning.message).toMatch(/redaction/i);
    expect(result.stdout).not.toContain("super-secret-value-should-not-print");
    expect(result.stdout).not.toContain("DEEPSEEK_API_KEY");

    expect(typeof output.backupPath).toBe("string");
    expect(output.backupPath.startsWith(`${stateBackupRoot()}${path.sep}`)).toBe(true);
    expect(path.dirname(output.backupPath).startsWith(stateBackupRoot())).toBe(true);
    expect(path.basename(output.backupPath)).toMatch(/\.bak$/);
    expect(readFileSync(output.backupPath).equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "providers.yaml")).toEqual([]);
    expect(coreBackups(dir, "providers.yaml").length).toBe(1);

    const afterBytes = readBytes(dir, "providers.yaml");
    const afterText = readText(dir, "providers.yaml");
    expect(output.beforeSha256).toBe(sha256(beforeBytes));
    expect(output.afterSha256).toBe(sha256(afterBytes));

    const updated = parse(afterText) as any;
    expect(updated.providers.deepseek.enabled).toBe(true);
    const expected = JSON.parse(JSON.stringify(original));
    expected.providers.deepseek.enabled = true;
    expect(updated).toEqual(expected);
    expect(afterText).toContain("# core/providers.yaml");
    expect(afterText).toContain("# Discovery, auth y locality de providers.");
  });

  test("dry-run with --enabled=true previews the warning without writing or backup", () => {
    const dir = makeCoreFixture();
    const beforeBytes = readBytes(dir, "providers.yaml");
    const result = runConfig([
      "set-provider-enabled",
      "--enabled=true",
      "deepseek",
      "--dry-run",
      `--core=${dir}`,
    ]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const output = JSON.parse(result.stdout) as any;
    expect(output.changed).toBe(true);
    expect(output.dryRun).toBe(true);
    expect(output.diff).toContain("--- a/providers.yaml\n+++ b/providers.yaml\n");
    expect(output.warnings.some((entry: any) => entry.code === "provider.cloud_egress")).toBe(true);
    expect("backupPath" in output).toBe(false);
    expect(readBytes(dir, "providers.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "providers.yaml")).toEqual([]);
  });

  test("disabling a provider works without warning, and enabling local provider does not warn", () => {
    const dir = makeCoreFixture();
    const beforeBytes = readBytes(dir, "providers.yaml");
    const disabled = runConfig([
      "set-provider-enabled",
      "opencode-go",
      "--enabled",
      "false",
      "--core",
      dir,
    ]);
    expect(disabled.status).toBe(0);
    expect(disabled.stderr).toBe("");
    const output = JSON.parse(disabled.stdout) as any;
    expect(output.changed).toBe(true);
    expect(output.warnings ?? []).toEqual([]);
    expect("warnings" in output).toBe(false);
    expect(output.diff).toMatch(/^-    enabled: true$/m);
    expect(output.diff).toMatch(/^\+    enabled: false$/m);
    const updated = parse(readText(dir, "providers.yaml")) as any;
    expect(updated.providers["opencode-go"].enabled).toBe(false);
    expect(backupNames(dir, "providers.yaml")).toEqual([]);
    const backups = coreBackups(dir, "providers.yaml");
    expect(backups.length).toBe(1);
    expect(readFileSync(backups[0]!.backupPath).equals(beforeBytes)).toBe(true);

    const localDir = makeCoreFixture();
    rewriteYaml(localDir, "providers.yaml", (doc) => {
      doc.providers.strata.enabled = false;
    });
    const local = runConfig([
      "set-provider-enabled",
      "strata",
      "--enabled",
      "true",
      "--core",
      localDir,
    ]);
    expect(local.status).toBe(0);
    expect(local.stderr).toBe("");
    const localOutput = JSON.parse(local.stdout) as any;
    expect(localOutput.changed).toBe(true);
    expect("warnings" in localOutput).toBe(false);
    expect(parse(readText(localDir, "providers.yaml")).providers.strata.enabled).toBe(true);
  });

  test("setting the same value is a no-op without write or additional backup", () => {
    const dir = makeCoreFixture();
    const beforeBytes = readBytes(dir, "providers.yaml");
    const noop = runConfig([
      "set-provider-enabled",
      "deepseek",
      "--enabled",
      "false",
      "--core",
      dir,
    ]);
    expect(noop.status).toBe(0);
    expect(noop.stderr).toBe("");
    const noopOutput = JSON.parse(noop.stdout) as any;
    expect(noopOutput.changed).toBe(false);
    expect(noopOutput.dryRun).toBe(false);
    expect(noopOutput.diff).toBe("");
    expect(noopOutput.beforeSha256).toBe(sha256(beforeBytes));
    expect(noopOutput.afterSha256).toBe(noopOutput.beforeSha256);
    expect("backupPath" in noopOutput).toBe(false);
    expect(readBytes(dir, "providers.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "providers.yaml")).toEqual([]);

    const enable = runConfig([
      "set-provider-enabled",
      "deepseek",
      "--enabled",
      "true",
      "--core",
      dir,
    ]);
    expect(enable.status).toBe(0);
    expect(backupNames(dir, "providers.yaml")).toEqual([]);
    expect(coreBackups(dir, "providers.yaml").length).toBe(1);
    const afterEnable = readBytes(dir, "providers.yaml");

    const sameAgain = runConfig([
      "set-provider-enabled",
      "deepseek",
      "--enabled",
      "true",
      "--core",
      dir,
    ]);
    expect(sameAgain.status).toBe(0);
    expect(sameAgain.stderr).toBe("");
    const sameOutput = JSON.parse(sameAgain.stdout) as any;
    expect(sameOutput.changed).toBe(false);
    expect(sameOutput.diff).toBe("");
    expect(sameOutput.beforeSha256).toBe(sha256(afterEnable));
    expect(sameOutput.afterSha256).toBe(sameOutput.beforeSha256);
    expect("backupPath" in sameOutput).toBe(false);
    expect(readBytes(dir, "providers.yaml").equals(afterEnable)).toBe(true);
    expect(backupNames(dir, "providers.yaml")).toEqual([]);
    expect(coreBackups(dir, "providers.yaml").length).toBe(1);
  });

  test("rejects invalid booleans, missing flags, unknown providers, and extra arguments", () => {
    const cases: Array<{ args: string[]; pattern: RegExp }> = [
      {
        args: ["set-provider-enabled", "deepseek", "--enabled", "yes"],
        pattern: /enabled|boolean|true|false/i,
      },
      {
        args: ["set-provider-enabled", "deepseek"],
        pattern: /enabled|required/i,
      },
      {
        args: ["set-provider-enabled", "ghost", "--enabled", "true"],
        pattern: /not found|provider/i,
      },
      {
        args: [
          "set-provider-enabled",
          "deepseek",
          "--enabled",
          "true",
          "--bogus",
        ],
        pattern: /unknown option/i,
      },
      {
        args: [
          "set-provider-enabled",
          "deepseek",
          "strata",
          "--enabled",
          "true",
        ],
        pattern: /positional|argument|provider id|unexpected/i,
      },
    ];

    for (const testCase of cases) {
      const dir = makeCoreFixture();
      const beforeBytes = readBytes(dir, "providers.yaml");
      expectCliError(
        runConfig([...testCase.args, "--core", dir]),
        testCase.pattern,
      );
      expect(readBytes(dir, "providers.yaml").equals(beforeBytes)).toBe(true);
      expect(backupNames(dir, "providers.yaml")).toEqual([]);
    }
  });

  test("candidate validation rejects pre-existing errors in other config files", () => {
    const dir = makeCoreFixture();
    rewriteYaml(dir, "roles.yaml", (doc) => {
      doc.roles[0].model_ref = "opencode-go/ghost";
    });
    const beforeProviders = readBytes(dir, "providers.yaml");
    const beforeRoles = readBytes(dir, "roles.yaml");
    expectCliError(
      runConfig([
        "set-provider-enabled",
        "deepseek",
        "--enabled",
        "true",
        "--core",
        dir,
      ]),
      /validation|unknown model|roles\.unknown_model_ref/i,
    );
    expect(readBytes(dir, "providers.yaml").equals(beforeProviders)).toBe(true);
    expect(readBytes(dir, "roles.yaml").equals(beforeRoles)).toBe(true);
    expect(backupNames(dir, "providers.yaml")).toEqual([]);
  });
});

describe("surgical byte preservation on real core fixtures", () => {
  test("provider enable and disable diffs contain only the enabled line hunk", () => {
    const dir = makeCoreFixture();
    const beforeText = readText(dir, "providers.yaml");
    const beforeLines = beforeText.split("\n");
    const enabledIndex = beforeLines.findIndex(
      (line) => line === "    enabled: false",
    );
    expect(enabledIndex).toBeGreaterThan(0);

    const dry = runConfig([
      "set-provider-enabled",
      "deepseek",
      "--enabled",
      "true",
      "--dry-run",
      "--core",
      dir,
    ]);
    expect(dry.status).toBe(0);
    expect(dry.stderr).toBe("");
    const dryOutput = JSON.parse(dry.stdout) as any;
    expect(dryOutput.diff).not.toContain("review: strata");
    expect(dryOutput.diff).not.toContain("T2 arranca local");
    expect((dryOutput.diff.match(/^@@ /gm) ?? []).length).toBe(1);
    const dryChanged = dryOutput.diff
      .split("\n")
      .filter(
        (line: string) =>
          (line.startsWith("+") && !line.startsWith("+++")) ||
          (line.startsWith("-") && !line.startsWith("---")),
      );
    expect(dryChanged).toEqual(["-    enabled: false", "+    enabled: true"]);
    expect(readText(dir, "providers.yaml")).toBe(beforeText);

    const real = runConfig([
      "set-provider-enabled",
      "deepseek",
      "--enabled",
      "true",
      "--core",
      dir,
    ]);
    expect(real.status).toBe(0);
    expect(real.stderr).toBe("");
    const realOutput = JSON.parse(real.stdout) as any;
    expect(realOutput.diff).toBe(dryOutput.diff);
    const afterLines = readText(dir, "providers.yaml").split("\n");
    expect(afterLines.length).toBe(beforeLines.length);
    const changedIndexes = beforeLines
      .map((line, index) => (line === afterLines[index] ? -1 : index))
      .filter((index) => index !== -1);
    expect(changedIndexes).toEqual([enabledIndex]);
    expect(afterLines[enabledIndex]).toBe("    enabled: true");

    const disableDir = makeCoreFixture();
    const disableBefore = readText(disableDir, "providers.yaml");
    const disableDry = runConfig([
      "set-provider-enabled",
      "opencode-go",
      "--enabled",
      "false",
      "--dry-run",
      "--core",
      disableDir,
    ]);
    expect(disableDry.status).toBe(0);
    expect(disableDry.stderr).toBe("");
    const disableOutput = JSON.parse(disableDry.stdout) as any;
    expect(disableOutput.diff).not.toContain("review: strata");
    expect(disableOutput.diff).not.toContain("T2 arranca local");
    expect((disableOutput.diff.match(/^@@ /gm) ?? []).length).toBe(1);
    const disableChanged = disableOutput.diff
      .split("\n")
      .filter(
        (line: string) =>
          (line.startsWith("+") && !line.startsWith("+++")) ||
          (line.startsWith("-") && !line.startsWith("---")),
      );
    expect(disableChanged).toEqual(["-    enabled: true", "+    enabled: false"]);
    expect(readText(disableDir, "providers.yaml")).toBe(disableBefore);
  });

  test("set-model compaction diff changes only the compaction line and keeps inline comments", () => {
    const dir = makeCoreFixture();
    const beforeText = readText(dir, "models.yaml");
    const beforeLines = beforeText.split("\n");
    const compactionIndex = beforeLines.findIndex(
      (line) => line === '    compaction: "1m"',
    );
    expect(compactionIndex).toBeGreaterThan(0);

    const dry = runConfig([
      "set-model",
      "strata/strata-qwen4-1m",
      "--compaction",
      "p4-256k",
      "--dry-run",
      "--core",
      dir,
    ]);
    expect(dry.status).toBe(0);
    expect(dry.stderr).toBe("");
    const dryOutput = JSON.parse(dry.stdout) as any;
    for (const token of [
      "override",
      "provider_catalog",
      "snapshot",
      "# explícito",
      "# GET",
      "_meta.fetched_at",
    ]) {
      expect(dryOutput.diff).not.toContain(token);
    }
    expect((dryOutput.diff.match(/^@@ /gm) ?? []).length).toBe(1);
    const dryChanged = dryOutput.diff
      .split("\n")
      .filter(
        (line: string) =>
          (line.startsWith("+") && !line.startsWith("+++")) ||
          (line.startsWith("-") && !line.startsWith("---")),
      );
    expect(dryChanged).toEqual([
      '-    compaction: "1m"',
      "+    compaction: p4-256k",
    ]);
    expect(readText(dir, "models.yaml")).toBe(beforeText);

    const real = runConfig([
      "set-model",
      "strata/strata-qwen4-1m",
      "--compaction",
      "p4-256k",
      "--core",
      dir,
    ]);
    expect(real.status).toBe(0);
    expect(real.stderr).toBe("");
    const afterText = readText(dir, "models.yaml");
    const afterLines = afterText.split("\n");
    expect(afterLines.length).toBe(beforeLines.length);
    const changedIndexes = beforeLines
      .map((line, index) => (line === afterLines[index] ? -1 : index))
      .filter((index) => index !== -1);
    expect(changedIndexes).toEqual([compactionIndex]);
    expect(afterLines[compactionIndex]).toBe("    compaction: p4-256k");
    expect(afterText).toContain("    - override          # explícito, fechado y registrado");
    expect(afterText).toContain(
      "    - provider_catalog  # GET https://opencode.ai/inference/go/v1/models (TTL)",
    );
    expect(afterText).toContain(
      "    - snapshot          # core/catalog/go.catalog.json (_meta.fetched_at)",
    );
  });

  test("set-model fallbacks changes only fallback lines and preserves inline comment spacing", () => {
    const dir = makeCoreFixture();
    const beforeText = readText(dir, "models.yaml");
    const beforeLines = beforeText.split("\n");
    const fallbacksIndex = beforeLines.findIndex(
      (line, index) =>
        line === "    fallbacks:" &&
        beforeLines[index + 1] === "      - opencode-go/deepseek-v4-pro" &&
        beforeLines[index + 2] === "      - opencode-go/hy4-flash",
    );
    expect(fallbacksIndex).toBeGreaterThan(0);
    const commentLinesBefore = beforeLines.filter((line) => line.includes("#"));

    const dry = runConfig([
      "set-model",
      "opencode-go/deepseek-v4.1-flash",
      "--fallbacks",
      "strata/strata-qwen4-1m",
      "--dry-run",
      "--core",
      dir,
    ]);
    expect(dry.status).toBe(0);
    expect(dry.stderr).toBe("");
    const dryOutput = JSON.parse(dry.stdout) as any;
    for (const token of [
      "# explícito",
      "# GET",
      "_meta.fetched_at",
      "review: strata",
    ]) {
      expect(dryOutput.diff).not.toContain(token);
    }
    expect((dryOutput.diff.match(/^@@ /gm) ?? []).length).toBe(1);
    const dryChanged = dryOutput.diff
      .split("\n")
      .filter(
        (line: string) =>
          (line.startsWith("+") && !line.startsWith("+++")) ||
          (line.startsWith("-") && !line.startsWith("---")),
      );
    expect(dryChanged).toEqual([
      "-      - opencode-go/deepseek-v4-pro",
      "-      - opencode-go/hy4-flash",
      "+      - strata/strata-qwen4-1m",
    ]);
    expect(readText(dir, "models.yaml")).toBe(beforeText);

    const real = runConfig([
      "set-model",
      "opencode-go/deepseek-v4.1-flash",
      "--fallbacks",
      "strata/strata-qwen4-1m",
      "--core",
      dir,
    ]);
    expect(real.status).toBe(0);
    expect(real.stderr).toBe("");
    const afterText = readText(dir, "models.yaml");
    const afterLines = afterText.split("\n");
    expect(afterLines.length).toBe(beforeLines.length - 1);
    expect(afterLines[fallbacksIndex]).toBe("    fallbacks:");
    expect(afterLines[fallbacksIndex + 1]).toBe("      - strata/strata-qwen4-1m");
    expect(afterLines.slice(0, fallbacksIndex + 1)).toEqual(
      beforeLines.slice(0, fallbacksIndex + 1),
    );
    expect(afterLines.slice(fallbacksIndex + 2)).toEqual(
      beforeLines.slice(fallbacksIndex + 3),
    );
    const commentLinesAfter = afterLines.filter((line) => line.includes("#"));
    expect(commentLinesAfter).toEqual(commentLinesBefore);
    expect(afterText).toContain(
      "    - override          # explícito, fechado y registrado",
    );
    expect(afterText).toContain(
      "    - provider_catalog  # GET https://opencode.ai/inference/go/v1/models (TTL)",
    );
    expect(afterText).toContain(
      "    - snapshot          # core/catalog/go.catalog.json (_meta.fetched_at)",
    );

    const updated = parse(afterText) as any;
    const model = updated.models.find(
      (entry: any) => entry.id === "opencode-go/deepseek-v4.1-flash",
    );
    expect(model.fallbacks).toEqual(["strata/strata-qwen4-1m"]);
  });
});

describe("config help and dispatch compatibility", () => {
  test("help lists the new config commands and keeps install-open-code help", () => {
    const result = runCli(["--help"]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("usage: alh <command> [options]");
    expect(result.stdout).toContain("config install-open-code");
    expect(result.stdout).toContain("~/.config/opencode/opencode.json");
    for (const command of [
      "config roles",
      "config models",
      "config providers",
      "config validate",
      "config set-role",
      "config set-model",
      "config set-provider-enabled",
      "config profiles",
      "config set-profile",
      "config set-profile-model",
    ]) {
      expect(result.stdout).toContain(command);
    }
    expect(result.stdout).toContain(
      "config set-profile <deep|batch|multi-session>",
    );
    expect(result.stdout).toContain(
      "config set-profile-model <deep|batch|multi-session>",
    );
  });

  test("unknown config subcommand writes usage to stderr and exits 2", () => {
    const result = runConfig(["bogus"]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("usage: alh <command> [options]");
  });
});

describe("config argument parsing", () => {
  test("rejects duplicate value, boolean, and allow-empty options", () => {
    const dir = makeCoreFixture();
    expectCliError(runConfig(["roles", "--core", dir, "--core", dir]), /duplicate/i);
    expectCliError(runConfig(["roles", `--core=${dir}`, `--core=${dir}`]), /duplicate/i);
    expectCliError(
      runConfig(["set-role", "orchestrator", "--tier", "lead", "--dry-run", "--dry-run", "--core", dir]),
      /duplicate/i,
    );
    expectCliError(
      runConfig([
        "set-model",
        "opencode-go/deepseek-v4.1-flash",
        "--fallbacks",
        "opencode-go/hy4-flash",
        "--fallbacks",
        "opencode-go/deepseek-v4-pro",
        "--core",
        dir,
      ]),
      /duplicate/i,
    );
    expectCliError(
      runConfig([
        "set-model",
        "opencode-go/deepseek-v4.1-flash",
        "--fallbacks=",
        "--fallbacks=",
        "--core",
        dir,
      ]),
      /duplicate/i,
    );
  });

  test("accepts values starting with -- when they are not known options", () => {
    const dir = makeCoreFixture();
    const result = runConfig([
      "set-role",
      "orchestrator",
      "--model",
      "--custom-model",
      "--core",
      dir,
    ]);
    expectCliError(result);
    expect(result.stderr).not.toMatch(/requires a value/i);
    expect(result.stderr).toMatch(/unknown model|roles\.unknown_model_ref/i);
  });

  test("reports missing values when the next token is a known value or boolean option", () => {
    const dir = makeCoreFixture();
    expectCliError(
      runConfig(["set-role", "orchestrator", "--model", "--dry-run", "--core", dir]),
      /--model.*requires|requires a value/i,
    );
    expectCliError(
      runConfig(["set-role", "orchestrator", "--model", "--tier", "lead", "--core", dir]),
      /--model.*requires|requires a value/i,
    );
    expectCliError(
      runConfig(["set-role", "orchestrator", "--model", "--", "--core", dir]),
      /--model.*requires|requires a value/i,
    );
  });

  test("unknown config backups subcommand writes usage and exits 2", () => {
    const result = runConfig(["backups", "bogus"]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("usage: alh <command> [options]");
  });

  test("missing config backups subcommand writes usage and exits 2", () => {
    const result = runConfig(["backups"]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("usage: alh <command> [options]");
  });
});


describe("config tui command wiring", () => {
  test("config tui returns the TUI promise and resolves after the TUI exits", async () => {
    const dir = makeCoreFixture();
    const input = new PassThrough() as PassThrough & {
      isTTY?: boolean;
      setRawMode?: (mode: boolean) => void;
    };
    input.isTTY = true;
    input.setRawMode = () => {};
    const output = new PassThrough() as PassThrough & {
      isTTY?: boolean;
      columns?: number;
      rows?: number;
    };
    output.isTTY = true;
    output.columns = 100;
    output.rows = 30;
    let rendered = "";
    output.on("data", (chunk: Buffer | string) => {
      rendered += chunk.toString();
    });

    const originalStdin = Object.getOwnPropertyDescriptor(process, "stdin")!;
    const originalStdout = Object.getOwnPropertyDescriptor(process, "stdout")!;
    Object.defineProperty(process, "stdin", {
      value: input,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(process, "stdout", {
      value: output,
      configurable: true,
      writable: true,
    });
    try {
      const result = runConfigCommand(["tui", "--core", dir]);
      expect(result).toBeInstanceOf(Promise);
      let resolved = false;
      const promise = (result as Promise<number>).then((code) => {
        resolved = true;
        return code;
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(resolved).toBe(false);
      input.write("\r");
      input.write("\x1b");
      input.write("q");
      const code = await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error("TUI did not resolve")), 2_000);
        }),
      ]);
      expect(code).toBe(0);
      expect(resolved).toBe(true);
      expect(rendered).toContain("\x1b[?1049h");
      expect(rendered).toContain("\x1b[?1049l");
    } finally {
      Object.defineProperty(process, "stdin", originalStdin);
      Object.defineProperty(process, "stdout", originalStdout);
    }
  });
});

describe("config set-profile and set-profile-model", () => {
  test("set-profile dry-run, apply with backup, no-op, and active readback", () => {
    const dir = makeCoreFixture();
    const before = readBytes(dir, "profiles.yaml");
    const dry = runConfig([
      "set-profile",
      "batch",
      "--core",
      dir,
      "--dry-run",
    ]);
    expect(dry.status).toBe(0);
    expect(dry.stderr).toBe("");
    const dryOutput = JSON.parse(dry.stdout) as any;
    expect(dryOutput.changed).toBe(true);
    expect(dryOutput.dryRun).toBe(true);
    expect(dryOutput.file).toBe(path.join(dir, "profiles.yaml"));
    expect(dryOutput.diff).toContain("-active: deep");
    expect(dryOutput.diff).toContain("+active: batch");
    expect("backupPath" in dryOutput).toBe(false);
    expect(readBytes(dir, "profiles.yaml").equals(before)).toBe(true);
    expect(coreBackups(dir, "profiles.yaml").length).toBe(0);

    const real = runConfig(["set-profile", "batch", "--core", dir]);
    expect(real.status).toBe(0);
    expect(real.stderr).toBe("");
    const output = JSON.parse(real.stdout) as any;
    expect(output.changed).toBe(true);
    expect(output.dryRun).toBe(false);
    expect(typeof output.backupPath).toBe("string");
    expect(existsSync(output.backupPath)).toBe(true);
    expect(backupNames(dir, "profiles.yaml")).toEqual([]);
    expect(coreBackups(dir, "profiles.yaml").length).toBe(1);
    expect((parse(readText(dir, "profiles.yaml")) as any).active).toBe("batch");
    expect(readText(dir, "profiles.yaml")).toContain("# core/profiles.yaml (fixture)");

    const read = runConfig(["profiles", "--core", dir]);
    expect(read.status).toBe(0);
    expect((JSON.parse(read.stdout) as any).document.active).toBe("batch");

    const noOp = runConfig(["set-profile", "batch", "--core", dir]);
    expect(noOp.status).toBe(0);
    const noOpOutput = JSON.parse(noOp.stdout) as any;
    expect(noOpOutput.changed).toBe(false);
    expect(noOpOutput.diff).toBe("");
    expect(coreBackups(dir, "profiles.yaml").length).toBe(1);

    const backToDeep = runConfig(["set-profile", "deep", "--core", dir]);
    expect(backToDeep.status).toBe(0);
    expect(backToDeep.stderr).toBe("");
    const backToDeepOutput = JSON.parse(backToDeep.stdout) as any;
    expect(backToDeepOutput.changed).toBe(true);
    expect(backToDeepOutput.diff).toContain("-active: batch");
    expect(backToDeepOutput.diff).toContain("+active: deep");
    expect((parse(readText(dir, "profiles.yaml")) as any).active).toBe("deep");
    expect(coreBackups(dir, "profiles.yaml").length).toBe(2);
  });

  test("set-profile selects multi-session and reports it in active readback", () => {
    const dir = makeCoreFixture();
    const before = readBytes(dir, "profiles.yaml");

    const dry = runConfig(["set-profile", "multi-session", "--core", dir, "--dry-run"]);
    expect(dry.status).toBe(0);
    expect(dry.stderr).toBe("");
    const dryOutput = JSON.parse(dry.stdout) as any;
    expect(dryOutput.changed).toBe(true);
    expect(dryOutput.dryRun).toBe(true);
    expect(dryOutput.diff).toContain("-active: deep");
    expect(dryOutput.diff).toContain("+active: multi-session");
    expect(readBytes(dir, "profiles.yaml").equals(before)).toBe(true);

    const real = runConfig(["set-profile", "multi-session", "--core", dir]);
    expect(real.status).toBe(0);
    expect(real.stderr).toBe("");
    const output = JSON.parse(real.stdout) as any;
    expect(output.changed).toBe(true);
    expect(coreBackups(dir, "profiles.yaml").length).toBe(1);
    expect((parse(readText(dir, "profiles.yaml")) as any).active).toBe(
      "multi-session",
    );

    const read = runConfig(["profiles", "--core", dir]);
    expect(read.status).toBe(0);
    const document = (JSON.parse(read.stdout) as any).document;
    expect(document.active).toBe("multi-session");
    expect(Object.keys(document.profiles).sort()).toEqual([
      "batch",
      "deep",
      "multi-session",
    ]);

    const noOp = runConfig(["set-profile", "multi-session", "--core", dir]);
    expect(noOp.status).toBe(0);
    expect((JSON.parse(noOp.stdout) as any).changed).toBe(false);
    expect(coreBackups(dir, "profiles.yaml").length).toBe(1);
  });

  test("set-profile-model updates a multi-session role model only", () => {
    const dir = makeCoreFixture();
    const beforeText = readText(dir, "profiles.yaml");

    const dry = runConfig([
      "set-profile-model",
      "multi-session",
      "builder",
      "--core",
      dir,
      "--model",
      "llama/muse-glimmer-1.5",
      "--dry-run",
    ]);
    expect(dry.status).toBe(0);
    expect(dry.stderr).toBe("");
    const dryOutput = JSON.parse(dry.stdout) as any;
    expect(dryOutput.changed).toBe(true);
    expect(dryOutput.diff).toContain("-      builder: strata/strata-qwen4-256k-p4");
    expect(dryOutput.diff).toContain("+      builder: llama/muse-glimmer-1.5");
    expect(readText(dir, "profiles.yaml")).toBe(beforeText);

    const real = runConfig([
      "set-profile-model",
      "multi-session",
      "builder",
      "--core",
      dir,
      "--model",
      "llama/muse-glimmer-1.5",
    ]);
    expect(real.status).toBe(0);
    expect(real.stderr).toBe("");
    const output = JSON.parse(real.stdout) as any;
    expect(output.changed).toBe(true);
    const afterText = readText(dir, "profiles.yaml");
    expect(afterText).toContain("# core/profiles.yaml (fixture)");
    const doc = parse(afterText) as any;
    expect(doc.profiles["multi-session"].models.builder).toBe(
      "llama/muse-glimmer-1.5",
    );
    expect(doc.profiles["multi-session"].models.verifier).toBe(
      "strata/strata-qwen4-256k-p4",
    );
    expect(doc.profiles.batch.models.builder).toBe("strata/strata-qwen4-256k-p4");
    expect(doc.profiles.deep.models.builder).toBe("strata/strata-qwen4-1m");
    expect(coreBackups(dir, "profiles.yaml").length).toBe(1);

    const noOp = runConfig([
      "set-profile-model",
      "multi-session",
      "builder",
      "--core",
      dir,
      "--model",
      "llama/muse-glimmer-1.5",
    ]);
    expect(noOp.status).toBe(0);
    expect((JSON.parse(noOp.stdout) as any).changed).toBe(false);
    expect(coreBackups(dir, "profiles.yaml").length).toBe(1);
  });

  test("set-profile-model dry-run and apply update only one profile role model", () => {
    const dir = makeCoreFixture();
    const beforeText = readText(dir, "profiles.yaml");
    const beforeLines = beforeText.split("\n");
    const dry = runConfig([
      "set-profile-model",
      "batch",
      "builder",
      "--core",
      dir,
      "--model",
      "llama/muse-glimmer-1.5",
      "--dry-run",
    ]);
    expect(dry.status).toBe(0);
    expect(dry.stderr).toBe("");
    const dryOutput = JSON.parse(dry.stdout) as any;
    expect(dryOutput.changed).toBe(true);
    expect(dryOutput.diff).toContain("-      builder: strata/strata-qwen4-256k-p4");
    expect(dryOutput.diff).toContain("+      builder: llama/muse-glimmer-1.5");
    expect(readText(dir, "profiles.yaml")).toBe(beforeText);

    const real = runConfig([
      "set-profile-model",
      "batch",
      "builder",
      `--model=llama/muse-glimmer-1.5`,
      "--core",
      dir,
    ]);
    expect(real.status).toBe(0);
    expect(real.stderr).toBe("");
    const output = JSON.parse(real.stdout) as any;
    expect(output.changed).toBe(true);
    expect(typeof output.backupPath).toBe("string");
    expect(existsSync(output.backupPath)).toBe(true);
    const afterText = readText(dir, "profiles.yaml");
    expect(afterText).toContain("# core/profiles.yaml (fixture)");
    const afterLines = afterText.split("\n");
    const beforeBuilder = beforeLines.findIndex(
      (line) => line === "      builder: strata/strata-qwen4-256k-p4",
    );
    const afterBuilder = afterLines.findIndex(
      (line) => line === "      builder: llama/muse-glimmer-1.5",
    );
    expect(beforeBuilder).toBeGreaterThan(0);
    expect(afterBuilder).toBe(beforeBuilder);
    expect(afterLines.length).toBe(beforeLines.length);
    const doc = parse(afterText) as any;
    expect(doc.profiles.batch.models.builder).toBe("llama/muse-glimmer-1.5");
    expect(doc.profiles.batch.models.verifier).toBe("strata/strata-qwen4-256k-p4");
    expect(doc.profiles.deep.models.builder).toBe("strata/strata-qwen4-1m");
    expect(backupNames(dir, "profiles.yaml")).toEqual([]);
    expect(coreBackups(dir, "profiles.yaml").length).toBe(1);

    const noOp = runConfig([
      "set-profile-model",
      "batch",
      "builder",
      "--model",
      "llama/muse-glimmer-1.5",
      "--core",
      dir,
    ]);
    expect(noOp.status).toBe(0);
    expect((JSON.parse(noOp.stdout) as any).changed).toBe(false);
    expect(coreBackups(dir, "profiles.yaml").length).toBe(1);
  });

  test("set-profile and set-profile-model reject bad usage and invalid candidates without writing", () => {
    const dir = makeCoreFixture();
    const before = readBytes(dir, "profiles.yaml");
    expectCliError(runConfig(["set-profile"]), /missing required profile id/i);
    expectCliError(
      runConfig(["set-profile", "fast", "--core", dir]),
      /deep, batch, or multi-session/i,
    );
    expectCliError(
      runConfig(["set-profile", "sequential", "--core", dir]),
      /deep, batch, or multi-session/i,
    );
    expectCliError(
      runConfig(["set-profile", "parallel", "--core", dir]),
      /deep, batch, or multi-session/i,
    );
    expectCliError(
      runConfig(["set-profile", "batch", "extra", "--core", dir]),
      /expected exactly one profile id|got 2/i,
    );
    expectCliError(
      runConfig(["set-profile-model", "--core", dir, "--model", "x"]),
      /missing required profile id/i,
    );
    expectCliError(
      runConfig(["set-profile-model", "batch", "--core", dir, "--model", "x"]),
      /missing required role id/i,
    );
    expectCliError(
      runConfig([
        "set-profile-model",
        "batch",
        "builder",
        "extra",
        "--core",
        dir,
        "--model",
        "x",
      ]),
      /expected exactly 2 positional arguments|got 3/i,
    );
    expectCliError(
      runConfig([
        "set-profile-model",
        "fast",
        "builder",
        "--core",
        dir,
        "--model",
        "x",
      ]),
      /deep, batch, or multi-session/i,
    );
    expectCliError(
      runConfig([
        "set-profile-model",
        "sequential",
        "builder",
        "--core",
        dir,
        "--model",
        "x",
      ]),
      /deep, batch, or multi-session/i,
    );
    expectCliError(
      runConfig([
        "set-profile-model",
        "parallel",
        "builder",
        "--core",
        dir,
        "--model",
        "x",
      ]),
      /deep, batch, or multi-session/i,
    );
    expectCliError(
      runConfig(["set-profile-model", "batch", "builder", "--core", dir]),
      /requires --model/i,
    );
    expectCliError(
      runConfig([
        "set-profile-model",
        "batch",
        "builder",
        "--core",
        dir,
        "--model",
        "  ",
      ]),
      /non-empty value/i,
    );
    expectCliError(
      runConfig([
        "set-profile-model",
        "batch",
        "builder",
        "--core",
        dir,
        "--model",
        "opencode-go/ghost-model",
      ]),
      /candidate validation failed|unknown model/i,
    );
    expectCliError(
      runConfig([
        "set-profile-model",
        "batch",
        "ghost-role",
        "--core",
        dir,
        "--model",
        "opencode-go/deepseek-v4.1-flash",
      ]),
      /candidate validation failed|unknown role/i,
    );
    expect(readBytes(dir, "profiles.yaml").equals(before)).toBe(true);
    expect(backupNames(dir, "profiles.yaml")).toEqual([]);
    expect(coreBackups(dir, "profiles.yaml").length).toBe(0);
  });
});
