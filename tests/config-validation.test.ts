import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  copyFileSync,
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
import { parse, stringify } from "yaml";
import { listBackups } from "../src/config/backups";
import { setModel } from "../src/config/management";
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

describe("config validation library checks", () => {
  test("validateConfigDocuments reports cross-validation errors and disabled-provider warning", () => {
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

    const disabledProvider = findings.find(
      (finding) => finding.code === "roles.disabled_provider",
    );
    expect(disabledProvider).toBeDefined();
    expect(disabledProvider?.severity).toBe("warning");
    expect(disabledProvider?.message).toContain("r1");
    expect(disabledProvider?.message).toContain("p1");
  });

  test("setModel dry-run and apply surface local->cloud fallback warning", () => {
    const dir = makeCoreFixture();
    const beforeBytes = readBytes(dir, "models.yaml");
    const dryRun = setModel({
      coreDir: dir,
      modelId: "strata/strata-qwen4-1m",
      fallbacks: ["opencode-go/deepseek-v4.1-flash"],
      dryRun: true,
    });
    expect(dryRun.changed).toBe(true);
    const previewWarning = (dryRun.warnings ?? []).find(
      (warning) => warning.code === "model.cloud_fallback_egress",
    );
    expect(previewWarning).toBeDefined();
    expect(previewWarning?.message).toContain("strata/strata-qwen4-1m");
    expect(previewWarning?.message).toContain("opencode-go/deepseek-v4.1-flash");
    expect(readBytes(dir, "models.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "models.yaml")).toEqual([]);

    const applied = setModel({
      coreDir: dir,
      modelId: "strata/strata-qwen4-1m",
      fallbacks: ["opencode-go/deepseek-v4.1-flash"],
    });
    expect(applied.changed).toBe(true);
    expect(
      (applied.warnings ?? []).some(
        (warning) => warning.code === "model.cloud_fallback_egress",
      ),
    ).toBe(true);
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

  test("no-op setModel on warning-only config returns validation warnings without writing", () => {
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
    expect(
      (result.warnings ?? []).some(
        (warning) => warning.code === "model.cloud_fallback_egress",
      ),
    ).toBe(true);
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
      delete doc.profiles.sequential;
      doc.profiles.parallel.models.ghostRole = "strata/strata-qwen4-1m";
      doc.profiles.parallel.models.builder = "opencode-go/ghost-model";
    });
    const result = validateCoreDir(dir);
    expect(result.ok).toBe(false);
    const codes = result.findings.map((finding) => finding.code);
    expect(codes).toContain("profiles.missing_profile");
    expect(codes).toContain("profiles.unknown_role");
    expect(codes).toContain("profiles.unknown_model");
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

  test("rejects mixed local inference profiles and unknown derived profile", () => {
    const mixedDir = makeCoreFixture();
    rewriteYaml(mixedDir, "profiles.yaml", (doc) => {
      doc.profiles.sequential.models.builder = "strata/strata-qwen4-256k-p4";
    });
    const mixed = validateCoreDir(mixedDir);
    expect(mixed.ok).toBe(false);
    const finding = mixed.findings.find(
      (entry) => entry.code === "profiles.incompatible_local_profiles",
    );
    expect(finding?.severity).toBe("error");
    expect(finding?.message).toContain("1m");
    expect(finding?.message).toContain("p4-256k");

    const unknownDir = makeCoreFixture();
    rewriteYaml(unknownDir, "models.yaml", (doc) => {
      doc.models.find((entry: any) => entry.id === "strata/strata-qwen4-1m").profile =
        "ghost-profile";
    });
    const unknown = validateCoreDir(unknownDir);
    expect(unknown.ok).toBe(false);
    expect(
      unknown.findings.some(
        (entry) => entry.code === "profiles.unknown_inference_profile",
      ),
    ).toBe(true);
  });

  test("validates orchestrator addendum paths and file existence", () => {
    const badPathDir = makeCoreFixture();
    rewriteYaml(badPathDir, "profiles.yaml", (doc) => {
      doc.profiles.parallel.orchestrator_prompt_addendum = "../secrets.txt";
    });
    const badPath = validateCoreDir(badPathDir);
    expect(badPath.ok).toBe(false);
    expect(
      badPath.findings.some(
        (entry) =>
          entry.code === "profiles.invalid_addendum" &&
          entry.path === "profiles.parallel.orchestrator_prompt_addendum",
      ),
    ).toBe(true);

    const missingFileDir = makeCoreFixture();
    rewriteYaml(missingFileDir, "profiles.yaml", (doc) => {
      doc.profiles.parallel.orchestrator_prompt_addendum =
        "opencode/profiles/missing.md";
    });
    const missingFile = validateCoreDir(missingFileDir);
    expect(missingFile.ok).toBe(false);
    expect(
      missingFile.findings.some(
        (entry) =>
          entry.code === "profiles.invalid_addendum" &&
          entry.message.includes("missing"),
      ),
    ).toBe(true);

    const validDir = makeCoreFixture();
    mkdirSync(path.join(validDir, "opencode", "profiles"), { recursive: true });
    writeText(
      validDir,
      "opencode/profiles/parallel-orchestrator.md",
      "## Parallel profile\n\nPrefer atomic tasks.\n",
    );
    rewriteYaml(validDir, "profiles.yaml", (doc) => {
      doc.profiles.parallel.orchestrator_prompt_addendum =
        "opencode/profiles/parallel-orchestrator.md";
    });
    const valid = validateCoreDir(validDir);
    expect(valid.ok).toBe(true);
    expect(valid.findings).toEqual([]);

    writeText(validDir, "opencode/profiles/parallel-orchestrator.md", "   \n");
    const empty = validateCoreDir(validDir);
    expect(empty.ok).toBe(false);
    expect(
      empty.findings.some(
        (entry) =>
          entry.code === "profiles.invalid_addendum" &&
          entry.message.includes("empty"),
      ),
    ).toBe(true);
  });
});
