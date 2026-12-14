import Ajv2020, { type ValidateFunction } from "ajv/dist/2020.js";
import { readFileSync } from "node:fs";
import * as path from "node:path";

const DEFAULT_SCHEMA_DIR = path.resolve(import.meta.dir, "..", "..", "core", "schemas");

const validators = new Map<string, ValidateFunction>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readSchemaFile(file: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!isRecord(parsed)) throw new Error(`schema ${file} must be a JSON object`);
  return parsed;
}

function compileBriefValidator(schemaDir: string): ValidateFunction {
  const cached = validators.get(schemaDir);
  if (cached !== undefined) return cached;

  const common = readSchemaFile(path.join(schemaDir, "common.v1.json"));
  const taskBrief = readSchemaFile(path.join(schemaDir, "task-brief.v1.1.json"));

  const id = taskBrief["$id"];
  if (typeof id !== "string" || id.length === 0) {
    throw new Error("task-brief schema is missing $id");
  }

  const ajv = new Ajv2020({
    allErrors: true,
    strict: false,
    logger: false,
    validateFormats: false,
    coerceTypes: false,
    useDefaults: false,
    removeAdditional: false,
  });
  ajv.addSchema(common);
  ajv.addSchema(taskBrief);
  const validate = ajv.compile({ $ref: id });

  validators.set(schemaDir, validate);
  return validate;
}

/** Validate a task brief against task-brief.v1.1 with Ajv 2020-12.
 *  Returns `instancePath: message` strings; empty when valid. */
export function validateBrief(
  brief: Record<string, unknown>,
  schemaDir: string = DEFAULT_SCHEMA_DIR,
): string[] {
  const validate = compileBriefValidator(path.resolve(schemaDir));
  if (validate(brief)) return [];
  const errors = validate.errors ?? [];
  return errors.map((error) => `${error.instancePath}: ${error.message ?? "invalid"}`);
}
