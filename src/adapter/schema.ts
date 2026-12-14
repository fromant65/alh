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

/**
 * Compile the handoff v1.1 validator with Ajv Draft 2020-12. `common.v1.json`
 * is registered first so relative `$ref`s resolve.
 */
export function compileHandoffValidator(schemaDir: string = DEFAULT_SCHEMA_DIR): ValidateFunction {
  const resolved = path.resolve(schemaDir);
  const cached = validators.get(resolved);
  if (cached !== undefined) return cached;

  const common = readSchemaFile(path.join(resolved, "common.v1.json"));
  const handoff = readSchemaFile(path.join(resolved, "handoff.v1.1.json"));

  const id = handoff["$id"];
  if (typeof id !== "string" || id.length === 0) {
    throw new Error("handoff schema is missing $id");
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
  ajv.addSchema(handoff);
  const validate = ajv.compile({ $ref: id });

  validators.set(resolved, validate);
  return validate;
}
