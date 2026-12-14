# Task 0014 — Spec artifact and verbatim check (0.7a)

## Goal

Persist the user request or task manifest as the `spec_ref` artifact and enforce
that brief acceptance/constraints appear verbatim in it. This turns
"spec by reference" into an executable rule.

## Context

- Decision: `docs/driver-design.md` §6 (D-21); report P-04.
- The brief carries `spec_ref` (artifact URI) and `known_base_failures`; this
  slice produces the spec artifact and the verbatim check. `renderBrief` and the
  baseline gate are 0.7b.
- `ArtifactStore` exists (`src/artifacts/store.ts`); use `putBytes`/`get`.
- The check is deterministic and case-sensitive. Whitespace differences are
  normalized; wording differences are not.

## Scope (allowed paths)

- `src/brief/spec.ts` (new)
- `src/brief/verbatim.ts` (new)
- `tests/brief.test.ts` (new)

Do not edit anything else.

## API

```ts
// src/brief/spec.ts
import type { ArtifactStat, ArtifactStore } from "../artifacts/store";

export function persistSpec(
  store: ArtifactStore,
  text: string,
  meta: { runId: string; taskId?: string },
): ArtifactStat;

export function readSpec(store: ArtifactStore, ref: string): string;

// src/brief/verbatim.ts
export interface VerbatimItem {
  id: string;      // criterion id or constraint id
  text: string;
}

export function normalizeForVerbatim(text: string): string;
export function missingVerbatim(
  items: readonly VerbatimItem[],
  specText: string,
): string[];
```

## Behavior

- `persistSpec`: UTF-8 encode the text and store it with
  `kind: "report"`, `media_type: "text/markdown"`, `producer: "driver"`,
  `run_id`, optional `task_id`. Return the `ArtifactStat`.
- `readSpec`: `store.get(ref)` and decode UTF-8. Missing/corrupt propagate the
  store errors.
- `normalizeForVerbatim`: replace non-breaking spaces with regular spaces,
  collapse any whitespace run (spaces, tabs, newlines) to one space, trim. Do not
  change case or punctuation.
- `missingVerbatim`: normalize the spec once. For each item, normalize its text;
  an empty normalized item is missing. Return the ids whose normalized text is
  not a substring of the normalized spec, in input order. Empty item list ->
  empty result.
- Case-sensitive: `Retry` vs `retry` is a miss.

## Acceptance

- A1 `persistSpec` + `readSpec` roundtrip returns the exact text; the artifact is
  a `report` with `text/markdown` and producer `driver`.
- A2 `normalizeForVerbatim` collapses spaces, tabs, newlines and NBSP; case and
  punctuation are preserved.
- A3 `missingVerbatim` returns `[]` when every item appears, including when the
  spec has different line wrapping.
- A4 Wording changes and case changes are reported as missing; empty item text
  is missing.
- A5 Duplicate ids are returned as given (no dedupe) and input order is
  preserved.
- A6 Two persists of the same text return the same ref.
- A7 Temp store roots are used and cleaned; `bun test` and `bun run typecheck`
  pass; no new dependencies.
- A8 Only the allowed files are added.

## Constraints

- Test-first: write `tests/brief.test.ts` first and capture the observed RED.
- No schema validation, no renderer, no baseline gate in this slice.
- Never commit, stage, or push.
- Bun APIs or `node:` builtins only.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
bun test
bun run typecheck
```

## Handoff

Same format as task 0001.
