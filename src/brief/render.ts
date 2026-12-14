import { validateBrief } from "./validate";

export const BRIEF_KEY_ORDER: readonly string[] = [
  "brief_version",
  "task_id",
  "run_id",
  "role",
  "phase",
  "goal",
  "acceptance_criteria",
  "constraints",
  "allowed_paths",
  "spec_ref",
  "artifacts",
  "worktree",
  "base_commit",
  "temp_dir",
  "commands",
  "requires",
  "known_base_failures",
  "risk",
  "profile",
  "constraint_epoch",
  "attempt",
  "model_resolution",
  "permission_profile",
  "expected_output",
];

export class BriefInvalidError extends Error {
  constructor(
    message: string,
    readonly errors: readonly string[],
  ) {
    super(message);
    this.name = "BriefInvalidError";
  }
}

export function orderBrief(draft: Record<string, unknown>): Record<string, unknown> {
  const source =
    draft.brief_version === undefined ? { ...draft, brief_version: "1.1" } : draft;
  const ordered: Record<string, unknown> = {};
  const known = new Set(BRIEF_KEY_ORDER);

  for (const key of BRIEF_KEY_ORDER) {
    if (Object.hasOwn(source, key)) ordered[key] = source[key];
  }
  for (const key of Object.keys(source)
    .filter((key) => !known.has(key))
    .sort()) {
    ordered[key] = source[key];
  }
  return ordered;
}

export function renderBrief(
  draft: Record<string, unknown>,
  schemaDir?: string,
): { brief: Record<string, unknown>; json: string } {
  const brief = orderBrief(draft);
  const errors =
    schemaDir === undefined ? validateBrief(brief) : validateBrief(brief, schemaDir);
  if (errors.length > 0) {
    throw new BriefInvalidError(`invalid task brief: ${errors.join("; ")}`, errors);
  }
  return { brief, json: JSON.stringify(brief) };
}
