import { readFileSync } from "node:fs";
import { compileHandoffValidator } from "./schema";

export class HandoffInvalidError extends Error {
  constructor(
    message: string,
    readonly errors: readonly string[],
  ) {
    super(message);
    this.name = "HandoffInvalidError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateHandoff(value: unknown, schemaDir?: string): Record<string, unknown> {
  const validate = compileHandoffValidator(schemaDir);
  if (!validate(value)) {
    const errors = (validate.errors ?? []).map(
      (error) => `${error.instancePath}: ${error.message ?? "invalid"}`,
    );
    throw new HandoffInvalidError(`invalid handoff: ${errors.join("; ")}`, errors);
  }
  if (!isRecord(value)) {
    throw new HandoffInvalidError("invalid handoff: must be a JSON object", [
      ": must be object",
    ]);
  }
  return value;
}

export function readHandoff(file: string, schemaDir?: string): Record<string, unknown> {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new HandoffInvalidError(`cannot read handoff ${file}: ${reason}`, [
      `read: ${reason}`,
    ]);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new HandoffInvalidError(`invalid handoff JSON in ${file}: ${reason}`, [
      `json: ${reason}`,
    ]);
  }

  return validateHandoff(parsed, schemaDir);
}
