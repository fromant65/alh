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
    expect(view).toContain("Profiles (2)");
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
    expect(selectedLine(view)).toContain("Profiles (2)");
    view = press(app, "char:k");
    expect(selectedLine(view)).toContain("Models (6)");
    view = press(app, "UP");
    expect(selectedLine(view)).toContain("Roles (10)");

    view = press(app, "ENTER");
    expect(view).toContain("Roles");
    expect(view).toContain("orchestrator");
    expect(view).toContain("tier=lead");
    expect(view).toContain("active=true");
    expect(view).toContain("model_ref=opencode-go/deepseek-v4.1-flash");
    view = press(app, "ESCAPE");
    expect(view).toContain("Roles (10)");

    view = openModels(app);
    expect(view).toContain("opencode-go/deepseek-v4.1-flash");
    expect(view).toContain("provider=opencode-go");
    expect(view).toContain("llama/muse-glimmer-1.5");
    expect(view).toMatch(/llama\/muse-glimmer-1\.5\s+provider=llama\s+locality=local\s+compaction=unprofiled/);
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

    const ctrlEdit = createConfigTui({ coreDir: dir });
    openRoles(ctrlEdit);
    ctrlEdit.handleKey("ENTER");
    ctrlEdit.handleKey("CTRL_C");
    expect(ctrlEdit.shouldExit()).toBe(true);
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

