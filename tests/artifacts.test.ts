import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import {
  ArtifactCorruptError,
  ArtifactNotFoundError,
  ArtifactStore,
  artifactRef,
  parseArtifactRef,
  type ArtifactKind,
} from "../src/artifacts/store";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "harness-artifacts-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function bytesOf(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function sha256(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function storeAt(root = tempDir()): ArtifactStore {
  return ArtifactStore.open(root);
}

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
}

/** Every regular file under dir, recursively. */
function filesUnder(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...filesUnder(full));
    else files.push(full);
  }
  return files;
}

describe("public API", () => {
  test("exports the artifact store surface", () => {
    expect(typeof ArtifactStore.open).toBe("function");
    expect(typeof artifactRef).toBe("function");
    expect(typeof parseArtifactRef).toBe("function");
    expect(ArtifactNotFoundError.prototype).toBeInstanceOf(Error);
    expect(ArtifactCorruptError.prototype).toBeInstanceOf(Error);

    const store = storeAt();
    for (const method of ["putBytes", "putFile", "stat", "get", "has"] as const) {
      expect(typeof store[method]).toBe("function");
    }
  });
});

describe("putBytes", () => {
  test("writes blob and sidecar under artifacts/sha256/<first2>/<hex>", () => {
    const root = tempDir();
    const store = ArtifactStore.open(root);
    const bytes = bytesOf("hello artifacts\n");
    const hex = sha256(bytes);

    const stat = store.putBytes(bytes, {
      kind: "report",
      producer: "builder",
      media_type: "text/plain",
      run_id: "run-1",
      task_id: "task-0007",
    });

    const blob = path.join(root, "artifacts", "sha256", hex.slice(0, 2), hex);
    expect(stat).toEqual({
      version: 1,
      sha256: hex,
      bytes: bytes.byteLength,
      kind: "report",
      media_type: "text/plain",
      created_at: expect.any(String),
      producer: "builder",
      run_id: "run-1",
      task_id: "task-0007",
      path: blob,
      ref: `artifact://sha256/${hex}`,
    });
    expect(path.isAbsolute(stat.path)).toBe(true);
    expect(new Date(stat.created_at).toISOString()).toBe(stat.created_at);
    expect(readFileSync(blob)).toEqual(Buffer.from(bytes));

    const sidecar = readJson(`${blob}.json`);
    expect(sidecar).toEqual({
      version: 1,
      sha256: hex,
      bytes: bytes.byteLength,
      kind: "report",
      media_type: "text/plain",
      created_at: stat.created_at,
      producer: "builder",
      run_id: "run-1",
      task_id: "task-0007",
    });
  });

  test("defaults media_type to application/octet-stream", () => {
    const store = storeAt();
    const stat = store.putBytes(bytesOf("log line\n"), { kind: "log", producer: "runner" });

    expect(stat.media_type).toBe("application/octet-stream");
    expect(readJson(`${stat.path}.json`)).toEqual({
      version: 1,
      sha256: stat.sha256,
      bytes: stat.bytes,
      kind: "log",
      media_type: "application/octet-stream",
      created_at: stat.created_at,
      producer: "runner",
    });
  });

  test("dedupes identical bytes and keeps the first sidecar", () => {
    const root = tempDir();
    const firstStore = ArtifactStore.open(root);
    const secondStore = ArtifactStore.open(root);
    const bytes = bytesOf("same bytes\n");

    const first = firstStore.putBytes(bytes, {
      kind: "log",
      producer: "first",
      media_type: "text/plain",
      run_id: "run-a",
      task_id: "task-a",
    });
    const sidecarBefore = readFileSync(`${first.path}.json`, "utf8");

    const second = secondStore.putBytes(bytes, {
      kind: "report",
      producer: "second",
      media_type: "application/json",
    });

    expect(second.ref).toBe(first.ref);
    expect(second.sha256).toBe(first.sha256);
    expect(second.kind).toBe("log");
    expect(second.producer).toBe("first");
    expect(second.media_type).toBe("text/plain");
    expect(second.run_id).toBe("run-a");
    expect(second.task_id).toBe("task-a");
    expect(second.created_at).toBe(first.created_at);
    expect(readFileSync(`${first.path}.json`, "utf8")).toBe(sidecarBefore);

    const names = readdirSync(path.dirname(first.path)).sort();
    const base = path.basename(first.path);
    expect(names).toEqual([base, `${base}.json`].sort());
  });

  test("refuses to accept or overwrite a corrupted existing blob", () => {
    const store = storeAt();
    const bytes = bytesOf("keep me intact\n");
    const first = store.putBytes(bytes, { kind: "file", producer: "first" });
    const corruptBytes = Buffer.from("corrupted-content\n");
    writeFileSync(first.path, corruptBytes);

    expect(() =>
      store.putBytes(bytes, { kind: "file", producer: "second" }),
    ).toThrow(ArtifactCorruptError);
    expect(readFileSync(first.path).equals(corruptBytes)).toBe(true);
    expect(readJson(`${first.path}.json`)["producer"]).toBe("first");
  });

  test("rejects empty optional run_id and task_id metadata", () => {
    const store = storeAt();
    const cases: Array<{
      kind: "log";
      producer: string;
      run_id?: string;
      task_id?: string;
    }> = [
      { kind: "log", producer: "runner", run_id: "" },
      { kind: "log", producer: "runner", task_id: "" },
    ];
    for (const meta of cases) {
      expect(() => store.putBytes(bytesOf("bad metadata\n"), meta)).toThrow(
        /run_id|task_id|non-empty/i,
      );
    }
  });

  test("repairs a missing sidecar on put without rewriting the blob", () => {
    const store = storeAt();
    const bytes = bytesOf("repair me");
    const first = store.putBytes(bytes, { kind: "file", producer: "first" });
    const ino = statSync(first.path).ino;

    unlinkSync(`${first.path}.json`);
    expect(store.has(first.ref)).toBe(false);
    expect(() => store.stat(first.ref)).toThrow(ArtifactNotFoundError);

    const repaired = store.putBytes(bytes, { kind: "file", producer: "second" });

    expect(repaired.ref).toBe(first.ref);
    expect(repaired.producer).toBe("second");
    expect(statSync(first.path).ino).toBe(ino);
    expect(readJson(`${first.path}.json`)["producer"]).toBe("second");
    expect(store.has(first.ref)).toBe(true);
  });
});

