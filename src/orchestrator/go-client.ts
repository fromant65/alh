import type { ChatClient, ChatMessage, ChatUsage } from "./types";

export type { ChatUsage } from "./types";

type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface GoChatClientOptions {
  apiKey: string;
  model: string;
  sessionId?: string;
  baseUrl?: string;
  fetch?: typeof fetch | FetchLike;
  timeoutMs?: number;
  maxTokens?: number;
  temperature?: number;
}

const DEFAULT_BASE_URL = "https://opencode.ai/inference/go";
const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_TEMPERATURE = 0;
const MAX_ERROR_BODY_CHARS = 1000;
const USER_AGENT = "local-harness/0.1";

export class ProviderError extends Error {
  readonly status?: number;
  readonly body?: string;

  constructor(message: string, status?: number, body?: string) {
    super(message);
    this.name = "ProviderError";
    if (status !== undefined) this.status = status;
    if (body !== undefined) this.body = body;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function numberAt(
  value: Record<string, unknown>,
  key: string,
): number | undefined {
  const field = value[key];
  return typeof field === "number" && Number.isFinite(field) ? field : undefined;
}

function firstNumber(
  candidates: Array<[Record<string, unknown> | undefined, string]>,
): number | undefined {
  for (const [record, key] of candidates) {
    if (record === undefined) continue;
    const value = numberAt(record, key);
    if (value !== undefined) return value;
  }
  return undefined;
}

function extractContent(payload: unknown): string {
  if (!isRecord(payload)) {
    throw new ProviderError("provider response is not a JSON object");
  }
  const choices = payload["choices"];
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new ProviderError("provider response is missing choices[0].message.content");
  }
  const choice = choices[0];
  if (!isRecord(choice)) {
    throw new ProviderError("provider response is missing choices[0].message.content");
  }
  const message = choice["message"];
  if (!isRecord(message)) {
    throw new ProviderError("provider response is missing choices[0].message.content");
  }

  const content = message["content"];
  if (typeof content === "string") {
    if (content.length === 0) {
      throw new ProviderError("provider returned empty content");
    }
    return content;
  }

  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (typeof part === "string") {
        parts.push(part);
        continue;
      }
      if (!isRecord(part)) continue;
      const text = part["text"];
      if (typeof text === "string") parts.push(text);
    }
    const joined = parts.join("");
    if (joined.length === 0) {
      throw new ProviderError("provider returned empty content");
    }
    return joined;
  }

  throw new ProviderError("provider response is missing choices[0].message.content");
}

function extractUsage(payload: unknown): ChatUsage | undefined {
  if (!isRecord(payload)) return undefined;
  const usage = payload["usage"];
  if (!isRecord(usage)) return undefined;

  const completionDetails = isRecord(usage["completion_tokens_details"])
    ? usage["completion_tokens_details"]
    : undefined;
  const promptDetails = isRecord(usage["prompt_tokens_details"])
    ? usage["prompt_tokens_details"]
    : undefined;

  const mapped: ChatUsage = {};
  const input = numberAt(usage, "prompt_tokens");
  if (input !== undefined) mapped.input = input;
  const output = numberAt(usage, "completion_tokens");
  if (output !== undefined) mapped.output = output;
  const reasoning = completionDetails === undefined
    ? undefined
    : numberAt(completionDetails, "reasoning_tokens");
  if (reasoning !== undefined) mapped.reasoning = reasoning;
  const cachedRead = promptDetails === undefined
    ? undefined
    : numberAt(promptDetails, "cached_tokens");
  if (cachedRead !== undefined) mapped.cachedRead = cachedRead;
  const cachedWrite = firstNumber([
    [promptDetails, "cache_write_tokens"],
    [promptDetails, "cached_write_tokens"],
    [usage, "cache_write_tokens"],
    [usage, "cached_write_tokens"],
    [usage, "cache_creation_input_tokens"],
    [promptDetails, "cache_creation_tokens"],
  ]);
  if (cachedWrite !== undefined) mapped.cachedWrite = cachedWrite;

  return mapped;
}

export class GoChatClient implements ChatClient {
  readonly #apiKey: string;
  readonly #model: string;
  readonly #sessionId: string | undefined;
  readonly #baseUrl: string;
  readonly #fetch: FetchLike;
  readonly #timeoutMs: number;
  readonly #maxTokens: number | undefined;
  readonly #temperature: number;

  constructor(options: GoChatClientOptions) {
    this.#apiKey = options.apiKey;
    this.#model = options.model;
    this.#sessionId = options.sessionId;
    this.#baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.#fetch =
      options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#maxTokens = options.maxTokens;
    this.#temperature = options.temperature ?? DEFAULT_TEMPERATURE;
  }

  async complete(input: {
    messages: ChatMessage[];
    schemaName: string;
    schema: object;
  }): Promise<{ text: string; usage?: ChatUsage }> {
    const url = `${this.#baseUrl}/openai/v1/chat/completions`;
    const body = {
      model: this.#model,
      messages: input.messages,
      response_format: {
        type: "json_schema",
        json_schema: { name: input.schemaName, schema: input.schema },
      },
      temperature: this.#temperature,
      // No default completion cap: the provider applies the model's own
      // output limit. Include max_tokens only when a caller passes one.
      ...(this.#maxTokens !== undefined ? { max_tokens: this.#maxTokens } : {}),
    };
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.#apiKey}`,
      "content-type": "application/json",
      "user-agent": USER_AGENT,
    };
    if (this.#sessionId !== undefined) {
      headers["x-opencode-session"] = this.#sessionId;
    }

    let response: Response;
    try {
      response = await this.#fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (error) {
      throw this.#networkError(error);
    }

    if (!response.ok) {
      let rawBody = "";
      try {
        rawBody = await response.text();
      } catch {
        rawBody = "";
      }
      const boundedBody = this.#redact(rawBody).slice(0, MAX_ERROR_BODY_CHARS);
      throw new ProviderError(
        `provider request failed with status ${response.status}`,
        response.status,
        boundedBody,
      );
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new ProviderError("provider returned invalid JSON");
    }

    const text = extractContent(payload);
    const usage = extractUsage(payload);
    return usage === undefined ? { text } : { text, usage };
  }

  #networkError(error: unknown): ProviderError {
    const message = error instanceof Error ? error.message : String(error);
    const name =
      error instanceof Error && error.name.length > 0 ? `${error.name}: ` : "";
    return new ProviderError(
      this.#redact(`provider request failed: ${name}${message}`),
    );
  }

  #redact(text: string): string {
    if (this.#apiKey.length === 0) return text;
    return text.split(this.#apiKey).join("[redacted]");
  }
}