describe("config TUI roles flow", () => {
  test("selects builder model, previews diff without writing, applies with backup, and reloads", () => {
    const dir = makeCoreFixture();
    const rolesPath = path.join(dir, "roles.yaml");
    const beforeBytes = readBytes(dir, "roles.yaml");
    const beforeText = readText(dir, "roles.yaml");
    const beforeLines = beforeText.split("\n");
    const app = createConfigTui({ coreDir: dir });

    openRoles(app);
    let view = press(app, "DOWN");
    expect(selectedLine(view)).toContain("builder");
    view = press(app, "ENTER");
    expect(view).toContain("Model:");
    expect(view).toContain("strata/strata-qwen4-1m");
    expect(view).toContain("Tier: exec");
    expect(view).toContain("Active: true");
    expect(view).toContain("Preview & apply");

    view = press(app, "ENTER");
    for (const id of [
      "opencode-go/deepseek-v4.1-flash",
      "opencode-go/hy4-flash",
      "opencode-go/deepseek-v4-pro",
      "strata/strata-qwen4-1m",
      "strata/strata-qwen4-256k-p4",
      "llama/muse-glimmer-1.5",
    ]) {
      expect(view).toContain(id);
    }
    expect(view).toMatch(/strata\/strata-qwen4-1m.*current|current.*strata\/strata-qwen4-1m/);
    expect(view).toContain("(current)");

    view = pressRepeated(app, "UP", 2);
    view = press(app, "ENTER");
    expect(view).toContain("Model: opencode-go/hy4-flash");

    view = pressRepeated(app, "DOWN", 3);
    expect(selectedLine(view)).toContain("Preview & apply");
    view = press(app, "ENTER");
    expect(view).toContain("roles.yaml");
    expect(view).toContain("--- a/roles.yaml");
    expect(view).toContain("+++ b/roles.yaml");
    expect(view).toMatch(/^-    model_ref: strata\/strata-qwen4-1m$/m);
    expect(view).toMatch(/^\+    model_ref: opencode-go\/hy4-flash$/m);
    expect(readBytes(dir, "roles.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "roles.yaml")).toEqual([]);

    view = press(app, "char:y");
    expect(view).toContain("Applied roles.yaml");
    expect(view).toContain("backup:");
    expect(view).not.toContain(".bak-pre-alh-");
    expect(view).toContain("builder");
    expect(view).toContain("model_ref=opencode-go/hy4-flash");

    expect(backupNames(dir, "roles.yaml")).toEqual([]);
    const backups = coreBackups(dir, "roles.yaml");
    expect(backups.length).toBe(1);
    expect(backups[0]!.backupPath.startsWith(`${path.join(stateHome, "alh", "backups")}${path.sep}`)).toBe(true);
    expect(readFileSync(backups[0]!.backupPath).equals(beforeBytes)).toBe(true);
    const afterBytes = readBytes(dir, "roles.yaml");
    const afterText = readText(dir, "roles.yaml");
    const afterLines = afterText.split("\n");
    expect(afterLines.length).toBe(beforeLines.length);
    const changedIndexes = beforeLines
      .map((line, index) => (line === afterLines[index] ? -1 : index))
      .filter((index) => index !== -1);
    expect(changedIndexes.length).toBe(1);
    expect(afterLines[changedIndexes[0]!]).toBe(
      "    model_ref: opencode-go/hy4-flash",
    );
    expect(afterText.startsWith("# core/roles.yaml")).toBe(true);
    expect((parse(afterText) as any).roles.find((role: any) => role.id === "builder").model_ref).toBe(
      "opencode-go/hy4-flash",
    );

    const afterApply = readBytes(dir, "roles.yaml");
    app.handleKey("char:y");
    expect(readBytes(dir, "roles.yaml").equals(afterApply)).toBe(true);
    expect(backupNames(dir, "roles.yaml")).toEqual([]);
    expect(coreBackups(dir, "roles.yaml").length).toBe(1);
    expect(readBytes(dir, "roles.yaml").equals(afterBytes)).toBe(true);
    expect(existsSync(rolesPath)).toBe(true);
  });

  test("n and Esc cancel preview without writing, and picker Esc returns without changing staged model", () => {
    const dir = makeCoreFixture();
    const beforeBytes = readBytes(dir, "roles.yaml");
    const app = createConfigTui({ coreDir: dir });

    openRoles(app);
    press(app, "ENTER");
    press(app, "ENTER");
    let view = press(app, "ESCAPE");
    expect(view).toContain("Model: opencode-go/deepseek-v4.1-flash");
    expect(view).toContain("Tier: lead");

    view = press(app, "ENTER");
    press(app, "DOWN");
    view = press(app, "ENTER");
    expect(view).toContain("Model: opencode-go/hy4-flash");
    pressRepeated(app, "DOWN", 3);
    let preview = press(app, "ENTER");
    expect(preview).toContain("--- a/roles.yaml");

    view = press(app, "char:n");
    expect(view).toContain("Model: opencode-go/hy4-flash");
    expect(readBytes(dir, "roles.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "roles.yaml")).toEqual([]);

    preview = press(app, "ENTER");
    expect(preview).toContain("--- a/roles.yaml");
    view = press(app, "ESCAPE");
    expect(view).toContain("Model: opencode-go/hy4-flash");
    expect(readBytes(dir, "roles.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "roles.yaml")).toEqual([]);

    view = press(app, "ESCAPE");
    expect(view).toContain("Roles");
    expect(readBytes(dir, "roles.yaml").equals(beforeBytes)).toBe(true);
  });

  test("tier cycles lead -> review -> exec -> lead, active toggles, and Esc discards staged changes", () => {
    const dir = makeCoreFixture();
    const beforeBytes = readBytes(dir, "roles.yaml");
    const app = createConfigTui({ coreDir: dir });

    openRoles(app);
    press(app, "ENTER");
    let view = press(app, "DOWN");
    expect(selectedLine(view)).toContain("Tier: lead");
    view = press(app, "ENTER");
    expect(view).toContain("Tier: review");
    view = press(app, "ENTER");
    expect(view).toContain("Tier: exec");
    view = press(app, "ENTER");
    expect(view).toContain("Tier: lead");

    view = press(app, "DOWN");
    expect(selectedLine(view)).toContain("Active: true");
    view = press(app, "ENTER");
    expect(view).toContain("Active: false");

    view = press(app, "ESCAPE");
    expect(view).toContain("Roles");
    view = press(app, "ENTER");
    expect(view).toContain("Tier: lead");
    expect(view).toContain("Active: true");
    expect(readBytes(dir, "roles.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "roles.yaml")).toEqual([]);
  });

  test("Preview & apply with no staged changes reports No changes", () => {
    const dir = makeCoreFixture();
    const beforeBytes = readBytes(dir, "roles.yaml");
    const app = createConfigTui({ coreDir: dir });
    openRoles(app);
    press(app, "ENTER");
    pressRepeated(app, "DOWN", 3);
    const view = press(app, "ENTER");
    expect(view).toContain("No changes");
    expect(view).toContain("Preview & apply");
    expect(readBytes(dir, "roles.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "roles.yaml")).toEqual([]);
  });

  test("invalid active-count candidate stays on edit, shows the error, and never writes", () => {
    const dir = makeCoreFixture();
    rewriteYaml(dir, "roles.yaml", (doc) => {
      doc.catalog.active_min = 3;
      doc.roles.find((role: any) => role.id === "researcher").active = false;
    });
    const beforeBytes = readBytes(dir, "roles.yaml");
    const app = createConfigTui({ coreDir: dir });

    openRoles(app);
    press(app, "ENTER");
    pressRepeated(app, "DOWN", 2);
    let view = press(app, "ENTER");
    expect(view).toContain("Active: false");
    view = press(app, "DOWN");
    expect(selectedLine(view)).toContain("Preview & apply");
    view = press(app, "ENTER");

    expect(view).toContain("Preview & apply");
    expect(view).toMatch(/active|active_count|count/i);
    expect(view).toMatch(/error|failed/i);
    expect(readBytes(dir, "roles.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "roles.yaml")).toEqual([]);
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

  test("local model with cloud fallback previews warning, applies, and surfaces validation warning", () => {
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
    expect(view).toContain("WARNING [model.cloud_fallback_egress]:");
    expect(view).toContain("strata/strata-qwen4-1m");
    expect(view).toContain("opencode-go/deepseek-v4.1-flash");
    expect(view).toContain("--- a/models.yaml");
    expect(readBytes(dir, "models.yaml").equals(beforeBytes)).toBe(true);
    expect(backupNames(dir, "models.yaml")).toEqual([]);

    view = press(app, "char:y");
    expect(view).toContain("Applied models.yaml");
    expect(view).toContain("backup:");
    expect(view).toContain("WARNING [model.cloud_fallback_egress]:");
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
    expect(view).toContain("warning [model.cloud_fallback_egress]");
    expect(view).toContain("models.yaml");
    expect(view).toContain("strata/strata-qwen4-1m");
    expect(view).toContain("opencode-go/deepseek-v4.1-flash");
    expect(view).toContain("ok");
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

  test("lists both profiles with active marker and derived local inference and edits all 10 roles", () => {
    const dir = makeCoreFixture();
    const app = createConfigTui({ coreDir: dir });

    let view = openProfiles(app);
    expect(view).toContain("alh config > Profiles");
    expect(view).toContain("sequential (active)");
    expect(view).toContain("parallel");
    expect(view).toContain("local_inference=1m");
    expect(view).toContain("local_inference=p4-256k");
    expect(view).toContain("roles=10");

    view = press(app, "ESCAPE");
    expect(view).toContain("alh config - Home");
    expect(view).toContain("Profiles (2)");

    view = openProfileEdit(createConfigTui({ coreDir: dir }), 0);
    expect(view).toContain("alh config > Profiles > Edit sequential");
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

    const parallelApp = createConfigTui({ coreDir: dir });
    view = openProfileEdit(parallelApp, 1);
    expect(view).toContain("alh config > Profiles > Edit parallel");
    expect(view).toContain("Local inference (derived): p4-256k");
    expect(view).toContain("Active: no");
    expect(view).toContain("builder: strata/strata-qwen4-256k-p4");

    view = press(parallelApp, "ESCAPE");
    expect(view).toContain("alh config > Profiles");
    view = press(parallelApp, "ESCAPE");
    expect(view).toContain("alh config - Home");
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
    expect(view).toContain("alh config > Profiles > Edit parallel");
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
    expect(view).toContain("-active: sequential");
    expect(view).toContain("+active: parallel");
    expect(view).toContain("-      builder: strata/strata-qwen4-256k-p4");
    expect(view).toContain("+      builder: llama/muse-glimmer-1.5");
    expect(readText(dir, "profiles.yaml")).toBe(beforeText);
    expect(coreBackups(dir, "profiles.yaml")).toEqual([]);

    view = press(app, "char:n");
    expect(view).toContain("alh config > Profiles > Edit parallel");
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
    expect(updated.active).toBe("parallel");
    expect(updated.profiles.parallel.models.builder).toBe("llama/muse-glimmer-1.5");
    expect(updated.profiles.sequential.models.builder).toBe("strata/strata-qwen4-1m");
    expect(view).toContain("parallel (active)");

    const noOpApp = createConfigTui({ coreDir: dir });
    let noOpView = openProfileEdit(noOpApp, 1);
    expect(noOpView).toContain("> Active: yes");
    noOpView = goToRow(noOpApp, 0, previewRow);
    noOpView = press(noOpApp, "ENTER");
    expect(noOpView).toContain("No changes");
    expect(backupNames(dir, "profiles.yaml")).toEqual([]);
    expect(coreBackups(dir, "profiles.yaml").length).toBe(1);
  });

  test("rejects incompatible local profile changes without writing and keeps edit state", () => {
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
    expect(view).toContain("alh config > Profiles > Edit sequential");
    expect(view).toMatch(/candidate validation failed/i);
    expect(view).toContain("incompatible local inference profiles");
    expect(readText(dir, "profiles.yaml")).toBe(before);
    expect(coreBackups(dir, "profiles.yaml")).toEqual([]);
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
