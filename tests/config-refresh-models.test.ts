import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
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
import { stringify } from "yaml";
import {
  modelsLockPath,
  readModelsLock,
} from "../src/config/models-lock";

const root = path.resolve(import.meta.dir, "..");
const fixturesCore = path.join(import.meta.dir, "fixtures", "core");
const cliScript = path.join(root, "src", "cli.ts");

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix = "alh-refresh-models-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeText(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, content);
}

async function runCli(
  args: readonly string[],
  env: Record<string, string> = {},
): Promise<{ status: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn([process.execPath, cliScript, ...args], {
    cwd: root,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, status] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { status, stdout, stderr };
}

function installFakeOpencode(
  binDir: string,
  body: string,
): { callsFile: string } {
  mkdirSync(binDir, { recursive: true });
  const callsFile = path.join(binDir, "calls.log");
  const script = path.join(binDir, "opencode");
  writeFileSync(
    script,
    `#!/bin/sh\nprintf 'call\\n' >> "${callsFile}"\n${body}\n`,
  );
  chmodSync(script, 0o755);
  return { callsFile };
}

function catalogEntry(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    name: overrides["name"] ?? `${id} name`,
    capabilities: {
      tools: { supported: true },
      reasoning: { supported: true },
      structured_output: true,
    },
    modalities: { input: ["text", "image/png"], output: ["text"] },
    limit: { context: 100000, output: 10000 },
    cost: {
      text: {
        input: { price: 0.2, cache: { read: 0.01 } },
        output: { price: 0.8 },
      },
    },
    ...overrides,
  };
}

function makeCliCore(options: {
  name?: string;
  catalogUrl: string;
  snapshot?: string;
  extraProviders?: Record<string, unknown>;
}): string {
  const dir = makeTempDir();
  const providers: Record<string, unknown> = {
    "opencode-go": {
      type: "opencode",
      enabled: true,
      discovery: {
        method: "cli",
        command: "opencode models",
        filter_prefix: "opencode-go/",
        catalog: {
          url: options.catalogUrl,
          snapshot: options.snapshot ?? "catalog/go.catalog.json",
        },
      },
    },
    ...(options.extraProviders ?? {}),
  };
  writeText(
    path.join(dir, "providers.yaml"),
    stringify({ version: 1, providers }, { lineWidth: 0 }),
  );
  writeText(
    path.join(dir, "models.yaml"),
    stringify({ version: 1, models: [] }, { lineWidth: 0 }),
  );
  return dir;
}

interface CatalogServer {
  url: string;
  requests: number;
  methods: string[];
  headers: Array<Record<string, string | null>>;
  stop(): void;
}

function startCatalogServer(
  handler: (request: Request) => Response,
): CatalogServer {
  const state: CatalogServer = {
    url: "",
    requests: 0,
    methods: [],
    headers: [],
    stop: () => {},
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      state.requests += 1;
      state.methods.push(request.method);
      state.headers.push({
        authorization: request.headers.get("authorization"),
        cookie: request.headers.get("cookie"),
        "x-api-key": request.headers.get("x-api-key"),
        accept: request.headers.get("accept"),
      });
      return handler(request);
    },
  });
  state.url = `http://127.0.0.1:${server.port}/v1/models`;
  state.stop = () => {
    server.stop(true);
  };
  return state;
}

function listTempFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true })
    .map((entry) => String(entry))
    .filter((entry) => entry.includes(".tmp") || entry.includes(".bak"));
}

