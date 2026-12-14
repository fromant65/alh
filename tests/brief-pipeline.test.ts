import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { BaselineError, runBaseline } from "../src/brief/baseline";
import {
  BRIEF_KEY_ORDER,
  BriefInvalidError,
  orderBrief,
  renderBrief,
} from "../src/brief/render";
import { environmentHash } from "../src/gate/run";

const VALID_BRIEF_PATH = path.resolve(
  import.meta.dir,
  "..",
  "core",
  "examples",
  "builder-brief.valid.json",
);

const tempDirs: string[] = [];

function tempDir(prefix = "harness-brief-pipeline-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function tempRepo(): { dir: string; head: string } {
  const dir = tempDir("harness-baseline-repo-");
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "baseline-test@test.invalid");
  git(dir, "config", "user.name", "baseline-test");
  writeFileSync(path.join(dir, "tracked.txt"), "base\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  const head = git(dir, "rev-parse", "HEAD");
  return { dir, head };
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function validBrief(): Record<string, unknown> {
  return JSON.parse(readFileSync(VALID_BRIEF_PATH, "utf8")) as Record<string, unknown>;
}

function catchError(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected function to throw");
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("brief renderer", () => {
  test("A1 BRIEF_KEY_ORDER matches the contract order", () => {
    expect(BRIEF_KEY_ORDER).toEqual([
      "brief_version",
      "task_id",
      "run_id",
      "role",
      "phase",
      "goal",
      "acceptance_criteria",
      "constraints",
      "allowed_paths",
      "spec_ref",
      "artifacts",
      "worktree",
      "base_commit",
      "temp_dir",
      "commands",
      "requires",
      "known_base_failures",
      "risk",
      "profile",
      "constraint_epoch",
      "attempt",
      "model_resolution",
      "permission_profile",
      "expected_output",
    ]);
  });

  test("A2 renders the valid builder brief in fixed key order and validates", () => {
    const rendered = renderBrief(validBrief());

    expect(rendered.brief.brief_version).toBe("1.1");
    expect(Object.keys(rendered.brief)).toEqual([
      "brief_version",
      "task_id",
      "run_id",
      "role",
      "phase",
      "goal",
      "acceptance_criteria",
      "constraints",
      "allowed_paths",
      "spec_ref",
      "worktree",
      "base_commit",
      "temp_dir",
      "commands",
      "requires",
      "known_base_failures",
      "risk",
      "profile",
      "constraint_epoch",
      "attempt",
      "model_resolution",
      "permission_profile",
      "expected_output",
      "context",
      "created_at",
      "non_goals",
      "scope",
    ]);
    expect(rendered.json).toBe(JSON.stringify(rendered.brief));
  });

  test("A3 two renders of the same draft are byte-identical", () => {
    const first = renderBrief(validBrief());
    const second = renderBrief(validBrief());

    expect(second.json).toBe(first.json);
    expect(second.brief).toEqual(first.brief);
  });

  test("A1 adds brief_version when absent and keeps remaining keys alphabetical", () => {
    const draft = validBrief();
    delete draft.brief_version;

    const ordered = orderBrief(draft);
    expect(ordered.brief_version).toBe("1.1");
    expect(Object.keys(ordered)[0]).toBe("brief_version");
    expect(Object.keys(ordered).slice(-4)).toEqual(["context", "created_at", "non_goals", "scope"]);
    expect("brief_version" in draft).toBe(false);

    const rendered = renderBrief(draft);
    expect(rendered.brief.brief_version).toBe("1.1");
  });

  test("A1 sorts unknown keys alphabetically after the fixed order", () => {
    const ordered = orderBrief({ zeta: 1, alpha: 2, goal: "g", task_id: "T-1" });
    expect(Object.keys(ordered)).toEqual(["brief_version", "task_id", "goal", "alpha", "zeta"]);
  });

  test("A2 a draft missing worktree raises BriefInvalidError", () => {
    const draft = validBrief();
    delete draft.worktree;

    const error = catchError(() => renderBrief(draft));
    expect(error).toBeInstanceOf(BriefInvalidError);
    const invalid = error as BriefInvalidError;
    expect(invalid.errors.length).toBeGreaterThan(0);
    expect(invalid.errors.some((entry) => entry.includes("worktree"))).toBe(true);
    expect(invalid.errors.every((entry) => entry.includes(": "))).toBe(true);
  });

  test("A2 a draft with an unknown extra property raises BriefInvalidError", () => {
    const draft = validBrief();
    draft.unexpected_field = true;

    const error = catchError(() => renderBrief(draft));
    expect(error).toBeInstanceOf(BriefInvalidError);
    const invalid = error as BriefInvalidError;
    expect(invalid.errors.length).toBeGreaterThan(0);
    expect(invalid.errors.some((entry) => entry.includes("additional properties"))).toBe(true);
  });
});

describe("baseline gate", () => {
  test("A4-A6 pass runs the gate, caches, and reuses the cached result", () => {
    const { dir, head } = tempRepo();
    const store = tempDir("harness-baseline-store-");
    const command = ["sh", "-c", "true"];
    const input = {
      worktree: dir,
      baseCommit: head,
      command,
      commandId: "test.unit",
      storeRoot: store,
    };

    const first = runBaseline(input);
    const envHashValue = environmentHash(dir);
    const key = sha256(
      JSON.stringify({
        base_commit: head,
        command_id: "test.unit",
        command,
        env_hash: envHashValue,
      }),
    );
    const cachePath = path.join(store, "baseline", `${key}.json`);

    expect(first).toMatchObject({
      version: 1,
      base_commit: head,
      command_id: "test.unit",
      command: "sh -c true",
      env_hash: envHashValue,
      result: "pass",
      failures: [],
      log_path: path.join(store, "baseline", `${key}.log`),
      seal_path: path.join(store, "baseline", `${key}.seal.json`),
    });
    expect(Number.isNaN(Date.parse(first.created_at))).toBe(false);
    expect(existsSync(cachePath)).toBe(true);
    expect(JSON.parse(readFileSync(cachePath, "utf8")) as unknown).toEqual(first);

    const second = runBaseline(input);
    expect(second).toEqual(first);
  });

  test("A5-A6 fail records one failure and the cached call does not re-execute", () => {
    const { dir, head } = tempRepo();
    const store = tempDir("harness-baseline-store-");
    const counter = path.join(tempDir(), "counter.txt");
    const command = ["sh", "-c", `printf x >> ${JSON.stringify(counter)}; exit 1`];
    const input = {
      worktree: dir,
      baseCommit: head,
      command,
      commandId: "test.unit",
      storeRoot: store,
    };

    const first = runBaseline(input);
    expect(first.result).toBe("fail");
    expect(first.failures).toEqual([
      { command: command.join(" "), note: "baseline gate failed" },
    ]);
    expect(readFileSync(counter, "utf8")).toBe("x");

    const second = runBaseline(input);
    expect(second).toEqual(first);
    expect(readFileSync(counter, "utf8")).toBe("x");
  });

  test("A5 invalid result is not cached", () => {
    const { dir, head } = tempRepo();
    const store = tempDir("harness-baseline-store-");
    const command = ["sh", "-c", "echo x >> tracked.txt; exit 0"];
    const input = {
      worktree: dir,
      baseCommit: head,
      command,
      commandId: "test.unit",
      storeRoot: store,
    };
    const envHashValue = environmentHash(dir);
    const key = sha256(
      JSON.stringify({
        base_commit: head,
        command_id: "test.unit",
        command,
        env_hash: envHashValue,
      }),
    );

    const result = runBaseline(input);
    expect(result.result).toBe("invalid");
    expect(result.failures).toEqual([]);
    expect(result.command).toBe("sh -c echo x >> tracked.txt; exit 0");
    expect(existsSync(path.join(store, "baseline", `${key}.json`))).toBe(false);
  });

  test("A4 wrong baseCommit throws BaselineError before running the command", () => {
    const { dir, head } = tempRepo();
    const store = tempDir("harness-baseline-store-");
    const marker = path.join(tempDir(), "marker.txt");
    const command = ["sh", "-c", `printf x >> ${JSON.stringify(marker)}`];
    const wrongCommit = head === "0".repeat(head.length) ? "1".repeat(head.length) : "0".repeat(head.length);

    expect(() =>
      runBaseline({
        worktree: dir,
        baseCommit: wrongCommit,
        command,
        commandId: "test.unit",
        storeRoot: store,
      }),
    ).toThrow(BaselineError);
    expect(existsSync(marker)).toBe(false);
  });
});
