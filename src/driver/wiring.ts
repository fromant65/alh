import { readFileSync } from "node:fs";
import * as path from "node:path";
import { parse as parseYaml } from "yaml";
import { buildAgent, buildConfigFragment, type HarnessRole } from "../adapter/agents";
import { runRole as adapterRunRole } from "../adapter/run";
import { decide } from "../orchestrator/decide";
import { GoChatClient } from "../orchestrator/go-client";
import type { DecideFn, RunRoleFn } from "./run";

export const DEFAULT_WORKER_MODEL = "strata/strata-qwen4-1m";
export const DEFAULT_ORCHESTRATOR_MODEL = "opencode-go/deepseek-v4.1-flash";

const HARNESS_CORE_DIR = path.resolve(import.meta.dir, "..", "..", "core");
const GO_MODEL_PREFIX = "opencode-go/";

export interface WiringInput {
  runId: string;
  projectRoot: string;
  storeRoot: string;
  worktreeRoot: string;
  workerModel?: string;
  orchestratorModel?: string;
  roleTimeoutMs?: number;
  apiKey?: string;
  fetch?: typeof fetch;
  coreDir?: string;
  runRoleImpl?: typeof adapterRunRole;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Registry ids use `opencode-go/<id>`; the Go API takes the bare `<id>`. */
export function goApiModelId(registryModel: string): string {
  return registryModel.startsWith(GO_MODEL_PREFIX)
    ? registryModel.slice(GO_MODEL_PREFIX.length)
    : registryModel;
}

/**
 * Orchestrator system prompt: the role charter plus the decision contract
 * schemas. The result is byte-identical for the same core dir so the seed
 * prefix stays stable across runs.
 */
export function buildOrchestratorCharter(coreDir: string): string {
  const charterFile = path.join(coreDir, "charters", "orchestrator.md");
  const decisionsFile = path.join(coreDir, "schemas", "decisions.v1.json");

  let charter: string;
  try {
    charter = readFileSync(charterFile, "utf8");
  } catch (error) {
    throw new Error(`cannot read charter ${charterFile}: ${messageOf(error)}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(decisionsFile, "utf8"));
  } catch (error) {
    throw new Error(
      `cannot read decisions schema ${decisionsFile}: ${messageOf(error)}`,
    );
  }
  if (!isRecord(parsed) || !isRecord(parsed["$defs"])) {
    throw new Error(`decisions schema at ${decisionsFile} has no $defs object`);
  }

  const defsJson = JSON.stringify(parsed["$defs"], null, 2);
  const separator = charter.endsWith("\n") ? "\n" : "\n\n";
  return (
    `${charter}${separator}` +
    "## Decision contracts (JSON Schema)\n\n" +
    "Return exactly one JSON object matching the schema for the requested kind.\n" +
    "Do not wrap it in prose or markdown fences.\n\n" +
    "```json\n" +
    `${defsJson}\n` +
    "```\n"
  );
}

/** `max_steps` for a worker role, read from `core/roles.yaml`. */
export function workerSteps(role: HarnessRole, coreDir: string): number {
  const file = path.join(coreDir, "roles.yaml");
  let parsed: unknown;
  try {
    parsed = parseYaml(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`cannot read ${file}: ${messageOf(error)}`);
  }
  if (!isRecord(parsed) || !Array.isArray(parsed["roles"])) {
    throw new Error(`roles.yaml at ${file} has no roles list`);
  }

  const entry = parsed["roles"].find(
    (item: unknown) => isRecord(item) && item["id"] === role,
  );
  if (!isRecord(entry)) {
    throw new Error(`roles.yaml at ${file} has no role '${role}'`);
  }
  const steps = entry["max_steps"];
  if (typeof steps !== "number" || !Number.isInteger(steps) || steps <= 0) {
    throw new Error(
      `roles.yaml at ${file} role '${role}' has no positive integer max_steps`,
    );
  }
  return steps;
}

/**
 * Build the real Orchestrator decision function. Fails closed when the Go API
 * key is absent; the driver never runs with an unauthenticated client.
 */
export function createDecideFn(input: WiringInput): DecideFn {
  const apiKey = input.apiKey ?? process.env.OPENCODE_API_KEY;
  if (apiKey === undefined || apiKey.trim().length === 0) {
    throw new Error(
      "OPENCODE_API_KEY is not set; export a Go API key before running the Orchestrator",
    );
  }

  const model = goApiModelId(
    input.orchestratorModel ?? DEFAULT_ORCHESTRATOR_MODEL,
  );
  const client = new GoChatClient({
    apiKey,
    model,
    sessionId: input.runId,
    ...(input.fetch !== undefined ? { fetch: input.fetch } : {}),
  });

  return async (request) => {
    const result = await decide({
      kind: request.kind,
      event: request.event,
      conversation: request.conversation,
      artifacts: request.artifacts,
      client,
      runId: request.runId,
    });
    return {
      decision: result.decision,
      decisionRef: result.decisionRef,
      conversationSeq: result.conversationSeq,
    };
  };
}

/**
 * Build the real role runner. The charter, model, step ceiling and permission
 * profile come from `core/`; the adapter owns the OpenCode process and handoff
 * validation.
 */
export function createRunRoleFn(input: WiringInput): RunRoleFn {
  const workerModel = input.workerModel ?? DEFAULT_WORKER_MODEL;
  const coreDir = input.coreDir ?? HARNESS_CORE_DIR;
  const runRoleImpl = input.runRoleImpl ?? adapterRunRole;

  return async (request) => {
    const charterPath = path.join(coreDir, "charters", `${request.role}.md`);
    let charter: string;
    try {
      charter = readFileSync(charterPath, "utf8");
    } catch (error) {
      throw new Error(`cannot read charter ${charterPath}: ${messageOf(error)}`);
    }

    const agentConfig = buildConfigFragment({
      [`harness-${request.role}`]: buildAgent(request.role, {
        role: request.role,
        charter,
        model: workerModel,
        steps: workerSteps(request.role, coreDir),
        tempDir: request.tempDir,
      }),
    });

    const result = runRoleImpl({
      role: request.role,
      worktree: request.worktree,
      tempDir: request.tempDir,
      handoffPath: request.handoffPath,
      message: request.message,
      agentConfig,
      requestedModel: workerModel,
      ...(input.roleTimeoutMs !== undefined
        ? { timeoutMs: input.roleTimeoutMs }
        : {}),
    });
    return { handoff: result.handoff };
  };
}
