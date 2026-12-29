import * as path from "node:path";
import { canonicalTargetPath } from "./atomic";

export const HARNESS_PROFILE_IDS = ["deep", "batch", "multi-session"] as const;
export type HarnessProfileId = (typeof HARNESS_PROFILE_IDS)[number];

export function isHarnessProfileId(value: unknown): value is HarnessProfileId {
  return value === "deep" || value === "batch" || value === "multi-session";
}

export const PROMPT_ADDENDA_ROLE_KEYS = [
  "orchestrator",
  "builder",
  "verifier",
  "researcher",
  "architect",
] as const;
export type PromptAddendaRoleKey = (typeof PROMPT_ADDENDA_ROLE_KEYS)[number];

export function isPromptAddendaRoleKey(
  value: unknown,
): value is PromptAddendaRoleKey {
  return (
    typeof value === "string" &&
    (PROMPT_ADDENDA_ROLE_KEYS as readonly string[]).includes(value)
  );
}

/**
 * Validate a `core/`-relative prompt addendum path. Returns the normalized
 * POSIX path (under `opencode/`) or null when the path is empty, absolute,
 * directory-like (trailing slash), contains `..` segments or NUL/backslash,
 * or escapes the allowed directory.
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
  const segments = trimmed.split("/");
  if (segments.includes("..")) {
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

function isContainedPath(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative.length > 0 &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

/**
 * Resolve a normalized profile-relative addendum path under `<coreDir>/opencode`
 * and reject symlink escapes via canonical real paths. Returns null when the
 * file resolves outside the opencode directory.
 */
export function resolvePromptAddendumPath(
  coreDir: string,
  normalizedPath: string,
): string | null {
  const root = path.resolve(coreDir, "opencode");
  const candidate = path.resolve(coreDir, ...normalizedPath.split("/"));
  if (!isContainedPath(root, candidate)) return null;
  const canonicalRoot = canonicalTargetPath(root);
  const canonicalCandidate = canonicalTargetPath(candidate);
  if (!isContainedPath(canonicalRoot, canonicalCandidate)) return null;
  return candidate;
}
