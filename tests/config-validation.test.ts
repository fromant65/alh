import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { parse, stringify } from "yaml";
import { listBackups } from "../src/config/backups";
import { setModel, setProfile } from "../src/config/management";
import { normalizeProfileAddendumPath } from "../src/config/profiles";
import { validateConfigDocuments, validateCoreDir } from "../src/config/validation";

const fixturesCore = path.join(import.meta.dir, "fixtures", "core");
const CONFIG_FILES = ["roles.yaml", "models.yaml", "providers.yaml", "profiles.yaml"] as const;

const tempDirs: string[] = [];
let originalStateHome: string | undefined;
let stateHome = "";

beforeEach(() => {
  originalStateHome = process.env.XDG_STATE_HOME;
  stateHome = mkdtempSync(path.join(tmpdir(), "alh-config-validation-state-"));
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
  const dir = mkdtempSync(path.join(tmpdir(), "alh-config-validation-"));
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

function discoveredLock(
  modelId = "future-model",
  fetchedAt = "2026-12-28T12:00:00Z",
): unknown {
  return {
    version: 1,
    providers: {
      "opencode-go": {
        status: "ok",
        source: "provider_catalog",
        fetched_at: fetchedAt,
        models: [{ id: modelId, display_name: "Future Model" }],
      },
    },
  };
}

function rewriteYaml(dir: string, file: string, mutate: (doc: any) => void): void {
  const raw = readText(dir, file);
  const doc = parse(raw) as any;
  mutate(doc);
  writeText(dir, file, stringify(doc, { lineWidth: 0 }));
}

function backupNames(dir: string, file: string): string[] {
  return readdirSync(dir)
    .filter((name) => name.startsWith(`${file}.bak-pre-alh-`))
    .sort();
}

function coreBackups(dir: string, file: string) {
  return listBackups({
    backupRoot: path.join(stateHome, "alh", "backups"),
    targetPaths: [path.join(dir, file)],
  });
}

describe("config validation library checks", () => {
  test("validateConfigDocuments reports cross-validation errors without removed combination warnings", () => {
    const findings = validateConfigDocuments({
      roles: {
        version: 1,
        roles: [
          {
            id: "r1",
            tier: "lead",
            active: true,
            model_ref: "m1",
          },
        ],
        catalog: { active_default: ["r1", "ghost-role"] },
      },
      models: {
        version: 1,
        models: [{ id: "m1", provider: "p1" }],
      },
      providers: {
        version: 1,
        providers: { p1: { enabled: false } },
        defaults: { tier_provider: { lead: "ghost-provider" } },
      },
    });

    const activeDefault = findings.find(
      (finding) => finding.code === "roles.unknown_active_default",
    );
    expect(activeDefault).toBeDefined();
    expect(activeDefault?.severity).toBe("error");
    expect(activeDefault?.path).toBe("catalog.active_default[1]");

    const tierProvider = findings.find(
      (finding) => finding.code === "providers.unknown_tier_provider",
    );
    expect(tierProvider).toBeDefined();
    expect(tierProvider?.severity).toBe("error");
    expect(tierProvider?.path).toBe("defaults.tier_provider.lead");

    expect(
      findings.some((finding) => finding.code === "roles.disabled_provider"),
    ).toBe(false);
  });

  test("setModel dry-run and apply allow local->cloud fallbacks without warnings", () => {
    const dir = makeCoreFixture();
    const beforeBytes = readBytes(dir, "models.yaml");
    const dryRun = setModel({
      coreDir: dir,
      modelId: "strata/strata-qwen4-1m",
      fallbacks: ["opencode-go/deepseek-v4.1-flash"],
      dryRun: true,
    });
    expect(dryRun.changed).toBe(true);
    expect(dryRun.warnings ?? []).toEqual([]);
    expect(readBytes(dir, "models.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "models.yaml")).toEqual([]);

    const applied = setModel({
      coreDir: dir,
      modelId: "strata/strata-qwen4-1m",
      fallbacks: ["opencode-go/deepseek-v4.1-flash"],
    });
    expect(applied.changed).toBe(true);
    expect(applied.warnings ?? []).toEqual([]);
    expect(typeof applied.backupPath).toBe("string");
    expect(existsSync(applied.backupPath!)).toBe(true);
    expect(applied.backupPath!.startsWith(`${path.join(stateHome, "alh", "backups")}${path.sep}`)).toBe(true);
    expect(path.dirname(applied.backupPath!)).not.toBe(dir);
    expect(backupNames(dir, "models.yaml")).toEqual([]);
    expect(
      listBackups({
        backupRoot: path.join(stateHome, "alh", "backups"),
        targetPaths: [path.join(dir, "models.yaml")],
      }).length,
    ).toBe(1);
    const updated = parse(readText(dir, "models.yaml")) as any;
    expect(
      updated.models.find(
        (entry: any) => entry.id === "strata/strata-qwen4-1m",
      ).fallbacks,
    ).toEqual(["opencode-go/deepseek-v4.1-flash"]);
  });

  test("no-op setModel on formerly warning-only config returns no warnings and does not write", () => {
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
    const beforeBytes = readBytes(dir, "models.yaml");
    const result = setModel({
      coreDir: dir,
      modelId: "opencode-go/deepseek-v4.1-flash",
      compaction: "unprofiled",
    });
    expect(result.changed).toBe(false);
    expect(result.diff).toBe("");
    expect(result.beforeSha256).toBe(result.afterSha256);
    expect("backupPath" in result).toBe(false);
    expect(result.warnings ?? []).toEqual([]);
    expect(readBytes(dir, "models.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "models.yaml")).toEqual([]);
  });

  test("no-op setModel on invalid config throws validation error without writing", () => {
    const dir = makeCoreFixture();
    rewriteYaml(dir, "roles.yaml", (doc) => {
      doc.catalog.active_min = 99;
    });
    const beforeModels = readBytes(dir, "models.yaml");
    const beforeRoles = readBytes(dir, "roles.yaml");
    expect(() =>
      setModel({
        coreDir: dir,
        modelId: "opencode-go/deepseek-v4.1-flash",
        compaction: "unprofiled",
      }),
    ).toThrow(/candidate validation failed|active_count|active role count/i);
    expect(readBytes(dir, "models.yaml").equals(beforeModels)).toBe(true);
    expect(readBytes(dir, "roles.yaml").equals(beforeRoles)).toBe(true);
    expect(backupNames(dir, "models.yaml")).toEqual([]);
    expect(backupNames(dir, "roles.yaml")).toEqual([]);
  });
});


describe("discovered model validation", () => {
  test("accepts discovered-only role, profile, and fallback refs when a valid lock exists", () => {
    const dir = makeCoreFixture();
    writeLockFile(dir, discoveredLock());
    rewriteYaml(dir, "roles.yaml", (doc) => {
      doc.roles.find((role: any) => role.id === "orchestrator").model_ref =
        "opencode-go/future-model";
    });
    rewriteYaml(dir, "profiles.yaml", (doc) => {
      doc.profiles.deep.models.builder = "opencode-go/future-model";
    });
    rewriteYaml(dir, "models.yaml", (doc) => {
      const hy4 = doc.models.find((entry: any) => entry.id === "opencode-go/hy4-flash");
      hy4.fallbacks = [...hy4.fallbacks, "opencode-go/future-model"];
    });

    const result = validateCoreDir(dir);
    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
  });

  test("stale lock facts remain usable for validation", () => {
    const dir = makeCoreFixture();
    writeLockFile(dir, discoveredLock("future-model", "2000-01-01T00:00:00Z"));
    rewriteYaml(dir, "roles.yaml", (doc) => {
      doc.roles.find((role: any) => role.id === "orchestrator").model_ref =
        "opencode-go/future-model";
    });
    const result = validateCoreDir(dir);
    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
  });

  test("rejects discovered-only refs when lock is missing, corrupt, wrong version, or provider disabled", () => {
    const makeReferencingCore = (): string => {
      const dir = makeCoreFixture();
      rewriteYaml(dir, "roles.yaml", (doc) => {
        doc.roles.find((role: any) => role.id === "orchestrator").model_ref =
          "opencode-go/future-model";
      });
      rewriteYaml(dir, "profiles.yaml", (doc) => {
        doc.profiles.deep.models.builder = "opencode-go/future-model";
      });
      return dir;
    };
    const expectUnknownRefs = (dir: string): void => {
      const result = validateCoreDir(dir);
      expect(result.ok).toBe(false);
      const codes = result.findings.map((finding) => finding.code);
      expect(codes).toContain("roles.unknown_model_ref");
      expect(codes).toContain("profiles.unknown_model");
      expect(codes.every((code) => code.includes("unknown"))).toBe(true);
    };

    expectUnknownRefs(makeReferencingCore());

    const corruptDir = makeReferencingCore();
    writeLockFile(corruptDir, "{not-json");
    expectUnknownRefs(corruptDir);

    const wrongVersionDir = makeReferencingCore();
    writeLockFile(wrongVersionDir, { version: 2, providers: {} });
    expectUnknownRefs(wrongVersionDir);

    const disabledDir = makeReferencingCore();
    writeLockFile(disabledDir, discoveredLock());
    rewriteYaml(disabledDir, "providers.yaml", (doc) => {
      doc.providers["opencode-go"].enabled = false;
    });
    expectUnknownRefs(disabledDir);

    const configOnlyDir = makeCoreFixture();
    writeLockFile(configOnlyDir, "{not-json");
    const configOnly = validateCoreDir(configOnlyDir);
    expect(configOnly.ok).toBe(true);
    expect(configOnly.findings).toEqual([]);
  });

  test("validateConfigDocuments accepts optional lock, extra known ids, and enabled-provider filtering", () => {
    const baseDocs = {
      roles: {
        version: 1,
        roles: [
          {
            id: "r1",
            tier: "lead",
            active: true,
            model_ref: "p1/discovered",
          },
        ],
      },
      models: {
        version: 1,
        models: [{ id: "p1/base", provider: "p1" }],
      },
      providers: {
        version: 1,
        providers: { p1: { enabled: true } },
      },
    };
    const lock = {
      version: 1 as const,
      providers: {
        p1: {
          models: [{ id: "discovered", source: "provider_catalog" }],
        },
      },
    };
    expect(
      validateConfigDocuments(baseDocs, { modelsLock: lock }),
    ).toEqual([]);
    expect(
      validateConfigDocuments(baseDocs, {
        extraKnownModelIds: new Set(["p1/discovered"]),
      }),
    ).toEqual([]);
    expect(
      validateConfigDocuments({
        ...baseDocs,
        providers: {
          version: 1,
          providers: { p1: { enabled: false } },
        },
      }, { modelsLock: lock }),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "roles.unknown_model_ref",
          severity: "error",
        }),
      ]),
    );
  });

  test("setProfile candidate validation uses lock discovered models when available", () => {
    const dir = makeCoreFixture();
    expect(() =>
      setProfile({
        coreDir: dir,
        profileId: "batch",
        models: { builder: "opencode-go/future-model" },
        dryRun: true,
      }),
    ).toThrow(/unknown model|profiles\.unknown_model/i);
    writeLockFile(dir, discoveredLock());
    const preview = setProfile({
      coreDir: dir,
      profileId: "batch",
      models: { builder: "opencode-go/future-model" },
      dryRun: true,
    });
    expect(preview.changed).toBe(true);
    expect(preview.diff).toContain("+      builder: opencode-go/future-model");
  });
});

describe("profiles validation", () => {
  test("fixture profiles validate ok and include profiles file in result", () => {
    const dir = makeCoreFixture();
    const result = validateCoreDir(dir);
    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
    expect(result.files.profiles).toBe(path.join(dir, "profiles.yaml"));
  });

  test("reports shape, required profile, active, role, and model errors", () => {
    const dir = makeCoreFixture();
    rewriteYaml(dir, "profiles.yaml", (doc) => {
      delete doc.profiles.deep;
      doc.profiles.batch.models.ghostRole = "strata/strata-qwen4-1m";
      doc.profiles.batch.models.builder = "opencode-go/ghost-model";
    });
    const result = validateCoreDir(dir);
    expect(result.ok).toBe(false);
    const codes = result.findings.map((finding) => finding.code);
    expect(codes).toContain("profiles.missing_profile");
    expect(codes).toContain("profiles.unknown_role");
    expect(codes).toContain("profiles.unknown_model");
  });

  test("accepts all three profiles and reports missing multi-session when absent", () => {
    const accepted = makeCoreFixture();
    const ok = validateCoreDir(accepted);
    expect(ok.ok).toBe(true);
    expect(ok.findings).toEqual([]);

    const dir = makeCoreFixture();
    rewriteYaml(dir, "profiles.yaml", (doc) => {
      delete doc.profiles["multi-session"];
    });
    const result = validateCoreDir(dir);
    expect(result.ok).toBe(false);
    expect(
      result.findings.some(
        (entry) =>
          entry.code === "profiles.missing_profile" &&
          entry.path === "profiles.multi-session" &&
          entry.message.includes("multi-session"),
      ),
    ).toBe(true);
  });

  test("validates active profile and rejects unknown profile keys", () => {
    const dir = makeCoreFixture();
    rewriteYaml(dir, "profiles.yaml", (doc) => {
      doc.active = "fast";
      doc.profiles.turbo = { models: {} };
    });
    const result = validateCoreDir(dir);
    expect(result.ok).toBe(false);
    expect(result.findings.some((finding) => finding.code === "profiles.invalid_active")).toBe(true);
    expect(result.findings.some((finding) => finding.code === "profiles.unknown_profile")).toBe(true);
  });

  test("rejects legacy profile keys and active values with clear errors", () => {
    const legacyKeysDir = makeCoreFixture();
    rewriteYaml(legacyKeysDir, "profiles.yaml", (doc) => {
      doc.active = "sequential";
      doc.profiles.sequential = doc.profiles.deep;
      delete doc.profiles.deep;
      doc.profiles.parallel = doc.profiles.batch;
      delete doc.profiles.batch;
    });
    const legacyKeys = validateCoreDir(legacyKeysDir);
    expect(legacyKeys.ok).toBe(false);
    expect(
      legacyKeys.findings.some(
        (entry) =>
          entry.code === "profiles.unknown_profile" &&
          entry.path === "profiles.sequential" &&
          /expected deep, batch, multi-session/i.test(entry.message),
      ),
    ).toBe(true);
    expect(
      legacyKeys.findings.some(
        (entry) =>
          entry.code === "profiles.unknown_profile" &&
          entry.path === "profiles.parallel",
      ),
    ).toBe(true);
    expect(
      legacyKeys.findings.some(
        (entry) =>
          entry.code === "profiles.missing_profile" &&
          entry.path === "profiles.deep",
      ),
    ).toBe(true);
    expect(
      legacyKeys.findings.some(
        (entry) =>
          entry.code === "profiles.missing_profile" &&
          entry.path === "profiles.batch",
      ),
    ).toBe(true);
    expect(
      legacyKeys.findings.some(
        (entry) =>
          entry.code === "profiles.invalid_active" &&
          /active profile "sequential"/i.test(entry.message),
      ),
    ).toBe(true);

    const legacyActiveDir = makeCoreFixture();
    rewriteYaml(legacyActiveDir, "profiles.yaml", (doc) => {
      doc.active = "parallel";
    });
    const legacyActive = validateCoreDir(legacyActiveDir);
    expect(legacyActive.ok).toBe(false);
    expect(
      legacyActive.findings.some(
        (entry) =>
          entry.code === "profiles.invalid_active" &&
          /active profile "parallel"/i.test(entry.message) &&
          /expected deep, batch, multi-session/i.test(entry.message),
      ),
    ).toBe(true);
  });

  test("allows mixed local inference profiles and unknown derived profiles without combination errors", () => {
    const mixedDir = makeCoreFixture();
    rewriteYaml(mixedDir, "profiles.yaml", (doc) => {
      doc.profiles.deep.models.builder = "strata/strata-qwen4-256k-p4";
    });
    const mixed = validateCoreDir(mixedDir);
    expect(mixed.ok).toBe(true);
    expect(mixed.findings).toEqual([]);

    const unknownDir = makeCoreFixture();
    rewriteYaml(unknownDir, "models.yaml", (doc) => {
      doc.models.find((entry: any) => entry.id === "strata/strata-qwen4-1m").profile =
        "ghost-profile";
    });
    const unknown = validateCoreDir(unknownDir);
    expect(unknown.ok).toBe(true);
    expect(unknown.findings).toEqual([]);
  });

  test("rejects invalid addendum path shapes while accepting prompt files", () => {
    expect(normalizeProfileAddendumPath("")).toBeNull();
    expect(normalizeProfileAddendumPath("   ")).toBeNull();
    expect(normalizeProfileAddendumPath("opencode/")).toBeNull();
    expect(normalizeProfileAddendumPath("opencode//")).toBeNull();
    expect(normalizeProfileAddendumPath("opencode/./")).toBeNull();
    expect(normalizeProfileAddendumPath("/opencode/profiles/valid.md")).toBeNull();
    expect(normalizeProfileAddendumPath("../secrets.txt")).toBeNull();
    expect(normalizeProfileAddendumPath("opencode/../secrets.txt")).toBeNull();
    expect(normalizeProfileAddendumPath("opencode/profiles/valid.md\0")).toBeNull();
    expect(normalizeProfileAddendumPath("opencode\\profiles\\valid.md")).toBeNull();
    expect(normalizeProfileAddendumPath("secrets/valid.md")).toBeNull();
    expect(normalizeProfileAddendumPath("opencode")).toBeNull();
    expect(normalizeProfileAddendumPath("opencode/.")).toBeNull();
    expect(normalizeProfileAddendumPath("opencode/profiles/valid.md")).toBe(
      "opencode/profiles/valid.md",
    );

    const dir = makeCoreFixture();
    rewriteYaml(dir, "profiles.yaml", (doc) => {
      doc.profiles.batch.prompt_addenda = { orchestrator: "opencode/" };
    });
    const invalid = validateCoreDir(dir);
    expect(invalid.ok).toBe(false);
    expect(
      invalid.findings.some(
        (entry) =>
          entry.code === "profiles.invalid_addendum" &&
          entry.path === "profiles.batch.prompt_addenda.orchestrator",
      ),
    ).toBe(true);

    mkdirSync(path.join(dir, "opencode", "profiles"), { recursive: true });
    writeText(
      dir,
      "opencode/profiles/valid.md",
      "# Valid addendum\n\nKeep responses concise.\n",
    );
    rewriteYaml(dir, "profiles.yaml", (doc) => {
      doc.profiles.batch.prompt_addenda = {
        orchestrator: "opencode/profiles/valid.md",
      };
    });
    const valid = validateCoreDir(dir);
    expect(valid.ok).toBe(true);
    expect(valid.findings).toEqual([]);
  });

  test("accepts multi-session orchestrator prompt_addenda path", () => {
    const dir = makeCoreFixture();
    mkdirSync(path.join(dir, "opencode", "profiles"), { recursive: true });
    writeText(
      dir,
      "opencode/profiles/multi-session-orchestrator.md",
      "# Multi-session orchestrator\n\n- Work sequentially.\n",
    );
    rewriteYaml(dir, "profiles.yaml", (doc) => {
      doc.profiles["multi-session"].prompt_addenda = {
        orchestrator: "opencode/profiles/multi-session-orchestrator.md",
      };
    });
    const result = validateCoreDir(dir);
    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
  });

  test("accepts prompt_addenda for all five installed agent roles", () => {
    const dir = makeCoreFixture();
    mkdirSync(path.join(dir, "opencode", "profiles"), { recursive: true });
    const roles = ["orchestrator", "builder", "verifier", "researcher", "architect"];
    const addenda: Record<string, string> = {};
    for (const role of roles) {
      const file = `opencode/profiles/batch-${role}.md`;
      writeText(dir, file, `# Batch ${role}\n`);
      addenda[role] = file;
    }
    rewriteYaml(dir, "profiles.yaml", (doc) => {
      doc.profiles.batch.prompt_addenda = addenda;
    });
    const result = validateCoreDir(dir);
    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
  });

  test("rejects prompt_addenda keys outside the installed agent roles", () => {
    for (const key of [
      "builder-cleanup",
      "verifier-security",
      "verifier-plan-review",
      "builder-test-author",
      "verifier-structural",
      "ghost",
    ]) {
      const dir = makeCoreFixture();
      rewriteYaml(dir, "profiles.yaml", (doc) => {
        doc.profiles.batch.prompt_addenda = {
          [key]: "opencode/profiles/batch-orchestrator.md",
        };
      });
      const result = validateCoreDir(dir);
      expect(result.ok).toBe(false);
      expect(
        result.findings.some(
          (entry) =>
            entry.code === "profiles.invalid_addendum" &&
            entry.path === `profiles.batch.prompt_addenda.${key}` &&
            /not allowed|unknown/i.test(entry.message),
        ),
      ).toBe(true);
    }
  });

  test("rejects legacy orchestrator_prompt_addendum with a migration hint", () => {
    for (const value of [
      "opencode/profiles/batch-orchestrator.md",
      null,
    ]) {
      const dir = makeCoreFixture();
      rewriteYaml(dir, "profiles.yaml", (doc) => {
        doc.profiles.batch.orchestrator_prompt_addendum = value;
      });
      const result = validateCoreDir(dir);
      expect(result.ok).toBe(false);
      expect(
        result.findings.some(
          (entry) =>
            entry.code === "profiles.legacy_addendum" &&
            entry.path === "profiles.batch.orchestrator_prompt_addendum" &&
            /migrate/i.test(entry.message) &&
            entry.message.includes("prompt_addenda"),
        ),
      ).toBe(true);
    }
  });

  test("rejects non-mapping prompt_addenda and invalid values", () => {
    for (const value of ["opencode/profiles/x.md", null, true, ["x"], 42]) {
      const dir = makeCoreFixture();
      rewriteYaml(dir, "profiles.yaml", (doc) => {
        doc.profiles.batch.prompt_addenda = value;
      });
      const result = validateCoreDir(dir);
      expect(result.ok).toBe(false);
      expect(
        result.findings.some(
          (entry) =>
            entry.code === "profiles.invalid_addendum" &&
            entry.path === "profiles.batch.prompt_addenda" &&
            /mapping/i.test(entry.message),
        ),
      ).toBe(true);
    }

    for (const value of ["", "   ", 123, null, true, []]) {
      const dir = makeCoreFixture();
      rewriteYaml(dir, "profiles.yaml", (doc) => {
        doc.profiles.batch.prompt_addenda = { builder: value };
      });
      const result = validateCoreDir(dir);
      expect(result.ok).toBe(false);
      expect(
        result.findings.some(
          (entry) =>
            entry.code === "profiles.invalid_addendum" &&
            entry.path === "profiles.batch.prompt_addenda.builder" &&
            /non-empty string/i.test(entry.message),
        ),
      ).toBe(true);
    }
  });

  test("rejects invalid prompt_addenda paths", () => {
    const badPaths = [
      "opencode/",
      "opencode/profiles/",
      "/etc/passwd",
      "/opencode/profiles/x.md",
      "../secrets.txt",
      "opencode/../secrets.txt",
      "secrets/x.md",
      "opencode/profiles/x.md\0",
      "opencode\\profiles\\x.md",
    ];
    for (const badPath of badPaths) {
      const dir = makeCoreFixture();
      rewriteYaml(dir, "profiles.yaml", (doc) => {
        doc.profiles.batch.prompt_addenda = { orchestrator: badPath };
      });
      const result = validateCoreDir(dir);
      expect(result.ok).toBe(false);
      expect(
        result.findings.some(
          (entry) =>
            entry.code === "profiles.invalid_addendum" &&
            entry.path === "profiles.batch.prompt_addenda.orchestrator" &&
            /relative file path under opencode\//i.test(entry.message),
        ),
      ).toBe(true);
    }
  });

  test("validates prompt_addenda file existence, content, and regular files", () => {
    const missingFileDir = makeCoreFixture();
    rewriteYaml(missingFileDir, "profiles.yaml", (doc) => {
      doc.profiles.batch.prompt_addenda = {
        orchestrator: "opencode/profiles/missing.md",
      };
    });
    const missingFile = validateCoreDir(missingFileDir);
    expect(missingFile.ok).toBe(false);
    expect(
      missingFile.findings.some(
        (entry) =>
          entry.code === "profiles.invalid_addendum" &&
          entry.path === "profiles.batch.prompt_addenda.orchestrator" &&
          entry.message.includes("missing"),
      ),
    ).toBe(true);

    const emptyDir = makeCoreFixture();
    mkdirSync(path.join(emptyDir, "opencode", "profiles"), { recursive: true });
    writeText(emptyDir, "opencode/profiles/empty.md", "   \n");
    rewriteYaml(emptyDir, "profiles.yaml", (doc) => {
      doc.profiles.batch.prompt_addenda = {
        orchestrator: "opencode/profiles/empty.md",
      };
    });
    const empty = validateCoreDir(emptyDir);
    expect(empty.ok).toBe(false);
    expect(
      empty.findings.some(
        (entry) =>
          entry.code === "profiles.invalid_addendum" &&
          entry.path === "profiles.batch.prompt_addenda.orchestrator" &&
          entry.message.includes("empty"),
      ),
    ).toBe(true);

    const directoryDir = makeCoreFixture();
    mkdirSync(path.join(directoryDir, "opencode", "profiles", "dir.md"), {
      recursive: true,
    });
    rewriteYaml(directoryDir, "profiles.yaml", (doc) => {
      doc.profiles.batch.prompt_addenda = {
        orchestrator: "opencode/profiles/dir.md",
      };
    });
    const directory = validateCoreDir(directoryDir);
    expect(directory.ok).toBe(false);
    expect(
      directory.findings.some(
        (entry) =>
          entry.code === "profiles.invalid_addendum" &&
          entry.path === "profiles.batch.prompt_addenda.orchestrator" &&
          /directory/i.test(entry.message) &&
          /regular file/i.test(entry.message),
      ),
    ).toBe(true);
  });

  test("rejects prompt_addenda symlink escapes outside opencode/", () => {
    const dir = makeCoreFixture();
    mkdirSync(path.join(dir, "opencode", "profiles"), { recursive: true });
    writeText(dir, "outside.md", "# Outside\n");
    writeText(dir, "opencode/profiles/real.md", "# Inside\n");
    symlinkSync(
      path.join(dir, "outside.md"),
      path.join(dir, "opencode", "profiles", "escape.md"),
    );
    symlinkSync(
      path.join(dir, "opencode", "profiles", "real.md"),
      path.join(dir, "opencode", "profiles", "inside-link.md"),
    );

    rewriteYaml(dir, "profiles.yaml", (doc) => {
      doc.profiles.batch.prompt_addenda = {
        orchestrator: "opencode/profiles/escape.md",
      };
    });
    const escaped = validateCoreDir(dir);
    expect(escaped.ok).toBe(false);
    expect(
      escaped.findings.some(
        (entry) =>
          entry.code === "profiles.invalid_addendum" &&
          entry.path === "profiles.batch.prompt_addenda.orchestrator" &&
          /inside opencode\/|symlink/i.test(entry.message),
      ),
    ).toBe(true);

    rewriteYaml(dir, "profiles.yaml", (doc) => {
      doc.profiles.batch.prompt_addenda = {
        orchestrator: "opencode/profiles/inside-link.md",
      };
    });
    expect(validateCoreDir(dir)).toMatchObject({ ok: true, findings: [] });
  });
});


describe("profiles management", () => {
  test("setProfile previews and applies active selection with backup and no-op", () => {
    const dir = makeCoreFixture();
    const before = readBytes(dir, "profiles.yaml");
    const beforeText = before.toString("utf8");
    const dryRun = setProfile({ coreDir: dir, active: "batch", dryRun: true });
    expect(dryRun.changed).toBe(true);
    expect(dryRun.file).toBe(path.join(dir, "profiles.yaml"));
    expect(dryRun.diff).toContain("-active: deep");
    expect(dryRun.diff).toContain("+active: batch");
    expect(readBytes(dir, "profiles.yaml").equals(before)).toBe(true);
    expect(backupNames(dir, "profiles.yaml")).toEqual([]);

    const applied = setProfile({ coreDir: dir, active: "batch" });
    expect(applied.changed).toBe(true);
    expect(typeof applied.backupPath).toBe("string");
    expect(existsSync(applied.backupPath!)).toBe(true);
    expect(applied.backupPath!.startsWith(`${path.join(stateHome, "alh", "backups")}${path.sep}`)).toBe(true);
    expect(backupNames(dir, "profiles.yaml")).toEqual([]);
    const afterText = readText(dir, "profiles.yaml");
    expect(afterText).toContain("# core/profiles.yaml (fixture)");
    expect(parse(afterText).active).toBe("batch");
    expect(afterText.split("\n")).toEqual(
      beforeText
        .split("\n")
        .map((line) => (line === "active: deep" ? "active: batch" : line)),
    );

    const noOp = setProfile({ coreDir: dir, active: "batch" });
    expect(noOp.changed).toBe(false);
    expect(noOp.diff).toBe("");
    expect(noOp.beforeSha256).toBe(noOp.afterSha256);
    expect(coreBackups(dir, "profiles.yaml").length).toBe(1);
  });

  test("setProfile edits one profile model surgically and combined active+model", () => {
    const dir = makeCoreFixture();
    const beforeText = readText(dir, "profiles.yaml");
    const beforeLines = beforeText.split("\n");
    const builderLine = beforeLines.findIndex(
      (line) => line === "      builder: strata/strata-qwen4-256k-p4",
    );
    expect(builderLine).toBeGreaterThan(0);

    const dryRun = setProfile({
      coreDir: dir,
      profileId: "batch",
      models: { builder: "llama/muse-glimmer-1.5" },
      dryRun: true,
    });
    expect(dryRun.changed).toBe(true);
    expect(dryRun.diff).toContain("-      builder: strata/strata-qwen4-256k-p4");
    expect(dryRun.diff).toContain("+      builder: llama/muse-glimmer-1.5");
    expect(readText(dir, "profiles.yaml")).toBe(beforeText);

    const applied = setProfile({
      coreDir: dir,
      profileId: "batch",
      models: { builder: "llama/muse-glimmer-1.5" },
    });
    expect(applied.changed).toBe(true);
    expect(applied.backupPath).toBeDefined();
    const afterText = readText(dir, "profiles.yaml");
    expect(afterText).toContain("# core/profiles.yaml (fixture)");
    const afterLines = afterText.split("\n");
    expect(afterLines.length).toBe(beforeLines.length);
    const afterBuilderLine = afterLines.findIndex(
      (line) => line === "      builder: llama/muse-glimmer-1.5",
    );
    expect(afterBuilderLine).toBeGreaterThan(0);
    expect(afterLines[afterBuilderLine]).toBe("      builder: llama/muse-glimmer-1.5");
    const doc = parse(afterText) as any;
    expect(doc.profiles.batch.models.builder).toBe("llama/muse-glimmer-1.5");
    expect(doc.profiles.batch.models.verifier).toBe("strata/strata-qwen4-256k-p4");
    expect(doc.profiles.deep.models.builder).toBe("strata/strata-qwen4-1m");

    const noOp = setProfile({
      coreDir: dir,
      profileId: "batch",
      models: { builder: "llama/muse-glimmer-1.5" },
    });
    expect(noOp.changed).toBe(false);
    expect(coreBackups(dir, "profiles.yaml").length).toBe(1);

    const combinedDir = makeCoreFixture();
    const combined = setProfile({
      coreDir: combinedDir,
      active: "batch",
      profileId: "batch",
      models: { builder: "llama/muse-glimmer-1.5" },
    });
    expect(combined.changed).toBe(true);
    const combinedDoc = parse(readText(combinedDir, "profiles.yaml")) as any;
    expect(combinedDoc.active).toBe("batch");
    expect(combinedDoc.profiles.batch.models.builder).toBe("llama/muse-glimmer-1.5");
    expect(coreBackups(combinedDir, "profiles.yaml").length).toBe(1);
  });

  test("setProfile inserts missing active and missing role entries with valid indentation", () => {
    const dir = makeCoreFixture();
    rewriteYaml(dir, "profiles.yaml", (doc) => {
      delete doc.active;
    });
    const activeResult = setProfile({ coreDir: dir, active: "batch" });
    expect(activeResult.changed).toBe(true);
    expect(parse(readText(dir, "profiles.yaml")).active).toBe("batch");

    rewriteYaml(dir, "profiles.yaml", (doc) => {
      delete doc.profiles.batch.models.architect;
    });
    const beforeText = readText(dir, "profiles.yaml");
    const result = setProfile({
      coreDir: dir,
      profileId: "batch",
      models: { architect: "opencode-go/deepseek-v4.1-flash" },
    });
    expect(result.changed).toBe(true);
    const afterText = readText(dir, "profiles.yaml");
    expect(afterText).toContain("      architect: opencode-go/deepseek-v4.1-flash");
    expect(parse(afterText).profiles.batch.models.architect).toBe(
      "opencode-go/deepseek-v4.1-flash",
    );
    expect(validateCoreDir(dir).ok).toBe(true);
    expect(beforeText).toContain("      architect: opencode-go/deepseek-v4.1-flash");
    const beforeLines = beforeText.split("\n");
    const batchArchitectBefore = beforeLines
      .slice(
        beforeLines.indexOf("  batch:"),
        beforeLines.indexOf("  multi-session:"),
      )
      .join("\n");
    expect(batchArchitectBefore).not.toContain("      architect: opencode-go/deepseek-v4.1-flash");
  });

  test("setProfile rejects invalid input and invalid candidates without writing", () => {
    const dir = makeCoreFixture();
    const before = readBytes(dir, "profiles.yaml");
    expect(() => setProfile({ coreDir: dir })).toThrow(/requires/);
    expect(() =>
      setProfile({ coreDir: dir, active: "fast" as any }),
    ).toThrow(/deep, batch, or multi-session/);
    expect(() =>
      setProfile({ coreDir: dir, active: "sequential" as any }),
    ).toThrow(/deep, batch, or multi-session/);
    expect(() =>
      setProfile({ coreDir: dir, active: "parallel" as any }),
    ).toThrow(/deep, batch, or multi-session/);
    expect(() =>
      setProfile({ coreDir: dir, models: { builder: "x" } }),
    ).toThrow(/profile id/);
    expect(() =>
      setProfile({
        coreDir: dir,
        profileId: "sequential" as any,
        models: { builder: "x" },
      }),
    ).toThrow(/deep, batch, or multi-session/);
    expect(() =>
      setProfile({
        coreDir: dir,
        profileId: "parallel" as any,
        models: { builder: "x" },
      }),
    ).toThrow(/deep, batch, or multi-session/);
    expect(() =>
      setProfile({ coreDir: dir, profileId: "batch", models: { "": "x" } }),
    ).toThrow(/role id/);
    expect(() =>
      setProfile({ coreDir: dir, profileId: "batch", models: { builder: "  " } }),
    ).toThrow(/non-empty/);
    expect(() =>
      setProfile({
        coreDir: dir,
        profileId: "batch",
        models: { "ghost-role": "opencode-go/deepseek-v4.1-flash" },
      }),
    ).toThrow(/candidate validation failed|unknown role/i);
    expect(() =>
      setProfile({
        coreDir: dir,
        profileId: "batch",
        models: { builder: "opencode-go/ghost-model" },
      }),
    ).toThrow(/candidate validation failed|unknown model/i);
    expect(readBytes(dir, "profiles.yaml").equals(before)).toBe(true);
    expect(coreBackups(dir, "profiles.yaml").length).toBe(0);

    const missingProfileDir = makeCoreFixture();
    rewriteYaml(missingProfileDir, "profiles.yaml", (doc) => {
      delete doc.profiles.deep;
    });
    expect(() =>
      setProfile({
        coreDir: missingProfileDir,
        profileId: "deep",
        models: { builder: "strata/strata-qwen4-1m" },
      }),
    ).toThrow(/profile not found|profiles/);
  });

  test("setProfile supports multi-session active selection and model updates", () => {
    const dir = makeCoreFixture();

    const activePreview = setProfile({
      coreDir: dir,
      active: "multi-session",
      dryRun: true,
    });
    expect(activePreview.changed).toBe(true);
    expect(activePreview.diff).toContain("-active: deep");
    expect(activePreview.diff).toContain("+active: multi-session");
    expect(parse(readText(dir, "profiles.yaml")).active).toBe("deep");

    const applied = setProfile({ coreDir: dir, active: "multi-session" });
    expect(applied.changed).toBe(true);
    expect(parse(readText(dir, "profiles.yaml")).active).toBe("multi-session");
    expect(validateCoreDir(dir).ok).toBe(true);

    const modelUpdate = setProfile({
      coreDir: dir,
      profileId: "multi-session",
      models: { builder: "llama/muse-glimmer-1.5" },
    });
    expect(modelUpdate.changed).toBe(true);
    const doc = parse(readText(dir, "profiles.yaml")) as any;
    expect(doc.profiles["multi-session"].models.builder).toBe(
      "llama/muse-glimmer-1.5",
    );
    expect(doc.profiles.batch.models.builder).toBe("strata/strata-qwen4-256k-p4");
    expect(validateCoreDir(dir).ok).toBe(true);
  });

  test("no-op setProfile still validates existing config", () => {
    const dir = makeCoreFixture();
    rewriteYaml(dir, "roles.yaml", (doc) => {
      doc.catalog.active_min = 99;
    });
    const before = readBytes(dir, "profiles.yaml");
    expect(() => setProfile({ coreDir: dir, active: "deep" })).toThrow(
      /candidate validation failed|active_count|active role count/i,
    );
    expect(readBytes(dir, "profiles.yaml").equals(before)).toBe(true);
    expect(coreBackups(dir, "profiles.yaml").length).toBe(0);
  });
});