describe("putFile", () => {
  test("produces the same ref as putBytes of the file content", () => {
    const store = storeAt();
    const file = path.join(tempDir(), "handoff.txt");
    const content = "diff --git a/x b/x\n+hello\n";
    writeFileSync(file, content);

    const fromFile = store.putFile(file, { kind: "diff", producer: "builder" });
    const fromBytes = store.putBytes(bytesOf(content), { kind: "diff", producer: "builder" });

    expect(fromFile.ref).toBe(artifactRef(sha256(content)));
    expect(fromFile.ref).toBe(fromBytes.ref);
    expect(Array.from(store.get(fromFile.ref))).toEqual(Array.from(bytesOf(content)));
  });
});

describe("get / stat / has", () => {
  test("get returns exact bytes and raises on missing or corrupt blobs", () => {
    const store = storeAt();
    const bytes = Uint8Array.from([0, 1, 2, 253, 254, 255]);
    const stat = store.putBytes(bytes, {
      kind: "screenshot",
      producer: "runner",
      media_type: "application/octet-stream",
    });

    expect(Array.from(store.get(stat.ref))).toEqual(Array.from(bytes));
    expect(store.has(stat.ref)).toBe(true);

    const missing = artifactRef("0".repeat(64));
    expect(() => store.get(missing)).toThrow(ArtifactNotFoundError);
    expect(() => store.stat(missing)).toThrow(ArtifactNotFoundError);
    expect(store.has(missing)).toBe(false);

    const corrupt = readFileSync(stat.path);
    corrupt[0] = corrupt[0]! ^ 0xff;
    writeFileSync(stat.path, corrupt);

    expect(() => store.get(stat.ref)).toThrow(ArtifactCorruptError);
  });

  test("stat rejects a tampered sidecar", () => {
    const store = storeAt();
    const stat = store.putBytes(bytesOf("tamper\n"), { kind: "evidence", producer: "runner" });
    const sidecar = readJson(`${stat.path}.json`);
    sidecar["version"] = 2;
    writeFileSync(`${stat.path}.json`, JSON.stringify(sidecar));

    expect(() => store.stat(stat.ref)).toThrow(ArtifactCorruptError);
  });

  test("get and stat reject a corrupt blob", () => {
    const store = storeAt();
    const stat = store.putBytes(bytesOf("integrity\n"), { kind: "report", producer: "runner" });
    const corrupted = readFileSync(stat.path);
    corrupted[0] = corrupted[0]! ^ 0xff;
    writeFileSync(stat.path, corrupted);

    expect(() => store.get(stat.ref)).toThrow(ArtifactCorruptError);
    expect(() => store.stat(stat.ref)).toThrow(ArtifactCorruptError);
  });

  test("stat rejects a truncated blob and a sidecar byte-count mismatch", () => {
    const store = storeAt();
    const bytes = bytesOf("truncate me\n");
    const stat = store.putBytes(bytes, { kind: "report", producer: "runner" });
    const original = readFileSync(stat.path);

    writeFileSync(stat.path, original.subarray(0, original.length - 1));
    expect(() => store.stat(stat.ref)).toThrow(ArtifactCorruptError);

    writeFileSync(stat.path, original);
    const sidecar = readJson(`${stat.path}.json`);
    sidecar["bytes"] = Number(sidecar["bytes"]) + 1;
    writeFileSync(`${stat.path}.json`, JSON.stringify(sidecar));
    expect(() => store.stat(stat.ref)).toThrow(ArtifactCorruptError);
  });

  test("stat rejects sidecars with empty optional ids or invalid created_at", () => {
    const store = storeAt();
    const stat = store.putBytes(bytesOf("sidecar validation\n"), {
      kind: "report",
      producer: "runner",
    });
    const sidecarPath = `${stat.path}.json`;
    const original = readJson(sidecarPath);
    const tampers: Array<Record<string, unknown>> = [
      { run_id: "" },
      { task_id: "" },
      { created_at: "" },
      { created_at: "not-a-timestamp" },
    ];
    for (const tamper of tampers) {
      writeFileSync(sidecarPath, JSON.stringify({ ...original, ...tamper }));
      expect(() => store.stat(stat.ref)).toThrow(ArtifactCorruptError);
    }
    writeFileSync(sidecarPath, JSON.stringify(original));
    expect(store.stat(stat.ref).created_at).toBe(stat.created_at);
  });

  test("has is false for malformed refs and missing sidecars", () => {
    const store = storeAt();
    const stat = store.putBytes(bytesOf("has\n"), { kind: "report", producer: "runner" });

    expect(store.has("artifact://sha256/not-hex")).toBe(false);
    unlinkSync(`${stat.path}.json`);
    expect(store.has(stat.ref)).toBe(false);
  });
});

