import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import * as path from "node:path";
import {
  createBackup,
  listBackups,
  readBackup,
  resolveBackupRoot,
} from "../src/config/backups";
import { setModel } from "../src/config/management";
import { installAlhOpenCodeConfig } from "../src/config/opencode-install";
import { restoreBackup } from "../src/config/restore";

const root = path.resolve(import.meta.dir, "..");
const fixturesCore = path.join(import.meta.dir, "fixtures", "core");
const cliScript = path.join(root, "src", "cli.ts");
const CONFIG_FILES = ["roles.yaml", "models.yaml", "providers.yaml", "profiles.yaml"] as const;

const tempDirs: string[] = [];
let originalStateHome: string | undefined;
let stateHome = "";

beforeEach(() => {
  originalStateHome = process.env.XDG_STATE_HOME;
  stateHome = mkdtempSync(path.join(tmpdir(), "alh-backups-state-"));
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

function makeTempDir(prefix = "alh-backups-test-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeCoreFixture(): string {
  const dir = makeTempDir("alh-backups-core-");
  for (const file of CONFIG_FILES) {
    copyFileSync(path.join(fixturesCore, file), path.join(dir, file));
  }
  const policiesDir = path.join(dir, "policies");
  mkdirSync(policiesDir, { recursive: true });
  copyFileSync(
    path.join(fixturesCore, "policies", "profiles.yaml"),
    path.join(policiesDir, "profiles.yaml"),
  );
  cpSync(path.join(root, "core", "opencode"), path.join(dir, "opencode"), {
    recursive: true,
  });
  return dir;
}

function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function stateBackupRoot(): string {
  return path.join(stateHome, "alh", "backups");
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function listFilesRecursive(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const result: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      result.push(...listFilesRecursive(full));
    } else {
      result.push(full);
    }
  }
  return result.sort();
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

describe("backup store", () => {
  test("resolveBackupRoot honors XDG_STATE_HOME and falls back to the user state dir", () => {
    expect(resolveBackupRoot({ XDG_STATE_HOME: "/tmp/alh-xdg-state" })).toBe(
      path.resolve("/tmp/alh-xdg-state", "alh", "backups"),
    );
    expect(resolveBackupRoot({ XDG_STATE_HOME: "" })).toBe(
      path.resolve(homedir(), ".local", "state", "alh", "backups"),
    );
    expect(
      resolveBackupRoot({ XDG_STATE_HOME: "", HOME: "/tmp/alh-fake-home" }),
    ).toBe(path.resolve("/tmp/alh-fake-home", ".local", "state", "alh", "backups"));
  });

  test("createBackup is collision-safe with same timestamps and preserves bytes, sha, and mode", () => {
    const targetDir = makeTempDir("alh-backup-target-");
    const targetPath = path.join(targetDir, "roles.yaml");
    const bytes = Buffer.from("secret-ish: value\n# original content\n");
    writeFileSync(targetPath, bytes);
    chmodSync(targetPath, 0o640);
    const backupRoot = path.join(makeTempDir("alh-backup-root-"), "store");

    const first = createBackup({
      targetPath,
      bytes,
      mode: 0o640,
      timestamp: "20261219T170000Z",
      backupRoot,
    });
    const second = createBackup({
      targetPath,
      bytes,
      mode: 0o640,
      timestamp: "20261219T170000Z",
      backupRoot,
    });

    expect(first.id).not.toBe(second.id);
    expect(path.dirname(first.backupPath).startsWith(backupRoot)).toBe(true);
    expect(path.dirname(first.backupPath)).not.toBe(targetDir);
    expect(first.targetPath).toBe(realpathSync(targetPath));
    expect(first.mode).toBe(0o640);
    expect(first.sha256).toBe(sha256(bytes));
    expect(first.bytes).toBe(bytes.length);

    for (const record of [first, second]) {
      expect(existsSync(record.backupPath)).toBe(true);
      expect(existsSync(record.metadataPath)).toBe(true);
      expect(record.metadataPath).toBe(
        path.join(path.dirname(record.backupPath), `${record.id}.json`),
      );
      expect(path.basename(record.backupPath)).toBe(`${record.id}.bak`);
      expect(readFileSync(record.backupPath).equals(bytes)).toBe(true);
      expect(statSync(record.backupPath).mode & 0o7777).toBe(0o640);
      expect(statSync(record.backupPath).size).toBe(bytes.length);
    }
    expect(readFileSync(targetPath).equals(bytes)).toBe(true);
    expect(statSync(targetPath).mode & 0o7777).toBe(0o640);

    const metadataRaw = readFileSync(first.metadataPath, "utf8");
    const metadata = JSON.parse(metadataRaw) as Record<string, unknown>;
    expect(metadata.version).toBe(1);
    expect(metadata.id).toBe(first.id);
    expect(metadata.targetPath).toBe(first.targetPath);
    expect(metadata.createdAt).toBe(first.createdAt);
    expect(metadata.bytes).toBe(bytes.length);
    expect(metadata.sha256).toBe(sha256(bytes));
    expect(metadata.mode).toBe(0o640);
    expect(typeof metadata.backupPath).toBe("string");
    expect(path.isAbsolute(metadata.backupPath as string)).toBe(false);
    expect(metadataRaw).not.toContain("secret-ish: value");
    expect(metadataRaw).not.toContain("original content");

    const listed = listBackups({ backupRoot, targetPaths: [targetPath] });
    expect(listed.map((record) => record.id).sort()).toEqual(
      [first.id, second.id].sort(),
    );
  });

  test("createBackup canonicalizes a symlinked target path for its record and directory key", () => {
    const dir = makeTempDir("alh-backup-symlink-");
    const realPath = path.join(dir, "real.yaml");
    const linkPath = path.join(dir, "link.yaml");
    const bytes = Buffer.from("version: 1\n");
    writeFileSync(realPath, bytes);
    symlinkSync(realPath, linkPath);
    const backupRoot = path.join(makeTempDir("alh-backup-symlink-root-"), "store");

    const fromLink = createBackup({ targetPath: linkPath, bytes, mode: 0o600, backupRoot });
    const fromReal = createBackup({ targetPath: realPath, bytes, mode: 0o600, backupRoot });

    const canonical = realpathSync(realPath);
    expect(fromLink.targetPath).toBe(canonical);
    expect(fromReal.targetPath).toBe(canonical);
    expect(path.dirname(fromLink.backupPath)).toBe(path.dirname(fromReal.backupPath));
    expect(path.basename(path.dirname(fromLink.backupPath))).toContain("real.yaml");
    expect(fromLink.id).not.toBe(fromReal.id);
  });

  test("readBackup rejects unsafe ids, malformed sidecars, missing files, and content mismatches", () => {
    const backupRoot = path.join(makeTempDir("alh-read-backup-root-"), "store");
    const targetDir = makeTempDir("alh-read-backup-target-");
    const targetPath = path.join(targetDir, "models.yaml");
    writeFileSync(targetPath, "version: 1\n");
    const bytes = Buffer.from("version: 1\n");
    const record = createBackup({
      targetPath,
      bytes,
      mode: 0o600,
      timestamp: "20261219T170000Z",
      backupRoot,
    });

    expect(readBackup(record.id, { backupRoot })).toEqual(record);
    for (const id of ["../escape", "/etc/passwd", "a/b", "a\\b", "..", "bad\0id", ""]) {
      expect(() => readBackup(id, { backupRoot })).toThrow(/invalid backup id/i);
    }
    expect(() => readBackup("missing-backup-id", { backupRoot })).toThrow(
      /not found|missing/i,
    );

    const originalBackupBytes = readFileSync(record.backupPath);
    writeFileSync(
      record.backupPath,
      Buffer.concat([originalBackupBytes, Buffer.from("tampered")]),
    );
    expect(() => readBackup(record.id, { backupRoot })).toThrow(
      /mismatch|size|bytes|sha/i,
    );
    writeFileSync(record.backupPath, originalBackupBytes.subarray(0, 3));
    expect(() => readBackup(record.id, { backupRoot })).toThrow(
      /mismatch|size|bytes|sha/i,
    );
    writeFileSync(record.backupPath, originalBackupBytes);

    const metadataOriginal = readFileSync(record.metadataPath, "utf8");
    const mutateMetadata = (
      mutate: (metadata: Record<string, unknown>) => void,
      pattern: RegExp,
    ): void => {
      const metadata = JSON.parse(metadataOriginal) as Record<string, unknown>;
      mutate(metadata);
      writeFileSync(record.metadataPath, JSON.stringify(metadata));
      expect(() => readBackup(record.id, { backupRoot })).toThrow(pattern);
    };

    mutateMetadata((metadata) => {
      metadata.version = 2;
    }, /metadata|version/i);
    mutateMetadata((metadata) => {
      metadata.id = "different-id";
    }, /metadata|id/i);
    mutateMetadata((metadata) => {
      metadata.targetPath = "relative/path.yaml";
    }, /metadata|targetPath/i);
    mutateMetadata((metadata) => {
      metadata.sha256 = "not-a-hash";
    }, /metadata|sha/i);
    mutateMetadata((metadata) => {
      metadata.bytes = "4";
    }, /metadata|bytes/i);
    mutateMetadata((metadata) => {
      metadata.mode = "0600";
    }, /metadata|mode/i);
    mutateMetadata((metadata) => {
      metadata.backupPath = "../escape.bak";
    }, /metadata|backupPath/i);

    writeFileSync(record.metadataPath, "{not-json");
    expect(() => readBackup(record.id, { backupRoot })).toThrow(/metadata|json/i);

    unlinkSync(record.metadataPath);
    expect(() => readBackup(record.id, { backupRoot })).toThrow(/missing|not found|metadata/i);
    writeFileSync(record.metadataPath, metadataOriginal);

    unlinkSync(record.backupPath);
    expect(() => readBackup(record.id, { backupRoot })).toThrow(/missing|backup/i);
  });

  test("listBackups handles missing roots, filters, deterministic sorting, junk files, and is read-only", () => {
    const missingRoot = path.join(
      makeTempDir("alh-list-missing-"),
      "does-not-exist",
      "backups",
    );
    expect(listBackups({ backupRoot: missingRoot })).toEqual([]);
    expect(existsSync(missingRoot)).toBe(false);

    const backupRoot = path.join(makeTempDir("alh-list-root-"), "store");
    const targets = makeTempDir("alh-list-targets-");
    const rolesPath = path.join(targets, "a", "roles.yaml");
    const modelsPath = path.join(targets, "b", "models.yaml");
    mkdirSync(path.dirname(rolesPath), { recursive: true });
    mkdirSync(path.dirname(modelsPath), { recursive: true });
    writeFileSync(rolesPath, "roles: []\n");
    writeFileSync(modelsPath, "models: []\n");

    const a1 = createBackup({
      targetPath: rolesPath,
      bytes: Buffer.from("roles: []\n"),
      mode: 0o644,
      timestamp: "20260102T000000Z",
      backupRoot,
    });
    const b1 = createBackup({
      targetPath: modelsPath,
      bytes: Buffer.from("models: []\n"),
      mode: 0o600,
      timestamp: "20260101T000000Z",
      backupRoot,
    });
    const a2 = createBackup({
      targetPath: rolesPath,
      bytes: Buffer.from("roles: []\n"),
      mode: 0o644,
      timestamp: "20260101T000000Z",
      backupRoot,
    });

    writeFileSync(path.join(backupRoot, "README.txt"), "junk");
    writeFileSync(path.join(backupRoot, "root-level.json"), "{}");
    const rolesDir = path.dirname(a1.metadataPath);
    writeFileSync(path.join(rolesDir, "junk.json"), "{}");
    writeFileSync(path.join(rolesDir, "junk.txt"), "junk");
    const beforeFiles = listFilesRecursive(backupRoot);

    const all = listBackups({ backupRoot });
    expect(all.length).toBe(3);
    expect(all.map((record) => record.id).sort()).toEqual(
      [a1.id, a2.id, b1.id].sort(),
    );
    const targetsOrder = all.map((record) => record.targetPath);
    expect(targetsOrder).toEqual([...targetsOrder].sort());
    expect(targetsOrder[targetsOrder.length - 1]).toBe(realpathSync(modelsPath));
    for (let index = 1; index < all.length; index += 1) {
      const previous = all[index - 1]!;
      const current = all[index]!;
      const order =
        compareText(previous.targetPath, current.targetPath) ||
        compareText(previous.createdAt, current.createdAt) ||
        compareText(previous.id, current.id);
      expect(order).toBeLessThanOrEqual(0);
    }

    const rolesOnly = listBackups({ backupRoot, targetPaths: [rolesPath] });
    expect(rolesOnly.length).toBe(2);
    expect(rolesOnly.every((record) => record.targetPath === realpathSync(rolesPath))).toBe(true);
    expect(rolesOnly.map((record) => record.id).sort()).toEqual(
      [a1.id, a2.id].sort(),
    );

    const modelsOnly = listBackups({ backupRoot, targetPaths: [modelsPath] });
    expect(modelsOnly.length).toBe(1);
    expect(modelsOnly[0]!.id).toBe(b1.id);

    expect(listBackups({ backupRoot, targetPaths: [] })).toEqual([]);
    expect(listBackups({ backupRoot })).toEqual(all);
    expect(listFilesRecursive(backupRoot)).toEqual(beforeFiles);
  });
});

describe("backups CLI list", () => {
  test("list defaults to core targets, --all includes installer backups, stays read-only, and validates args", () => {
    const emptyCore = makeCoreFixture();
    const empty = runConfig(["backups", "list", "--core", emptyCore]);
    expect(empty.status).toBe(0);
    expect(empty.stderr).toBe("");
    expect(JSON.parse(empty.stdout)).toEqual({
      backupRoot: stateBackupRoot(),
      backups: [],
    });
    expect(existsSync(stateBackupRoot())).toBe(false);

    const coreDir = makeCoreFixture();
    const rolesPath = path.join(coreDir, "roles.yaml");
    createBackup({
      targetPath: rolesPath,
      bytes: readFileSync(rolesPath),
      mode: statSync(rolesPath).mode & 0o7777,
    });

    const openDir = makeTempDir("alh-list-opencode-");
    const openConfigPath = path.join(openDir, "opencode.json");
    writeFileSync(openConfigPath, '{"default_agent":"gentle-orchestrator"}\n');
    const installed = installAlhOpenCodeConfig({
      configPath: openConfigPath,
      coreDir,
    });
    expect(installed.changed).toBe(true);
    expect(typeof installed.backupPath).toBe("string");

    const coreList = runConfig(["backups", "list", "--core", coreDir]);
    expect(coreList.status).toBe(0);
    expect(coreList.stderr).toBe("");
    const coreOutput = JSON.parse(coreList.stdout) as any;
    expect(coreOutput.backupRoot).toBe(stateBackupRoot());
    expect(coreOutput.backups.length).toBe(1);
    expect(coreOutput.backups[0].targetPath).toBe(realpathSync(rolesPath));
    expect(coreOutput.backups[0].backupPath.startsWith(`${stateBackupRoot()}${path.sep}`)).toBe(true);

    const beforeFiles = listFilesRecursive(stateBackupRoot());
    const allList = runConfig(["backups", "list", "--all"]);
    expect(allList.status).toBe(0);
    expect(allList.stderr).toBe("");
    const allOutput = JSON.parse(allList.stdout) as any;
    expect(allOutput.backups.length).toBe(2);
    const targets = allOutput.backups.map((record: any) => record.targetPath as string);
    expect(targets).toContain(realpathSync(rolesPath));
    expect(targets).toContain(realpathSync(openConfigPath));
    expect(targets).toEqual([...targets].sort());
    expect(listFilesRecursive(stateBackupRoot())).toEqual(beforeFiles);

    expectCliError(runConfig(["backups", "list", "--bogus"]), /unknown option/i);
    expectCliError(runConfig(["backups", "list", "extra"]), /argument|positional/i);
    expectCliError(runConfig(["backups", "list", "--core"]), /core|value/i);
    const missing = runConfig(["backups"]);
    expect(missing.status).toBe(2);
    expect(missing.stdout).toBe("");
    expect(missing.stderr).toContain("usage: alh <command> [options]");
  });
});

describe("backups restore core", () => {
  test("dry-run previews without writes, apply restores bytes and mode, creates external safety backup, and repeat is a no-op", () => {
    const coreDir = makeCoreFixture();
    const modelsPath = path.join(coreDir, "models.yaml");
    const originalBytes = readFileSync(modelsPath);
    chmodSync(modelsPath, 0o640);
    const originalMode = 0o640;

    const source = createBackup({
      targetPath: modelsPath,
      bytes: originalBytes,
      mode: originalMode,
    });

    const changed = setModel({
      coreDir,
      modelId: "opencode-go/deepseek-v4.1-flash",
      compaction: "p4-256k",
      backup: false,
    });
    expect(changed.changed).toBe(true);
    const modifiedBytes = readFileSync(modelsPath);
    chmodSync(modelsPath, 0o600);
    const stateFilesBefore = listFilesRecursive(stateBackupRoot());

    const dry = runConfig([
      "backups",
      "restore",
      source.id,
      "--core",
      coreDir,
      "--dry-run",
    ]);
    expect(dry.status).toBe(0);
    expect(dry.stderr).toBe("");
    const dryOutput = JSON.parse(dry.stdout) as any;
    expect(dryOutput.changed).toBe(true);
    expect(dryOutput.dryRun).toBe(true);
    expect(dryOutput.file).toBe(realpathSync(modelsPath));
    expect(dryOutput.restoredFrom).toEqual({
      id: source.id,
      backupPath: source.backupPath,
      targetPath: source.targetPath,
    });
    expect(dryOutput.diff).toContain("--- a/models.yaml\n+++ b/models.yaml\n");
    expect(dryOutput.diff).toMatch(/^-    compaction: p4-256k$/m);
    expect(dryOutput.diff).toMatch(/^\+    compaction:/m);
    expect(dryOutput.beforeSha256).toBe(sha256(modifiedBytes));
    expect(dryOutput.afterSha256).toBe(sha256(originalBytes));
    expect("backupPath" in dryOutput).toBe(false);
    expect(readFileSync(modelsPath).equals(modifiedBytes)).toBe(true);
    expect(listFilesRecursive(stateBackupRoot())).toEqual(stateFilesBefore);

    const applied = runConfig([
      "backups",
      "restore",
      source.id,
      "--core",
      coreDir,
    ]);
    expect(applied.status).toBe(0);
    expect(applied.stderr).toBe("");
    const appliedOutput = JSON.parse(applied.stdout) as any;
    expect(appliedOutput.changed).toBe(true);
    expect(appliedOutput.dryRun).toBe(false);
    expect(appliedOutput.file).toBe(realpathSync(modelsPath));
    expect(appliedOutput.diff).toBe(dryOutput.diff);
    expect(appliedOutput.beforeSha256).toBe(sha256(modifiedBytes));
    expect(appliedOutput.afterSha256).toBe(sha256(originalBytes));
    expect(appliedOutput.restoredFrom).toEqual(dryOutput.restoredFrom);
    expect(typeof appliedOutput.backupPath).toBe("string");
    expect(appliedOutput.backupPath).not.toBe(source.backupPath);
    expect(appliedOutput.backupPath.startsWith(`${stateBackupRoot()}${path.sep}`)).toBe(true);
    expect(existsSync(appliedOutput.backupPath)).toBe(true);
    expect(readFileSync(appliedOutput.backupPath).equals(modifiedBytes)).toBe(true);
    expect(statSync(appliedOutput.backupPath).mode & 0o7777).toBe(0o600);

    expect(readFileSync(modelsPath).equals(originalBytes)).toBe(true);
    expect(statSync(modelsPath).mode & 0o7777).toBe(0o600);
    expect(
      readdirSync(coreDir).filter(
        (name) => name.includes(".bak-pre-alh-") || name.includes(".tmp"),
      ),
    ).toEqual([]);

    const noop = runConfig([
      "backups",
      "restore",
      source.id,
      "--core",
      coreDir,
    ]);
    expect(noop.status).toBe(0);
    expect(noop.stderr).toBe("");
    const noopOutput = JSON.parse(noop.stdout) as any;
    expect(noopOutput.changed).toBe(false);
    expect(noopOutput.dryRun).toBe(false);
    expect(noopOutput.diff).toBe("");
    expect(noopOutput.beforeSha256).toBe(sha256(originalBytes));
    expect(noopOutput.afterSha256).toBe(noopOutput.beforeSha256);
    expect(noopOutput.restoredFrom).toEqual(dryOutput.restoredFrom);
    expect("backupPath" in noopOutput).toBe(false);
    expect(readFileSync(modelsPath).equals(originalBytes)).toBe(true);
    expect(
      listBackups({
        backupRoot: stateBackupRoot(),
        targetPaths: [modelsPath],
      }).length,
    ).toBe(2);
  });

  test("restore recreates a missing core target using the backup record mode", () => {
    const coreDir = makeCoreFixture();
    const modelsPath = path.join(coreDir, "models.yaml");
    const originalBytes = readFileSync(modelsPath);
    chmodSync(modelsPath, 0o640);
    const source = createBackup({
      targetPath: modelsPath,
      bytes: originalBytes,
      mode: 0o640,
    });
    unlinkSync(modelsPath);

    const dry = runConfig([
      "backups",
      "restore",
      source.id,
      "--core",
      coreDir,
      "--dry-run",
    ]);
    expect(dry.status).toBe(0);
    const dryOutput = JSON.parse(dry.stdout) as any;
    expect(dryOutput.changed).toBe(true);
    expect(dryOutput.dryRun).toBe(true);
    expect(dryOutput.diff).toContain("--- a/models.yaml\n+++ b/models.yaml\n");
    expect(existsSync(modelsPath)).toBe(false);

    const applied = runConfig([
      "backups",
      "restore",
      source.id,
      "--core",
      coreDir,
    ]);
    expect(applied.status).toBe(0);
    expect(applied.stderr).toBe("");
    const output = JSON.parse(applied.stdout) as any;
    expect(output.changed).toBe(true);
    expect("backupPath" in output).toBe(false);
    expect(readFileSync(modelsPath).equals(originalBytes)).toBe(true);
    expect(statSync(modelsPath).mode & 0o7777).toBe(0o640);
    expect(output.afterSha256).toBe(sha256(originalBytes));
  });

  test("restore --no-backup skips the safety backup and preserves current mode", () => {
    const coreDir = makeCoreFixture();
    const rolesPath = path.join(coreDir, "roles.yaml");
    const originalBytes = readFileSync(rolesPath);
    chmodSync(rolesPath, 0o644);
    const source = createBackup({
      targetPath: rolesPath,
      bytes: originalBytes,
      mode: 0o600,
    });
    writeFileSync(rolesPath, originalBytes.toString("utf8").replace("tier: lead", "tier: review"));
    chmodSync(rolesPath, 0o640);
    const modifiedBytes = readFileSync(rolesPath);
    const backupCountBefore = listBackups({
      backupRoot: stateBackupRoot(),
      targetPaths: [rolesPath],
    }).length;

    const applied = runConfig([
      "backups",
      "restore",
      source.id,
      "--core",
      coreDir,
      "--no-backup",
    ]);
    expect(applied.status).toBe(0);
    expect(applied.stderr).toBe("");
    const output = JSON.parse(applied.stdout) as any;
    expect(output.changed).toBe(true);
    expect("backupPath" in output).toBe(false);
    expect(readFileSync(rolesPath).equals(originalBytes)).toBe(true);
    expect(statSync(rolesPath).mode & 0o7777).toBe(0o640);
    expect(output.beforeSha256).toBe(sha256(modifiedBytes));
    expect(
      listBackups({
        backupRoot: stateBackupRoot(),
        targetPaths: [rolesPath],
      }).length,
    ).toBe(backupCountBefore);
  });

  test("restore rejects invalid YAML and semantically invalid core candidates before writes or safety backups", () => {
    const coreDir = makeCoreFixture();
    const modelsPath = path.join(coreDir, "models.yaml");
    const rolesPath = path.join(coreDir, "roles.yaml");
    const beforeModels = readFileSync(modelsPath);
    const beforeRoles = readFileSync(rolesPath);

    const invalidYaml = createBackup({
      targetPath: modelsPath,
      bytes: Buffer.from("models: [\n"),
      mode: 0o644,
    });
    const invalidYamlResult = runConfig([
      "backups",
      "restore",
      invalidYaml.id,
      "--core",
      coreDir,
    ]);
    expectCliError(invalidYamlResult, /validation|yaml/i);
    expect(readFileSync(modelsPath).equals(beforeModels)).toBe(true);
    expect(
      listBackups({
        backupRoot: stateBackupRoot(),
        targetPaths: [modelsPath],
      }).length,
    ).toBe(1);

    const invalidSemantics = createBackup({
      targetPath: rolesPath,
      bytes: Buffer.from(
        beforeRoles.toString("utf8").replace(
          "opencode-go/deepseek-v4.1-flash",
          "opencode-go/ghost-model",
        ),
      ),
      mode: 0o644,
    });
    const invalidSemanticsResult = runConfig([
      "backups",
      "restore",
      invalidSemantics.id,
      "--core",
      coreDir,
    ]);
    expectCliError(invalidSemanticsResult, /validation|unknown model/i);
    expect(readFileSync(rolesPath).equals(beforeRoles)).toBe(true);
    expect(
      listBackups({
        backupRoot: stateBackupRoot(),
        targetPaths: [rolesPath],
      }).length,
    ).toBe(1);
  });

  test("restore candidate validation accepts lock discovered models only with valid lock", () => {
    const coreDir = makeCoreFixture();
    const rolesPath = path.join(coreDir, "roles.yaml");
    const beforeRoles = readFileSync(rolesPath);
    const candidateBytes = Buffer.from(
      beforeRoles
        .toString("utf8")
        .replace(
          "model_ref: opencode-go/deepseek-v4.1-flash",
          "model_ref: opencode-go/future-model",
        ),
    );
    const candidate = createBackup({
      targetPath: rolesPath,
      bytes: candidateBytes,
      mode: 0o644,
    });

    const missing = runConfig([
      "backups",
      "restore",
      candidate.id,
      "--core",
      coreDir,
      "--dry-run",
    ]);
    expectCliError(missing, /validation|unknown model/i);
    expect(readFileSync(rolesPath).equals(beforeRoles)).toBe(true);

    writeFileSync(
      path.join(coreDir, "models.lock"),
      JSON.stringify({
        version: 1,
        providers: {
          "opencode-go": {
            status: "ok",
            source: "provider_catalog",
            fetched_at: new Date().toISOString(),
            models: [{ id: "future-model", display_name: "Future" }],
          },
        },
      }),
    );
    const valid = runConfig([
      "backups",
      "restore",
      candidate.id,
      "--core",
      coreDir,
      "--dry-run",
    ]);
    expect(valid.status).toBe(0);
    expect(valid.stderr).toBe("");
    const output = JSON.parse(valid.stdout) as any;
    expect(output.changed).toBe(true);
    expect(output.dryRun).toBe(true);
    expect(output.diff).toContain("+    model_ref: opencode-go/future-model");
    expect(readFileSync(rolesPath).equals(beforeRoles)).toBe(true);
  });

  test("restore rejects corrupt or truncated backups before mutation", () => {
    const coreDir = makeCoreFixture();
    const modelsPath = path.join(coreDir, "models.yaml");
    const beforeBytes = readFileSync(modelsPath);
    const source = createBackup({
      targetPath: modelsPath,
      bytes: beforeBytes,
      mode: 0o644,
    });
    const backupBytes = readFileSync(source.backupPath);
    writeFileSync(source.backupPath, backupBytes.subarray(0, 5));
    const stateFilesBefore = listFilesRecursive(stateBackupRoot());

    const result = runConfig([
      "backups",
      "restore",
      source.id,
      "--core",
      coreDir,
    ]);
    expectCliError(result, /mismatch|size|bytes|sha|corrupt/i);
    expect(readFileSync(modelsPath).equals(beforeBytes)).toBe(true);
    expect(listFilesRecursive(stateBackupRoot())).toEqual(stateFilesBefore);
  });

  test("restore rejects scope mismatches, traversal ids, and invalid CLI argument combinations", () => {
    const coreDir = makeCoreFixture();
    const modelsPath = path.join(coreDir, "models.yaml");
    const beforeBytes = readFileSync(modelsPath);
    const otherDir = makeTempDir("alh-restore-other-");
    const otherPath = path.join(otherDir, "models.yaml");
    writeFileSync(otherPath, beforeBytes);
    const outsideRecord = createBackup({
      targetPath: otherPath,
      bytes: beforeBytes,
      mode: 0o644,
    });

    expectCliError(
      runConfig(["backups", "restore", outsideRecord.id, "--core", coreDir]),
      /mismatch|scope|target/i,
    );
    expect(readFileSync(modelsPath).equals(beforeBytes)).toBe(true);

    const coreRecord = createBackup({
      targetPath: modelsPath,
      bytes: beforeBytes,
      mode: 0o644,
    });
    const configDir = makeTempDir("alh-restore-config-");
    const configPath = path.join(configDir, "opencode.json");
    writeFileSync(configPath, '{"default_agent":"gentle-orchestrator"}\n');
    expectCliError(
      runConfig([
        "backups",
        "restore",
        coreRecord.id,
        "--config",
        configPath,
      ]),
      /mismatch|scope|target/i,
    );
    expectCliError(
      runConfig(["backups", "restore", "../escape", "--core", coreDir]),
      /invalid backup id/i,
    );
    expectCliError(
      runConfig([
        "backups",
        "restore",
        coreRecord.id,
        "--core",
        coreDir,
        "--config",
        configPath,
      ]),
      /core.*config|cannot|combined/i,
    );
    expectCliError(runConfig(["backups", "restore", "--core", coreDir]), /missing|required|id/i);
    expectCliError(
      runConfig(["backups", "restore", coreRecord.id, "extra", "--core", coreDir]),
      /positional|argument|id/i,
    );
    expectCliError(
      runConfig(["backups", "restore", coreRecord.id, "--core", coreDir, "--bogus"]),
      /unknown option/i,
    );
    expect(readFileSync(modelsPath).equals(beforeBytes)).toBe(true);
  });

  test("library restoreBackup works with explicit coreDir and backupRoot", () => {
    const coreDir = makeCoreFixture();
    const modelsPath = path.join(coreDir, "models.yaml");
    const originalBytes = readFileSync(modelsPath);
    const explicitRoot = path.join(makeTempDir("alh-restore-library-"), "store");
    const record = createBackup({
      targetPath: modelsPath,
      bytes: originalBytes,
      mode: 0o644,
      backupRoot: explicitRoot,
    });
    const changed = setModel({
      coreDir,
      modelId: "opencode-go/deepseek-v4.1-flash",
      compaction: "p4-256k",
      backup: false,
    });
    expect(changed.changed).toBe(true);

    const result = restoreBackup({
      id: record.id,
      coreDir,
      backupRoot: explicitRoot,
    });
    expect(result.changed).toBe(true);
    expect(result.dryRun).toBe(false);
    expect(result.file).toBe(realpathSync(modelsPath));
    expect(result.afterSha256).toBe(sha256(originalBytes));
    expect(result.restoredFrom.id).toBe(record.id);
    expect(result.backupPath!.startsWith(`${explicitRoot}${path.sep}`)).toBe(true);
    expect(readFileSync(modelsPath).equals(originalBytes)).toBe(true);
  });
});

describe("backups restore OpenCode JSON config", () => {
  test("JSON dry-run and apply hide config values, preserve mode, and back up current bytes", () => {
    const dir = makeTempDir("alh-restore-json-");
    const configPath = path.join(dir, "opencode.json");
    const originalText =
      '{"default_agent":"gentle-orchestrator","providers":{"secret":{"apiKey":"super-secret-restore-token"}}}\n';
    const modifiedText =
      '{"default_agent":"gentle-orchestrator","providers":{"secret":{"apiKey":"new-secret-value"}}}\n';
    writeFileSync(configPath, originalText);
    chmodSync(configPath, 0o600);
    const originalBytes = Buffer.from(originalText);
    const source = createBackup({
      targetPath: configPath,
      bytes: originalBytes,
      mode: 0o600,
    });
    writeFileSync(configPath, modifiedText);
    chmodSync(configPath, 0o640);
    const modifiedBytes = Buffer.from(modifiedText);
    const stateFilesBefore = listFilesRecursive(stateBackupRoot());

    const dry = runConfig([
      "backups",
      "restore",
      source.id,
      "--config",
      configPath,
      "--dry-run",
    ]);
    expect(dry.status).toBe(0);
    expect(dry.stderr).toBe("");
    expect(dry.stdout).not.toContain("super-secret-restore-token");
    expect(dry.stdout).not.toContain("new-secret-value");
    expect(dry.stderr).not.toContain("super-secret-restore-token");
    expect(dry.stderr).not.toContain("new-secret-value");
    const dryOutput = JSON.parse(dry.stdout) as any;
    expect(dryOutput.changed).toBe(true);
    expect(dryOutput.dryRun).toBe(true);
    expect(dryOutput.file).toBe(realpathSync(configPath));
    expect(dryOutput.diff).toBe("");
    expect(dryOutput.beforeSha256).toBe(sha256(modifiedBytes));
    expect(dryOutput.afterSha256).toBe(sha256(originalBytes));
    expect(dryOutput.restoredFrom).toEqual({
      id: source.id,
      backupPath: source.backupPath,
      targetPath: source.targetPath,
    });
    expect("backupPath" in dryOutput).toBe(false);
    expect(readFileSync(configPath).equals(modifiedBytes)).toBe(true);
    expect(listFilesRecursive(stateBackupRoot())).toEqual(stateFilesBefore);

    const applied = runConfig([
      "backups",
      "restore",
      source.id,
      "--config",
      configPath,
    ]);
    expect(applied.status).toBe(0);
    expect(applied.stderr).toBe("");
    expect(applied.stdout).not.toContain("super-secret-restore-token");
    expect(applied.stdout).not.toContain("new-secret-value");
    expect(applied.stderr).not.toContain("super-secret-restore-token");
    expect(applied.stderr).not.toContain("new-secret-value");
    const appliedOutput = JSON.parse(applied.stdout) as any;
    expect(appliedOutput.changed).toBe(true);
    expect(appliedOutput.diff).toBe("");
    expect(appliedOutput.beforeSha256).toBe(sha256(modifiedBytes));
    expect(appliedOutput.afterSha256).toBe(sha256(originalBytes));
    expect(typeof appliedOutput.backupPath).toBe("string");
    expect(appliedOutput.backupPath.startsWith(`${stateBackupRoot()}${path.sep}`)).toBe(true);
    expect(readFileSync(appliedOutput.backupPath).equals(modifiedBytes)).toBe(true);
    expect(statSync(appliedOutput.backupPath).mode & 0o7777).toBe(0o640);
    expect(readFileSync(appliedOutput.backupPath, "utf8")).toContain("new-secret-value");
    expect(readFileSync(configPath).equals(originalBytes)).toBe(true);
    expect(statSync(configPath).mode & 0o7777).toBe(0o640);
    expect(
      listFilesRecursive(stateBackupRoot()).every(
        (file) => !file.endsWith(".json") || !readFileSync(file, "utf8").includes("super-secret-restore-token"),
      ),
    ).toBe(true);
    expect(
      readdirSync(dir).filter(
        (name) => name.includes(".bak-pre-alh-") || name.includes(".tmp"),
      ),
    ).toEqual([]);

    const noop = runConfig([
      "backups",
      "restore",
      source.id,
      "--config",
      configPath,
    ]);
    expect(noop.status).toBe(0);
    const noopOutput = JSON.parse(noop.stdout) as any;
    expect(noopOutput.changed).toBe(false);
    expect(noopOutput.diff).toBe("");
    expect("backupPath" in noopOutput).toBe(false);
  });

  test("JSONC backup created by install-open-code restores exact bytes via CLI", () => {
    const dir = makeTempDir("alh-restore-jsonc-");
    const configPath = path.join(dir, "opencode.json");
    const jsoncText = [
      "{",
      "  // Comments and trailing commas come from the original OpenCode file.",
      '  "default_agent": "gentle-orchestrator",',
      "  /* block comment */",
      '  "providers": {',
      '    "local": { "apiKey": "jsonc-secret-value", },',
      "  },",
      "}",
      "",
    ].join("\n");
    const jsoncBytes = Buffer.from(jsoncText);
    writeFileSync(configPath, jsoncBytes);
    chmodSync(configPath, 0o600);

    const coreDir = makeCoreFixture();
    const installed = installAlhOpenCodeConfig({
      configPath,
      coreDir,
    });
    expect(installed.changed).toBe(true);
    expect(typeof installed.backupPath).toBe("string");
    const records = listBackups({
      backupRoot: stateBackupRoot(),
      targetPaths: [configPath],
    });
    expect(records).toHaveLength(1);
    const source = records[0]!;
    expect(readFileSync(source.backupPath).equals(jsoncBytes)).toBe(true);
    expect(readFileSync(configPath, "utf8")).not.toContain("// Comments");

    const dry = runConfig([
      "backups",
      "restore",
      source.id,
      "--config",
      configPath,
      "--dry-run",
    ]);
    expect(dry.status).toBe(0);
    expect(dry.stderr).toBe("");
    expect(dry.stdout).not.toContain("jsonc-secret-value");
    expect(JSON.parse(dry.stdout).changed).toBe(true);
    expect(readFileSync(configPath, "utf8")).not.toContain("// Comments");

    const applied = runConfig([
      "backups",
      "restore",
      source.id,
      "--config",
      configPath,
    ]);
    expect(applied.status).toBe(0);
    expect(applied.stderr).toBe("");
    expect(applied.stdout).not.toContain("jsonc-secret-value");
    const output = JSON.parse(applied.stdout) as any;
    expect(output.changed).toBe(true);
    expect(output.afterSha256).toBe(source.sha256);
    expect(readFileSync(configPath).equals(jsoncBytes)).toBe(true);
    expect(statSync(configPath).mode & 0o7777).toBe(0o600);
    expect(
      readdirSync(dir).filter(
        (name) => name.includes(".bak-pre-alh-") || name.includes(".tmp"),
      ),
    ).toEqual([]);
  });

  test("JSON restore rejects non-object or invalid JSON backups without mutating the target", () => {
    const dir = makeTempDir("alh-restore-json-invalid-");
    const configPath = path.join(dir, "opencode.json");
    const currentText = '{"default_agent":"gentle-orchestrator"}\n';
    writeFileSync(configPath, currentText);
    const beforeBytes = readFileSync(configPath);

    for (const [index, candidate] of ["[]\n", "null\n", '"text"\n', "{broken\n"].entries()) {
      const source = createBackup({
        targetPath: configPath,
        bytes: Buffer.from(candidate),
        mode: 0o600,
      });
      const result = runConfig([
        "backups",
        "restore",
        source.id,
        "--config",
        configPath,
      ]);
      expectCliError(result, /object|json|validation/i);
      expect(readFileSync(configPath).equals(beforeBytes)).toBe(true);
      expect(
        listBackups({
          backupRoot: stateBackupRoot(),
          targetPaths: [configPath],
        }).length,
      ).toBe(index + 1);
    }
  });

  test("JSON restore resolves a symlinked config target without replacing the symlink", () => {
    const dir = makeTempDir("alh-restore-json-symlink-");
    const realDir = path.join(dir, "real");
    mkdirSync(realDir, { recursive: true });
    const realPath = path.join(realDir, "opencode.json");
    const linkPath = path.join(dir, "opencode.json");
    const originalBytes = Buffer.from('{"default_agent":"original"}\n');
    const modifiedBytes = Buffer.from('{"default_agent":"modified"}\n');
    writeFileSync(realPath, originalBytes);
    chmodSync(realPath, 0o600);
    symlinkSync(realPath, linkPath);
    const source = createBackup({
      targetPath: linkPath,
      bytes: originalBytes,
      mode: 0o600,
    });
    expect(source.targetPath).toBe(realpathSync(realPath));
    writeFileSync(realPath, modifiedBytes);
    chmodSync(realPath, 0o640);

    const result = runConfig([
      "backups",
      "restore",
      source.id,
      "--config",
      linkPath,
      "--no-backup",
    ]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(lstatSync(linkPath).isSymbolicLink()).toBe(true);
    expect(readlinkSync(linkPath)).toBe(realPath);
    expect(readFileSync(realPath).equals(originalBytes)).toBe(true);
    expect(statSync(realPath).mode & 0o7777).toBe(0o640);
    expect(
      readdirSync(realDir).filter(
        (name) => name.includes(".bak-pre-alh-") || name.includes(".tmp"),
      ),
    ).toEqual([]);
  });
});

describe("management atomic writes and backups", () => {
  test("management preserves exact target and backup mode and stores backups outside the repo", () => {
    const coreDir = makeCoreFixture();
    const modelsPath = path.join(coreDir, "models.yaml");
    const beforeBytes = readFileSync(modelsPath);
    chmodSync(modelsPath, 0o640);

    const result = setModel({
      coreDir,
      modelId: "opencode-go/deepseek-v4.1-flash",
      compaction: "p4-256k",
    });

    expect(result.changed).toBe(true);
    expect(typeof result.backupPath).toBe("string");
    expect(result.backupPath!.startsWith(`${stateBackupRoot()}${path.sep}`)).toBe(true);
    expect(readFileSync(result.backupPath!).equals(beforeBytes)).toBe(true);
    expect(statSync(result.backupPath!).mode & 0o7777).toBe(0o640);
    expect(statSync(modelsPath).mode & 0o7777).toBe(0o640);
    expect(
      readdirSync(coreDir).filter(
        (name) => name.includes(".bak-pre-alh-") || name.includes(".tmp"),
      ),
    ).toEqual([]);
  });

  test("management resolves a symlinked target without replacing the symlink", () => {
    const coreDir = makeCoreFixture();
    const realDir = makeTempDir("alh-management-symlink-real-");
    const realModels = path.join(realDir, "models.yaml");
    const modelsPath = path.join(coreDir, "models.yaml");
    const beforeBytes = readFileSync(modelsPath);
    writeFileSync(realModels, beforeBytes);
    chmodSync(realModels, 0o640);
    unlinkSync(modelsPath);
    symlinkSync(realModels, modelsPath);

    const result = setModel({
      coreDir,
      modelId: "opencode-go/deepseek-v4.1-flash",
      compaction: "p4-256k",
    });

    expect(result.changed).toBe(true);
    expect(lstatSync(modelsPath).isSymbolicLink()).toBe(true);
    expect(readlinkSync(modelsPath)).toBe(realModels);
    expect(readFileSync(modelsPath).equals(beforeBytes)).toBe(false);
    expect(statSync(realModels).mode & 0o7777).toBe(0o640);
    expect(typeof result.backupPath).toBe("string");
    expect(readFileSync(result.backupPath!).equals(beforeBytes)).toBe(true);
    const [backupRecord] = listBackups({
      backupRoot: stateBackupRoot(),
      targetPaths: [modelsPath],
    });
    expect(backupRecord).toBeDefined();
    expect(backupRecord!.targetPath).toBe(realpathSync(realModels));
    expect(statSync(backupRecord!.backupPath).mode & 0o7777).toBe(0o640);
    expect(
      readdirSync(coreDir).filter(
        (name) => name.includes(".bak-pre-alh-") || name.includes(".tmp"),
      ),
    ).toEqual([]);
    expect(
      readdirSync(realDir).filter(
        (name) => name.includes(".bak-pre-alh-") || name.includes(".tmp"),
      ),
    ).toEqual([]);
  });

  test("management does not modify the target when backup creation fails", () => {
    const coreDir = makeCoreFixture();
    const modelsPath = path.join(coreDir, "models.yaml");
    const beforeBytes = readFileSync(modelsPath);
    const blockerDir = makeTempDir("alh-management-backup-blocker-");
    const blockerFile = path.join(blockerDir, "not-a-directory");
    writeFileSync(blockerFile, "blocker\n");

    expect(() =>
      setModel({
        coreDir,
        modelId: "opencode-go/deepseek-v4.1-flash",
        compaction: "p4-256k",
        backupRoot: path.join(blockerFile, "backups"),
      }),
    ).toThrow();
    expect(readFileSync(modelsPath).equals(beforeBytes)).toBe(true);
    expect(
      readdirSync(coreDir).filter(
        (name) => name.includes(".bak-pre-alh-") || name.includes(".tmp"),
      ),
    ).toEqual([]);
  });

  test("management dry-run creates no backups in the isolated state root", () => {
    const coreDir = makeCoreFixture();
    const modelsPath = path.join(coreDir, "models.yaml");
    const beforeBytes = readFileSync(modelsPath);
    const result = setModel({
      coreDir,
      modelId: "opencode-go/deepseek-v4.1-flash",
      compaction: "p4-256k",
      dryRun: true,
    });
    expect(result.changed).toBe(true);
    expect(result.dryRun).toBe(true);
    expect("backupPath" in result).toBe(false);
    expect(readFileSync(modelsPath).equals(beforeBytes)).toBe(true);
    expect(listBackups({ backupRoot: stateBackupRoot() })).toEqual([]);
    expect(existsSync(stateBackupRoot())).toBe(false);
  });
});

describe("backups help text", () => {
  test("usage lists backups list and restore commands and flags", () => {
    const result = runCli(["--help"]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("config backups list");
    expect(result.stdout).toContain("config backups restore");
    expect(result.stdout).toContain("--all");
    expect(result.stdout).toContain("--dry-run");
    expect(result.stdout).toContain("--no-backup");
  });
});
