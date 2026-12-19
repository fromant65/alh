import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { environmentHash, runGate } from "../src/gate/run";
import { gitTreeHash, testFilesHash } from "../src/gate/tree";
import * as treeModule from "../src/gate/tree";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "alh-gate-env-"));
  tempDirs.push(dir);
  return dir;
}

function tempRepo(): string {
  const dir = tempDir();
  git(dir, "init", "-q");
  return dir;
}

function writeFile(dir: string, rel: string, content: string): string {
  const file = path.join(dir, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function sha256(text: string | Uint8Array): string {
  return createHash("sha256").update(text).digest("hex");
}

function lockfilesHash(worktree: string, treeHash: string): string {
  const fn = (treeModule as Record<string, unknown>)["lockfilesHash"];
  if (typeof fn !== "function") throw new Error("lockfilesHash helper is not exported");
  return (fn as (worktree: string, treeHash: string) => string)(worktree, treeHash);
}

function withPathPrefix<T>(dir: string, fn: () => T): T {
  const previous = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${previous ?? ""}`;
  try {
    return fn();
  } finally {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
  }
}

function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T): T {
  const previous: Record<string, string | undefined> = {};
  for (const key of Object.keys(vars)) previous[key] = process.env[key];
  for (const [key, value] of Object.entries(vars)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return fn();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function writeExecutable(dir: string, name: string, body: string): string {
  const file = path.join(dir, name);
  writeFileSync(file, body);
  chmodSync(file, 0o755);
  return file;
}

function gateOptions(repo: string, command: string[]) {
  const outDir = tempDir();
  return {
    worktree: repo,
    command,
    commandId: "env.test",
    logPath: path.join(outDir, "logs", "gate.log"),
    sealPath: path.join(outDir, "seals", "gate.json"),
  };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("multi-language testFilesHash", () => {
  test("matches common test layouts and suffixes in canonical form", () => {
    const repo = tempRepo();
    const testFiles = [
      "tests/unit/a.ts",
      "test/b.js",
      "__tests__/c.tsx",
      "spec/d.rb",
      "packages/m/tests/e.ts",
      "src/foo.test.ts",
      "src/foo.test.tsx",
      "src/foo.test.js",
      "src/foo.test.jsx",
      "src/foo.test.mjs",
      "src/foo.test.cjs",
      "src/foo.spec.ts",
      "src/foo.spec.tsx",
      "src/foo.spec.js",
      "src/foo.spec.jsx",
      "src/foo.spec.mjs",
      "src/foo.spec.cjs",
      "go/foo_test.go",
      "py/test_foo.py",
      "py/foo_test.py",
      "rust/foo_test.rs",
      "rust/test_foo.rs",
      "java/FooTest.java",
      "java/FooTests.java",
      "ruby/foo_test.rb",
      "ruby/foo_spec.rb",
    ];
    const nonTestFiles = [
      "src/app.ts",
      "src/contest.ts",
      "src/foo.test.txt",
      "src/test.ts",
      "go/foo.go",
      "py/foo.py",
      "rust/foo.rs",
      "java/Foo.java",
      "ruby/foo.rb",
      "docs/tests.md",
    ];
    for (const file of [...testFiles, ...nonTestFiles]) {
      writeFile(repo, file, `content of ${file}\n`);
    }
    const tree = gitTreeHash(repo);
    const blob = (file: string) => git(repo, "rev-parse", `${tree}:${file}`);
    const sorted = [...testFiles].sort();
    const expected = sha256(
      sorted.map((file) => `${file}\0${blob(file)}\n`).join(""),
    );

    expect(testFilesHash(repo, tree)).toBe(expected);
  });

  test("ignores non-test changes and follows additions in nested test directories", () => {
    const repo = tempRepo();
    writeFile(repo, "src/app.py", "print('app')\n");
    writeFile(repo, "pkg/__tests__/one.test.jsx", "one\n");
    const first = testFilesHash(repo, gitTreeHash(repo));

    writeFile(repo, "src/app.py", "print('changed')\n");
    expect(testFilesHash(repo, gitTreeHash(repo))).toBe(first);

    writeFile(repo, "pkg/spec/two.spec.rb", "two\n");
    expect(testFilesHash(repo, gitTreeHash(repo))).not.toBe(first);
  });
});

describe("lockfile hashing", () => {
  const LOCKFILES = [
    "bun.lock",
    "bun.lockb",
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "go.sum",
    "Cargo.lock",
    "uv.lock",
    "poetry.lock",
    "Pipfile.lock",
    "Gemfile.lock",
    "composer.lock",
    "deno.lock",
    "packages.lock.json",
    "mix.lock",
  ];

  test("hashes all present known lockfiles at root and nested paths, sorted by path", () => {
    const repo = tempRepo();
    writeFile(repo, "go.mod", "module example.com/lockfiles\n");
    const paths: Record<string, string> = {};
    LOCKFILES.forEach((name, index) => {
      const rel = index % 2 === 0 ? name : `packages/p${index}/${name}`;
      paths[name] = rel;
      writeFile(repo, rel, `v1 for ${name}\n`);
    });

    const emptyRepo = tempRepo();
    writeFile(emptyRepo, "src/app.go", "package app\n");
    expect(lockfilesHash(emptyRepo, gitTreeHash(emptyRepo))).toBe(sha256(""));

    const first = lockfilesHash(repo, gitTreeHash(repo));
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(first).not.toBe(sha256(""));
    expect(lockfilesHash(repo, gitTreeHash(repo))).toBe(first);

    let previous = first;
    for (const name of LOCKFILES) {
      writeFile(repo, paths[name]!, `v2 for ${name}\n`);
      const next = lockfilesHash(repo, gitTreeHash(repo));
      expect(next).not.toBe(previous);
      previous = next;
    }

    writeFile(repo, "src/app.go", "package app\n// non-lockfile change\n");
    expect(lockfilesHash(repo, gitTreeHash(repo))).toBe(previous);
  });

  test("environmentHash changes with lockfile contents but stays stable otherwise", () => {
    const repo = tempRepo();
    writeFile(repo, "src/app.ts", "export const x = 1;\n");
    const before = environmentHash(repo, gitTreeHash(repo));

    writeFile(repo, "Cargo.lock", "version = 1\n");
    writeFile(repo, "nested/Pipfile.lock", "lock 1\n");
    const withLocks = environmentHash(repo, gitTreeHash(repo));
    expect(withLocks).not.toBe(before);

    writeFile(repo, "nested/Pipfile.lock", "lock 2\n");
    const changedLock = environmentHash(repo, gitTreeHash(repo));
    expect(changedLock).not.toBe(withLocks);

    writeFile(repo, "src/app.ts", "export const x = 2;\n");
    expect(environmentHash(repo, gitTreeHash(repo))).toBe(changedLock);
  });
});

describe("toolchain version hashing", () => {
  test("always includes Bun and Git and reflects detected stack version changes", () => {
    const repo = tempRepo();
    writeFile(repo, "go.mod", "module example.com/multi\n");
    writeFile(repo, "main.go", "package main\n");
    writeFile(repo, "Cargo.toml", "[package]\nname = \"m\"\n");
    writeFile(repo, "src/lib.rs", "pub fn f() {}\n");
    writeFile(repo, "pyproject.toml", "[project]\nname = \"m\"\n");
    writeFile(repo, "script.py", "print('m')\n");
    writeFile(repo, "package.json", "{\"name\":\"m\"}\n");
    writeFile(repo, "web/index.ts", "export const x = 1;\n");
    writeFile(repo, "pom.xml", "<project/>\n");
    writeFile(repo, "src/Main.java", "class Main {}\n");
    const tree = gitTreeHash(repo);
    const binDir = tempDir();
    const fake = (name: string, output: string) =>
      writeExecutable(binDir, name, `#!/bin/sh\necho ${JSON.stringify(output)}\n`);
    fake("go", "go version fake-go-1");
    fake("rustc", "rustc fake-rustc-1");
    fake("python3", "Python fake-python-1");
    fake("node", "v0.0.0-fake-node-1");
    fake("java", "openjdk fake-java-1");

    let previous = withPathPrefix(binDir, () => environmentHash(repo, tree));
    expect(previous).toMatch(/^[0-9a-f]{64}$/);

    for (const [name, output] of [
      ["go", "go version fake-go-2"],
      ["rustc", "rustc fake-rustc-2"],
      ["python3", "Python fake-python-2"],
      ["node", "v0.0.0-fake-node-2"],
      ["java", "openjdk fake-java-2"],
    ] as const) {
      fake(name, output);
      const next = withPathPrefix(binDir, () => environmentHash(repo, tree));
      expect(next).not.toBe(previous);
      previous = next;
    }

    const stable = withPathPrefix(binDir, () => environmentHash(repo, tree));
    expect(stable).toBe(previous);
  });

  test("handles missing toolchain executables deterministically without crashing", () => {
    const repo = tempRepo();
    writeFile(repo, "go.mod", "module example.com/missing\n");
    writeFile(repo, "main.go", "package main\n");
    const tree = gitTreeHash(repo);
    const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    const binDir = tempDir();
    writeExecutable(binDir, "git", `#!/bin/sh\nexec ${JSON.stringify(realGit)} "$@"\n`);

    const previousPath = process.env.PATH;
    process.env.PATH = binDir;
    try {
      const first = environmentHash(repo, tree);
      const second = environmentHash(repo, tree);
      expect(first).toMatch(/^[0-9a-f]{64}$/);
      expect(second).toBe(first);

      writeExecutable(binDir, "go", "#!/bin/sh\necho 'go version fake-go-now-present'\n");
      const present = environmentHash(repo, tree);
      expect(present).not.toBe(first);
    } finally {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
    }
  });

  test("environmentHash includes named env values deterministically", () => {
    const repo = tempRepo();
    writeFile(repo, "src/app.txt", "app\n");
    const tree = gitTreeHash(repo);

    withEnv({ ALH_ENV_A: "one", ALH_ENV_B: "two", TZ: "UTC" }, () => {
      const none = environmentHash(repo, tree, []);
      const onlyA = environmentHash(repo, tree, ["ALH_ENV_A"]);
      const reordered = environmentHash(repo, tree, ["ALH_ENV_B", "ALH_ENV_A"]);
      const sorted = environmentHash(repo, tree, ["ALH_ENV_A", "ALH_ENV_B"]);
      expect(none).not.toBe(onlyA);
      expect(reordered).toBe(sorted);
      expect(sorted).not.toBe(onlyA);
      expect(environmentHash(repo, tree, ["ALH_ENV_A"])).toBe(onlyA);
    });
  });
});

