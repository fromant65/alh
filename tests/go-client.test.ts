import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { ArtifactStore } from "../src/artifacts/store";
import { ConversationLog } from "../src/orchestrator/conversation";
import { decide } from "../src/orchestrator/decide";
import { GoChatClient, ProviderError } from "../src/orchestrator/go-client";
import { compileDecisionSchema } from "../src/orchestrator/schemas";
import type { ChatMessage } from "../src/orchestrator/types";

const API_KEY = "test-api-key-placeholder";
const DEFAULT_BASE_URL = "https://opencode.ai/inference/go";
const SCHEMA_2020_12 = "https://json-schema.org/draft/2020-12/schema";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "harness-go-client-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

interface CapturedCall {
  url: string;
  init: RequestInit;
}

type FetchHandler = (url: string, init: RequestInit) => Promise<Response>;
type FakeFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

function fakeFetch(handler: FetchHandler): {
  fetchImpl: FakeFetch;
  calls: CapturedCall[];
} {
  const calls: CapturedCall[] = [];
  const fetchImpl = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const requestInit = init ?? {};
    calls.push({ url, init: requestInit });
    return handler(url, requestInit);
  };
  return { fetchImpl, calls };
}

function completionResponse(content: unknown, usage?: unknown): Response {
  const message: Record<string, unknown> = {};
  if (content !== undefined) message["content"] = content;
  const payload: Record<string, unknown> = { choices: [{ message }] };
  if (usage !== undefined) payload["usage"] = usage;
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function requestBody(call: CapturedCall): Record<string, unknown> {
  if (typeof call.init.body !== "string") {
    throw new Error("request body must be a JSON string");
  }
  return JSON.parse(call.init.body) as Record<string, unknown>;
}

function header(init: RequestInit, name: string): string | null {
  return new Headers(init.headers).get(name);
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected promise to reject");
}

function schemaParts(schema: object): {
  root: Record<string, unknown>;
  defs: Record<string, unknown>;
} {
  if (typeof schema !== "object" || schema === null || Array.isArray(schema)) {
    throw new Error("schema must be an object");
  }
  const root = schema as Record<string, unknown>;
  const defs = root["$defs"];
  if (typeof defs !== "object" || defs === null || Array.isArray(defs)) {
    throw new Error("schema $defs must be an object");
  }
  return { root, defs: defs as Record<string, unknown> };
}

const messages: ChatMessage[] = [
  { role: "system", content: "You are the Orchestrator." },
  { role: "user", content: '{"event_kind":"triage"}' },
];

const validTriage = {
  mode: "solo",
  task_class: "bugfix",
  risk: "low",
  required_roles: ["builder"],
  profile: "1m",
  ambiguity_target: "low",
  constraint_epoch: 0,
};

describe("GoChatClient request", () => {
  test("A1: posts the OpenAI-compatible body to the Go endpoint", async () => {
    const { fetchImpl, calls } = fakeFetch(async () =>
      completionResponse(JSON.stringify(validTriage)),
    );
    const client = new GoChatClient({
      apiKey: API_KEY,
      model: "deepseek-v4.1-flash",
      fetch: fetchImpl,
    });
    const schema = {
      type: "object",
      properties: { mode: { type: "string" } },
    };

    const result = await client.complete({
      messages,
      schemaName: "triage",
      schema,
    });

    expect(result.text).toBe(JSON.stringify(validTriage));
    expect(result.usage).toBeUndefined();
    expect(calls).toHaveLength(1);

    const call = calls[0]!;
    expect(call.url).toBe(
      `${DEFAULT_BASE_URL}/openai/v1/chat/completions`,
    );
    expect(call.init.method).toBe("POST");
    expect(header(call.init, "authorization")).toBe(`Bearer ${API_KEY}`);
    expect(header(call.init, "content-type")).toBe("application/json");
    expect(header(call.init, "content-type")).not.toContain("multipart");
    expect(header(call.init, "user-agent")).toBe("local-harness/0.1");
    expect(header(call.init, "x-opencode-session")).toBeNull();

    const body = requestBody(call);
    expect(body).toEqual({
      model: "deepseek-v4.1-flash",
      messages,
      response_format: {
        type: "json_schema",
        json_schema: { name: "triage", schema },
      },
      temperature: 0,
    });
    expect("max_tokens" in body).toBe(false);
  });

  test("A1: sends x-opencode-session on every request when sessionId is provided", async () => {
    const { fetchImpl, calls } = fakeFetch(async () =>
      completionResponse("{}"),
    );
    const client = new GoChatClient({
      apiKey: API_KEY,
      model: "deepseek-v4.1-flash",
      sessionId: "probe-0023",
      fetch: fetchImpl,
    });

    await client.complete({ messages, schemaName: "triage", schema: {} });
    await client.complete({ messages, schemaName: "plan", schema: {} });

    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(header(call.init, "x-opencode-session")).toBe("probe-0023");
      expect(header(call.init, "user-agent")).toBe("local-harness/0.1");
    }
  });

  test("A1: custom base URL, temperature and explicit max_tokens are honored", async () => {
    const { fetchImpl, calls } = fakeFetch(async () =>
      completionResponse("{}"),
    );
    const client = new GoChatClient({
      apiKey: API_KEY,
      model: "custom/model",
      baseUrl: "https://example.test/inference/go/",
      temperature: 0.25,
      maxTokens: 131072,
      fetch: fetchImpl,
    });

    await client.complete({ messages, schemaName: "profile", schema: {} });

    expect(calls[0]!.url).toBe(
      "https://example.test/inference/go/openai/v1/chat/completions",
    );
    const body = requestBody(calls[0]!);
    expect(body["model"]).toBe("custom/model");
    expect(body["temperature"]).toBe(0.25);
    expect(body["max_tokens"]).toBe(131072);
  });
});

