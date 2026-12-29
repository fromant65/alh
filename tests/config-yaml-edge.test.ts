import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { parse } from "yaml";
import { unifiedDiff } from "../src/config/diff";
import { setModel } from "../src/config/management";

const fixturesCore = path.join(import.meta.dir, "fixtures", "core");
const CONFIG_FILES = ["roles.yaml", "models.yaml", "providers.yaml", "profiles.yaml"] as const;

const tempDirs: string[] = [];
let originalStateHome: string | undefined;
let stateHome = "";

beforeEach(() => {
  originalStateHome = process.env.XDG_STATE_HOME;
  stateHome = mkdtempSync(path.join(tmpdir(), "alh-config-edge-state-"));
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

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "alh-config-edge-"));
  tempDirs.push(dir);
  return dir;
}

function withLineEndings(text: string, crlf: boolean): string {
  const normalized = text.replace(/\r\n/g, "\n");
  return crlf ? normalized.replace(/\n/g, "\r\n") : normalized;
}

function copyCoreFixture(options: { crlf?: boolean } = {}): string {
  const dir = makeTempDir();
  for (const file of CONFIG_FILES) {
    const raw = readFileSync(path.join(fixturesCore, file), "utf8");
    writeFileSync(path.join(dir, file), withLineEndings(raw, options.crlf === true), "utf8");
  }
  return dir;
}

function writeMinimalCore(
  modelsText: string,
  options: { crlf?: boolean } = {},
): string {
  const dir = makeTempDir();
  const crlf = options.crlf === true;
  const newline = crlf ? "\r\n" : "\n";
  const roles = [
    "version: 1",
    "status: draft",
    "roles:",
    "  - id: r1",
    "    tier: lead",
    "    active: true",
    "    model_ref: m1",
    "",
  ].join(newline);
  const providers = [
    "version: 1",
    "status: draft",
    "providers:",
    "  p1:",
    "    enabled: true",
    "    locality: local",
    "",
  ].join(newline);
  const profiles = [
    "version: 1",
    "active: deep",
    "profiles:",
    "  deep:",
    "    models:",
    "      r1: m1",
    "  batch:",
    "    models:",
    "      r1: m1",
    "  multi-session:",
    "    models:",
    "      r1: m1",
    "",
  ].join(newline);
  writeFileSync(path.join(dir, "roles.yaml"), roles, "utf8");
  writeFileSync(path.join(dir, "providers.yaml"), providers, "utf8");
  writeFileSync(path.join(dir, "profiles.yaml"), profiles, "utf8");
  writeFileSync(
    path.join(dir, "models.yaml"),
    withLineEndings(modelsText, crlf),
    "utf8",
  );
  return dir;
}

function assertCrlfOnly(text: string): void {
  expect(text).toContain("\r\n");
  const withoutCrlf = text.replace(/\r\n/g, "");
  expect(withoutCrlf).not.toContain("\n");
  expect(withoutCrlf).not.toContain("\r");
}

