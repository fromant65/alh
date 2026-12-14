# Task 0007 — Artifact store (D-16)

## Goal

Implement the content-addressed artifact store: blobs by SHA-256, a JSON
sidecar, an `artifact://sha256/<hex>` ref, atomic writes, dedupe, and verified
reads. Everything else in the driver will reference artifacts through it.

## Context

- Decision: `docs/driver-design.md` §1 (D-16) and `docs/OPEN-DECISIONS.md` D-16.
- Store root: `<git-common-dir>/harness`; the existing `storeRoot(cwd)` in
  `src/store/paths.ts` resolves it. The store class receives the root path, not
  cwd, so tests do not need git.
- Layout: `<store>/artifacts/sha256/<first2>/<hex>` (blob) and
  `<first2>/<hex>.json` (sidecar).
- Ref: `artifact://sha256/<64 lowercase hex>`.
- `kind` values must match `core/schemas/common.v1.json#/$defs/artifact_ref`:
  `diff | file | report | log | screenshot | design | evidence`.
- Sidecar is immutable and first-writer-wins: the same content reused from
  another run keeps the original `producer`/`run_id`/`task_id`.

## Scope (allowed paths)

- `src/artifacts/store.ts` (new)
- `tests/artifacts.test.ts` (new)

Do not edit anything else.

## Required API

```ts
export type ArtifactKind =
  | "diff" | "file" | "report" | "log" | "screenshot" | "design" | "evidence";

export interface ArtifactMetaInput {
  kind: ArtifactKind;
  producer: string;
  media_type?: string;   // default application/octet-stream
  run_id?: string;
  task_id?: string;
}

export interface ArtifactStat extends ArtifactMetaInput {
  version: 1;
  sha256: string;
  bytes: number;
  created_at: string;
  path: string;          // absolute blob path
  ref: string;           // artifact://sha256/<hex>
}

export class ArtifactNotFoundError extends Error {}
export class ArtifactCorruptError extends Error {}

export function artifactRef(sha256: string): string;
export function parseArtifactRef(ref: string): string; // returns the hex or throws

export class ArtifactStore {
  static open(storeRoot: string): ArtifactStore;
  putBytes(bytes: Uint8Array, meta: ArtifactMetaInput): ArtifactStat;
  putFile(file: string, meta: ArtifactMetaInput): ArtifactStat;
  stat(ref: string): ArtifactStat;
  get(ref: string): Uint8Array;
  has(ref: string): boolean;
}
```

## Behavior

- `putBytes`: SHA-256 the bytes; if the blob exists, do not rewrite it; if the
  sidecar is missing, write it. New blob: write to a temp file in the same
  directory, `fsync` the file, `rename`, `fsync` the directory, then write the
  sidecar the same way. No `.tmp` files left behind.
- `putFile`: read the file and delegate to `putBytes` (files are small enough
  for the first slice: diffs, logs, handoffs).
- `stat`: parse and validate the sidecar (`version`, `sha256`, `bytes`, `kind`);
  missing blob or sidecar → `ArtifactNotFoundError`.
- `get`: read the blob, re-hash it, compare with the ref; mismatch →
  `ArtifactCorruptError`; missing → `ArtifactNotFoundError`.
- `parseArtifactRef`: strict lowercase 64-hex; reject other schemes, lengths,
  uppercase, and path traversal.
- `has`: sidecar + blob exist.
- The `kind` union must match the schema enum; add a test that reads
  `core/schemas/common.v1.json` and compares.

## Acceptance

- A1 The API is exported as above.
- A2 `putBytes` writes the blob under `<root>/artifacts/sha256/<2>/<hex>` and a
  sidecar with the expected fields.
- A3 Two puts of the same bytes return the same ref, one blob, and preserve the
  first metadata; a missing sidecar is repaired on put.
- A4 `putFile` produces the same ref as `putBytes` of the file content.
- A5 `get` returns exact bytes; a flipped byte raises `ArtifactCorruptError`;
  a missing ref raises `ArtifactNotFoundError`.
- A6 `parseArtifactRef` rejects malformed refs.
- A7 No temp files remain after writes; different content yields different refs.
- A8 The `ArtifactKind` union matches `common.v1.json`.
- A9 `bun test` and `bun run typecheck` pass; no new dependencies.

## Constraints

- Test-first: write `tests/artifacts.test.ts` first, capture the observed RED,
  then implement.
- Work only in the two allowed files.
- Never commit, stage, or push.
- Bun APIs or `node:` builtins only.
- Use `mkdtempSync` temp roots in tests and clean them up.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
bun test
bun run typecheck
```

## Handoff

Same format as task 0001.
