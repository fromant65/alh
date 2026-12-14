import Ajv2020, { type ValidateFunction } from "ajv/dist/2020.js";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import type { DecisionKind } from "./types";

const DEFAULT_SCHEMA_DIR = path.resolve(import.meta.dir, "..", "..", "core", "schemas");
const JSON_SCHEMA_2020_12 = "https://json-schema.org/draft/2020-12/schema";
const COMMON_REF_PREFIX = "common.v1.json#/$defs/";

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

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Rewrite refs to `common.v1.json#/$defs/<name>` into local `#/$defs/<name>`
 * refs and copy each referenced definition into `bundled`. Definitions are
 * walked too so refs nested inside them stay resolved.
 */
function bundleCommonRefs(
  bundled: Record<string, unknown>,
  commonDefs: Record<string, unknown>,
): void {
  const copied = new Map<string, unknown>();

  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (!isRecord(node)) return;

    const ref = node["$ref"];
    if (typeof ref === "string" && ref.startsWith(COMMON_REF_PREFIX)) {
      const target = ref.slice(COMMON_REF_PREFIX.length);
      const slash = target.indexOf("/");
      const name = slash === -1 ? target : target.slice(0, slash);
      const suffix = slash === -1 ? "" : target.slice(slash);
      if (name.length === 0) {
        throw new Error(`invalid common schema ref: ${ref}`);
      }
      const def = commonDefs[name];
      if (!isRecord(def)) {
        throw new Error(`common schema is missing $defs.${name}`);
      }
      node["$ref"] = `#/$defs/${name}${suffix}`;
      if (!copied.has(name)) {
        const copy = cloneJson(def);
        copied.set(name, copy);
        visit(copy);
      }
    }

    for (const value of Object.values(node)) visit(value);
  };

  visit(bundled);

  const existing = bundled["$defs"];
  const defs: Record<string, unknown> = isRecord(existing) ? existing : {};
  for (const [name, def] of copied) defs[name] = def;
  bundled["$defs"] = defs;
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

  const commonDefs = common["$defs"];
  if (!isRecord(commonDefs)) throw new Error("common schema is missing $defs");
  const bundled = cloneJson(schema);
  bundleCommonRefs(bundled, commonDefs);
  bundled["$schema"] = JSON_SCHEMA_2020_12;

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

  return { schema: bundled, validate };
}