describe("surgical YAML edits on sequence mappings", () => {
  test("missing compaction and fallbacks become sibling keys in the same sequence mapping", () => {
    const dir = writeMinimalCore(`version: 1
status: draft
models:
  # registry comment
  - id: m1
    provider: p1
    # keep this comment
    status: available
  - id: m2
    provider: p1
    status: available
  - id: m3
    provider: p1
    status: available
`);
    const modelsPath = path.join(dir, "models.yaml");
    const beforeText = readFileSync(modelsPath, "utf8");

    const result = setModel({
      coreDir: dir,
      modelId: "m1",
      compaction: "1m",
      fallbacks: ["m2", "m3"],
    });
    expect(result.changed).toBe(true);

    const afterText = readFileSync(modelsPath, "utf8");
    const updated = parse(afterText) as any;
    expect(updated.models.map((entry: any) => entry.id)).toEqual([
      "m1",
      "m2",
      "m3",
    ]);
    expect(updated.models[0]).toMatchObject({
      id: "m1",
      provider: "p1",
      status: "available",
      compaction: "1m",
    });
    expect(updated.models[0].fallbacks).toEqual(["m2", "m3"]);

    const commentLinesBefore = beforeText
      .split("\n")
      .filter((line) => line.trimStart().startsWith("#"));
    const commentLinesAfter = afterText
      .split("\n")
      .filter((line) => line.trimStart().startsWith("#"));
    expect(commentLinesAfter).toEqual(commentLinesBefore);
  });

  test("replacing fallbacks preserves following comment and key indentation", () => {
    const dir = writeMinimalCore(`version: 1
status: draft
models:
  - id: m1
    provider: p1
    fallbacks:
      - m2 # item comment
      # keep this comment
    status: available
  - id: m2
    provider: p1
    status: available
  - id: m3
    provider: p1
    status: available
`);

    const result = setModel({
      coreDir: dir,
      modelId: "m1",
      fallbacks: ["m3"],
    });
    expect(result.changed).toBe(true);

    const afterText = readFileSync(path.join(dir, "models.yaml"), "utf8");
    const updated = parse(afterText) as any;
    expect(updated.models.map((entry: any) => entry.id)).toEqual([
      "m1",
      "m2",
      "m3",
    ]);
    expect(updated.models[0].fallbacks).toEqual(["m3"]);
    expect(updated.models[0].status).toBe("available");

    const lines = afterText.split("\n");
    const commentIndex = lines.indexOf("      # keep this comment");
    expect(commentIndex).toBeGreaterThan(0);
    expect(lines[commentIndex - 2]).toBe("    fallbacks:");
    expect(lines[commentIndex - 1]).toBe("      - m3");
    expect(lines[commentIndex + 1]).toBe("    status: available");
  });

  test("replacing a block fallback list with zero items writes valid [] and preserves comments", () => {
    const dir = writeMinimalCore(`version: 1
status: draft
models:
  - id: m1
    provider: p1
    fallbacks:
      - m2 # item comment
      # keep this comment
    status: available
  - id: m2
    provider: p1
    status: available
`);

    const result = setModel({
      coreDir: dir,
      modelId: "m1",
      fallbacks: [],
    });
    expect(result.changed).toBe(true);

    const afterText = readFileSync(path.join(dir, "models.yaml"), "utf8");
    const updated = parse(afterText) as any;
    expect(Array.isArray(updated.models[0].fallbacks)).toBe(true);
    expect(updated.models[0].fallbacks).toEqual([]);
    expect(updated.models[0].status).toBe("available");
    const lines = afterText.split("\n");
    const commentIndex = lines.indexOf("      # keep this comment");
    expect(commentIndex).toBeGreaterThan(0);
    expect(lines[commentIndex - 1]).toBe("    fallbacks: []");
    expect(lines[commentIndex + 1]).toBe("    status: available");
  });

  test("clearing an inline fallback list writes valid [] and keeps comments", () => {
    const dir = writeMinimalCore(`version: 1
status: draft
models:
  - id: m1
    provider: p1
    fallbacks: [m2] # inline comment
    status: available
  - id: m2
    provider: p1
    status: available
`);

    const result = setModel({
      coreDir: dir,
      modelId: "m1",
      fallbacks: [],
    });
    expect(result.changed).toBe(true);

    const afterText = readFileSync(path.join(dir, "models.yaml"), "utf8");
    const updated = parse(afterText) as any;
    expect(Array.isArray(updated.models[0].fallbacks)).toBe(true);
    expect(updated.models[0].fallbacks).toEqual([]);
    expect(updated.models[0].status).toBe("available");
    expect(afterText).toMatch(/^    fallbacks: \[\] # inline comment$/m);
  });

  test("inserting empty fallbacks on a model without the field writes valid []", () => {
    const dir = writeMinimalCore(`version: 1
status: draft
models:
  - id: m1
    provider: p1
    status: available
  - id: m2
    provider: p1
    status: available
`);

    const result = setModel({
      coreDir: dir,
      modelId: "m1",
      fallbacks: [],
    });
    expect(result.changed).toBe(true);

    const afterText = readFileSync(path.join(dir, "models.yaml"), "utf8");
    const updated = parse(afterText) as any;
    expect(Array.isArray(updated.models[0].fallbacks)).toBe(true);
    expect(updated.models[0].fallbacks).toEqual([]);
    expect(updated.models[0].status).toBe("available");
    expect(afterText).toMatch(/^    fallbacks: \[\]$/m);
  });

  test("replacing a null scalar emits valid YAML with separated value", () => {
    const dir = writeMinimalCore(`version: 1
status: draft
models:
  - id: m1
    provider: p1
    compaction:
    status: available
  - id: m2
    provider: p1
    status: available
`);

    const result = setModel({
      coreDir: dir,
      modelId: "m1",
      compaction: "1m",
    });
    expect(result.changed).toBe(true);

    const afterText = readFileSync(path.join(dir, "models.yaml"), "utf8");
    const updated = parse(afterText) as any;
    expect(updated.models[0].compaction).toBe("1m");
    expect(updated.models[0].status).toBe("available");
    expect(afterText).toMatch(/^    compaction:\s+["']?1m["']?\s*$/m);
    expect(afterText).not.toContain("compaction:1m");
  });

  test("replacing a null scalar before a trailing comment keeps the comment", () => {
    const dir = writeMinimalCore(`version: 1
status: draft
models:
  - id: m1
    provider: p1
    compaction: # keep this comment
    status: available
  - id: m2
    provider: p1
    status: available
`);

    const result = setModel({
      coreDir: dir,
      modelId: "m1",
      compaction: "1m",
    });
    expect(result.changed).toBe(true);

    const afterText = readFileSync(path.join(dir, "models.yaml"), "utf8");
    const updated = parse(afterText) as any;
    expect(updated.models[0].compaction).toBe("1m");
    expect(afterText).toMatch(
      /^    compaction:\s+["']?1m["']?\s+# keep this comment$/m,
    );
    expect(afterText).not.toContain("1m# keep this comment");
  });
});

describe("surgical YAML edits and diffs preserve newline style", () => {
  test("setModel preserves CRLF on replacement and leaves no raw CR in the diff", () => {
    const dir = copyCoreFixture({ crlf: true });
    const modelsPath = path.join(dir, "models.yaml");
    const beforeText = readFileSync(modelsPath, "utf8");
    expect(beforeText).toContain("\r\n");

    const result = setModel({
      coreDir: dir,
      modelId: "opencode-go/deepseek-v4.1-flash",
      compaction: "p4-256k",
      fallbacks: ["strata/strata-qwen4-1m"],
      backup: false,
    });
    expect(result.changed).toBe(true);
    expect(result.diff).not.toContain("\r");
    expect(result.diff).toContain("+    compaction: p4-256k\n");

    const afterText = readFileSync(modelsPath, "utf8");
    assertCrlfOnly(afterText);
    expect(afterText.endsWith("\r\n")).toBe(true);
    expect(afterText.endsWith("\r\n\r\n")).toBe(false);
    const updated = parse(afterText) as any;
    const model = updated.models.find(
      (entry: any) => entry.id === "opencode-go/deepseek-v4.1-flash",
    );
    expect(model.compaction).toBe("p4-256k");
    expect(model.fallbacks).toEqual(["strata/strata-qwen4-1m"]);
  });

  test("setModel preserves CRLF when inserting missing fields", () => {
    const dir = writeMinimalCore(
      `version: 1
status: draft
models:
  - id: m1
    provider: p1
    status: available
  - id: m2
    provider: p1
    status: available
`,
      { crlf: true },
    );

    const result = setModel({
      coreDir: dir,
      modelId: "m1",
      compaction: "1m",
      fallbacks: ["m2"],
      backup: false,
    });
    expect(result.changed).toBe(true);
    expect(result.diff).not.toContain("\r");

    const afterText = readFileSync(path.join(dir, "models.yaml"), "utf8");
    assertCrlfOnly(afterText);
    const updated = parse(afterText) as any;
    expect(updated.models.map((entry: any) => entry.id)).toEqual(["m1", "m2"]);
    expect(updated.models[0]).toMatchObject({
      id: "m1",
      provider: "p1",
      status: "available",
      compaction: "1m",
    });
    expect(updated.models[0].fallbacks).toEqual(["m2"]);
  });

  test("pure LF files keep LF", () => {
    const dir = copyCoreFixture();
    const modelsPath = path.join(dir, "models.yaml");

    const result = setModel({
      coreDir: dir,
      modelId: "opencode-go/deepseek-v4.1-flash",
      compaction: "p4-256k",
      fallbacks: ["strata/strata-qwen4-1m"],
      backup: false,
    });
    expect(result.changed).toBe(true);
    expect(result.diff).not.toContain("\r");

    const afterText = readFileSync(modelsPath, "utf8");
    expect(afterText).toContain("\n");
    expect(afterText).not.toContain("\r");
    const updated = parse(afterText) as any;
    const model = updated.models.find(
      (entry: any) => entry.id === "opencode-go/deepseek-v4.1-flash",
    );
    expect(model.compaction).toBe("p4-256k");
    expect(model.fallbacks).toEqual(["strata/strata-qwen4-1m"]);
  });

  test("unifiedDiff normalizes CRLF input and emits no raw carriage returns", () => {
    const diff = unifiedDiff(
      "a: 1\r\nb: 2\r\nc: 3\r\n",
      "a: 1\r\nb: 9\r\nc: 3\r\n",
      "models.yaml",
    );
    expect(diff).not.toContain("\r");
    expect(diff).toBe(
      [
        "--- a/models.yaml",
        "+++ b/models.yaml",
        "@@ -1,3 +1,3 @@",
        " a: 1",
        "-b: 2",
        "+b: 9",
        " c: 3",
        "",
      ].join("\n"),
    );
  });
});