describe("GoChatClient content", () => {
  test("A2: extracts string content", async () => {
    const { fetchImpl } = fakeFetch(async () => completionResponse("hello"));
    const client = new GoChatClient({
      apiKey: API_KEY,
      model: "deepseek-v4.1-flash",
      fetch: fetchImpl,
    });

    const result = await client.complete({
      messages,
      schemaName: "triage",
      schema: {},
    });
    expect(result.text).toBe("hello");
  });

  test("A2: joins array text parts in order", async () => {
    const { fetchImpl } = fakeFetch(async () =>
      completionResponse([
        { type: "text", text: '{"mode":' },
        { type: "text", text: '"solo"}' },
      ]),
    );
    const client = new GoChatClient({
      apiKey: API_KEY,
      model: "deepseek-v4.1-flash",
      fetch: fetchImpl,
    });

    const result = await client.complete({
      messages,
      schemaName: "triage",
      schema: {},
    });
    expect(result.text).toBe('{"mode":"solo"}');
  });

  test("A2: missing or empty content fails closed with ProviderError", async () => {
    const contents: unknown[] = [
      undefined,
      null,
      "",
      [],
      [{ type: "text", text: "" }],
    ];

    for (const content of contents) {
      const { fetchImpl } = fakeFetch(async () => completionResponse(content));
      const client = new GoChatClient({
        apiKey: API_KEY,
        model: "deepseek-v4.1-flash",
        fetch: fetchImpl,
      });

      const error = await rejection(
        client.complete({ messages, schemaName: "triage", schema: {} }),
      );
      expect(error).toBeInstanceOf(ProviderError);
      expect(JSON.stringify((error as Error).message)).not.toContain(API_KEY);
    }
  });
});

describe("GoChatClient usage", () => {
  test("A2: maps prompt, completion, reasoning and cached token fields", async () => {
    const { fetchImpl } = fakeFetch(async () =>
      completionResponse("{}", {
        prompt_tokens: 120,
        completion_tokens: 30,
        completion_tokens_details: { reasoning_tokens: 12 },
        prompt_tokens_details: {
          cached_tokens: 80,
          cache_write_tokens: 40,
        },
      }),
    );
    const client = new GoChatClient({
      apiKey: API_KEY,
      model: "deepseek-v4.1-flash",
      fetch: fetchImpl,
    });

    const result = await client.complete({
      messages,
      schemaName: "triage",
      schema: {},
    });

    expect(result.usage).toEqual({
      input: 120,
      output: 30,
      reasoning: 12,
      cachedRead: 80,
      cachedWrite: 40,
    });
  });

  test("A2: omits absent usage fields", async () => {
    const { fetchImpl } = fakeFetch(async () =>
      completionResponse("{}", { prompt_tokens: 7 }),
    );
    const client = new GoChatClient({
      apiKey: API_KEY,
      model: "deepseek-v4.1-flash",
      fetch: fetchImpl,
    });

    const result = await client.complete({
      messages,
      schemaName: "triage",
      schema: {},
    });
    expect(result.usage).toEqual({ input: 7 });
    expect(result.usage !== undefined && "output" in result.usage).toBe(false);
    expect(result.usage !== undefined && "cachedWrite" in result.usage).toBe(false);
  });
});

