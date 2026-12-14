import type { ValidateFunction } from "ajv/dist/2020.js";
import type { ArtifactMetaInput, ArtifactStore } from "../artifacts/store";
import type { ConversationLog } from "./conversation";
import { compileDecisionSchema } from "./schemas";
import type { ChatClient, ChatUsage, DecisionKind } from "./types";

export type { ChatClient, ChatMessage, ChatUsage, DecisionKind } from "./types";

export interface DecideInput {
  kind: DecisionKind;
  event: unknown;
  conversation: ConversationLog;
  artifacts: ArtifactStore;
  client: ChatClient;
  schemaDir?: string;
  runId: string;
  taskId?: string;
}

export interface DecideResult {
  decision: unknown;
  decisionRef: string;
  conversationSeq: number;
  usage?: ChatUsage;
}

export class DecisionInvalidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DecisionInvalidError";
  }
}

type Attempt =
  | { ok: true; raw: string; decision: unknown }
  | { ok: false; error: string };

function formatValidationErrors(validate: ValidateFunction): string {
  const errors = validate.errors;
  if (errors === null || errors === undefined || errors.length === 0) {
    return "decision failed schema validation";
  }
  return errors
    .map((error) => {
      const where = error.instancePath.length > 0 ? error.instancePath : "/";
      return `${where}: ${error.message ?? error.keyword}`;
    })
    .join("; ");
}

function parseAndValidate(text: string, validate: ValidateFunction): Attempt {
  let decision: unknown;
  try {
    decision = JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `invalid JSON: ${message}` };
  }
  if (!validate(decision)) {
    return {
      ok: false,
      error: `schema validation failed: ${formatValidationErrors(validate)}`,
    };
  }
  return { ok: true, raw: text, decision };
}

export async function decide(input: DecideInput): Promise<DecideResult> {
  const { kind, conversation, artifacts, client } = input;

  // The user event is durable before the provider call so a crash leaves a
  // pending user message for resume.
  conversation.append({
    role: "user",
    kind: "event",
    content: JSON.stringify({ event_kind: kind, payload: input.event }),
  });

  const { schema, validate } = compileDecisionSchema(kind, input.schemaDir);

  const first = await client.complete({
    messages: conversation.messages(),
    schemaName: kind,
    schema,
  });
  let usage = first.usage;
  let attempt = parseAndValidate(first.text, validate);

  if (!attempt.ok) {
    conversation.append({
      role: "user",
      kind: "event",
      content: JSON.stringify({
        event_kind: kind,
        repair: true,
        error: attempt.error,
      }),
    });

    const second = await client.complete({
      messages: conversation.messages(),
      schemaName: kind,
      schema,
    });
    usage = second.usage;
    attempt = parseAndValidate(second.text, validate);

    if (!attempt.ok) {
      conversation.append({
        role: "user",
        kind: "event",
        content: JSON.stringify({
          event_kind: kind,
          failed: true,
          error: attempt.error,
        }),
      });
      throw new DecisionInvalidError(
        `decision '${kind}' failed validation after one repair: ${attempt.error}`,
      );
    }
  }

  const meta: ArtifactMetaInput = {
    kind: "report",
    producer: "orchestrator",
    run_id: input.runId,
  };
  if (input.taskId !== undefined) meta.task_id = input.taskId;
  const stat = artifacts.putBytes(new TextEncoder().encode(attempt.raw), meta);

  const decisionEntry = conversation.append({
    role: "assistant",
    kind: "decision",
    content: attempt.raw,
    ref: stat.ref,
  });

  const result: DecideResult = {
    decision: attempt.decision,
    decisionRef: stat.ref,
    conversationSeq: decisionEntry.seq,
  };
  if (usage !== undefined) result.usage = usage;
  return result;
}