describe("refs", () => {
  test("round-trips a valid ref", () => {
    const hex = sha256("ref");
    expect(artifactRef(hex)).toBe(`artifact://sha256/${hex}`);
    expect(parseArtifactRef(`artifact://sha256/${hex}`)).toBe(hex);
  });

  test("parseArtifactRef rejects malformed refs", () => {
    const hex = sha256("ref");
    const bad = [
      "",
      hex,
      "artifact://sha256/",
      `artifact://sha256/${hex.slice(1)}`,
      `artifact://sha256/${hex}0`,
      `artifact://sha256/${hex.toUpperCase()}`,
      `artifact://md5/${hex}`,
      `ARTIFACT://sha256/${hex}`,
      `artifact://sha256/${hex}/extra`,
      `artifact://sha256/../${hex}`,
      `artifact://sha256/${hex}/../../etc/passwd`,
      `artifact://sha256/%2e%2e%2f${hex}`,
      ` artifact://sha256/${hex}`,
      `artifact://sha256/${hex}\n`,
      `file://sha256/${hex}`,
    ];
    for (const ref of bad) {
      expect(() => parseArtifactRef(ref)).toThrow();
    }
    expect(() => parseArtifactRef(42 as unknown as string)).toThrow();
  });

  test("artifactRef rejects non-hex input", () => {
    const hex = sha256("ref");
    for (const value of [hex.toUpperCase(), hex.slice(1), `${hex}0`, "../../x", ""]) {
      expect(() => artifactRef(value)).toThrow();
    }
  });
});

describe("layout invariants", () => {
  test("different content yields different refs and no temp files remain", () => {
    const root = tempDir();
    const store = ArtifactStore.open(root);
    const a = store.putBytes(bytesOf("a\n"), { kind: "evidence", producer: "runner" });
    const b = store.putBytes(bytesOf("b\n"), { kind: "evidence", producer: "runner" });

    expect(a.ref).not.toBe(b.ref);
    expect(a.sha256).not.toBe(b.sha256);

    const files = filesUnder(root);
    expect(files.length).toBe(4);
    expect(files.filter((file) => file.endsWith(".json")).length).toBe(2);
    expect(files.some((file) => file.endsWith(".tmp"))).toBe(false);
  });
});

describe("ArtifactKind", () => {
  test("matches the common.v1.json artifact_ref enum", () => {
    type SchemaKind = "diff" | "file" | "report" | "log" | "screenshot" | "design" | "evidence";

    // Both directions are compile-time exhaustiveness checks: an extra union
    // member fails the first map, a missing member fails the second.
    const kindToSchema: { [K in ArtifactKind]: SchemaKind } = {
      diff: "diff",
      file: "file",
      report: "report",
      log: "log",
      screenshot: "screenshot",
      design: "design",
      evidence: "evidence",
    };
    const schemaToKind: { [K in SchemaKind]: ArtifactKind } = {
      diff: "diff",
      file: "file",
      report: "report",
      log: "log",
      screenshot: "screenshot",
      design: "design",
      evidence: "evidence",
    };

    const schemaFile = path.join(import.meta.dir, "..", "core", "schemas", "common.v1.json");
    const schema = JSON.parse(readFileSync(schemaFile, "utf8")) as {
      $defs: { artifact_ref: { properties: { kind: { enum: string[] } } } };
    };
    const schemaKinds = schema.$defs.artifact_ref.properties.kind.enum;

    expect(Object.keys(kindToSchema).sort()).toEqual([...schemaKinds].sort());
    expect(Object.keys(schemaToKind).sort()).toEqual([...schemaKinds].sort());

    const store = storeAt();
    for (const kind of schemaKinds) {
      const schemaKind = kind as ArtifactKind;
      const stat = store.putBytes(bytesOf(`kind:${kind}`), {
        kind: schemaKind,
        producer: "schema-test",
      });
      expect(stat.kind).toBe(schemaKind);
      expect(store.stat(stat.ref).kind).toBe(schemaKind);
    }
  });
});