describe("GoChatClient errors", () => {
  test("A3: non-2xx is a bounded ProviderError without the key", async () => {
    const echoedBody = `${API_KEY} denied ${"x".repeat(3000)}`;
    const { fetchImpl } = fakeFetch(async () =>
      new Response(echoedBody, {
        status: 429,
        statusText: "Too Many Requests",
      }),
    );
    const client = new GoChatClient({
      apiKey: API_KEY,
      model: "deepseek-v4.1-flash",
      fetch: fetchImpl,
    });

    const error = await rejection(
      client.complete({ messages, schemaName: "triage", schema: {} }),
    );

    expect(error).toBeInstanceOf(ProviderError);
    const providerError = error as ProviderError;
    expect(providerError.status).toBe(429);
    expect(typeof providerError.body).toBe("string");
    expect(providerError.body!.length).toBeLessThanOrEqual(1000);
    expect(providerError.message).not.toContain(API_KEY);
    expect(providerError.body).not.toContain(API_KEY);
  });

  test("A3: network failure becomes ProviderError without the key", async () => {
    const { fetchImpl } = fakeFetch(async () => {
      throw new Error(`connection refused for ${API_KEY}`);
    });
    const client = new GoChatClient({
      apiKey: API_KEY,
      model: "deepseek-v4.1-flash",
      fetch: fetchImpl,
    });

    const error = await rejection(
      client.complete({ messages, schemaName: "triage", schema: {} }),
    );

    expect(error).toBeInstanceOf(ProviderError);
    const providerError = error as ProviderError;
    expect(providerError.status).toBeUndefined();
    expect(providerError.message).toContain("connection refused");
    expect(providerError.message).not.toContain(API_KEY);
  });

  test("A3: timeout aborts the request and becomes ProviderError", async () => {
    const { fetchImpl, calls } = fakeFetch(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init.signal;
          if (signal === undefined || signal === null) {
            reject(new Error("missing abort signal"));
            return;
          }
          signal.addEventListener(
            "abort",
            () => reject(new Error("request aborted by test")),
            { once: true },
          );
        }),
    );
    const client = new GoChatClient({
      apiKey: API_KEY,
      model: "deepseek-v4.1-flash",
      timeoutMs: 10,
      fetch: fetchImpl,
    });

    const error = await rejection(
      client.complete({ messages, schemaName: "triage", schema: {} }),
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
    expect(error).toBeInstanceOf(ProviderError);
    const providerError = error as ProviderError;
    expect(providerError.message).toContain("aborted");
    expect(providerError.message).not.toContain(API_KEY);
  });
});