describe("config refresh-models CLI", () => {
  test("prints JSON, writes an atomic lock, maps live catalog facts, and leaks no secrets", async () => {
    const binDir = makeTempDir("alh-refresh-bin-");
    const { callsFile } = installFakeOpencode(
      binDir,
      [
        `printf '%s\\n' "opencode-go/alpha" "other/ignored" "opencode-go/beta" "opencode-go/alpha"`,
        `echo "Authorization: Bearer cli-supersecret-value" >&2`,
      ].join("\n"),
    );
    const server = startCatalogServer(() =>
      Response.json({
        object: "list",
        data: [
          catalogEntry("alpha", { name: "Alpha Live" }),
          catalogEntry("beta", { name: "Beta Live" }),
        ],
      }),
    );
    try {
      const dir = makeCliCore({
        catalogUrl: server.url,
        extraProviders: {
          deepseek: {
            type: "openai_compatible",
            enabled: false,
            discovery: { method: "http", models_path: "/models" },
          },
        },
      });
      const result = await runCli(
        ["config", "refresh-models", "--core", dir],
        { PATH: `${binDir}:${process.env.PATH ?? ""}` },
      );
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      const output = JSON.parse(result.stdout) as any;
      expect(output.ok).toBe(true);
      expect(output.lockPath).toBe(modelsLockPath(dir));
      expect(output.changed).toBe(true);
      expect(output.dryRun).toBe(false);
      expect(output.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
      expect(output.providers["opencode-go"]).toMatchObject({
        enabled: true,
        status: "ok",
        source: "provider_catalog",
        model_count: 2,
        model_ids: ["opencode-go/alpha", "opencode-go/beta"],
      });
      expect(output.providers["opencode-go"].catalog).toMatchObject({
        status: "ok",
        source: "provider_catalog",
        url: server.url,
        snapshot: "catalog/go.catalog.json",
      });
      expect(output.providers.deepseek).toMatchObject({
        enabled: false,
        status: "skipped",
        model_count: 0,
      });
      expect(output.counts).toMatchObject({
        providers: 2,
        ok: 1,
        skipped: 1,
        error: 0,
        models: 2,
      });
      expect(server.requests).toBe(1);
      expect(server.methods).toEqual(["GET"]);
      expect(server.headers[0]).toMatchObject({
        authorization: null,
        cookie: null,
        "x-api-key": null,
        accept: "application/json",
      });

      expect(readFileSync(callsFile, "utf8").trim().split("\n")).toEqual([
        "call",
      ]);
      const lockPath = modelsLockPath(dir);
      expect(existsSync(lockPath)).toBe(true);
      const state = readModelsLock(dir);
      expect(state.valid).toBe(true);
      expect(state.lock!.providers["opencode-go"]!.models).toHaveLength(2);
      expect(
        state.lock!.providers["opencode-go"]!.models!.find(
          (model) => model.provider_model_id === "alpha",
        ),
      ).toMatchObject({
        display_name: "Alpha Live",
        source: "provider_catalog",
        capabilities: {
          tools: true,
          reasoning: true,
          json: true,
          vision: true,
          source: "provider_catalog",
        },
        limits: {
          context: 100000,
          output: 10000,
          source: "provider_catalog",
        },
        cost: {
          known: true,
          input_per_mtok: 0.2,
          cached_read_per_mtok: 0.01,
          output_per_mtok: 0.8,
          source: "provider_catalog",
        },
      });

      const lockText = readFileSync(lockPath, "utf8");
      expect(result.stdout).not.toContain("cli-supersecret-value");
      expect(result.stderr).not.toContain("cli-supersecret-value");
      expect(lockText).not.toContain("cli-supersecret-value");
      expect(listTempFiles(dir)).toEqual([]);
    } finally {
      server.stop();
    }
  });

  test("--dry-run probes providers but does not create or modify models.lock", async () => {
    const binDir = makeTempDir("alh-refresh-bin-");
    const { callsFile } = installFakeOpencode(
      binDir,
      `printf '%s\\n' "opencode-go/alpha"`,
    );
    const server = startCatalogServer(() =>
      Response.json({ data: [catalogEntry("alpha")] }),
    );
    try {
      const dir = makeCliCore({ catalogUrl: server.url });
      const result = await runCli(
        ["config", "refresh-models", "--core", dir, "--dry-run"],
        { PATH: `${binDir}:${process.env.PATH ?? ""}` },
      );
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      const output = JSON.parse(result.stdout) as any;
      expect(output.dryRun).toBe(true);
      expect(output.changed).toBe(true);
      expect(output.ok).toBe(true);
      expect(output.providers["opencode-go"].model_count).toBe(1);
      expect(existsSync(modelsLockPath(dir))).toBe(false);
      expect(readFileSync(callsFile, "utf8").trim()).toBe("call");
      expect(server.requests).toBe(1);
      expect(readdirSync(dir).sort()).toEqual([
        "models.yaml",
        "providers.yaml",
      ]);
    } finally {
      server.stop();
    }
  });

  test("provider errors exit 0 with ok:false, sanitized errors, and written error metadata", async () => {
    const binDir = makeTempDir("alh-refresh-bin-");
    const { callsFile } = installFakeOpencode(
      binDir,
      `echo "Authorization: Bearer cmd-supersecret ~/private" >&2\nexit 3`,
    );
    const server = startCatalogServer(() =>
      Response.json({ data: [catalogEntry("alpha")] }),
    );
    try {
      const dir = makeCliCore({ catalogUrl: server.url });
      const result = await runCli(
        ["config", "refresh-models", "--core", dir],
        { PATH: `${binDir}:${process.env.PATH ?? ""}` },
      );
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      const output = JSON.parse(result.stdout) as any;
      expect(output.ok).toBe(false);
      expect(output.providers["opencode-go"]).toMatchObject({
        status: "error",
        error: "command exited with code 3",
        model_count: 0,
      });
      expect(output.providers["opencode-go"].last_attempt_at).toBe(
        output.generatedAt,
      );
      expect(result.stdout).not.toContain("cmd-supersecret");
      expect(result.stdout).not.toContain("~");
      expect(readFileSync(callsFile, "utf8").trim()).toBe("call");
      // A failed CLI discovery does not attempt the public catalog.
      expect(server.requests).toBe(0);

      const state = readModelsLock(dir);
      expect(state.valid).toBe(true);
      expect(state.lock!.providers["opencode-go"]).toMatchObject({
        status: "error",
        error: "command exited with code 3",
        models: [],
      });
      const lockText = readFileSync(modelsLockPath(dir), "utf8");
      expect(lockText).not.toContain("cmd-supersecret");
      expect(lockText).not.toContain("~");
    } finally {
      server.stop();
    }
  });

  test("live catalog HTTP failure falls back to the core snapshot and exits 0", async () => {
    const binDir = makeTempDir("alh-refresh-bin-");
    installFakeOpencode(binDir, `printf '%s\\n' "opencode-go/snap-model"`);
    const server = startCatalogServer(
      () => new Response("upstream secret body", { status: 503 }),
    );
    try {
      const dir = makeCliCore({ catalogUrl: server.url });
      writeText(
        path.join(dir, "catalog", "go.catalog.json"),
        JSON.stringify({
          _meta: { fetched_at: "2026-12-14T10:20:38Z" },
          data: [
            catalogEntry("snap-model", {
              name: "Snapshot Fallback Name",
            }),
          ],
        }),
      );
      const result = await runCli(
        ["config", "refresh-models", "--core", dir],
        { PATH: `${binDir}:${process.env.PATH ?? ""}` },
      );
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      const output = JSON.parse(result.stdout) as any;
      expect(output.ok).toBe(false);
      expect(output.providers["opencode-go"].status).toBe("partial");
      expect(output.providers["opencode-go"].source).toBe("snapshot");
      expect(output.providers["opencode-go"].error).toMatch(/HTTP 503/);
      expect(output.providers["opencode-go"].error).not.toContain(
        "upstream secret body",
      );
      expect(output.providers["opencode-go"].catalog).toMatchObject({
        status: "fallback",
        source: "snapshot",
        fetched_at: "2026-12-14T10:20:38Z",
      });
      expect(result.stdout).not.toContain("upstream secret body");
      const state = readModelsLock(dir);
      expect(state.valid).toBe(true);
      expect(state.lock!.providers["opencode-go"]!.models![0]).toMatchObject({
        display_name: "Snapshot Fallback Name",
        source: "snapshot",
      });
    } finally {
      server.stop();
    }
  });

  test("usage, IO, and parse errors exit 1 without stdout JSON", async () => {
    const binDir = makeTempDir("alh-refresh-bin-");
    installFakeOpencode(binDir, `printf '%s\\n' "opencode-go/alpha"`);
    const env = { PATH: `${binDir}:${process.env.PATH ?? ""}` };
    const dir = makeCliCore({ catalogUrl: "http://127.0.0.1:1/v1/models" });
    writeText(
      path.join(dir, "catalog", "go.catalog.json"),
      JSON.stringify({ data: [catalogEntry("alpha")] }),
    );

    const unknown = await runCli(
      ["config", "refresh-models", "--core", dir, "--bogus"],
      env,
    );
    expect(unknown.status).toBe(1);
    expect(unknown.stdout).toBe("");
    expect(unknown.stderr).toMatch(/^error: /);
    expect(unknown.stderr).toMatch(/unknown option/i);

    const extra = await runCli(
      ["config", "refresh-models", "--core", dir, "extra"],
      env,
    );
    expect(extra.status).toBe(1);
    expect(extra.stdout).toBe("");
    expect(extra.stderr).toMatch(/^error: /);
    expect(extra.stderr).toMatch(/unexpected argument/i);

    const missingDir = makeTempDir();
    writeText(
      path.join(missingDir, "models.yaml"),
      stringify({ version: 1, models: [] }),
    );
    const missing = await runCli(
      ["config", "refresh-models", "--core", missingDir],
      env,
    );
    expect(missing.status).toBe(1);
    expect(missing.stdout).toBe("");
    expect(missing.stderr).toMatch(/^error: /);
    expect(missing.stderr).toMatch(/providers\.yaml|cannot read/i);

    const invalidProvidersDir = makeTempDir();
    writeText(path.join(invalidProvidersDir, "providers.yaml"), "providers: [\n");
    writeText(
      path.join(invalidProvidersDir, "models.yaml"),
      stringify({ version: 1, models: [] }),
    );
    const invalidProviders = await runCli(
      ["config", "refresh-models", "--core", invalidProvidersDir],
      env,
    );
    expect(invalidProviders.status).toBe(1);
    expect(invalidProviders.stdout).toBe("");
    expect(invalidProviders.stderr).toMatch(/^error: /);
    expect(invalidProviders.stderr).toMatch(/yaml|providers\.yaml/i);

    const invalidModelsDir = makeCliCore({
      catalogUrl: "http://127.0.0.1:1/v1/models",
    });
    writeText(path.join(invalidModelsDir, "models.yaml"), "models: [\n");
    const invalidModels = await runCli(
      ["config", "refresh-models", "--core", invalidModelsDir],
      env,
    );
    expect(invalidModels.status).toBe(1);
    expect(invalidModels.stdout).toBe("");
    expect(invalidModels.stderr).toMatch(/^error: /);
    expect(invalidModels.stderr).toMatch(/yaml|models\.yaml/i);

    const writeErrorDir = makeCliCore({
      catalogUrl: "http://127.0.0.1:1/v1/models",
    });
    writeText(
      path.join(writeErrorDir, "catalog", "go.catalog.json"),
      JSON.stringify({ data: [catalogEntry("alpha")] }),
    );
    mkdirSync(modelsLockPath(writeErrorDir));
    const writeError = await runCli(
      ["config", "refresh-models", "--core", writeErrorDir],
      env,
    );
    expect(writeError.status).toBe(1);
    expect(writeError.stdout).toBe("");
    expect(writeError.stderr).toMatch(/^error: /);
    expect(listTempFiles(writeErrorDir)).toEqual([]);
  });

  test("existing validation and resolved-models behavior ignore new lock metadata", async () => {
    const dir = makeTempDir();
    for (const file of ["roles.yaml", "models.yaml", "providers.yaml", "profiles.yaml"]) {
      copyFileSync(path.join(fixturesCore, file), path.join(dir, file));
    }
    writeText(
      path.join(dir, "policies", "profiles.yaml"),
      readFileSync(path.join(fixturesCore, "policies", "profiles.yaml"), "utf8"),
    );
    const now = new Date().toISOString();
    writeText(
      modelsLockPath(dir),
      JSON.stringify(
        {
          version: 1,
          generated_at: now,
          providers: {
            "opencode-go": {
              status: "partial",
              source: "snapshot",
              fetched_at: now,
              last_attempt_at: now,
              error: "catalog fetch failed: HTTP 503",
              errors: ["catalog fetch failed: HTTP 503"],
              catalog: {
                status: "fallback",
                source: "snapshot",
                attempted_at: now,
                fetched_at: "2026-12-14T10:20:38Z",
                url: "https://opencode.ai/inference/go/v1/models",
                snapshot: "catalog/go.catalog.json",
                errors: ["catalog fetch failed: HTTP 503"],
              },
              models: [
                {
                  id: "opencode-go/future-model",
                  provider_model_id: "future-model",
                  display_name: "Future Model",
                  source: "snapshot",
                  capabilities: {
                    tools: true,
                    source: "snapshot",
                  },
                },
              ],
            },
          },
        },
        null,
        2,
      ),
    );

    const validated = await runCli(["config", "validate", "--core", dir]);
    expect(validated.status).toBe(0);
    expect(validated.stderr).toBe("");
    const validationOutput = JSON.parse(validated.stdout) as any;
    expect(validationOutput.ok).toBe(true);
    expect(validationOutput.findings).toEqual([]);
    expect(validated.stdout).not.toMatch(/warning/i);

    const resolved = await runCli([
      "config",
      "resolved-models",
      "--core",
      dir,
    ]);
    expect(resolved.status).toBe(0);
    expect(resolved.stderr).toBe("");
    const resolvedOutput = JSON.parse(resolved.stdout) as any;
    expect(resolvedOutput.lock.status).toBe("ok");
    expect(resolvedOutput.lock.valid).toBe(true);
    expect(resolvedOutput.providers["opencode-go"]).toMatchObject({
      status: "partial",
      source: "snapshot",
      error: "catalog fetch failed: HTTP 503",
      model_count: 1,
    });
    expect(
      resolvedOutput.models.some(
        (model: any) => model.id === "opencode-go/future-model",
      ),
    ).toBe(true);
  });
});
