import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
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
import { PassThrough } from "node:stream";
import { parse, stringify } from "yaml";
import { listBackups } from "../src/config/backups";
import type { RefreshModelsResult } from "../src/config/model-discovery";
import {
  createConfigTui,
  parseInputChunk,
  runConfigTui,
  stripAnsi,
} from "../src/config/tui";

const root = path.resolve(import.meta.dir, "..");
const fixturesCore = path.join(import.meta.dir, "fixtures", "core");
const cliScript = path.join(root, "src", "cli.ts");
const CONFIG_FILES = ["roles.yaml", "models.yaml", "providers.yaml", "profiles.yaml"] as const;

const tempDirs: string[] = [];
let originalStateHome: string | undefined;
let stateHome = "";

beforeEach(() => {
  originalStateHome = process.env.XDG_STATE_HOME;
  stateHome = mkdtempSync(path.join(tmpdir(), "alh-config-tui-state-"));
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
  const dir = mkdtempSync(path.join(tmpdir(), "alh-config-tui-"));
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

function writeLockFile(dir: string, lock: unknown): void {
  writeFileSync(
    path.join(dir, "models.lock"),
    `${JSON.stringify(lock, null, 2)}\n`,
  );
}

function freshIso(): string {
  return new Date().toISOString();
}

interface MergedLockOptions {
  generatedAt?: string;
  fetchedAt?: string;
  opencodeStatus?: string;
  opencodeError?: string;
  opencodeErrors?: string[];
  deepseekStatus?: string;
  deepseekError?: string;
  deepseekErrors?: string[];
  llamaStatus?: string;
  llamaError?: string;
}

function makeMergedLock(options: MergedLockOptions = {}): any {
  const now = options.generatedAt ?? freshIso();
  const fetched = options.fetchedAt ?? now;
  const opencodeStatus = options.opencodeStatus ?? "ok";
  const opencode: Record<string, unknown> = {
    status: opencodeStatus,
    source: "provider_catalog",
    last_attempt_at: fetched,
    models: [
      {
        id: "opencode-go/deepseek-v4.1-flash",
        display_name: "DeepSeek V4.1 Flash",
        status: "available",
        source: "provider_catalog",
      },
      {
        id: "opencode-go/deepseek-v4-mini",
        provider_model_id: "deepseek-v4-mini",
        display_name: "DeepSeek V4 Mini",
        status: "available",
        source: "provider_catalog",
        capabilities: {
          tools: true,
          json: true,
          source: "provider_catalog",
        },
        limits: {
          context: 128000,
          output: 8192,
          source: "provider_catalog",
        },
        cost: {
          known: true,
          currency: "USD",
          input_per_mtok: 0.05,
          output_per_mtok: 0.2,
          source: "provider_catalog",
        },
        runtime: { status: "available" },
      },
    ],
  };
  if (opencodeStatus === "ok") opencode["fetched_at"] = fetched;
  if (options.opencodeError !== undefined) {
    opencode["error"] = options.opencodeError;
  }
  if (options.opencodeErrors !== undefined) {
    opencode["errors"] = options.opencodeErrors;
  }
  const strata = {
    status: "ok",
    source: "provider_catalog",
    fetched_at: fetched,
    last_attempt_at: fetched,
    models: [],
    observations: {
      "strata-qwen4-1m": { runtime: { status: "loaded" } },
    },
  };
  const llamaStatus = options.llamaStatus ?? "error";
  const llama: Record<string, unknown> = {
    status: llamaStatus,
    last_attempt_at: fetched,
    models: [],
  };
  if (llamaStatus === "error") {
    const message = options.llamaError ?? "connection refused";
    llama["error"] = message;
    llama["errors"] = [message];
  } else {
    llama["source"] = "provider_catalog";
    llama["fetched_at"] = fetched;
  }
  const deepseekStatus = options.deepseekStatus ?? "skipped";
  const deepseek: Record<string, unknown> = {
    status: deepseekStatus,
    models: [],
  };
  if (deepseekStatus === "error") {
    deepseek["models"] = [{ id: "deepseek-chat", source: "provider_catalog" }];
    deepseek["error"] = options.deepseekError ?? "auth_failed";
    deepseek["errors"] = options.deepseekErrors ?? [
      options.deepseekError ?? "auth_failed",
    ];
  } else {
    if (options.deepseekError !== undefined) {
      deepseek["error"] = options.deepseekError;
    }
    if (options.deepseekErrors !== undefined) {
      deepseek["errors"] = options.deepseekErrors;
    }
  }
  return {
    version: 1,
    generated_at: now,
    providers: {
      "opencode-go": opencode,
      strata,
      llama,
      deepseek,
    },
  };
}

function makeRefreshResult(
  dir: string,
  providers: Record<string, any>,
  overrides: Partial<RefreshModelsResult> = {},
): RefreshModelsResult {
  const counts = {
    providers: Object.keys(providers).length,
    ok: 0,
    partial: 0,
    error: 0,
    skipped: 0,
    models: 0,
    errors: 0,
  };
  for (const provider of Object.values(providers)) {
    if (provider.status === "ok") counts.ok += 1;
    else if (provider.status === "partial") counts.partial += 1;
    else if (provider.status === "error") counts.error += 1;
    else if (provider.status === "skipped") counts.skipped += 1;
    counts.models +=
      typeof provider.model_count === "number" ? provider.model_count : 0;
    const errors = Array.isArray(provider.errors)
      ? provider.errors
      : typeof provider.error === "string" && provider.error.length > 0
        ? [provider.error]
        : [];
    counts.errors += errors.length;
  }
  return {
    ok: counts.error === 0 && counts.partial === 0 && counts.errors === 0,
    coreDir: dir,
    lockPath: path.join(dir, "models.lock"),
    changed: true,
    dryRun: false,
    generatedAt: freshIso(),
    providers,
    counts,
    ...overrides,
  };
}

async function flushAsync(): Promise<void> {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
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

function renderApp(
  app: ReturnType<typeof createConfigTui>,
  columns = 100,
  rows = 30,
): string {
  return stripAnsi(app.render({ columns, rows }));
}

function press(
  app: ReturnType<typeof createConfigTui>,
  key: string,
  columns = 100,
  rows = 30,
): string {
  app.handleKey(key);
  return renderApp(app, columns, rows);
}

function pressRepeated(
  app: ReturnType<typeof createConfigTui>,
  key: string,
  count: number,
  columns = 100,
  rows = 30,
): string {
  for (let index = 0; index < count; index += 1) {
    app.handleKey(key);
  }
  return renderApp(app, columns, rows);
}

function selectedLine(view: string): string {
  return view.split("\n").find((line) => line.startsWith("> ")) ?? "";
}

function runCli(args: readonly string[]) {
  return spawnSync(process.execPath, [cliScript, ...args], {
    cwd: root,
    encoding: "utf8",
  });
}

function resetHomeSelection(app: ReturnType<typeof createConfigTui>): void {
  for (let index = 0; index < 5; index += 1) {
    app.handleKey("UP");
  }
}

function openRoles(app: ReturnType<typeof createConfigTui>): string {
  resetHomeSelection(app);
  app.handleKey("ENTER");
  return renderApp(app);
}

function openModels(app: ReturnType<typeof createConfigTui>): string {
  resetHomeSelection(app);
  app.handleKey("DOWN");
  app.handleKey("ENTER");
  return renderApp(app);
}

function openProfiles(app: ReturnType<typeof createConfigTui>): string {
  resetHomeSelection(app);
  app.handleKey("DOWN");
  app.handleKey("DOWN");
  app.handleKey("ENTER");
  return renderApp(app);
}

function openProviders(app: ReturnType<typeof createConfigTui>): string {
  resetHomeSelection(app);
  app.handleKey("DOWN");
  app.handleKey("DOWN");
  app.handleKey("DOWN");
  app.handleKey("ENTER");
  return renderApp(app);
}

function openValidate(app: ReturnType<typeof createConfigTui>): string {
  resetHomeSelection(app);
  app.handleKey("DOWN");
  app.handleKey("DOWN");
  app.handleKey("DOWN");
  app.handleKey("DOWN");
  app.handleKey("ENTER");
  return renderApp(app);
}

describe("config TUI input parser", () => {
  test("parses special keys, arrows, escape, Ctrl-C, and multiple keys in one chunk", () => {
    expect(
      parseInputChunk("\x1b[A\x1b[B\r\x7f\x08\x1b\x03"),
    ).toEqual([
      "UP",
      "DOWN",
      "ENTER",
      "BACKSPACE",
      "BACKSPACE",
      "ESCAPE",
      "CTRL_C",
    ]);
    expect(parseInputChunk("ab\r\x1b[Bj")).toEqual([
      "char:a",
      "char:b",
      "ENTER",
      "DOWN",
      "char:j",
    ]);
  });

  test("parses printable UTF-8 text from strings and Buffers", () => {
    expect(parseInputChunk(Buffer.from("añ€😀", "utf8"))).toEqual([
      "char:a",
      "char:ñ",
      "char:€",
      "char:😀",
    ]);
  });

  test("ignores unknown CSI sequences and incomplete escapes without leaking bytes", () => {
    expect(parseInputChunk("\x1b[5~\x1b[Z\x1b[?25habc")).toEqual([
      "char:a",
      "char:b",
      "char:c",
    ]);
    expect(parseInputChunk("\x1b[")).toEqual([]);
    expect(parseInputChunk("\x1bOA\x1bOB")).toEqual(["UP", "DOWN"]);
  });
});

describe("config TUI home and navigation", () => {
  test("home renders title, core dir, menu counts, validation ok, and highlights selection", () => {
    const dir = makeCoreFixture();
    const app = createConfigTui({ coreDir: dir });
    const raw = app.render({ columns: 100, rows: 30 });
    const view = stripAnsi(raw);

    expect(view).toContain("alh config");
    expect(view).toContain(dir);
    expect(view).toContain("Roles (10)");
    expect(view).toContain("Models (6)");
    expect(view).toContain("Profiles (3)");
    expect(view).toContain("Providers (4)");
    expect(view).toContain("Validate");
    expect(view).toContain("Validation: ok (0 findings)");
    expect(raw).toMatch(/\x1b\[[0-9;]*7m/);
    expect(selectedLine(view)).toContain("Roles (10)");
    expect(app.shouldExit()).toBe(false);
  });

  test("arrow and j/k navigation changes selection, Enter opens screens, and Esc returns", () => {
    const dir = makeCoreFixture();
    const app = createConfigTui({ coreDir: dir });

    let view = press(app, "DOWN");
    expect(selectedLine(view)).toContain("Models (6)");
    view = press(app, "char:j");
    expect(selectedLine(view)).toContain("Profiles (3)");
    view = press(app, "char:k");
    expect(selectedLine(view)).toContain("Models (6)");
    view = press(app, "UP");
    expect(selectedLine(view)).toContain("Roles (10)");

    view = press(app, "ENTER");
    expect(view).toContain("alh config > Roles");
    expect(view).toContain("Active profile: deep");
    expect(view).toContain("orchestrator");
    expect(view).toContain("tier=lead");
    expect(view).toContain("active=true");
    expect(view).toContain(
      "effective_model=opencode-go/deepseek-v4.1-flash",
    );
    expect(view).toContain("Servicio de decisión stateless");
    expect(view).not.toContain("ENTER edit");
    view = press(app, "ESCAPE");
    expect(view).toContain("Roles (10)");

    view = openModels(app);
    expect(view).toContain("opencode-go/deepseek-v4.1-flash");
    expect(view).toContain("provider=opencode-go");
    expect(view).toContain("llama/muse-glimmer-1.5");
    expect(view).toMatch(/llama\/muse-glimmer-1\.5\s+\[override\]\s+provider=llama\s+locality=local\s+compaction=unprofiled/);
    expect(view).toContain("fallbacks=0 []");
    view = press(app, "ESCAPE");
    expect(view).toContain("Models (6)");

    view = openProviders(app);
    expect(view).toContain("deepseek");
    expect(view).toContain("locality=cloud");
    expect(view).toContain("data_class=external");
    expect(view).toContain("status=unverified");
    expect(view).toMatch(/llama\s+enabled=true\s+locality=local\s+data_class=internal/);
  });

  test("q and Ctrl-C request exit from home and lists", () => {
    const dir = makeCoreFixture();

    const quitHome = createConfigTui({ coreDir: dir });
    quitHome.handleKey("char:q");
    expect(quitHome.shouldExit()).toBe(true);

    const ctrlHome = createConfigTui({ coreDir: dir });
    ctrlHome.handleKey("CTRL_C");
    expect(ctrlHome.shouldExit()).toBe(true);

    const quitRoles = createConfigTui({ coreDir: dir });
    openRoles(quitRoles);
    quitRoles.handleKey("char:q");
    expect(quitRoles.shouldExit()).toBe(true);

    const ctrlRoles = createConfigTui({ coreDir: dir });
    openRoles(ctrlRoles);
    ctrlRoles.handleKey("ENTER");
    ctrlRoles.handleKey("CTRL_C");
    expect(ctrlRoles.shouldExit()).toBe(true);
  });

  test("shows an error screen when files cannot be loaded and writes nothing", () => {
    const dir = makeCoreFixture();
    unlinkSync(path.join(dir, "roles.yaml"));
    const beforeModels = readBytes(dir, "models.yaml");
    const beforeProviders = readBytes(dir, "providers.yaml");
    const app = createConfigTui({ coreDir: dir });
    const view = renderApp(app);

    expect(view).toContain("alh config");
    expect(view).toMatch(/error|cannot read|roles\.yaml/i);
    expect(view).toMatch(/roles\.yaml/i);
    app.handleKey("char:q");
    expect(app.shouldExit()).toBe(true);
    expect(readBytes(dir, "models.yaml").equals(beforeModels)).toBe(true);
    expect(readBytes(dir, "providers.yaml").equals(beforeProviders)).toBe(true);
    expect(backupNames(dir, "models.yaml")).toEqual([]);
  });

  test("renders safely on a small 40x12 terminal", () => {
    const dir = makeCoreFixture();
    const app = createConfigTui({ coreDir: dir });
    const stripped = renderApp(app, 40, 12);
    const lines = stripped.split("\n");
    expect(lines.length).toBeLessThanOrEqual(12);
    for (const line of lines) {
      expect(Array.from(line).length).toBeLessThanOrEqual(40);
    }
    expect(stripped).toContain("alh config");
    expect(stripped).toMatch(/q|quit|Ctrl-C/i);
  });
});

describe("config TUI roles info (read-only)", () => {
  test("shows active profile, all roles with effective deep models, markers, and purpose text", () => {
    const dir = makeCoreFixture();
    const app = createConfigTui({ coreDir: dir });
    let view = openRoles(app);
    expect(view).toContain("alh config > Roles");
    expect(view).toContain("Active profile: deep");
    expect(view).toContain("Read-only");
    expect(view).not.toContain("ENTER edit");
    expect(view).not.toContain("Preview & apply");
    expect(selectedLine(view)).toContain("orchestrator");

    view = renderApp(app, 120, 60);
    const expectedRoles = [
      ["orchestrator", "lead", "true", "opencode-go/deepseek-v4.1-flash"],
      ["builder", "exec", "true", "strata/strata-qwen4-1m"],
      ["verifier", "review", "true", "strata/strata-qwen4-1m"],
      ["researcher", "review", "true", "strata/strata-qwen4-1m"],
      ["architect", "lead", "false", "opencode-go/deepseek-v4.1-flash"],
      ["builder-cleanup", "exec", "false", "strata/strata-qwen4-1m"],
      ["verifier-structural", "lead", "false", "opencode-go/deepseek-v4.1-flash"],
      ["verifier-security", "lead", "false", "opencode-go/deepseek-v4.1-flash"],
      ["builder-test-author", "exec", "false", "strata/strata-qwen4-1m"],
      ["verifier-plan-review", "lead", "false", "opencode-go/deepseek-v4.1-flash"],
    ] as const;
    for (const [id, tier, active, model] of expectedRoles) {
      expect(view).toContain(
        `${id} tier=${tier} active=${active} effective_model=${model}`,
      );
    }
    expect(view.match(/purpose:/g)?.length).toBe(10);
    for (const fragment of [
      "stateless",
      "bounded",
      "provenance.",
      "referenciada.",
      "cross-cutting",
      "behavior-preserving",
      "structural",
      "secretos",
      "aceptación/repro",
      "plan/acceptance",
    ]) {
      expect(view).toContain(fragment);
    }
  });

  test("resolves effective models for the batch profile and falls back to role model_ref when omitted", () => {
    const dir = makeCoreFixture();
    rewriteYaml(dir, "profiles.yaml", (doc) => {
      doc.active = "batch";
    });
    const batchApp = createConfigTui({ coreDir: dir });
    openRoles(batchApp);
    let view = renderApp(batchApp, 120, 60);
    expect(view).toContain("Active profile: batch");
    expect(view).toContain(
      "builder tier=exec active=true effective_model=strata/strata-qwen4-256k-p4",
    );
    expect(view).toContain(
      "builder-cleanup tier=exec active=false effective_model=strata/strata-qwen4-256k-p4",
    );
    expect(view).toContain(
      "builder-test-author tier=exec active=false effective_model=strata/strata-qwen4-256k-p4",
    );
    expect(view).toContain(
      "orchestrator tier=lead active=true effective_model=opencode-go/deepseek-v4.1-flash",
    );

    rewriteYaml(dir, "profiles.yaml", (doc) => {
      delete doc.profiles.batch.models.builder;
    });
    const fallbackApp = createConfigTui({ coreDir: dir });
    openRoles(fallbackApp);
    view = renderApp(fallbackApp, 120, 60);
    expect(view).toContain(
      "builder tier=exec active=true effective_model=strata/strata-qwen4-1m",
    );
  });

  test("handles missing or invalid active profiles gracefully and leaves findings to Validate", () => {
    const invalidDir = makeCoreFixture();
    rewriteYaml(invalidDir, "profiles.yaml", (doc) => {
      doc.active = "custom";
    });
    const invalidApp = createConfigTui({ coreDir: invalidDir });
    let view = openRoles(invalidApp);
    expect(view).toContain("Active profile: custom (unknown)");
    view = renderApp(invalidApp, 120, 60);
    expect(view).toContain(
      "builder tier=exec active=true effective_model=strata/strata-qwen4-1m",
    );
    expect(view).not.toContain("Error loading configuration");
    view = press(invalidApp, "ESCAPE");
    expect(view).toContain("alh config - Home");
    expect(view).toMatch(/Validation: errors/i);
    view = openValidate(invalidApp);
    expect(view).toContain("profiles.invalid_active");
    expect(view).toContain("custom");

    const missingDir = makeCoreFixture();
    rewriteYaml(missingDir, "profiles.yaml", (doc) => {
      delete doc.active;
    });
    const missingApp = createConfigTui({ coreDir: missingDir });
    expect(openRoles(missingApp)).toContain("Active profile: unknown");
    expect(renderApp(missingApp, 120, 60)).toContain(
      "builder tier=exec active=true effective_model=strata/strata-qwen4-1m",
    );

    const undefinedDir = makeCoreFixture();
    rewriteYaml(undefinedDir, "profiles.yaml", (doc) => {
      doc.active = "batch";
      delete doc.profiles.batch;
    });
    const undefinedApp = createConfigTui({ coreDir: undefinedDir });
    expect(openRoles(undefinedApp)).toContain(
      "Active profile: batch (unknown)",
    );
  });

  test("Enter and other keys stay read-only without writes; Esc returns Home and q exits", () => {
    const dir = makeCoreFixture();
    const before = new Map(
      CONFIG_FILES.map((file) => [file, readBytes(dir, file)]),
    );
    const app = createConfigTui({ coreDir: dir });
    let view = openRoles(app);
    for (const key of [
      "ENTER",
      "DOWN",
      "ENTER",
      "UP",
      "char:j",
      "char:k",
      "SPACE",
      "char: ",
      "char:y",
      "char:n",
      "char:z",
    ]) {
      view = press(app, key);
      expect(view).toContain("alh config > Roles");
      expect(view).not.toContain("Edit");
      expect(view).not.toContain("Preview & apply");
      expect(view).not.toContain("--- a/roles.yaml");
    }
    for (const file of CONFIG_FILES) {
      expect(readBytes(dir, file).equals(before.get(file)!)).toBe(true);
      expect(backupNames(dir, file)).toEqual([]);
    }
    expect(coreBackups(dir, "roles.yaml")).toEqual([]);

    view = press(app, "ESCAPE");
    expect(view).toContain("alh config - Home");
    expect(view).toContain("Roles (10)");

    const quitApp = createConfigTui({ coreDir: dir });
    openRoles(quitApp);
    quitApp.handleKey("char:q");
    expect(quitApp.shouldExit()).toBe(true);
  });

  test("renders read-only roles within small terminals and keeps the selected role visible", () => {
    const dir = makeCoreFixture();
    const app = createConfigTui({ coreDir: dir });
    openRoles(app);
    let view = renderApp(app, 40, 12);
    let lines = view.split("\n");
    expect(lines.length).toBeLessThanOrEqual(12);
    for (const line of lines) {
      expect(Array.from(line).length).toBeLessThanOrEqual(40);
    }
    expect(view).toContain("Active profile: deep");
    expect(selectedLine(view)).toContain("orchestrator");

    view = press(app, "DOWN", 40, 12);
    expect(selectedLine(view)).toContain("builder");
    view = press(app, "DOWN", 40, 12);
    expect(selectedLine(view)).toContain("verifier");

    const tiny = press(app, "ENTER", 40, 4);
    const tinyLines = tiny.split("\n");
    expect(tinyLines.length).toBeLessThanOrEqual(4);
    for (const line of tinyLines) {
      expect(Array.from(line).length).toBeLessThanOrEqual(40);
    }
    expect(tiny).toContain("Active profile: deep");
    expect(selectedLine(tiny)).toContain("verifier");
    expect(tiny).not.toContain("Preview & apply");
  });
});

describe("config TUI models flow", () => {
  function openFirstModelEdit(app: ReturnType<typeof createConfigTui>): string {
    openModels(app);
    return press(app, "ENTER");
  }

  function openCompactionPicker(app: ReturnType<typeof createConfigTui>): string {
    openFirstModelEdit(app);
    return press(app, "ENTER");
  }

  function openFallbacksChecklist(app: ReturnType<typeof createConfigTui>): string {
    openFirstModelEdit(app);
    press(app, "DOWN");
    return press(app, "ENTER");
  }

  function listRows(view: string): string[] {
    return view
      .split("\n")
      .map((line) => line.replace(/^[> ] /, ""))
      .filter((line) => /^\[(?: |\d+)\] /.test(line));
  }

  function pickerOptions(view: string): string[] {
    return view
      .split("\n")
      .map((line) => line.replace(/^[> ] /, ""))
      .filter(
        (line) =>
          line === "unprofiled (current)" ||
          line === "1m" ||
          line === "p4-256k" ||
          line.endsWith(" (current)"),
      );
  }

  test("model edit has selectable rows, no free-text editor, and Compaction picker derives options", () => {
    const dir = makeCoreFixture();
    const app = createConfigTui({ coreDir: dir });

    let view = openFirstModelEdit(app);
    expect(selectedLine(view)).toContain("Compaction: unprofiled");
    expect(view).toContain("Fallbacks: opencode-go/deepseek-v4-pro,opencode-go/hy4-flash");
    expect(view).toContain("Preview & apply");
    expect(view).toContain(
      "UP/DOWN move  ENTER choose/apply  ESC cancel  q quit  Ctrl-C exit",
    );
    expect(view).not.toContain("Type text");
    expect(view).not.toContain("BACKSPACE");

    view = press(app, "ENTER");
    expect(view.split("\n")[0]).toBe(
      "alh config > Models > Edit opencode-go/deepseek-v4.1-flash > Compaction",
    );
    expect(selectedLine(view)).toContain("unprofiled (current)");
    expect(pickerOptions(view)).toEqual([
      "unprofiled (current)",
      "1m",
      "p4-256k",
    ]);
    expect(view).not.toContain("seq-256k");
    expect(view).not.toContain("Type text");
    expect(view).not.toContain("BACKSPACE");
    expect(view).toContain("UP/DOWN/j/k move");
    expect(view).toContain("ENTER select");
    expect(view).toContain("ESC cancel");
    expect(view).toContain("q quit");

    const pickerView = view;
    view = press(app, "char:z");
    expect(view).toBe(pickerView);
  });

  test("Compaction picker navigates with arrows/j/k, selects with Enter, and Esc cancels", () => {
    const dir = makeCoreFixture();
    const beforeBytes = readBytes(dir, "models.yaml");
    const app = createConfigTui({ coreDir: dir });
    openFirstModelEdit(app);
    let view = press(app, "ENTER");
    expect(selectedLine(view)).toContain("unprofiled (current)");

    view = press(app, "DOWN");
    expect(selectedLine(view)).toContain("1m");
    view = press(app, "char:j");
    expect(selectedLine(view)).toContain("p4-256k");
    view = press(app, "char:k");
    expect(selectedLine(view)).toContain("1m");
    view = press(app, "UP");
    expect(selectedLine(view)).toContain("unprofiled (current)");
    view = press(app, "char:j");
    view = press(app, "DOWN");
    expect(selectedLine(view)).toContain("p4-256k");
    view = press(app, "ENTER");
    expect(view).toContain("Compaction: p4-256k");
    expect(selectedLine(view)).toContain("Compaction: p4-256k");
    expect(readBytes(dir, "models.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "models.yaml")).toEqual([]);

    view = press(app, "ENTER");
    expect(selectedLine(view)).toContain("p4-256k (current)");
    view = press(app, "UP");
    expect(selectedLine(view)).toContain("1m");
    view = press(app, "ESCAPE");
    expect(view).toContain("Compaction: p4-256k");
    expect(view).not.toContain("Compaction: 1m");

    const cancelApp = createConfigTui({ coreDir: dir });
    openFirstModelEdit(cancelApp);
    press(cancelApp, "ENTER");
    press(cancelApp, "DOWN");
    view = press(cancelApp, "ESCAPE");
    expect(view).toContain("Compaction: unprofiled");
    expect(readBytes(dir, "models.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "models.yaml")).toEqual([]);
  });

  test("Compaction picker includes a custom current value and marks it current", () => {
    const dir = makeCoreFixture();
    rewriteYaml(dir, "models.yaml", (doc) => {
      doc.models[0].compaction = "custom-compaction";
    });
    const app = createConfigTui({ coreDir: dir });
    let view = openFirstModelEdit(app);
    expect(view).toContain("Compaction: custom-compaction");
    view = press(app, "ENTER");
    expect(selectedLine(view)).toContain("custom-compaction (current)");
    expect(view).toContain("unprofiled");
    expect(view).toContain("1m");
    expect(view).toContain("p4-256k");
    expect(view).not.toContain("seq-256k");
  });

  test("Compaction options fall back to model compactions without policies/profiles.yaml", () => {
    const dir = makeCoreFixture();
    rmSync(path.join(dir, "policies"), { recursive: true, force: true });
    const app = createConfigTui({ coreDir: dir });
    openFirstModelEdit(app);
    const view = press(app, "ENTER");
    expect(selectedLine(view)).toContain("unprofiled (current)");
    expect(pickerOptions(view)).toEqual([
      "unprofiled (current)",
      "1m",
      "p4-256k",
    ]);
    expect(view).not.toContain("seq-256k");
  });

  test("char:q quits from Compaction picker", () => {
    const dir = makeCoreFixture();
    const app = createConfigTui({ coreDir: dir });
    openCompactionPicker(app);
    app.handleKey("char:q");
    expect(app.shouldExit()).toBe(true);
  });

  test("Fallbacks checklist lists all non-self models with ordered markers", () => {
    const dir = makeCoreFixture();
    const app = createConfigTui({ coreDir: dir });
    const view = openFallbacksChecklist(app);

    expect(view.split("\n")[0]).toBe(
      "alh config > Models > Edit opencode-go/deepseek-v4.1-flash > Fallbacks",
    );
    expect(view).toContain("SPACE toggle");
    expect(view).toContain("ENTER accept");
    expect(view).toContain("ESC cancel");
    expect(view).toContain("q quit");
    expect(view).not.toContain("Type text");
    expect(view).not.toContain("BACKSPACE");

    const rows = listRows(view);
    expect(rows).toEqual([
      "[2] opencode-go/hy4-flash",
      "[1] opencode-go/deepseek-v4-pro",
      "[ ] strata/strata-qwen4-1m",
      "[ ] strata/strata-qwen4-256k-p4",
      "[ ] llama/muse-glimmer-1.5",
    ]);
    expect(rows.some((row) => row.includes("opencode-go/deepseek-v4.1-flash"))).toBe(
      false,
    );
    expect(selectedLine(view)).toContain("[2] opencode-go/hy4-flash");
  });

  test("Fallbacks checklist Space toggles/renumbers/appends, Esc discards, and Enter accepts order", () => {
    const dir = makeCoreFixture();
    const beforeBytes = readBytes(dir, "models.yaml");
    const app = createConfigTui({ coreDir: dir });
    let view = openFallbacksChecklist(app);

    view = press(app, "DOWN");
    expect(selectedLine(view)).toContain("[1] opencode-go/deepseek-v4-pro");
    view = press(app, "char: ");
    expect(listRows(view)).toEqual([
      "[1] opencode-go/hy4-flash",
      "[ ] opencode-go/deepseek-v4-pro",
      "[ ] strata/strata-qwen4-1m",
      "[ ] strata/strata-qwen4-256k-p4",
      "[ ] llama/muse-glimmer-1.5",
    ]);

    view = press(app, "SPACE");
    expect(listRows(view)).toEqual([
      "[1] opencode-go/hy4-flash",
      "[2] opencode-go/deepseek-v4-pro",
      "[ ] strata/strata-qwen4-1m",
      "[ ] strata/strata-qwen4-256k-p4",
      "[ ] llama/muse-glimmer-1.5",
    ]);

    view = press(app, "UP");
    expect(selectedLine(view)).toContain("[1] opencode-go/hy4-flash");
    view = press(app, "char: ");
    view = pressRepeated(app, "DOWN", 4);
    expect(selectedLine(view)).toContain("[ ] llama/muse-glimmer-1.5");
    view = press(app, "char: ");
    expect(listRows(view)).toEqual([
      "[ ] opencode-go/hy4-flash",
      "[1] opencode-go/deepseek-v4-pro",
      "[ ] strata/strata-qwen4-1m",
      "[ ] strata/strata-qwen4-256k-p4",
      "[2] llama/muse-glimmer-1.5",
    ]);

    view = press(app, "ESCAPE");
    expect(
      view,
    ).toContain(
      "Fallbacks: opencode-go/deepseek-v4-pro,opencode-go/hy4-flash",
    );
    expect(view).not.toContain("llama/muse-glimmer-1.5");
    expect(readBytes(dir, "models.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "models.yaml")).toEqual([]);

    view = press(app, "ENTER");
    expect(selectedLine(view)).toContain("[2] opencode-go/hy4-flash");
    view = press(app, "char: ");
    view = pressRepeated(app, "DOWN", 4);
    view = press(app, "char: ");
    expect(listRows(view)).toEqual([
      "[ ] opencode-go/hy4-flash",
      "[1] opencode-go/deepseek-v4-pro",
      "[ ] strata/strata-qwen4-1m",
      "[ ] strata/strata-qwen4-256k-p4",
      "[2] llama/muse-glimmer-1.5",
    ]);
    view = press(app, "ENTER");
    expect(view).toContain(
      "Fallbacks: opencode-go/deepseek-v4-pro,llama/muse-glimmer-1.5",
    );
    expect(readBytes(dir, "models.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "models.yaml")).toEqual([]);
  });

  test("selector edits preview diff, cancel without writing, apply with backup/reload, and unchanged reports No changes", () => {
    const dir = makeCoreFixture();
    const modelsPath = path.join(dir, "models.yaml");
    const beforeBytes = readBytes(dir, "models.yaml");
    const beforeText = readText(dir, "models.yaml");
    const app = createConfigTui({ coreDir: dir });

    let view = openFirstModelEdit(app);
    expect(view).toContain("Compaction: unprofiled");
    view = press(app, "ENTER");
    view = press(app, "DOWN");
    view = press(app, "char:j");
    expect(selectedLine(view)).toContain("p4-256k");
    view = press(app, "ENTER");
    expect(view).toContain("Compaction: p4-256k");

    view = press(app, "DOWN");
    expect(selectedLine(view)).toContain("Fallbacks:");
    view = press(app, "ENTER");
    view = press(app, "char: ");
    view = pressRepeated(app, "DOWN", 4);
    view = press(app, "char: ");
    view = pressRepeated(app, "UP", 4);
    view = press(app, "char: ");
    expect(listRows(view)).toEqual([
      "[3] opencode-go/hy4-flash",
      "[1] opencode-go/deepseek-v4-pro",
      "[ ] strata/strata-qwen4-1m",
      "[ ] strata/strata-qwen4-256k-p4",
      "[2] llama/muse-glimmer-1.5",
    ]);
    view = press(app, "ENTER");
    expect(view).toContain(
      "Fallbacks: opencode-go/deepseek-v4-pro,llama/muse-glimmer-1.5,opencode-go/hy4-flash",
    );
    expect(readBytes(dir, "models.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "models.yaml")).toEqual([]);

    view = press(app, "DOWN");
    expect(selectedLine(view)).toContain("Preview & apply");
    view = press(app, "ENTER");
    expect(view).toContain("--- a/models.yaml");
    expect(view).toContain("+++ b/models.yaml");
    expect(view).toMatch(/^-    compaction: unprofiled$/m);
    expect(view).toMatch(/^\+    compaction: p4-256k$/m);
    expect(view).toContain(
      "       - opencode-go/deepseek-v4-pro\n+      - llama/muse-glimmer-1.5\n       - opencode-go/hy4-flash",
    );
    expect(view).not.toContain("provider_model_id");
    expect(view).not.toContain("# core/models.yaml");
    expect(readBytes(dir, "models.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "models.yaml")).toEqual([]);

    view = press(app, "ESCAPE");
    expect(view).toContain("Compaction: p4-256k");
    expect(view).toContain(
      "Fallbacks: opencode-go/deepseek-v4-pro,llama/muse-glimmer-1.5,opencode-go/hy4-flash",
    );
    expect(readBytes(dir, "models.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "models.yaml")).toEqual([]);

    view = press(app, "ENTER");
    expect(view).toContain("--- a/models.yaml");
    view = press(app, "char:n");
    expect(view).toContain("Compaction: p4-256k");
    expect(readBytes(dir, "models.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "models.yaml")).toEqual([]);

    view = press(app, "ENTER");
    expect(view).toContain("--- a/models.yaml");
    view = press(app, "char:y");
    expect(view).toContain("Applied models.yaml");
    expect(view).toContain("backup:");
    expect(view).not.toContain(".bak-pre-alh-");
    expect(view).toContain("compaction=p4-256k");
    expect(view).toContain("llama/muse-glimmer-1.5");
    expect(view).toContain(
      "fallbacks=3 [opencode-go/deepseek-v4-pro, llama/muse-glimmer-1.5, opencode-go/hy4-flash]",
    );
    expect(backupNames(dir, "models.yaml")).toEqual([]);
    const backups = coreBackups(dir, "models.yaml");
    expect(backups.length).toBe(1);
    expect(backups[0]!.backupPath.startsWith(`${path.join(stateHome, "alh", "backups")}${path.sep}`)).toBe(true);
    expect(readFileSync(backups[0]!.backupPath).equals(beforeBytes)).toBe(true);
    const updated = parse(readText(dir, "models.yaml")) as any;
    const model = updated.models.find(
      (entry: any) => entry.id === "opencode-go/deepseek-v4.1-flash",
    );
    expect(model.compaction).toBe("p4-256k");
    expect(model.fallbacks).toEqual([
      "opencode-go/deepseek-v4-pro",
      "llama/muse-glimmer-1.5",
      "opencode-go/hy4-flash",
    ]);
    expect(readText(dir, "models.yaml")).toContain("# core/models.yaml");
    expect(readText(dir, "models.yaml")).not.toBe(beforeText);
    expect(existsSync(modelsPath)).toBe(true);

    const noChangeDir = makeCoreFixture();
    const noChangeBefore = readBytes(noChangeDir, "models.yaml");
    const noChangeApp = createConfigTui({ coreDir: noChangeDir });
    openFirstModelEdit(noChangeApp);
    press(noChangeApp, "DOWN");
    press(noChangeApp, "ENTER");
    press(noChangeApp, "ESCAPE");
    press(noChangeApp, "DOWN");
    view = press(noChangeApp, "ENTER");
    expect(view).toContain("No changes");
    expect(view).toContain("Preview & apply");
    expect(readBytes(noChangeDir, "models.yaml").equals(noChangeBefore)).toBe(true);
    expect(backupNames(noChangeDir, "models.yaml")).toEqual([]);
  });

  test("empty fallbacks preview, apply as [] with backup/reload, and validate clean", () => {
    const dir = makeCoreFixture();
    const modelsPath = path.join(dir, "models.yaml");
    const beforeBytes = readBytes(dir, "models.yaml");
    const app = createConfigTui({ coreDir: dir });

    let view = openFirstModelEdit(app);
    view = press(app, "DOWN");
    view = press(app, "ENTER");
    const rows = listRows(view);
    expect(rows.some((row) => row.includes("opencode-go/deepseek-v4.1-flash"))).toBe(
      false,
    );
    expect(rows.some((row) => row.includes("llama/muse-glimmer-1.5"))).toBe(true);

    view = press(app, "char: ");
    view = press(app, "DOWN");
    view = press(app, "char: ");
    for (const row of listRows(view)) {
      expect(row.startsWith("[ ] ")).toBe(true);
    }
    view = press(app, "ENTER");
    expect(view).toContain("Fallbacks: (none)");
    view = press(app, "DOWN");
    expect(selectedLine(view)).toContain("Preview & apply");
    view = press(app, "ENTER");
    expect(view).toContain("--- a/models.yaml");
    expect(view).toContain("+++ b/models.yaml");
    expect(view).toMatch(/^-    fallbacks:$/m);
    expect(view).toMatch(/^\+    fallbacks: \[\]$/m);
    expect(view).not.toMatch(/validation failed|candidate validation/i);
    expect(readBytes(dir, "models.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "models.yaml")).toEqual([]);

    view = press(app, "char:y");
    expect(view).toContain("Applied models.yaml");
    expect(view).toContain("backup:");
    expect(view).toContain("fallbacks=0 []");
    expect(backupNames(dir, "models.yaml")).toEqual([]);
    const backups = coreBackups(dir, "models.yaml");
    expect(backups.length).toBe(1);
    expect(readFileSync(backups[0]!.backupPath).equals(beforeBytes)).toBe(true);
    const updated = parse(readText(dir, "models.yaml")) as any;
    const model = updated.models.find(
      (entry: any) => entry.id === "opencode-go/deepseek-v4.1-flash",
    );
    expect(Array.isArray(model.fallbacks)).toBe(true);
    expect(model.fallbacks).toEqual([]);
    expect(readText(dir, "models.yaml")).toContain("# core/models.yaml");
    expect(existsSync(modelsPath)).toBe(true);

    const cliResult = runCli(["config", "validate", "--core", dir]);
    expect(cliResult.status).toBe(0);
    expect(cliResult.stderr).toBe("");
    const validation = JSON.parse(cliResult.stdout) as any;
    expect(validation.ok).toBe(true);
    expect(validation.findings).toEqual([]);
  });

  test("compaction-only edit on model with empty fallbacks succeeds without adding fallbacks", () => {
    const dir = makeCoreFixture();
    rewriteYaml(dir, "models.yaml", (doc) => {
      const model = doc.models.find(
        (entry: any) => entry.id === "strata/strata-qwen4-1m",
      );
      model.fallbacks = [];
    });
    const beforeBytes = readBytes(dir, "models.yaml");
    const app = createConfigTui({ coreDir: dir });

    openModels(app);
    pressRepeated(app, "DOWN", 3);
    let view = press(app, "ENTER");
    expect(selectedLine(view)).toContain("Compaction: 1m");
    expect(view).toContain("Fallbacks: (none)");
    view = press(app, "ENTER");
    view = press(app, "UP");
    expect(selectedLine(view)).toContain("unprofiled");
    view = press(app, "ENTER");
    expect(view).toContain("Compaction: unprofiled");
    view = pressRepeated(app, "DOWN", 2);
    expect(selectedLine(view)).toContain("Preview & apply");
    view = press(app, "ENTER");
    expect(view).toContain("--- a/models.yaml");
    expect(view).toMatch(/^-    compaction: 1m$/m);
    expect(view).toMatch(/^\+    compaction: unprofiled$/m);
    expect(view).not.toMatch(/^[+-].*fallbacks:/m);
    expect(view).not.toMatch(/validation failed|candidate validation/i);
    expect(readBytes(dir, "models.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "models.yaml")).toEqual([]);

    view = press(app, "char:y");
    expect(view).toContain("Applied models.yaml");
    expect(view).toContain("backup");
    expect(view).toContain("compaction=unprofiled");
    const updated = parse(readText(dir, "models.yaml")) as any;
    const model = updated.models.find(
      (entry: any) => entry.id === "strata/strata-qwen4-1m",
    );
    expect(model.compaction).toBe("unprofiled");
    expect(model.fallbacks).toEqual([]);
    expect(backupNames(dir, "models.yaml")).toEqual([]);
    expect(coreBackups(dir, "models.yaml").length).toBe(1);
  });

  test("compaction-only preview does not add fallbacks when the field is absent", () => {
    const dir = makeCoreFixture();
    rewriteYaml(dir, "models.yaml", (doc) => {
      const model = doc.models.find(
        (entry: any) => entry.id === "strata/strata-qwen4-1m",
      );
      delete model.fallbacks;
    });
    const beforeBytes = readBytes(dir, "models.yaml");
    const app = createConfigTui({ coreDir: dir });

    openModels(app);
    pressRepeated(app, "DOWN", 3);
    let view = press(app, "ENTER");
    view = press(app, "ENTER");
    view = press(app, "UP");
    view = press(app, "ENTER");
    expect(view).toContain("Compaction: unprofiled");
    view = pressRepeated(app, "DOWN", 2);
    view = press(app, "ENTER");
    expect(view).toContain("--- a/models.yaml");
    expect(view).toMatch(/^-    compaction: 1m$/m);
    expect(view).toMatch(/^\+    compaction: unprofiled$/m);
    expect(view).not.toMatch(/^[+-].*fallbacks:/m);
    view = press(app, "char:y");
    expect(view).toContain("Applied models.yaml");
    const updated = parse(readText(dir, "models.yaml")) as any;
    const model = updated.models.find(
      (entry: any) => entry.id === "strata/strata-qwen4-1m",
    );
    expect(model.compaction).toBe("unprofiled");
    expect("fallbacks" in model).toBe(false);
    expect(backupNames(dir, "models.yaml")).toEqual([]);
    expect(coreBackups(dir, "models.yaml").length).toBe(1);
    expect(readBytes(dir, "models.yaml").equals(beforeBytes)).toBe(false);
  });

  test("local model with cloud fallback previews and applies without warnings", () => {
    const dir = makeCoreFixture();
    const beforeBytes = readBytes(dir, "models.yaml");
    const app = createConfigTui({ coreDir: dir });

    openModels(app);
    pressRepeated(app, "DOWN", 3);
    press(app, "ENTER");
    press(app, "DOWN");
    let view = press(app, "ENTER");
    expect(listRows(view)[0]).toBe("[ ] opencode-go/deepseek-v4.1-flash");
    view = press(app, "char: ");
    view = press(app, "ENTER");
    view = press(app, "DOWN");
    expect(selectedLine(view)).toContain("Preview & apply");
    view = press(app, "ENTER");
    expect(view).not.toContain("WARNING [model.cloud_fallback_egress]:");
    expect(view).toContain("--- a/models.yaml");
    expect(readBytes(dir, "models.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "models.yaml")).toEqual([]);

    view = press(app, "char:y");
    expect(view).toContain("Applied models.yaml");
    expect(view).toContain("backup:");
    expect(view).not.toContain("WARNING [model.cloud_fallback_egress]:");
    expect(backupNames(dir, "models.yaml")).toEqual([]);
    expect(coreBackups(dir, "models.yaml").length).toBe(1);
    const updated = parse(readText(dir, "models.yaml")) as any;
    const model = updated.models.find(
      (entry: any) => entry.id === "strata/strata-qwen4-1m",
    );
    expect(model.fallbacks).toContain("opencode-go/deepseek-v4.1-flash");

    view = press(app, "ESCAPE");
    expect(view).toContain("Roles (10)");
    view = openValidate(app);
    expect(view).not.toContain("cloud_fallback_egress");
    expect(view).toContain("Result: ok (0 findings)");
    expect(view).toContain("No findings");
  });

  test("q/Ctrl-C quit from checklist and small terminals render and scroll safely", () => {
    const dir = makeCoreFixture();
    const quitApp = createConfigTui({ coreDir: dir });
    openFallbacksChecklist(quitApp);
    quitApp.handleKey("char:q");
    expect(quitApp.shouldExit()).toBe(true);

    const ctrlApp = createConfigTui({ coreDir: dir });
    openFallbacksChecklist(ctrlApp);
    ctrlApp.handleKey("CTRL_C");
    expect(ctrlApp.shouldExit()).toBe(true);

    const smallApp = createConfigTui({ coreDir: dir });
    openFallbacksChecklist(smallApp);
    let small = renderApp(smallApp, 40, 12);
    let lines = small.split("\n");
    expect(lines.length).toBeLessThanOrEqual(12);
    for (const line of lines) {
      expect(Array.from(line).length).toBeLessThanOrEqual(40);
    }
    expect(listRows(small).length).toBe(5);
    expect(small).toContain("SPACE");

    pressRepeated(smallApp, "DOWN", 4, 40, 12);
    small = renderApp(smallApp, 40, 6);
    lines = small.split("\n");
    expect(lines.length).toBeLessThanOrEqual(6);
    for (const line of lines) {
      expect(Array.from(line).length).toBeLessThanOrEqual(40);
    }
    expect(selectedLine(small)).toContain("llama/muse-glimmer-1.5");

    const pickerApp = createConfigTui({ coreDir: dir });
    openCompactionPicker(pickerApp);
    const picker = renderApp(pickerApp, 40, 12);
    const pickerLines = picker.split("\n");
    expect(pickerLines.length).toBeLessThanOrEqual(12);
    for (const line of pickerLines) {
      expect(Array.from(line).length).toBeLessThanOrEqual(40);
    }
    expect(picker).toContain("unprofiled");
  });
});

describe("config TUI providers flow", () => {
  test("enabling cloud deepseek previews warning, applies with backup, and surfaces warning/status", () => {
    const dir = makeCoreFixture();
    const beforeBytes = readBytes(dir, "providers.yaml");
    const app = createConfigTui({ coreDir: dir });

    let view = openProviders(app);
    expect(view).toContain("opencode-go");
    expect(view).toContain("strata");
    expect(view).toContain("deepseek");
    expect(view).toContain("enabled=false");
    expect(view).toContain("locality=cloud");
    expect(view).toContain("data_class=external");
    expect(view).toContain("status=unverified");

    view = pressRepeated(app, "DOWN", 2);
    expect(selectedLine(view)).toContain("deepseek");
    view = press(app, "ENTER");
    expect(view).toContain("Enabled: false");
    view = press(app, "ENTER");
    expect(view).toContain("Enabled: true");
    view = press(app, "DOWN");
    expect(selectedLine(view)).toContain("Preview & apply");
    view = press(app, "ENTER");

    expect(view).toContain("--- a/providers.yaml");
    expect(view).toContain("+++ b/providers.yaml");
    expect(view).toMatch(/^-    enabled: false$/m);
    expect(view).toMatch(/^\+    enabled: true$/m);
    expect(view).toMatch(/cloud|external/i);
    expect(view).toMatch(/allowed_with_warning|redaction/i);
    expect(readBytes(dir, "providers.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "providers.yaml")).toEqual([]);

    view = press(app, "y");
    expect(view).toContain("Applied providers.yaml");
    expect(view).toContain("backup:");
    expect(view).not.toContain(".bak-pre-alh-");
    expect(view).toMatch(/cloud|external/i);
    expect(view).toMatch(/allowed_with_warning|redaction/i);
    expect(view).toContain("enabled=true");
    expect(backupNames(dir, "providers.yaml")).toEqual([]);
    const backups = coreBackups(dir, "providers.yaml");
    expect(backups.length).toBe(1);
    expect(readFileSync(backups[0]!.backupPath).equals(beforeBytes)).toBe(true);
    const updated = parse(readText(dir, "providers.yaml")) as any;
    expect(updated.providers.deepseek.enabled).toBe(true);
    expect(readText(dir, "providers.yaml")).toContain("# core/providers.yaml");
  });

  test("disable toggle applies without cloud warning, and cancel leaves files untouched", () => {
    const dir = makeCoreFixture();
    const beforeBytes = readBytes(dir, "providers.yaml");
    const app = createConfigTui({ coreDir: dir });

    openProviders(app);
    press(app, "ENTER");
    let view = press(app, "ENTER");
    expect(view).toContain("Enabled: false");
    press(app, "DOWN");
    view = press(app, "ENTER");
    expect(view).toContain("--- a/providers.yaml");
    expect(view).toMatch(/^-    enabled: true$/m);
    expect(view).toMatch(/^\+    enabled: false$/m);
    expect(view).not.toMatch(/cloud_egress/i);
    view = press(app, "ESCAPE");
    expect(view).toContain("Enabled: false");
    expect(readBytes(dir, "providers.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "providers.yaml")).toEqual([]);

    view = press(app, "ESCAPE");
    expect(view).toContain("Providers");
    view = pressRepeated(app, "DOWN", 2);
    press(app, "ENTER");
    press(app, "ENTER");
    press(app, "DOWN");
    press(app, "ENTER");
    view = press(app, "char:n");
    expect(view).toContain("Enabled: true");
    expect(readBytes(dir, "providers.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "providers.yaml")).toEqual([]);

    const disableDir = makeCoreFixture();
    const disableBefore = readBytes(disableDir, "providers.yaml");
    const disableApp = createConfigTui({ coreDir: disableDir });
    openProviders(disableApp);
    press(disableApp, "ENTER");
    press(disableApp, "ENTER");
    press(disableApp, "DOWN");
    let preview = press(disableApp, "ENTER");
    expect(preview).toMatch(/^-    enabled: true$/m);
    expect(preview).toMatch(/^\+    enabled: false$/m);
    expect(preview).not.toMatch(/cloud_egress/i);
    const applied = press(disableApp, "char:y");
    expect(applied).toContain("Applied providers.yaml");
    expect(applied).toContain("enabled=false");
    expect(parse(readText(disableDir, "providers.yaml")).providers["opencode-go"].enabled).toBe(false);
    expect(backupNames(disableDir, "providers.yaml")).toEqual([]);
    const disableBackups = coreBackups(disableDir, "providers.yaml");
    expect(disableBackups.length).toBe(1);
    expect(readFileSync(disableBackups[0]!.backupPath).equals(disableBefore)).toBe(true);
    expect(preview).toContain("providers.yaml");
  });
});

describe("config TUI validate screen", () => {
  test("real fixture shows ok with no findings and Esc returns Home", () => {
    const dir = makeCoreFixture();
    const app = createConfigTui({ coreDir: dir });
    let view = openValidate(app);

    expect(view).toContain("Validate");
    expect(view).toContain("ok");
    expect(view).toContain("0 findings");
    expect(view).toContain("No findings");
    view = press(app, "ESCAPE");
    expect(view).toContain("Roles (10)");
  });

  test("invalid temp fixture shows error finding lines and Esc returns Home without writes", () => {
    const dir = makeCoreFixture();
    rewriteYaml(dir, "roles.yaml", (doc) => {
      doc.catalog.active_min = 99;
    });
    const before = new Map(CONFIG_FILES.map((file) => [file, readBytes(dir, file)]));
    const app = createConfigTui({ coreDir: dir });
    const view = openValidate(app);

    expect(view).toContain("errors");
    expect(view).toContain("roles.active_count");
    expect(view).toContain("roles.yaml");
    expect(view).toContain("error");
    expect(view).toMatch(/active role count|active_min/i);
    expect(view).not.toContain("No findings");

    const home = press(app, "ESCAPE");
    expect(home).toContain("Roles (10)");
    expect(home).toMatch(/Validation: errors/i);
    for (const file of CONFIG_FILES) {
      expect(readBytes(dir, file).equals(before.get(file)!)).toBe(true);
      expect(backupNames(dir, file)).toEqual([]);
    }
  });
});

describe("config TUI interactive runner and CLI", () => {
  test("fake TTY runner renders alternate screen, handles a key flow ending in q, resolves, and restores terminal", async () => {
    const dir = makeCoreFixture();
    const input = new PassThrough() as PassThrough & {
      isTTY?: boolean;
      setRawMode?: (mode: boolean) => void;
    };
    input.isTTY = true;
    const rawModes: boolean[] = [];
    input.setRawMode = (mode: boolean) => {
      rawModes.push(mode);
    };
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

    const promise = runConfigTui({ coreDir: dir, input, output });
    await Promise.resolve();
    input.write("\r");
    input.write("\x1b");
    input.write("q");
    await promise;

    expect(rendered).toContain("\x1b[?1049h");
    expect(rendered).toContain("\x1b[?25l");
    expect(rendered).toContain("alh config");
    expect(rendered).toContain("Roles (10)");
    expect(rendered).toContain("orchestrator");
    expect(rendered).toContain("\x1b[?25h");
    expect(rendered).toContain("\x1b[?1049l");
    expect(rawModes[0]).toBe(true);
    expect(rawModes[rawModes.length - 1]).toBe(false);
    expect(rawModes).toContain(false);
    expect(input.listenerCount("data")).toBe(0);
    expect(output.listenerCount("resize")).toBe(0);
  });

  test("Ctrl-C byte also resolves the runner and disables raw mode", async () => {
    const dir = makeCoreFixture();
    const input = new PassThrough() as PassThrough & {
      isTTY?: boolean;
      setRawMode?: (mode: boolean) => void;
    };
    input.isTTY = true;
    const rawModes: boolean[] = [];
    input.setRawMode = (mode: boolean) => {
      rawModes.push(mode);
    };
    const output = new PassThrough() as PassThrough & {
      isTTY?: boolean;
      columns?: number;
      rows?: number;
    };
    output.isTTY = true;
    output.columns = 80;
    output.rows = 24;
    let rendered = "";
    output.on("data", (chunk: Buffer | string) => {
      rendered += chunk.toString();
    });

    const promise = runConfigTui({ coreDir: dir, input, output });
    await Promise.resolve();
    input.write("\x03");
    await promise;

    expect(rendered).toContain("\x1b[?1049h");
    expect(rendered).toContain("\x1b[?25h");
    expect(rendered).toContain("\x1b[?1049l");
    expect(rawModes).toContain(true);
    expect(rawModes[rawModes.length - 1]).toBe(false);
    expect(input.listenerCount("data")).toBe(0);
    expect(output.listenerCount("resize")).toBe(0);
  });

  test("non-TTY CLI exits 1 with a clear TTY error, no escapes, and no writes", () => {
    const dir = makeCoreFixture();
    const before = new Map(CONFIG_FILES.map((file) => [file, readBytes(dir, file)]));
    const result = runCli(["config", "tui", "--core", dir]);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(/^error: /);
    expect(result.stderr).toContain(
      "config tui requires an interactive terminal (TTY)",
    );
    expect(result.stdout).not.toContain("\x1b");
    expect(result.stderr).not.toContain("\x1b");
    for (const file of CONFIG_FILES) {
      expect(readBytes(dir, file).equals(before.get(file)!)).toBe(true);
      expect(backupNames(dir, file)).toEqual([]);
    }
  });

  test("help lists config tui and existing config commands remain listed", () => {
    const result = runCli(["--help"]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("config tui [--core <dir>]");
    for (const command of [
      "config install-open-code",
      "config roles",
      "config models",
      "config providers",
      "config validate",
      "config set-role",
      "config set-model",
      "config set-provider-enabled",
    ]) {
      expect(result.stdout).toContain(command);
    }
  });
});


describe("config TUI profiles flow", () => {
  function openProfileEdit(
    app: ReturnType<typeof createConfigTui>,
    profileIndex: number,
  ): string {
    openProfiles(app);
    for (let index = 0; index < profileIndex; index += 1) app.handleKey("DOWN");
    app.handleKey("ENTER");
    return renderApp(app);
  }

  function goToRow(
    app: ReturnType<typeof createConfigTui>,
    from: number,
    to: number,
  ): string {
    const key = to >= from ? "DOWN" : "UP";
    for (let index = 0; index < Math.abs(to - from); index += 1) {
      app.handleKey(key);
    }
    return renderApp(app);
  }

  test("lists all three profiles with active marker and derived local inference and edits all 10 roles", () => {
    const dir = makeCoreFixture();
    const app = createConfigTui({ coreDir: dir });

    let view = openProfiles(app);
    expect(view).toContain("alh config > Profiles");
    expect(view).toContain("deep (active)");
    expect(view).toContain("batch");
    expect(view).toContain("multi-session");
    expect(view).toContain("local_inference=1m");
    expect(view).toContain("local_inference=p4-256k");
    expect(view).toContain("roles=10");

    view = press(app, "ESCAPE");
    expect(view).toContain("alh config - Home");
    expect(view).toContain("Profiles (3)");

    view = openProfileEdit(createConfigTui({ coreDir: dir }), 0);
    expect(view).toContain("alh config > Profiles > Edit deep");
    expect(view).toContain("Local inference (derived): 1m");
    expect(view).toContain("install-open-code");
    expect(view).toContain("local model reload may be required");
    expect(view).toContain("> Active: yes");
    expect(view).toContain("orchestrator: opencode-go/deepseek-v4.1-flash");
    expect(view).toContain("builder: strata/strata-qwen4-1m");
    expect(view).toContain("builder-cleanup: strata/strata-qwen4-1m");
    expect(view).toContain("verifier-plan-review: opencode-go/deepseek-v4.1-flash");
    expect(view).toContain("Preview & apply");
    expect(view).not.toContain("Type ");

    const batchApp = createConfigTui({ coreDir: dir });
    view = openProfileEdit(batchApp, 1);
    expect(view).toContain("alh config > Profiles > Edit batch");
    expect(view).toContain("Local inference (derived): p4-256k");
    expect(view).toContain("Active: no");
    expect(view).toContain("builder: strata/strata-qwen4-256k-p4");

    view = press(batchApp, "ESCAPE");
    expect(view).toContain("alh config > Profiles");
    view = press(batchApp, "ESCAPE");
    expect(view).toContain("alh config - Home");

    const multiSessionApp = createConfigTui({ coreDir: dir });
    view = openProfileEdit(multiSessionApp, 2);
    expect(view).toContain("alh config > Profiles > Edit multi-session");
    expect(view).toContain("Local inference (derived): p4-256k");
    expect(view).toContain("Active: no");
    expect(view).toContain("builder: strata/strata-qwen4-256k-p4");
    expect(view).toContain("orchestrator: opencode-go/deepseek-v4.1-flash");
  });

  test("picker cancels without change, previews diff without writing, applies with backup/reload, and reports no-op", () => {
    const dir = makeCoreFixture();
    const app = createConfigTui({ coreDir: dir });
    const beforeText = readText(dir, "profiles.yaml");

    let view = openProfileEdit(app, 1);
    view = press(app, "ENTER");
    expect(view).toContain("> Active: yes");

    view = goToRow(app, 0, 2);
    expect(selectedLine(view)).toContain("builder: strata/strata-qwen4-256k-p4");
    view = press(app, "ENTER");
    expect(view).toContain("Select model (builder)");
    expect(view).toContain("strata/strata-qwen4-256k-p4 (current)");
    expect(view).toContain("llama/muse-glimmer-1.5");
    view = press(app, "DOWN");
    expect(selectedLine(view)).toContain("llama/muse-glimmer-1.5");
    view = press(app, "ESCAPE");
    expect(view).toContain("alh config > Profiles > Edit batch");
    expect(view).toContain("builder: strata/strata-qwen4-256k-p4");

    view = press(app, "ENTER");
    view = press(app, "DOWN");
    view = press(app, "ENTER");
    expect(view).toContain("> builder: llama/muse-glimmer-1.5");
    expect(readText(dir, "profiles.yaml")).toBe(beforeText);

    const previewRow = 11;
    view = goToRow(app, 2, previewRow);
    expect(selectedLine(view)).toContain("Preview & apply");
    view = press(app, "ENTER");
    expect(view).toContain("alh config > Preview profiles.yaml");
    expect(view).toContain("--- a/profiles.yaml");
    expect(view).toContain("+++ b/profiles.yaml");
    expect(view).toContain("-active: deep");
    expect(view).toContain("+active: batch");
    expect(view).toContain("-      builder: strata/strata-qwen4-256k-p4");
    expect(view).toContain("+      builder: llama/muse-glimmer-1.5");
    expect(readText(dir, "profiles.yaml")).toBe(beforeText);
    expect(coreBackups(dir, "profiles.yaml")).toEqual([]);

    view = press(app, "char:n");
    expect(view).toContain("alh config > Profiles > Edit batch");
    expect(readText(dir, "profiles.yaml")).toBe(beforeText);

    view = press(app, "ENTER");
    expect(view).toContain("alh config > Preview profiles.yaml");
    view = press(app, "char:y");
    expect(view).toContain("alh config > Profiles");
    expect(view).toContain("Applied profiles.yaml");
    expect(view).toContain("install-open-code");
    expect(view).toContain("backup:");
    expect(backupNames(dir, "profiles.yaml")).toEqual([]);
    expect(coreBackups(dir, "profiles.yaml").length).toBe(1);
    const afterText = readText(dir, "profiles.yaml");
    expect(afterText).toContain("# core/profiles.yaml (fixture)");
    const updated = parse(afterText) as any;
    expect(updated.active).toBe("batch");
    expect(updated.profiles.batch.models.builder).toBe("llama/muse-glimmer-1.5");
    expect(updated.profiles.deep.models.builder).toBe("strata/strata-qwen4-1m");
    expect(view).toContain("batch (active)");

    const noOpApp = createConfigTui({ coreDir: dir });
    let noOpView = openProfileEdit(noOpApp, 1);
    expect(noOpView).toContain("> Active: yes");
    noOpView = goToRow(noOpApp, 0, previewRow);
    noOpView = press(noOpApp, "ENTER");
    expect(noOpView).toContain("No changes");
    expect(backupNames(dir, "profiles.yaml")).toEqual([]);
    expect(coreBackups(dir, "profiles.yaml").length).toBe(1);
  });

  test("allows mixed local profile changes with preview and apply", () => {
    const dir = makeCoreFixture();
    const app = createConfigTui({ coreDir: dir });
    const before = readText(dir, "profiles.yaml");

    let view = openProfileEdit(app, 0);
    view = goToRow(app, 0, 2);
    expect(selectedLine(view)).toContain("builder: strata/strata-qwen4-1m");
    view = press(app, "ENTER");
    view = press(app, "DOWN");
    expect(selectedLine(view)).toContain("strata/strata-qwen4-256k-p4");
    view = press(app, "ENTER");
    expect(view).toContain("> builder: strata/strata-qwen4-256k-p4");

    view = goToRow(app, 2, 11);
    view = press(app, "ENTER");
    expect(view).toContain("alh config > Preview profiles.yaml");
    expect(view).toContain("-      builder: strata/strata-qwen4-1m");
    expect(view).toContain("+      builder: strata/strata-qwen4-256k-p4");
    expect(readText(dir, "profiles.yaml")).toBe(before);
    expect(coreBackups(dir, "profiles.yaml")).toEqual([]);

    view = press(app, "char:y");
    expect(view).toContain("Applied profiles.yaml");
    expect(view).toContain("deep (active)");
    const updated = parse(readText(dir, "profiles.yaml")) as any;
    expect(updated.profiles.deep.models.builder).toBe(
      "strata/strata-qwen4-256k-p4",
    );
    expect(coreBackups(dir, "profiles.yaml").length).toBe(1);
  });

  test("q exits from profile screens and tiny terminals keep the selected row visible", () => {
    const dir = makeCoreFixture();
    const listApp = createConfigTui({ coreDir: dir });
    openProfiles(listApp);
    listApp.handleKey("char:q");
    expect(listApp.shouldExit()).toBe(true);

    const editApp = createConfigTui({ coreDir: dir });
    openProfileEdit(editApp, 1);
    editApp.handleKey("char:q");
    expect(editApp.shouldExit()).toBe(true);

    const pickerApp = createConfigTui({ coreDir: dir });
    openProfileEdit(pickerApp, 0);
    pickerApp.handleKey("DOWN");
    pickerApp.handleKey("DOWN");
    pickerApp.handleKey("ENTER");
    pickerApp.handleKey("char:q");
    expect(pickerApp.shouldExit()).toBe(true);

    const tinyApp = createConfigTui({ coreDir: dir });
    openProfileEdit(tinyApp, 1);
    goToRow(tinyApp, 0, 11);
    const tiny = stripAnsi(tinyApp.render({ columns: 40, rows: 8 }));
    expect(selectedLine(tiny)).toContain("Preview & apply");
    expect(tiny.split("\n").length).toBeLessThanOrEqual(8);
    for (const line of tiny.split("\n")) {
      expect(Array.from(line).length).toBeLessThanOrEqual(40);
    }
  });
});


describe("config TUI merged models, cache status, and refresh flow", () => {
  test("Models screen merges configured and discovered models with origin markers and lock status", () => {
    const dir = makeCoreFixture();
    writeLockFile(dir, makeMergedLock());
    const lockBefore = readBytes(dir, "models.lock");
    const app = createConfigTui({ coreDir: dir });

    let view = openModels(app);
    expect(view).toContain("alh config > Models");
    expect(view).toContain("models.lock: ok");
    expect(view).toContain(
      "opencode-go/deepseek-v4.1-flash [override+discovered]",
    );
    expect(view).toContain("opencode-go/deepseek-v4-mini [discovered]");
    expect(view).toContain("llama/muse-glimmer-1.5 [override]");
    expect(view).not.toContain("deepseek/deepseek-chat");
    expect(view).toContain("Refresh models from providers");

    view = press(app, "ESCAPE");
    expect(view).toContain("Models (7)");

    view = openModels(app);
    view = pressRepeated(app, "DOWN", 6);
    expect(selectedLine(view)).toContain("opencode-go/deepseek-v4-mini");
    expect(selectedLine(view)).toContain("[discovered]");
    view = press(app, "ENTER");
    expect(view).toContain(
      "alh config > Models > Detail opencode-go/deepseek-v4-mini",
    );
    expect(view).toContain("Read-only");
    expect(view).toContain("origin=discovered");
    expect(view).toContain("provider=opencode-go");
    expect(view).toContain("locality=cloud");
    expect(view).toContain("data_class=external");
    expect(view).toContain("compaction: (unset) fallbacks: (unset)");
    expect(view).toContain(
      "capabilities: tools=true, json=true (source=provider_catalog)",
    );
    expect(view).toContain(
      "limits: context=128000, output=8192 (source=provider_catalog)",
    );
    expect(view).toContain("cost: known=true, currency=USD");
    expect(view).toContain("runtime: status=available");
    expect(view).toContain("provenance:");
    expect(view).toContain("unknown fields:");
    expect(view).toContain("refresh hint:");
    expect(view).not.toContain("Preview & apply");
    expect(view).not.toContain(" > Edit");
    expect(view).not.toContain("alh config > Models > Edit");

    view = press(app, "ENTER");
    expect(view).toContain("alh config > Models > Detail");
    view = press(app, "char:y");
    expect(view).toContain("alh config > Models > Detail");
    expect(readBytes(dir, "models.lock").equals(lockBefore)).toBe(true);

    view = press(app, "ESCAPE");
    expect(view).toContain("alh config > Models");
    expect(selectedLine(view)).toContain("opencode-go/deepseek-v4-mini");
    view = pressRepeated(app, "UP", 6);
    expect(selectedLine(view)).toContain(
      "opencode-go/deepseek-v4.1-flash [override+discovered]",
    );
    view = press(app, "ENTER");
    expect(view).toContain(
      "alh config > Models > Edit opencode-go/deepseek-v4.1-flash",
    );
    expect(view).toContain("Compaction: unprofiled");
  });

  test("Fallbacks checklist includes discovered-only models marked and applies them as fallback", () => {
    const dir = makeCoreFixture();
    writeLockFile(dir, makeMergedLock());
    const beforeBytes = readBytes(dir, "models.yaml");
    const app = createConfigTui({ coreDir: dir });

    openModels(app);
    press(app, "ENTER");
    press(app, "DOWN");
    let view = press(app, "ENTER");
    expect(view).toContain("opencode-go/deepseek-v4-mini [discovered]");
    expect(view).not.toContain("deepseek/deepseek-chat");
    const rows = view
      .split("\n")
      .map((line) => line.replace(/^[> ] /, ""))
      .filter((line) => /^\[(?: |\d+)\] /.test(line));
    expect(rows).toContain("[ ] opencode-go/deepseek-v4-mini [discovered]");

    view = pressRepeated(app, "DOWN", 5);
    expect(selectedLine(view)).toContain(
      "opencode-go/deepseek-v4-mini [discovered]",
    );
    view = press(app, "char: ");
    expect(view).toContain("[3] opencode-go/deepseek-v4-mini [discovered]");
    view = press(app, "ENTER");
    expect(view).toContain(
      "Fallbacks: opencode-go/deepseek-v4-pro,opencode-go/hy4-flash,opencode-go/deepseek-v4-mini",
    );
    expect(readBytes(dir, "models.yaml").equals(beforeBytes)).toBe(true);

    view = press(app, "DOWN");
    expect(selectedLine(view)).toContain("Preview & apply");
    view = press(app, "ENTER");
    expect(view).toContain("alh config > Preview models.yaml");
    expect(view).toContain("+      - opencode-go/deepseek-v4-mini");
    view = press(app, "char:y");
    expect(view).toContain("Applied models.yaml");
    const updated = parse(readText(dir, "models.yaml")) as any;
    const model = updated.models.find(
      (entry: any) => entry.id === "opencode-go/deepseek-v4.1-flash",
    );
    expect(model.fallbacks).toContain("opencode-go/deepseek-v4-mini");
    const result = runCli(["config", "validate", "--core", dir]);
    expect(result.status).toBe(0);
    expect((JSON.parse(result.stdout) as any).ok).toBe(true);
  });

  test("Profiles model picker includes discovered-only models marked and applies them", () => {
    const dir = makeCoreFixture();
    writeLockFile(dir, makeMergedLock());
    const before = readText(dir, "profiles.yaml");
    const app = createConfigTui({ coreDir: dir });

    let view = openProfiles(app);
    expect(view).toContain("alh config > Profiles");
    view = press(app, "ENTER");
    expect(view).toContain("alh config > Profiles > Edit deep");
    press(app, "DOWN");
    press(app, "DOWN");
    view = press(app, "ENTER");
    expect(view).toContain("Select model (builder)");
    expect(view).toContain("opencode-go/deepseek-v4-mini [discovered]");
    view = pressRepeated(app, "DOWN", 3);
    expect(selectedLine(view)).toContain(
      "opencode-go/deepseek-v4-mini [discovered]",
    );
    view = press(app, "ENTER");
    expect(view).toContain("builder: opencode-go/deepseek-v4-mini");
    expect(readText(dir, "profiles.yaml")).toBe(before);

    view = pressRepeated(app, "DOWN", 9);
    expect(selectedLine(view)).toContain("Preview & apply");
    view = press(app, "ENTER");
    expect(view).toContain("alh config > Preview profiles.yaml");
    expect(view).toContain("+      builder: opencode-go/deepseek-v4-mini");
    view = press(app, "char:y");
    expect(view).toContain("Applied profiles.yaml");
    expect(view).toContain("provision: alh config install-open-code");
    const updated = parse(readText(dir, "profiles.yaml")) as any;
    expect(updated.profiles.deep.models.builder).toBe(
      "opencode-go/deepseek-v4-mini",
    );
    const result = runCli(["config", "validate", "--core", dir]);
    expect(result.status).toBe(0);
    expect((JSON.parse(result.stdout) as any).ok).toBe(true);
  });

  test("missing, stale, corrupt, and unreadable lock states are informational without error screen or validation findings", () => {
    const cases: Array<{
      name: string;
      setup: (dir: string) => void;
      expectedStatus: string;
      hasDiscovered: boolean;
    }> = [
      {
        name: "missing",
        setup: () => {},
        expectedStatus: "missing",
        hasDiscovered: false,
      },
      {
        name: "stale",
        setup: (dir) =>
          writeLockFile(
            dir,
            makeMergedLock({
              generatedAt: "2020-01-01T00:00:00.000Z",
              fetchedAt: "2020-01-01T00:00:00.000Z",
            }),
          ),
        expectedStatus: "stale",
        hasDiscovered: true,
      },
      {
        name: "corrupt JSON",
        setup: (dir) => writeText(dir, "models.lock", "{not-json"),
        expectedStatus: "corrupt",
        hasDiscovered: false,
      },
      {
        name: "corrupt schema",
        setup: (dir) =>
          writeLockFile(dir, { version: 99, providers: {} }),
        expectedStatus: "corrupt",
        hasDiscovered: false,
      },
      {
        name: "unreadable",
        setup: (dir) => mkdirSync(path.join(dir, "models.lock")),
        expectedStatus: "unreadable",
        hasDiscovered: false,
      },
    ];
    for (const entry of cases) {
      const dir = makeCoreFixture();
      entry.setup(dir);
      const app = createConfigTui({ coreDir: dir });
      let view = openModels(app);
      expect(view).toContain(`models.lock: ${entry.expectedStatus}`);
      expect(view).not.toContain("Error loading configuration");
      expect(view).not.toContain("alh config > Error");
      if (entry.hasDiscovered) {
        expect(view).toContain("opencode-go/deepseek-v4-mini [discovered]");
      } else {
        expect(view).toContain("llama/muse-glimmer-1.5 [override]");
        expect(view).not.toContain("opencode-go/deepseek-v4-mini");
      }
      view = press(app, "ESCAPE");
      view = openValidate(app);
      expect(view).toContain("Result: ok (0 findings)");
      expect(view).toContain("No findings");
    }
  });

  test("cache-only open and navigation never call the injected refresh dependency", () => {
    const dir = makeCoreFixture();
    writeLockFile(dir, makeMergedLock());
    const before = new Map(
      CONFIG_FILES.map((file) => [file, readBytes(dir, file)]),
    );
    const lockBefore = readBytes(dir, "models.lock");
    let calls = 0;
    const app = createConfigTui({
      coreDir: dir,
      refreshModels: () => {
        calls += 1;
        throw new Error("refresh must not run during cache-only navigation");
      },
    });
    renderApp(app);
    openRoles(app);
    renderApp(app);
    press(app, "ESCAPE");
    openModels(app);
    renderApp(app);
    pressRepeated(app, "DOWN", 6);
    press(app, "ENTER");
    renderApp(app);
    press(app, "ESCAPE");
    press(app, "ESCAPE");
    openProfiles(app);
    renderApp(app);
    press(app, "ESCAPE");
    openProviders(app);
    renderApp(app);
    press(app, "ESCAPE");
    openValidate(app);
    renderApp(app);
    expect(calls).toBe(0);
    for (const file of CONFIG_FILES) {
      expect(readBytes(dir, file).equals(before.get(file)!)).toBe(true);
    }
    expect(readBytes(dir, "models.lock").equals(lockBefore)).toBe(true);
  });

  test("Models refresh confirmation cancel does nothing and confirm ignores keys while pending then reloads lock", async () => {
    const dir = makeCoreFixture();
    const calls: Array<{ coreDir: string }> = [];
    let resolveRefresh!: (value: RefreshModelsResult) => void;
    const pending = new Promise<RefreshModelsResult>((resolve) => {
      resolveRefresh = resolve;
    });
    const app = createConfigTui({
      coreDir: dir,
      refreshModels: (options) => {
        calls.push(options);
        writeLockFile(dir, makeMergedLock());
        return pending;
      },
    });

    let view = openModels(app);
    expect(view).toContain("models.lock: missing");
    view = pressRepeated(app, "DOWN", 6);
    expect(selectedLine(view)).toContain("Refresh models from providers");
    view = press(app, "ENTER");
    expect(view).toContain("alh config > Models > Refresh models");
    expect(view).toContain(
      "This will query enabled providers and update core/models.lock.",
    );
    expect(view).toContain("y to confirm or n/ESC to cancel");
    view = press(app, "char:n");
    expect(view).toContain("alh config > Models");
    expect(calls.length).toBe(0);
    expect(existsSync(path.join(dir, "models.lock"))).toBe(false);

    view = press(app, "ENTER");
    expect(view).toContain("alh config > Models > Refresh models");
    view = press(app, "ESCAPE");
    expect(view).toContain("alh config > Models");
    expect(calls.length).toBe(0);
    expect(existsSync(path.join(dir, "models.lock"))).toBe(false);

    view = press(app, "ENTER");
    view = press(app, "char:y");
    expect(calls.length).toBe(1);
    expect(calls[0]!.coreDir).toBe(dir);
    expect(view).toContain("Refreshing models...");
    expect(view).toContain("alh config > Models");
    expect(view).toContain("models.lock: missing");

    const pendingView = press(app, "ESCAPE");
    expect(pendingView).toContain("Refreshing models...");
    expect(pendingView).toContain("alh config > Models");

    resolveRefresh(
      makeRefreshResult(dir, {
        "opencode-go": {
          id: "opencode-go",
          enabled: true,
          status: "ok",
          model_count: 2,
          model_ids: [
            "opencode-go/deepseek-v4.1-flash",
            "opencode-go/deepseek-v4-mini",
          ],
        },
        strata: {
          id: "strata",
          enabled: true,
          status: "ok",
          model_count: 0,
          model_ids: [],
        },
        deepseek: {
          id: "deepseek",
          enabled: false,
          status: "skipped",
          model_count: 0,
          model_ids: [],
        },
        llama: {
          id: "llama",
          enabled: true,
          status: "error",
          error: "connection refused",
          errors: ["connection refused"],
          model_count: 0,
          model_ids: [],
        },
      }),
    );
    await flushAsync();
    view = renderApp(app);
    expect(view).toContain(
      "Models refreshed: ok=2 partial=0 error=1 skipped=1 models=2 errors=1 changed=yes",
    );
    expect(view).toContain("models.lock: ok");
    expect(view).toContain("opencode-go/deepseek-v4-mini [discovered]");
    expect(view).not.toContain("Refreshing models...");
    expect(app.shouldExit()).toBe(false);
    app.handleKey("char:q");
    expect(app.shouldExit()).toBe(true);
  });

  test("refresh rejection and invalid result report error status without affecting exit", async () => {
    const dir = makeCoreFixture();
    const rejectApp = createConfigTui({
      coreDir: dir,
      refreshModels: async () => {
        throw new Error("network down");
      },
    });
    let view = openModels(rejectApp);
    pressRepeated(rejectApp, "DOWN", 6);
    press(rejectApp, "ENTER");
    view = press(rejectApp, "char:y");
    expect(view).toContain("Refreshing models...");
    await flushAsync();
    view = renderApp(rejectApp);
    expect(view).toContain("Refresh failed: network down");
    expect(view).toContain("alh config > Models");
    expect(rejectApp.shouldExit()).toBe(false);
    rejectApp.handleKey("char:q");
    expect(rejectApp.shouldExit()).toBe(true);

    const invalidDir = makeCoreFixture();
    const invalidApp = createConfigTui({
      coreDir: invalidDir,
      refreshModels: async () => ({}) as unknown as RefreshModelsResult,
    });
    openModels(invalidApp);
    pressRepeated(invalidApp, "DOWN", 6);
    press(invalidApp, "ENTER");
    press(invalidApp, "char:y");
    await flushAsync();
    view = renderApp(invalidApp);
    expect(view).toContain("Refresh failed: invalid refresh result");
    expect(invalidApp.shouldExit()).toBe(false);
  });
});


describe("config TUI provider discovery status and cloud errors", () => {
  test("Providers screen shows discovery status, timestamps, observations, local errors, and skipped disabled cloud without alarm", () => {
    const dir = makeCoreFixture();
    writeLockFile(
      dir,
      makeMergedLock({
        deepseekStatus: "error",
        deepseekError: "prior auth failure",
      }),
    );
    const app = createConfigTui({ coreDir: dir });
    const view = openProviders(app);

    expect(view).toContain("alh config > Providers");
    expect(view).toContain(
      "opencode-go enabled=true locality=cloud data_class=external discovery_status=ok",
    );
    expect(view).toContain("fetched_at=");
    expect(view).toContain("last_attempt_at=");
    expect(view).toContain(
      "strata enabled=true locality=local data_class=internal discovery_status=ok",
    );
    expect(view).toContain("observations:");
    expect(view).toContain("strata-qwen4-1m");
    expect(view).toContain(
      "llama enabled=true locality=local data_class=internal discovery_status=error",
    );
    expect(view).toContain("errors: connection refused");
    expect(view).toContain(
      "deepseek enabled=false locality=cloud data_class=external status=unverified",
    );
    expect(view).toContain("discovery_status=skipped");
    expect(view).toContain("skipped: provider disabled");
    expect(view).not.toContain("CLOUD PROVIDER ERROR");
    expect(view).not.toContain("prior auth failure");
    expect(view).toContain("Check providers");
  });

  test("enabled cloud provider failures render error-styled cloud notices distinct from local errors", () => {
    const dir = makeCoreFixture();
    writeLockFile(
      dir,
      makeMergedLock({
        opencodeStatus: "error",
        opencodeError: "auth_failed: unauthorized",
        opencodeErrors: ["auth_failed: unauthorized"],
        deepseekStatus: "error",
        deepseekError:
          "auth_missing: environment variable DEEPSEEK_API_KEY is not set",
        deepseekErrors: [
          "auth_missing: environment variable DEEPSEEK_API_KEY is not set",
        ],
      }),
    );
    rewriteYaml(dir, "providers.yaml", (doc) => {
      doc.providers.deepseek.enabled = true;
    });
    const app = createConfigTui({ coreDir: dir });
    openProviders(app);
    const raw = app.render({ columns: 100, rows: 30 });
    const view = stripAnsi(raw);

    expect(view).toContain(
      "CLOUD PROVIDER ERROR opencode-go: auth_failed: unauthorized",
    );
    expect(view).toContain(
      "CLOUD PROVIDER ERROR deepseek: auth_missing: environment variable DEEPSEEK_API_KEY is not set",
    );
    expect(raw).toMatch(/\x1b\[31mCLOUD PROVIDER ERROR opencode-go:/);
    expect(view).toContain("llama enabled=true locality=local");
    expect(view).toContain("discovery_status=error");
    expect(view).toContain("errors: connection refused");
    expect(view).not.toContain("CLOUD PROVIDER ERROR llama");
    expect(view).not.toContain("Error loading configuration");
  });

  test("Check providers confirmation cancel does nothing and confirm reloads lock with cloud error in screen and refresh status", async () => {
    const dir = makeCoreFixture();
    const calls: Array<{ coreDir: string }> = [];
    let resolveRefresh!: (value: RefreshModelsResult) => void;
    const pending = new Promise<RefreshModelsResult>((resolve) => {
      resolveRefresh = resolve;
    });
    const app = createConfigTui({
      coreDir: dir,
      refreshModels: (options) => {
        calls.push(options);
        writeLockFile(
          dir,
          makeMergedLock({
            opencodeStatus: "error",
            opencodeError: "auth_failed: unauthorized",
            opencodeErrors: ["auth_failed: unauthorized"],
          }),
        );
        return pending;
      },
    });

    let view = openProviders(app);
    expect(view).toContain("Check providers");
    view = pressRepeated(app, "DOWN", 4);
    expect(selectedLine(view)).toContain("Check providers");
    view = press(app, "ENTER");
    expect(view).toContain("alh config > Providers > Check providers");
    expect(view).toContain(
      "This will query enabled providers, update core/models.lock, and reload provider status.",
    );
    view = press(app, "char:n");
    expect(view).toContain("alh config > Providers");
    expect(calls.length).toBe(0);
    expect(existsSync(path.join(dir, "models.lock"))).toBe(false);

    view = press(app, "ENTER");
    view = press(app, "char:y");
    expect(calls.length).toBe(1);
    expect(calls[0]!.coreDir).toBe(dir);
    expect(view).toContain("Refreshing models...");
    expect(view).toContain("alh config > Providers");

    resolveRefresh(
      makeRefreshResult(dir, {
        "opencode-go": {
          id: "opencode-go",
          enabled: true,
          status: "error",
          error: "auth_failed: unauthorized",
          errors: ["auth_failed: unauthorized"],
          model_count: 0,
          model_ids: [],
        },
        strata: {
          id: "strata",
          enabled: true,
          status: "ok",
          model_count: 0,
          model_ids: [],
        },
        deepseek: {
          id: "deepseek",
          enabled: false,
          status: "skipped",
          model_count: 0,
          model_ids: [],
        },
        llama: {
          id: "llama",
          enabled: true,
          status: "error",
          error: "connection refused",
          errors: ["connection refused"],
          model_count: 0,
          model_ids: [],
        },
      }),
    );
    await flushAsync();
    const raw = app.render({ columns: 100, rows: 30 });
    view = stripAnsi(raw);
    expect(view).toContain("alh config > Providers");
    expect(view).toContain(
      "Models refreshed: ok=1 partial=0 error=2 skipped=1 models=0 errors=2 changed=yes",
    );
    expect(view).toContain(
      "CLOUD PROVIDER ERROR opencode-go: auth_failed: unauthorized",
    );
    expect(view).toContain("discovery_status=error");
    expect(view).toContain("Check providers");
    expect(raw).toMatch(/\x1b\[31mCLOUD PROVIDER ERROR opencode-go:/);
    expect(view).not.toContain("alh config > Error");
  });
});