describe("runGate environment filtering", () => {
  test("passes only base, curated, and explicitly allowed env names and hashes values", () => {
    const repo = tempRepo();
    writeFile(repo, "src/app.ts", "app\n");

    const run = (
      command: string[],
      env: Record<string, string | undefined>,
      allowEnv?: string[],
    ) => {
      const options = gateOptions(repo, command);
      return withEnv(env, () =>
        runGate({ ...options, ...(allowEnv === undefined ? {} : { allowEnv }) }),
      );
    };

    const baseEnv = {
      ALH_TEST_SECRET_TOKEN: "super-secret-value-123",
      ALH_TEST_UNLISTED: "unlisted-value",
      ALH_TEST_ALLOWED: "allowed-value",
      PIP_INDEX_URL: "https://user:pass@example.invalid/simple",
      GOPROXY: "https://proxy.invalid",
      NPM_CONFIG_TOKEN: "npm-token-value",
      ALH_GATE_ENV_ALLOW: undefined,
      TZ: "UTC",
      GOPATH: "/tmp/alh-fake-gopath",
    };
    const checkCommand = [
      "sh",
      "-c",
      [
        'test -z "$ALH_TEST_SECRET_TOKEN"',
        'test -z "$ALH_TEST_UNLISTED"',
        'test -z "$PIP_INDEX_URL"',
        'test -z "$GOPROXY"',
        'test -z "$NPM_CONFIG_TOKEN"',
        'test -z "$ALH_GATE_ENV_ALLOW"',
        'test "$ALH_TEST_ALLOWED" = "allowed-value"',
        'test "$TZ" = "UTC"',
        'test "$GOPATH" = "/tmp/alh-fake-gopath"',
        'test -n "$PATH"',
      ].join(" && "),
    ];

    const first = run(checkCommand, baseEnv, ["ALH_TEST_ALLOWED", "ALH_TEST_ALLOWED"]);
    expect(first.outcome).toBe("pass");
    expect(first.reason).toBeUndefined();
    if (first.seal === null || first.seal.version !== 2) {
      throw new Error("expected a v2 seal");
    }
    const serializedSeal = JSON.stringify(first.seal);
    expect(serializedSeal).not.toContain("super-secret-value-123");
    expect(serializedSeal).not.toContain("unlisted-value");
    expect(first.seal.env_allow).toEqual([...first.seal.env_allow].sort());
    expect(new Set(first.seal.env_allow).size).toBe(first.seal.env_allow.length);
    expect(first.seal.env_allow).toContain("PATH");
    expect(first.seal.env_allow).toContain("TZ");
    expect(first.seal.env_allow).toContain("GOPATH");
    expect(first.seal.env_allow).toContain("ALH_TEST_ALLOWED");
    expect(first.seal.env_allow).not.toContain("ALH_TEST_SECRET_TOKEN");
    expect(first.seal.env_allow).not.toContain("ALH_TEST_UNLISTED");
    expect(first.seal.env_allow).not.toContain("PIP_INDEX_URL");
    expect(first.seal.env_allow).not.toContain("GOPROXY");
    expect(first.seal.env_allow).not.toContain("NPM_CONFIG_TOKEN");
    expect(first.seal.env_allow).not.toContain("ALH_GATE_ENV_ALLOW");

    const sameValues = run(["sh", "-c", "true"], baseEnv, ["ALH_TEST_ALLOWED"]);
    expect(sameValues.outcome).toBe("pass");
    if (sameValues.seal?.version !== 2) throw new Error("expected v2 seal");
    expect(sameValues.seal.env_hash).toBe(first.seal.env_hash);

    const changedUnlisted = run(
      ["sh", "-c", "true"],
      { ...baseEnv, ALH_TEST_SECRET_TOKEN: "different-secret-value" },
      ["ALH_TEST_ALLOWED"],
    );
    if (changedUnlisted.seal?.version !== 2) throw new Error("expected v2 seal");
    expect(changedUnlisted.seal.env_hash).toBe(first.seal.env_hash);

    const changedAllowed = run(
      ["sh", "-c", "true"],
      { ...baseEnv, ALH_TEST_ALLOWED: "changed-value" },
      ["ALH_TEST_ALLOWED"],
    );
    if (changedAllowed.seal?.version !== 2) throw new Error("expected v2 seal");
    expect(changedAllowed.seal.env_hash).not.toBe(first.seal.env_hash);
    expect(changedAllowed.seal.env_allow).toEqual(first.seal.env_allow);
  });

  test("ALH_GATE_ENV_ALLOW allows names in library entry point without leaking itself", () => {
    const repo = tempRepo();
    writeFile(repo, "src/app.ts", "app\n");
    const options = gateOptions(repo, [
      "sh",
      "-c",
      [
        'test "$ALH_FROM_ENV_ALLOW" = "env-allowed-value"',
        'test -z "$ALH_NOT_ALLOWED"',
        'test -z "$ALH_GATE_ENV_ALLOW"',
      ].join(" && "),
    ]);
    const result = withEnv(
      {
        ALH_GATE_ENV_ALLOW: "ALH_FROM_ENV_ALLOW",
        ALH_FROM_ENV_ALLOW: "env-allowed-value",
        ALH_NOT_ALLOWED: "nope",
      },
      () => runGate(options),
    );
    expect(result.outcome).toBe("pass");
    if (result.seal === null || result.seal.version !== 2) throw new Error("expected v2");
    expect(result.seal.env_allow).toContain("ALH_FROM_ENV_ALLOW");
    expect(result.seal.env_allow).not.toContain("ALH_NOT_ALLOWED");
    expect(result.seal.env_allow).not.toContain("ALH_GATE_ENV_ALLOW");
  });

  test("rejects invalid allowlist names before pinning or running the command", () => {
    const repo = tempRepo();
    writeFile(repo, "src/app.ts", "app\n");
    const outDir = tempDir();
    const marker = path.join(outDir, "marker");
    const command = ["sh", "-c", `touch ${JSON.stringify(marker)}`];

    const invalidInput = gateOptions(repo, command);
    expect(() =>
      withEnv({ ALH_GATE_ENV_ALLOW: undefined }, () =>
        runGate({ ...invalidInput, allowEnv: ["BAD-NAME"] }),
      ),
    ).toThrow(/invalid environment variable name/i);
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(invalidInput.sealPath)).toBe(false);
    expect(git(repo, "for-each-ref", "--format=%(refname)", "refs/alh/gates")).toBe("");

    const invalidEnv = gateOptions(repo, command);
    expect(() =>
      withEnv({ ALH_GATE_ENV_ALLOW: "1BAD" }, () => runGate(invalidEnv)),
    ).toThrow(/invalid environment variable name/i);
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(invalidEnv.sealPath)).toBe(false);
    expect(git(repo, "for-each-ref", "--format=%(refname)", "refs/alh/gates")).toBe("");

    const emptyEnv = gateOptions(repo, command);
    expect(() =>
      withEnv({ ALH_GATE_ENV_ALLOW: "GOOD_NAME,BAD-NAME" }, () => runGate(emptyEnv)),
    ).toThrow(/invalid environment variable name/i);
    expect(existsSync(marker)).toBe(false);
  });
});
