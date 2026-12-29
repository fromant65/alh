import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { stringify, parse } from "yaml";
import { listBackups } from "../src/config/backups";
import {
  setModel,
  setProviderEnabled,
  setRole,
} from "../src/config/management";
import type { RefreshModelsResult } from "../src/config/model-discovery";
import {
  compactionOptions,
  createConfigTui,
  parseInputChunk,
  renderFrame,
  runConfigTui,
  stripAnsi,
  truncateToWidth,
  wrapToWidth,
} from "../src/config/tui";
import * as tui from "../src/config/tui";

const createInputParser = tui.createInputParser;
const textWidth = tui.textWidth;

const fixturesCore = path.join(import.meta.dir, "fixtures", "core");
const CONFIG_FILES = ["roles.yaml", "models.yaml", "providers.yaml", "profiles.yaml"] as const;

const tempDirs: string[] = [];
let originalStateHome: string | undefined;
let stateHome = "";

beforeEach(() => {
  originalStateHome = process.env.XDG_STATE_HOME;
  stateHome = mkdtempSync(path.join(tmpdir(), "alh-tui-robust-state-"));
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
  const dir = mkdtempSync(path.join(tmpdir(), "alh-tui-robust-"));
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

function makeRobustLock(options: {
  opencodeStatus?: string;
  opencodeError?: string;
} = {}): any {
  const now = new Date().toISOString();
  const opencodeStatus = options.opencodeStatus ?? "ok";
  const opencode: Record<string, unknown> = {
    status: opencodeStatus,
    source: "provider_catalog",
    last_attempt_at: now,
    models: [
      {
        id: "opencode-go/deepseek-v4.1-flash",
        source: "provider_catalog",
      },
      {
        id: "opencode-go/deepseek-v4-mini",
        provider_model_id: "deepseek-v4-mini",
        display_name: "DeepSeek V4 Mini",
        source: "provider_catalog",
        capabilities: { tools: true, source: "provider_catalog" },
        limits: { context: 128000, source: "provider_catalog" },
        runtime: { status: "available" },
      },
    ],
  };
  if (opencodeStatus === "ok") opencode["fetched_at"] = now;
  if (options.opencodeError !== undefined) {
    opencode["error"] = options.opencodeError;
    opencode["errors"] = [options.opencodeError];
  }
  return {
    version: 1,
    generated_at: now,
    providers: {
      "opencode-go": opencode,
      strata: {
        status: "ok",
        source: "provider_catalog",
        fetched_at: now,
        last_attempt_at: now,
        models: [],
      },
      llama: {
        status: "ok",
        source: "provider_catalog",
        fetched_at: now,
        last_attempt_at: now,
        models: [],
      },
      deepseek: { status: "skipped", models: [] },
    },
  };
}

function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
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

function selectedLine(view: string): string {
  return view.split("\n").find((line) => line.startsWith("> ")) ?? "";
}

function resetHomeSelection(app: ReturnType<typeof createConfigTui>): void {
  for (let index = 0; index < 5; index += 1) {
    app.handleKey("UP");
  }
}

function openRoles(app: ReturnType<typeof createConfigTui>): void {
  resetHomeSelection(app);
  app.handleKey("ENTER");
}

function openModels(app: ReturnType<typeof createConfigTui>): void {
  resetHomeSelection(app);
  app.handleKey("DOWN");
  app.handleKey("ENTER");
}

function openProviders(app: ReturnType<typeof createConfigTui>): void {
  resetHomeSelection(app);
  app.handleKey("DOWN");
  app.handleKey("DOWN");
  app.handleKey("DOWN");
  app.handleKey("ENTER");
}

function expectAsciiFrameFits(view: string, columns: number, rows: number): void {
  const lines = view.split("\n");
  expect(lines.length).toBeLessThanOrEqual(rows);
  for (const line of lines) {
    expect(Array.from(stripAnsi(line)).length).toBeLessThanOrEqual(columns);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(label)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

class FakeInput extends EventEmitter {
  isTTY = true;
  rawModes: boolean[] = [];
  resumes = 0;
  pauses = 0;

  setRawMode(mode: boolean): this {
    this.rawModes.push(mode);
    return this;
  }

  resume(): this {
    this.resumes += 1;
    return this;
  }

  pause(): this {
    this.pauses += 1;
    return this;
  }

  pushText(text: string | Buffer): void {
    this.emit("data", typeof text === "string" ? Buffer.from(text) : text);
  }
}

class FakeOutput extends EventEmitter {
  isTTY = true;
  columns: number;
  rows: number;
  writes: string[] = [];

  constructor(columns = 100, rows = 30) {
    super();
    this.columns = columns;
    this.rows = rows;
  }

  write(chunk: string): boolean {
    this.writes.push(chunk);
    return true;
  }

  get rendered(): string {
    return this.writes.join("");
  }

  get lastFrame(): string {
    const frames = this.writes.filter((entry) => entry.includes("alh config"));
    return frames[frames.length - 1] ?? "";
  }
}

describe("preview compare-and-swap", () => {
  test("management mutations reject a stale expected hash without writes or backups", () => {
    const dir = makeCoreFixture();
    const before = new Map(
      CONFIG_FILES.map((file) => [file, readBytes(dir, file)]),
    );
    const rolesBefore = readBytes(dir, "roles.yaml");
    const actual = sha256(rolesBefore);
    const wrong = "0".repeat(64);

    let message = "";
    try {
      setRole({
        coreDir: dir,
        roleId: "orchestrator",
        model: "opencode-go/hy4-flash",
        expectedBeforeSha256: wrong,
      });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toMatch(/changed since preview|stale/i);
    expect(message).toContain(wrong);
    expect(message).toContain(actual);

    expect(() =>
      setRole({
        coreDir: dir,
        roleId: "orchestrator",
        model: "opencode-go/hy4-flash",
        expectedBeforeSha256: wrong,
        dryRun: true,
      }),
    ).toThrow(/changed since preview|stale/i);
    expect(() =>
      setModel({
        coreDir: dir,
        modelId: "opencode-go/deepseek-v4.1-flash",
        compaction: "1m",
        expectedBeforeSha256: wrong,
      }),
    ).toThrow(/changed since preview|stale/i);
    expect(() =>
      setProviderEnabled({
        coreDir: dir,
        providerId: "deepseek",
        enabled: true,
        expectedBeforeSha256: wrong,
      }),
    ).toThrow(/changed since preview|stale/i);

    for (const file of CONFIG_FILES) {
      expect(readBytes(dir, file).equals(before.get(file)!)).toBe(true);
      expect(backupNames(dir, file)).toEqual([]);
    }
    expect(coreBackups(dir, "roles.yaml")).toEqual([]);
    expect(coreBackups(dir, "models.yaml")).toEqual([]);
    expect(coreBackups(dir, "providers.yaml")).toEqual([]);
  });

  test("management mutations accept a matching expected hash for dry-run and apply", () => {
    const dir = makeCoreFixture();
    const before = readBytes(dir, "roles.yaml");
    const expected = sha256(before);

    const preview = setRole({
      coreDir: dir,
      roleId: "orchestrator",
      model: "opencode-go/hy4-flash",
      expectedBeforeSha256: expected,
      dryRun: true,
    });
    expect(preview.changed).toBe(true);
    expect(preview.dryRun).toBe(true);
    expect(preview.beforeSha256).toBe(expected);
    expect(readBytes(dir, "roles.yaml").equals(before)).toBe(true);

    const applied = setRole({
      coreDir: dir,
      roleId: "orchestrator",
      model: "opencode-go/hy4-flash",
      expectedBeforeSha256: expected,
    });
    expect(applied.changed).toBe(true);
    expect(applied.beforeSha256).toBe(expected);
    expect(readBytes(dir, "roles.yaml").equals(before)).toBe(false);
    expect(coreBackups(dir, "roles.yaml").length).toBe(1);
    expect(backupNames(dir, "roles.yaml")).toEqual([]);
  });

  test("TUI Roles screen is read-only and never writes or opens a preview", () => {
    const dir = makeCoreFixture();
    const before = new Map(
      CONFIG_FILES.map((file) => [file, readBytes(dir, file)]),
    );
    const app = createConfigTui({ coreDir: dir });
    openRoles(app);
    expect(renderApp(app)).toContain("Active profile: sequential");
    press(app, "ENTER");
    press(app, "DOWN");
    press(app, "ENTER");
    const view = press(app, "ENTER");
    expect(view).toContain("alh config > Roles");
    expect(view).not.toContain("Preview & apply");
    expect(view).not.toContain("--- a/roles.yaml");
    for (const file of CONFIG_FILES) {
      expect(readBytes(dir, file).equals(before.get(file)!)).toBe(true);
      expect(backupNames(dir, file)).toEqual([]);
    }
    expect(coreBackups(dir, "roles.yaml")).toEqual([]);

    const externalText = `${readText(dir, "roles.yaml")}# external edit\n`;
    writeText(dir, "roles.yaml", externalText);
    const externalBytes = readBytes(dir, "roles.yaml");
    const after = press(app, "char:y");
    expect(after).toContain("alh config > Roles");
    expect(after).not.toContain("Applied roles.yaml");
    expect(readText(dir, "roles.yaml")).toBe(externalText);
    expect(readBytes(dir, "roles.yaml").equals(externalBytes)).toBe(true);
    expect(backupNames(dir, "roles.yaml")).toEqual([]);
    expect(coreBackups(dir, "roles.yaml")).toEqual([]);
  });

  test("TUI model and provider previews also reject stale files", () => {
    const modelDir = makeCoreFixture();
    const modelApp = createConfigTui({ coreDir: modelDir });
    openModels(modelApp);
    press(modelApp, "ENTER");
    expect(selectedLine(renderApp(modelApp))).toContain(
      "Compaction: unprofiled",
    );
    press(modelApp, "ENTER");
    press(modelApp, "DOWN");
    press(modelApp, "ENTER");
    press(modelApp, "DOWN");
    press(modelApp, "DOWN");
    expect(press(modelApp, "ENTER")).toContain("--- a/models.yaml");
    const externalModels = `${readText(modelDir, "models.yaml")}# external\n`;
    writeText(modelDir, "models.yaml", externalModels);
    const modelView = press(modelApp, "char:y");
    expect(modelView).toMatch(/changed since preview|stale/i);
    expect(readText(modelDir, "models.yaml")).toBe(externalModels);
    expect(coreBackups(modelDir, "models.yaml")).toEqual([]);

    const providerDir = makeCoreFixture();
    const providerApp = createConfigTui({ coreDir: providerDir });
    openProviders(providerApp);
    press(providerApp, "ENTER");
    press(providerApp, "ENTER");
    press(providerApp, "DOWN");
    expect(press(providerApp, "ENTER")).toContain("--- a/providers.yaml");
    const externalProviders = `${readText(providerDir, "providers.yaml")}# external\n`;
    writeText(providerDir, "providers.yaml", externalProviders);
    const providerView = press(providerApp, "char:y");
    expect(providerView).toMatch(/changed since preview|stale/i);
    expect(readText(providerDir, "providers.yaml")).toBe(externalProviders);
    expect(coreBackups(providerDir, "providers.yaml")).toEqual([]);
  });
});

describe("terminal restore on signals", () => {
  test("SIGINT, SIGTERM, and SIGHUP restore terminal once and clean listeners", async () => {
    const dir = makeCoreFixture();
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
      const input = new FakeInput();
      const output = new FakeOutput();
      const signals = new EventEmitter();
      const promise = runConfigTui({
        coreDir: dir,
        input: input as any,
        output: output as any,
        signalSource: signals,
      });
      signals.emit(signal);
      await withTimeout(
        promise,
        500,
        `runner did not resolve on ${signal}`,
      );

      expect(output.rendered).toContain("\x1b[?1049h");
      expect(output.rendered).toContain("\x1b[?25l");
      expect(output.rendered).toContain("\x1b[0m");
      expect(output.rendered).toContain("\x1b[?25h");
      expect(output.rendered).toContain("\x1b[?1049l");
      expect(
        output.rendered.split("\x1b[?1049l").length - 1,
      ).toBe(1);
      expect(input.rawModes[0]).toBe(true);
      expect(input.rawModes[input.rawModes.length - 1]).toBe(false);
      expect(input.pauses).toBeGreaterThan(0);
      expect(input.listenerCount("data")).toBe(0);
      expect(output.listenerCount("resize")).toBe(0);
      expect(signals.listenerCount("SIGINT")).toBe(0);
      expect(signals.listenerCount("SIGTERM")).toBe(0);
      expect(signals.listenerCount("SIGHUP")).toBe(0);
    }
  });

  test("cleanup is idempotent and clears pending escape timers on exit", async () => {
    const dir = makeCoreFixture();
    const input = new FakeInput();
    const output = new FakeOutput();
    const signals = new EventEmitter();
    const promise = runConfigTui({
      coreDir: dir,
      input: input as any,
      output: output as any,
      signalSource: signals,
    });
    input.pushText("\x1b");
    signals.emit("SIGTERM");
    await withTimeout(promise, 500, "runner did not settle on SIGTERM");
    const writesAfterExit = output.writes.length;
    await delay(80);
    expect(output.writes.length).toBe(writesAfterExit);
    expect(
      output.rendered.split("\x1b[?1049l").length - 1,
    ).toBe(1);
  });
});

describe("stateful input parser", () => {
  test("buffers incomplete escape sequences across chunks", () => {
    const splitCsi = createInputParser();
    expect(splitCsi.feed("\x1b")).toEqual([]);
    expect(splitCsi.feed("[A")).toEqual(["UP"]);
    expect(splitCsi.feed("\x1b[1")).toEqual([]);
    expect(splitCsi.feed("~")).toEqual(["HOME"]);
    expect(splitCsi.feed("\x1b[4")).toEqual([]);
    expect(splitCsi.feed("~")).toEqual(["END"]);

    const splitSso = createInputParser();
    expect(splitSso.feed("\x1bO")).toEqual([]);
    expect(splitSso.feed("B")).toEqual(["DOWN"]);
    expect(splitSso.feed("\x1b")).toEqual([]);
    expect(splitSso.feed("OC")).toEqual(["RIGHT"]);

    const splitOsc = createInputParser();
    expect(splitOsc.feed("\x1b]0;ti")).toEqual([]);
    expect(splitOsc.feed("tle\x07x")).toEqual(["char:x"]);
  });

  test("aborts unterminated OSC on C0 controls without swallowing Ctrl-C or following keys", () => {
    const parser = createInputParser();
    expect(parser.feed("\x1b]")).toEqual([]);
    expect(parser.hasPendingEscape()).toBe(true);
    expect(parser.feed("\x03")).toEqual(["CTRL_C"]);
    expect(parser.hasPendingEscape()).toBe(false);
    expect(parser.feed("q")).toEqual(["char:q"]);

    expect(parseInputChunk("\x1b]0;title\x03q")).toEqual([
      "CTRL_C",
      "char:q",
    ]);
  });

  test("handles ESC inside OSC as ST terminator, incomplete tail, or abort", () => {
    expect(parseInputChunk("\x1b]0;title\x1b\\q")).toEqual(["char:q"]);

    const splitSt = createInputParser();
    expect(splitSt.feed("\x1b]0;title\x1b")).toEqual([]);
    expect(splitSt.hasPendingEscape()).toBe(true);
    expect(splitSt.feed("\\q")).toEqual(["char:q"]);

    expect(parseInputChunk("\x1b]0;title\x1b[A")).toEqual(["UP"]);
    expect(parseInputChunk("\x1b]0;title\x1bq")).toEqual([
      "ESCAPE",
      "char:q",
    ]);
  });

  test("reports any pending incomplete escape sequence and flush clears it", () => {
    for (const sequence of ["\x1b", "\x1b[", "\x1bO", "\x1b]0;title"]) {
      const parser = createInputParser();
      expect(parser.feed(sequence)).toEqual([]);
      expect(parser.hasPendingEscape()).toBe(true);
      expect(parser.flush()).toEqual(sequence === "\x1b" ? ["ESCAPE"] : []);
      expect(parser.hasPendingEscape()).toBe(false);
      expect(parser.feed("q")).toEqual(["char:q"]);
    }

    const csi = createInputParser();
    expect(csi.feed("\x1b[")).toEqual([]);
    expect(csi.flush()).toEqual([]);
    expect(csi.hasPendingEscape()).toBe(false);
    expect(csi.feed("A")).toEqual(["char:A"]);
  });

  test("bounds unterminated OSC and CSI pending state and recovers", () => {
    const hugeOsc = createInputParser();
    expect(hugeOsc.feed(`\x1b]${"a".repeat(100_000)}`)).toEqual([]);
    expect(hugeOsc.hasPendingEscape()).toBe(false);
    expect(hugeOsc.flush()).toEqual([]);
    expect(hugeOsc.feed("q")).toEqual(["char:q"]);

    const hugeCsi = createInputParser();
    expect(hugeCsi.feed(`\x1b[${"1".repeat(100_000)}`)).toEqual([]);
    expect(hugeCsi.hasPendingEscape()).toBe(false);
    expect(hugeCsi.flush()).toEqual([]);
    expect(hugeCsi.feed("q")).toEqual(["char:q"]);

    const bounded = createInputParser();
    expect(bounded.feed(`\x1b]0;${"a".repeat(1000)}`)).toEqual([]);
    expect(bounded.hasPendingEscape()).toBe(true);
    expect(bounded.flush()).toEqual([]);
    expect(bounded.feed("q")).toEqual(["char:q"]);
  });

  test("keeps complete chunk behavior and emits pending ESC on flush only", () => {
    expect(parseInputChunk("\x1b[A\x1b[B\r\x7f\x08\x1b\x03")).toEqual([
      "UP",
      "DOWN",
      "ENTER",
      "BACKSPACE",
      "BACKSPACE",
      "ESCAPE",
      "CTRL_C",
    ]);
    expect(parseInputChunk("\x1b[")).toEqual([]);

    const parser = createInputParser();
    expect(parser.feed("\x1b")).toEqual([]);
    expect(parser.flush()).toEqual(["ESCAPE"]);
    expect(parser.flush()).toEqual([]);

    const second = createInputParser();
    expect(second.feed("\x1b")).toEqual([]);
    expect(second.feed("q")).toEqual(["ESCAPE", "char:q"]);

    const incomplete = createInputParser();
    expect(incomplete.feed("\x1b[")).toEqual([]);
    expect(incomplete.flush()).toEqual([]);
    expect(incomplete.feed("A")).toEqual(["char:A"]);
  });

  test("runner navigates split arrow keys without cancelling the screen", async () => {
    const dir = makeCoreFixture();
    const input = new FakeInput();
    const output = new FakeOutput();
    const signals = new EventEmitter();
    const promise = runConfigTui({
      coreDir: dir,
      input: input as any,
      output: output as any,
      signalSource: signals,
    });
    input.pushText("\r");
    expect(stripAnsi(output.lastFrame)).toContain("alh config > Roles");
    input.pushText("\x1b");
    input.pushText("[B");
    await delay(10);
    const view = stripAnsi(output.lastFrame);
    expect(view).toContain("alh config > Roles");
    expect(selectedLine(view)).toContain("builder");
    await delay(70);
    expect(stripAnsi(output.lastFrame)).toContain("alh config > Roles");
    input.pushText("q");
    await withTimeout(promise, 500, "runner did not exit on q");
  });

  test("runner recovers from Alt+] via timeout or Ctrl-C instead of freezing", async () => {
    const dir = makeCoreFixture();

    const input = new FakeInput();
    const output = new FakeOutput();
    const signals = new EventEmitter();
    const promise = runConfigTui({
      coreDir: dir,
      input: input as any,
      output: output as any,
      signalSource: signals,
    });
    input.pushText("\r");
    expect(stripAnsi(output.lastFrame)).toContain("alh config > Roles");
    input.pushText("\x1b]");
    expect(stripAnsi(output.lastFrame)).toContain("alh config > Roles");
    await delay(80);
    input.pushText("\x1b[B");
    const navigated = stripAnsi(output.lastFrame);
    expect(navigated).toContain("alh config > Roles");
    expect(selectedLine(navigated)).toContain("builder");
    input.pushText("q");
    await withTimeout(promise, 500, "runner did not exit on q after OSC timeout");

    const ctrlInput = new FakeInput();
    const ctrlOutput = new FakeOutput();
    const ctrlSignals = new EventEmitter();
    const ctrlPromise = runConfigTui({
      coreDir: dir,
      input: ctrlInput as any,
      output: ctrlOutput as any,
      signalSource: ctrlSignals,
    });
    ctrlInput.pushText("\r");
    expect(stripAnsi(ctrlOutput.lastFrame)).toContain("alh config > Roles");
    ctrlInput.pushText("\x1b]");
    ctrlInput.pushText("\x03");
    await withTimeout(
      ctrlPromise,
      500,
      "runner did not exit on Ctrl-C after incomplete OSC",
    );
  });

  test("runner emits lone ESC after timeout and clears the timer", async () => {
    const dir = makeCoreFixture();
    const input = new FakeInput();
    const output = new FakeOutput();
    const signals = new EventEmitter();
    const promise = runConfigTui({
      coreDir: dir,
      input: input as any,
      output: output as any,
      signalSource: signals,
    });
    input.pushText("\r");
    expect(stripAnsi(output.lastFrame)).toContain("alh config > Roles");
    input.pushText("\x1b");
    expect(stripAnsi(output.lastFrame)).toContain("alh config > Roles");
    await delay(80);
    expect(stripAnsi(output.lastFrame)).toContain("alh config - Home");
    input.pushText("q");
    await withTimeout(promise, 500, "runner did not exit on q");
  });
});

describe("navigation, small screens, compaction, and invalid tier", () => {
  test("Error -> Validate -> ESC returns to Error and clears validation result", () => {
    const dir = makeCoreFixture();
    rmSync(path.join(dir, "roles.yaml"));
    const app = createConfigTui({ coreDir: dir });
    expect(renderApp(app)).toContain("alh config > Error");
    app.handleKey("ENTER");
    const validateView = renderApp(app);
    expect(validateView).toContain("alh config > Validate");
    const back = press(app, "ESCAPE");
    expect(back).toContain("alh config > Error");
    expect(back).toContain("Error loading configuration");
    expect(back).not.toContain("alh config - Home");
  });

  test("Home -> Validate -> ESC returns to Home", () => {
    const dir = makeCoreFixture();
    const app = createConfigTui({ coreDir: dir });
    resetHomeSelection(app);
    app.handleKey("DOWN");
    app.handleKey("DOWN");
    app.handleKey("DOWN");
    app.handleKey("DOWN");
    app.handleKey("ENTER");
    expect(renderApp(app)).toContain("alh config > Validate");
    const back = press(app, "ESCAPE");
    expect(back).toContain("alh config - Home");
    expect(selectedLine(back)).toContain("Validate");
  });

  test("tiny terminals keep selected Home and edit rows visible", () => {
    const dir = makeCoreFixture();
    for (const rows of [6, 8]) {
      const app = createConfigTui({ coreDir: dir });
      for (let index = 0; index < 4; index += 1) app.handleKey("DOWN");
      const view = stripAnsi(app.render({ columns: 40, rows }));
      expect(selectedLine(view)).toContain("Validate");
      expectAsciiFrameFits(view, 40, rows);
    }

    const roleApp = createConfigTui({ coreDir: dir });
    openRoles(roleApp);
    const roleView = press(roleApp, "DOWN", 40, 6);
    expect(roleView).toContain("Active profile: sequential");
    expect(selectedLine(roleView)).toContain("builder");
    expect(roleView).not.toContain("Preview & apply");
    expectAsciiFrameFits(roleView, 40, 6);

    const modelApp = createConfigTui({ coreDir: dir });
    openModels(modelApp);
    press(modelApp, "ENTER");
    for (let index = 0; index < 2; index += 1) modelApp.handleKey("DOWN");
    const noChangeModel = press(modelApp, "ENTER", 40, 5);
    expect(noChangeModel).toContain("No changes");
    expect(selectedLine(noChangeModel)).toContain("Preview & apply");
    expectAsciiFrameFits(noChangeModel, 40, 5);

    const providerApp = createConfigTui({ coreDir: dir });
    openProviders(providerApp);
    press(providerApp, "ENTER");
    providerApp.handleKey("DOWN");
    const noChangeProvider = press(providerApp, "ENTER", 40, 4);
    expect(noChangeProvider).toContain("No changes");
    expect(selectedLine(noChangeProvider)).toContain("Preview & apply");
    expectAsciiFrameFits(noChangeProvider, 40, 4);
  });

  test("compactionOptions always includes unprofiled even without profiles.yaml", () => {
    const dir = makeCoreFixture();
    rmSync(path.join(dir, "policies"), { recursive: true, force: true });
    expect(
      compactionOptions(dir, [{ compaction: "custom" }], "custom"),
    ).toEqual(["unprofiled", "custom"]);
    expect(compactionOptions(dir, [], undefined)).toEqual(["unprofiled"]);
  });

  test("Roles keeps the selected role visible when wrapped active profile info exceeds body rows", () => {
    const dir = makeCoreFixture();
    rewriteYaml(dir, "profiles.yaml", (doc) => {
      doc.active = `invalid-${"very-long-profile-name-".repeat(8)}`;
    });
    const app = createConfigTui({ coreDir: dir });
    openRoles(app);
    const view = renderApp(app, 20, 6);
    expect(view).toContain("Active profile:");
    expect(selectedLine(view)).toContain("orchestrator");
    expectAsciiFrameFits(view, 20, 6);

    const down = press(app, "DOWN", 20, 6);
    expect(selectedLine(down)).toContain("builder");
    expectAsciiFrameFits(down, 20, 6);

    const oneRow = press(app, "DOWN", 20, 3);
    expectAsciiFrameFits(oneRow, 20, 3);
    const zeroRows = renderApp(app, 20, 2);
    expectAsciiFrameFits(zeroRows, 20, 2);
  });

  test("Roles with no roles still reports the empty list on narrow terminals", () => {
    const dir = makeCoreFixture();
    rewriteYaml(dir, "roles.yaml", (doc) => {
      doc.roles = [];
    });
    const app = createConfigTui({ coreDir: dir });
    openRoles(app);
    const view = renderApp(app, 20, 6);
    expect(view).toContain("(no roles)");
    expectAsciiFrameFits(view, 20, 6);
  });

  test("missing and null role tiers render as (none) without rewriting roles.yaml", () => {
    const dir = makeCoreFixture();
    rewriteYaml(dir, "roles.yaml", (doc) => {
      delete doc.roles[0].tier;
      doc.roles[1].tier = null;
    });
    const beforeBytes = readBytes(dir, "roles.yaml");
    const app = createConfigTui({ coreDir: dir });
    openRoles(app);
    const view = renderApp(app, 120, 60);
    expect(view).toContain("orchestrator tier=(none) active=true");
    expect(view).toContain("builder tier=(none) active=true");
    expect(view).not.toContain("orchestrator tier=lead");
    expect(view).not.toContain("builder tier=lead");
    expect(readBytes(dir, "roles.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "roles.yaml")).toEqual([]);
  });

  test("invalid stored role tier renders raw in read-only Roles without rewriting the file", () => {
    const dir = makeCoreFixture();
    rewriteYaml(dir, "roles.yaml", (doc) => {
      doc.roles[0].tier = "supervisor";
    });
    const beforeBytes = readBytes(dir, "roles.yaml");
    const app = createConfigTui({ coreDir: dir });
    openRoles(app);
    let view = renderApp(app, 120, 60);
    expect(view).toContain("orchestrator tier=supervisor active=true");
    expect(view).not.toContain("orchestrator tier=lead");

    press(app, "ENTER");
    press(app, "DOWN");
    press(app, "DOWN");
    view = press(app, "ENTER", 120, 60);
    expect(view).toContain("orchestrator tier=supervisor active=true");
    expect(view).not.toContain("Preview & apply");
    expect(readBytes(dir, "roles.yaml").equals(beforeBytes)).toBe(true);
    expect(readText(dir, "roles.yaml")).toContain("tier: supervisor");
    expect((parse(readText(dir, "roles.yaml")) as any).roles[0].tier).toBe(
      "supervisor",
    );
    expect(backupNames(dir, "roles.yaml")).toEqual([]);
  });
});

describe("renderer sanitization and cell widths", () => {
  test("control and ESC bytes in header/body/status/footer are stripped before styling", () => {
    const raw = renderFrame({
      header: "Head\x1b[2J\x07\x7f",
      body: [{ text: "Body\x1b[31mRED\x00end" }],
      status: "Status\x1b[0m\x9b",
      footer: "Foot\x1b]0;title\x07",
      columns: 80,
      rows: 12,
    });
    expect(raw).not.toContain("\x1b[2J");
    expect(raw).not.toContain("\x1b[31m");
    expect(raw).not.toContain("\x07");
    expect(raw).not.toContain("\x7f");
    expect(raw).not.toContain("\x00");
    expect(raw).not.toContain("\x9b");
    expect(raw).toContain("\x1b[1m");
    const stripped = stripAnsi(raw);
    expect(stripped).toContain("Head");
    expect(stripped).toContain("Body");
    expect(stripped).toContain("RED");
    expect(stripped).toContain("Status");
    expect(stripped).toContain("Foot");
    for (const line of stripped.split("\n")) {
      expect(line).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
    }
  });

  test("textWidth counts ASCII, wide CJK/emoji, and combining marks", () => {
    expect(textWidth("abc")).toBe(3);
    expect(textWidth("漢")).toBe(2);
    expect(textWidth("漢字")).toBe(4);
    expect(textWidth("😀")).toBe(2);
    expect(textWidth("e\u0301")).toBe(1);
    expect(textWidth("a\u0301b")).toBe(2);
  });

  test("wide and combining text truncates and wraps within columns without splitting surrogates", () => {
    expect(truncateToWidth("abc", 2)).toBe("ab");
    expect(truncateToWidth("漢字漢字", 5)).toBe("漢字");
    expect(truncateToWidth("😀😀", 3)).toBe("😀");
    expect(truncateToWidth("e\u0301e\u0301", 1)).toBe("e\u0301");

    const wrappedWide = wrapToWidth("漢字漢字漢字", 4);
    expect(wrappedWide).toEqual(["漢字", "漢字", "漢字"]);
    for (const line of wrappedWide) expect(textWidth(line)).toBeLessThanOrEqual(4);

    const wrappedCombining = wrapToWidth("e\u0301e\u0301e\u0301", 2);
    expect(wrappedCombining).toEqual(["e\u0301e\u0301", "e\u0301"]);
    for (const line of wrappedCombining) {
      expect(textWidth(line)).toBeLessThanOrEqual(2);
    }
  });

  test("renderFrame keeps wide/combining text within terminal columns and rows", () => {
    const raw = renderFrame({
      header: "見出しヘッダー",
      body: [
        { text: "漢字漢字漢字漢字" },
        { text: "e\u0301e\u0301e\u0301e\u0301e\u0301" },
        { text: "😀😀😀😀😀" },
      ],
      status: "状態ステータス漢字",
      footer: "フッター漢字",
      columns: 7,
      rows: 8,
    });
    const lines = raw.split("\n");
    expect(lines.length).toBeLessThanOrEqual(8);
    for (const line of lines) {
      expect(textWidth(stripAnsi(line))).toBeLessThanOrEqual(7);
    }
  });
});


describe("discovered model cache, cloud notice, and refresh robustness", () => {
  test("Models list, discovered detail, Providers cloud error, and refresh confirmation fit small terminals", () => {
    const dir = makeCoreFixture();
    writeLockFile(
      dir,
      makeRobustLock({
        opencodeStatus: "error",
        opencodeError: "auth_failed: unauthorized",
      }),
    );
    const app = createConfigTui({ coreDir: dir });
    openModels(app);
    let view = renderApp(app, 40, 12);
    expectAsciiFrameFits(view, 40, 12);
    expect(view).toContain("models.lock:");

    for (let index = 0; index < 6; index += 1) app.handleKey("DOWN");
    view = renderApp(app, 40, 12);
    expect(selectedLine(view)).toContain("opencode-go/deepseek-v4-mini");
    expectAsciiFrameFits(view, 40, 12);

    app.handleKey("ENTER");
    view = renderApp(app, 40, 12);
    expect(view).toContain("alh config > Models > Detail");
    expect(view).toContain("Read-only");
    expectAsciiFrameFits(view, 40, 12);

    for (let index = 0; index < 20; index += 1) app.handleKey("DOWN");
    view = renderApp(app, 40, 12);
    expect(view).toContain("refresh hint:");
    expectAsciiFrameFits(view, 40, 12);

    app.handleKey("ESCAPE");
    app.handleKey("ESCAPE");
    openProviders(app);
    view = renderApp(app, 40, 12);
    expect(view).toContain("CLOUD PROVIDER ERROR opencode-go:");
    expectAsciiFrameFits(view, 40, 12);

    for (let index = 0; index < 4; index += 1) app.handleKey("DOWN");
    view = renderApp(app, 40, 12);
    expect(selectedLine(view)).toContain("Check providers");
    expectAsciiFrameFits(view, 40, 12);
    app.handleKey("ENTER");
    view = renderApp(app, 40, 12);
    expect(view).toContain("alh config > Providers > Check providers");
    expect(view).toContain("y confirm");
    expectAsciiFrameFits(view, 40, 12);
  });

  test("runner redraws after injected async refresh and exits cleanly", async () => {
    const dir = makeCoreFixture();
    const input = new FakeInput();
    const output = new FakeOutput();
    const signals = new EventEmitter();
    const calls: string[] = [];
    let resolveRefresh!: (value: RefreshModelsResult) => void;
    const pending = new Promise<RefreshModelsResult>((resolve) => {
      resolveRefresh = resolve;
    });
    const promise = runConfigTui({
      coreDir: dir,
      input: input as any,
      output: output as any,
      signalSource: signals,
      refreshModels: (options) => {
        calls.push(options.coreDir);
        writeLockFile(dir, makeRobustLock());
        return pending;
      },
    });

    input.pushText("j\r");
    expect(stripAnsi(output.lastFrame)).toContain("alh config > Models");
    expect(calls).toEqual([]);
    input.pushText("jjjjjj");
    expect(selectedLine(stripAnsi(output.lastFrame))).toContain(
      "Refresh models from providers",
    );
    input.pushText("\r");
    expect(stripAnsi(output.lastFrame)).toContain(
      "alh config > Models > Refresh models",
    );
    input.pushText("y");
    expect(calls).toEqual([dir]);
    expect(stripAnsi(output.lastFrame)).toContain("Refreshing models...");

    const now = new Date().toISOString();
    resolveRefresh({
      ok: true,
      coreDir: dir,
      lockPath: path.join(dir, "models.lock"),
      changed: true,
      dryRun: false,
      generatedAt: now,
      providers: {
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
          status: "ok",
          model_count: 0,
          model_ids: [],
        },
      },
      counts: {
        providers: 4,
        ok: 3,
        partial: 0,
        error: 0,
        skipped: 1,
        models: 2,
        errors: 0,
      },
    });
    await delay(10);
    const refreshed = stripAnsi(output.lastFrame);
    expect(refreshed).toContain("Models refreshed: ok=3 partial=0 error=0 skipped=1");
    expect(refreshed).toContain("models.lock: ok");
    expect(refreshed).toContain("opencode-go/deepseek-v4-mini [discovered]");
    expect(refreshed).not.toContain("Refreshing models...");

    input.pushText("q");
    await withTimeout(promise, 500, "runner did not exit after refresh");
    expect(input.rawModes[input.rawModes.length - 1]).toBe(false);
    expect(output.rendered).toContain("\x1b[?1049l");
    expect(output.listenerCount("resize")).toBe(0);
    expect(input.listenerCount("data")).toBe(0);
  });
});
