export interface ParsedConfigArgs {
  values: Record<string, string>;
  switches: Set<string>;
  positionals: string[];
}

function isKnownOptionToken(
  token: string,
  valueFlagSet: ReadonlySet<string>,
  booleanFlagSet: ReadonlySet<string>,
): boolean {
  if (token === "--") return true;
  const equalsIndex = token.indexOf("=");
  const name = equalsIndex === -1 ? token : token.slice(0, equalsIndex);
  return valueFlagSet.has(name) || booleanFlagSet.has(name);
}

export function parseConfigArgs(
  args: readonly string[],
  valueFlags: readonly string[],
  booleanFlags: readonly string[] = [],
  allowEmptyValueFlags: readonly string[] = [],
): ParsedConfigArgs {
  const valueFlagSet = new Set(valueFlags);
  const booleanFlagSet = new Set(booleanFlags);
  const allowEmptyValueFlagSet = new Set(allowEmptyValueFlags);
  const values: Record<string, string> = {};
  const switches = new Set<string>();
  const positionals: string[] = [];

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (!arg.startsWith("-")) {
      positionals.push(arg);
      continue;
    }
    if (!arg.startsWith("--")) {
      throw new Error(`unknown option: ${arg}`);
    }

    const equalsIndex = arg.indexOf("=");
    const name = equalsIndex === -1 ? arg : arg.slice(0, equalsIndex);

    if (booleanFlagSet.has(name)) {
      if (equalsIndex !== -1) {
        throw new Error(`option ${name} does not take a value`);
      }
      if (switches.has(name)) {
        throw new Error(`duplicate option: ${name}`);
      }
      switches.add(name);
      continue;
    }

    if (!valueFlagSet.has(name)) {
      throw new Error(`unknown option: ${name}`);
    }
    if (Object.prototype.hasOwnProperty.call(values, name)) {
      throw new Error(`duplicate option: ${name}`);
    }

    const allowEmptyValue = allowEmptyValueFlagSet.has(name);
    if (equalsIndex !== -1) {
      const value = arg.slice(equalsIndex + 1);
      if (value.length === 0 && !allowEmptyValue) {
        throw new Error(`option ${name} requires a value`);
      }
      values[name] = value;
      continue;
    }

    const next = args[index + 1];
    if (
      next === undefined ||
      (next.length === 0 && !allowEmptyValue) ||
      (next.startsWith("--") &&
        isKnownOptionToken(next, valueFlagSet, booleanFlagSet))
    ) {
      throw new Error(`option ${name} requires a value`);
    }
    values[name] = next;
    index += 1;
  }

  return { values, switches, positionals };
}

export function requireSinglePositional(
  positionals: readonly string[],
  label: string,
): string {
  if (positionals.length === 0) {
    throw new Error(`missing required ${label}`);
  }
  if (positionals.length > 1) {
    throw new Error(`expected exactly one ${label}, got ${positionals.length}`);
  }
  return positionals[0]!;
}