describe("compileDecisionSchema bundling", () => {
  test("A4: repair schema is self-contained and keeps local validation", () => {
    const { schema, validate } = compileDecisionSchema("repair");
    const { root, defs } = schemaParts(schema);

    expect(root["$schema"]).toBe(SCHEMA_2020_12);
    expect(Object.keys(defs)).toEqual(["finding"]);
    const serialized = JSON.stringify(schema);
    expect(serialized).not.toContain("common.v1.json");
    expect(serialized).toContain('"#/$defs/finding"');

    const validRepair = {
      task_id: "T-1",
      prior_findings: [{ severity: "major", issue: "missing test" }],
      strategy: "add tests",
      attempt: 1,
    };
    expect(validate(validRepair)).toBe(true);
    expect(
      validate({
        ...validRepair,
        prior_findings: [{ severity: "major", issue: "x", extra: 1 }],
      }),
    ).toBe(false);
    expect(
      validate({
        ...validRepair,
        prior_findings: [{ severity: "nope", issue: "x" }],
      }),
    ).toBe(false);
  });

  test("A4: integrate schema is self-contained with artifact_ref", () => {
    const { schema, validate } = compileDecisionSchema("integrate");
    const { root, defs } = schemaParts(schema);

    expect(root["$schema"]).toBe(SCHEMA_2020_12);
    expect(Object.keys(defs)).toEqual(["artifact_ref"]);
    const serialized = JSON.stringify(schema);
    expect(serialized).not.toContain("common.v1.json");
    expect(serialized).toContain('"#/$defs/artifact_ref"');

    const validIntegrate = {
      task_ids: ["T-1"],
      artifacts: [
        { path: "out/report.json", sha256: "a".repeat(64), kind: "report" },
      ],
      post_gate: true,
    };
    expect(validate(validIntegrate)).toBe(true);
    expect(
      validate({
        ...validIntegrate,
        artifacts: [
          { path: "out/report.json", sha256: "a".repeat(64), kind: "report", extra: 1 },
        ],
      }),
    ).toBe(false);
  });

  test("A4: every decision kind carries $schema and a $defs map", () => {
    const kinds = ["triage", "plan", "repair", "profile", "clarify", "integrate"] as const;
    for (const kind of kinds) {
      const { schema } = compileDecisionSchema(kind);
      const { root, defs } = schemaParts(schema);
      expect(root["$schema"]).toBe(SCHEMA_2020_12);
      expect(typeof defs).toBe("object");
      expect(JSON.stringify(schema)).not.toContain("common.v1.json");
    }
  });
});

describe("decide with GoChatClient", () => {
  test("A5: accepts a triage decision, stores it and returns provider usage", async () => {
    const runDir = tempDir();
    const conversation = ConversationLog.open(runDir);
    conversation.append({
      role: "system",
      kind: "seed",
      content: "harness/orchestrator-seed/v1\nCharter",
    });
    conversation.append({
      role: "user",
      kind: "seed",
      content: '{"seed_version":1}',
    });
    const store = ArtifactStore.open(tempDir());

    const raw = JSON.stringify(validTriage, null, 2);
    const usage = {
      prompt_tokens: 100,
      completion_tokens: 20,
      completion_tokens_details: { reasoning_tokens: 4 },
      prompt_tokens_details: { cached_tokens: 60 },
    };
    const { fetchImpl, calls } = fakeFetch(async () =>
      completionResponse(raw, usage),
    );
    const client = new GoChatClient({
      apiKey: API_KEY,
      model: "deepseek-v4.1-flash",
      fetch: fetchImpl,
    });

    const result = await decide({
      kind: "triage",
      event: { reason: "gate failed" },
      conversation,
      artifacts: store,
      client,
      runId: "run-18",
      taskId: "T-18",
    });

    expect(result.decision).toEqual(validTriage);
    expect(result.usage).toEqual({
      input: 100,
      output: 20,
      reasoning: 4,
      cachedRead: 60,
    });
    expect(new TextDecoder().decode(store.get(result.decisionRef))).toBe(raw);
    const stat = store.stat(result.decisionRef);
    expect(stat.run_id).toBe("run-18");
    expect(stat.task_id).toBe("T-18");
    expect(conversation.all().map((entry) => entry.kind)).toEqual([
      "seed",
      "seed",
      "event",
      "decision",
    ]);
    expect(conversation.hasPendingUser()).toBe(false);

    expect(calls).toHaveLength(1);
    const body = requestBody(calls[0]!);
    expect(body["model"]).toBe("deepseek-v4.1-flash");
    const responseFormat = body["response_format"] as Record<string, unknown>;
    const jsonSchema = responseFormat["json_schema"] as Record<string, unknown>;
    expect(jsonSchema["name"]).toBe("triage");
    const sentSchema = jsonSchema["schema"] as Record<string, unknown>;
    expect(sentSchema["$schema"]).toBe(SCHEMA_2020_12);
    expect(sentSchema["$defs"]).toEqual({});
    expect(JSON.stringify(sentSchema)).not.toContain("common.v1.json");
  });
});
