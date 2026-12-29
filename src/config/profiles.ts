import * as path from "node:path";

export const HARNESS_PROFILE_IDS = ["sequential", "parallel"] as const;
export type HarnessProfileId = (typeof HARNESS_PROFILE_IDS)[number];

export function isHarnessProfileId(value: unknown): value is HarnessProfileId {
  return value === "sequential" || value === "parallel";
}

/**
 * Validate a `core/`-relative prompt addendum path. Returns the normalized
 * POSIX path (under `opencode/`) or null when the path is empty, absolute,
 * directory-like (trailing slash), or escapes the allowed directory.
 */
export function normalizeProfileAddendumPath(value: string): string | null {
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.includes("\0") ||
    trimmed.includes("\\") ||
    trimmed.startsWith("/")
  ) {
    return null;
  }
  const normalized = path.posix.normalize(trimmed);
  if (
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.startsWith("/") ||
    normalized.endsWith("/") ||
    !normalized.startsWith("opencode/")
  ) {
    return null;
  }
  return normalized;
}
