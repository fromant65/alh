import Ajv2020, { type ValidateFunction } from "ajv/dist/2020.js";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import type { DecisionKind } from "./types";

const DEFAULT_SCHEMA_DIR = path.resolve(import.meta.dir, "..", "..", "core", "schemas");

export interface CompiledDecisionSchema {
  schema: object;
  validate: ValidateFunction;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readSchemaFile(file: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!isRecord(parsed)) throw new Error(`schema ${file} must be a JSON object`);
  return parsed;
}

/**
 * Load the decision contracts and compile the validator for one kind with
 * Ajv Draft 2020-12. `common.v1.json` is registered first so relative `$ref`s
 * from the decision definitions resolve.
 */
export function compileDecisionSchema(
  kind: DecisionKind,
  schemaDir: string = DEFAULT_SCHEMA_DIR,
): CompiledDecisionSchema {
  const common = readSchemaFile(path.join(schemaDir, "common.v1.json"));
  const decisions = readSchemaFile(path.join(schemaDir, "decisions.v1.json"));

  const defs = decisions["$defs"];
  if (!isRecord(defs)) throw new Error("decisions schema is missing $defs");
  const schemaName = `${kind}_decision`;
  const schema = defs[schemaName];
  if (!isRecord(schema)) {
    throw new Error(`decisions schema is missing $defs.${schemaName}`);
  }

  const id = decisions["$id"];
  if (typeof id !== "string" || id.length === 0) {
    throw new Error("decisions schema is missing $id");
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
  ajv.addSchema(decisions);
  const validate = ajv.compile({ $ref: `${id}#/$defs/${schemaName}` });

  return { schema, validate };
}
