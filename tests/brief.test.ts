import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import {
  ArtifactCorruptError,
  ArtifactNotFoundError,
  ArtifactStore,
  artifactRef,
} from "../src/artifacts/store";
import { persistSpec, readSpec } from "../src/brief/spec";
import {
  missingVerbatim,
  normalizeForVerbatim,
  type VerbatimItem,
} from "../src/brief/verbatim";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "harness-brief-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function storeAt(root = tempDir()): ArtifactStore {
  return ArtifactStore.open(root);
}

describe("persistSpec / readSpec", () => {
  test("A1 roundtrips the exact text with report metadata", () => {
    const store = storeAt();
    const text = "# Task\n\nKeep this exactly: retry, then stop.\n";

    const stat = persistSpec(store, text, { runId: "run-1", taskId: "task-0014" });

    expect(stat.kind).toBe("report");
    expect(stat.media_type).toBe("text/markdown");
    expect(stat.producer).toBe("driver");
    expect(stat.run_id).toBe("run-1");
    expect(stat.task_id).toBe("task-0014");
    expect(readSpec(store, stat.ref)).toBe(text);
  });

  test("A1 omits task_id when not provided", () => {
    const store = storeAt();
    const stat = persistSpec(store, "plain spec", { runId: "run-2" });

    expect(stat.run_id).toBe("run-2");
    expect(stat.task_id).toBeUndefined();
    expect("task_id" in stat).toBe(false);
    expect(readSpec(store, stat.ref)).toBe("plain spec");
  });

  test("readSpec propagates missing and corrupt store errors", () => {
    const store = storeAt();
    const stat = persistSpec(store, "spec body", { runId: "run-1" });

    const missing = artifactRef("0".repeat(64));
    expect(() => readSpec(store, missing)).toThrow(ArtifactNotFoundError);

    const bytes = readFileSync(stat.path);
    bytes[0] = bytes[0]! ^ 0xff;
    writeFileSync(stat.path, bytes);
    expect(() => readSpec(store, stat.ref)).toThrow(ArtifactCorruptError);
  });

  test("A6 two persists of identical text return the same ref", () => {
    const store = storeAt();
    const text = "same spec text\n";

    const first = persistSpec(store, text, { runId: "run-1" });
    const second = persistSpec(store, text, { runId: "run-2" });

    expect(second.ref).toBe(first.ref);
  });
});

describe("normalizeForVerbatim", () => {
  test("A2 collapses spaces, tabs, newlines and NBSP; preserves case and punctuation", () => {
    const input = "  Retry\tfailed\njobs\u00a0\u00a0up to  3 times — then STOP!  ";
    expect(normalizeForVerbatim(input)).toBe("Retry failed jobs up to 3 times — then STOP!");
  });

  test("A2 trims leading and trailing whitespace and handles empty text", () => {
    expect(normalizeForVerbatim("\n\t \u00a0 ")).toBe("");
    expect(normalizeForVerbatim("")).toBe("");
  });
});

describe("missingVerbatim", () => {
  const items: VerbatimItem[] = [
    { id: "c1", text: "Retry failed jobs up to 3 times." },
    { id: "c2", text: "Do not modify tests." },
  ];

  test("A3 returns [] when every item appears with different line wrapping", () => {
    const spec = [
      "# Spec",
      "",
      "Retry failed",
      "  jobs   up to\t3 times.",
      "",
      "Do not",
      "modify tests.",
    ].join("\n");

    expect(missingVerbatim(items, spec)).toEqual([]);
  });

  test("A3 normalizes item whitespace and matches across NBSP", () => {
    const wrappedItems: VerbatimItem[] = [
      { id: "x", text: "Retry   failed\njobs" },
      { id: "y", text: "up to 3\u00a0times" },
    ];
    expect(missingVerbatim(wrappedItems, "Retry failed jobs up to 3 times.")).toEqual([]);
  });

  test("A3 empty item list returns []", () => {
    expect(missingVerbatim([], "anything")).toEqual([]);
  });

  test("A4 reports wording changes, case changes, and empty item text", () => {
    const spec = "Retry failed jobs up to 3 times. Do not modify tests.";
    const changed: VerbatimItem[] = [
      { id: "wording", text: "Retry failed tasks up to 3 times." },
      { id: "case", text: "Do not modify Tests." },
      { id: "empty", text: "" },
      { id: "blank", text: " \t\n\u00a0 " },
    ];

    expect(missingVerbatim(changed, spec)).toEqual(["wording", "case", "empty", "blank"]);
  });

  test("A4 case-sensitive: Retry vs retry is a miss", () => {
    expect(missingVerbatim([{ id: "a", text: "Retry" }], "retry")).toEqual(["a"]);
    expect(missingVerbatim([{ id: "a", text: "retry" }], "Retry")).toEqual(["a"]);
  });

  test("A5 duplicate ids are returned as given and input order is preserved", () => {
    const spec = "Present requirement stays here.";
    const mixed: VerbatimItem[] = [
      { id: "a", text: "missing one" },
      { id: "b", text: "Present requirement" },
      { id: "a", text: "missing two" },
      { id: "c", text: "also missing" },
      { id: "b", text: "Present requirement stays here." },
    ];

    expect(missingVerbatim(mixed, spec)).toEqual(["a", "a", "c"]);
  });
});
