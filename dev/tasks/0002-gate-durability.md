# Task 0002 — Gate durability: pin the tree, survive big trees

## Goal

Close two gaps found while reviewing slice 0001:

1. `git write-tree` creates an unreferenced tree object. `git gc` can prune it,
   which would leave seals that reference a tree nobody can resolve. D-04
   requires pinning it with `refs/harness/gates/<tree>`.
2. `runGit` uses Node's default `maxBuffer` (1 MiB). A real repository's
   `git ls-tree -r` output exceeds that, so the gate would fail on large trees.

## Context

- Slice 0001 is integrated at `af83e87`; read `src/gate/tree.ts`,
  `src/gate/run.ts`, and `tests/gate.test.ts`.
- `tree_hash` is a git tree object (D-04). The seal is audit-only, but the tree
  it references must stay resolvable.
- Pinning a tree is cheap: `git update-ref refs/harness/gates/<tree> <tree>`.
  The ref name is the tree id, so repeated gates of the same tree share it.
- If pinning fails, the gate cannot preserve its proof: return `invalid` with
  the reason instead of a sealed pass/fail.

## Scope (allowed paths)

- `src/gate/tree.ts`
- `src/gate/run.ts`
- `tests/gate.test.ts`

Do not edit anything else. Do not touch the ledger, CLI, docs, or package.json.

## Non-goals

- No process-group timeout work (known limitation: `spawnSync` kills only the
  direct child). Do not redesign the API to async.
- No cache lookup or eviction.
- No artifact store.
- No new dependencies.

## Required changes

```ts
// src/gate/tree.ts
export function pinGateTree(worktree: string, treeHash: string): void;
```

- `pinGateTree` runs `git update-ref refs/harness/gates/<treeHash> <treeHash>`
  and throws a clear error on failure.
- `runGate` pins the **before** tree before sealing any terminal outcome. If
  pinning throws, return `invalid` with the reason and do not write a pass/fail
  seal. (An invalid seal is acceptable: no proof is being claimed.)
- `runGit` must pass a generous `maxBuffer` (256 MiB) so large `ls-tree`
  outputs do not truncate the gate.

## Acceptance

- A1 After a passing gate, `git show-ref --verify refs/harness/gates/<tree>`
  succeeds and resolves to the sealed tree hash.
- A2 Pinning the same tree twice is idempotent.
- A3 A pin failure surfaces as `invalid` (simulate with a bare/non-writable
  repo or a fake `git` shim; document the method in the test).
- A4 `runGit`'s `maxBuffer` is explicit and covers a tree listing larger than
  1 MiB (build a fixture with many files; keep the test fast, e.g. 2,000 small
  files, and assert the listing does not throw).
- A5 Existing gate and ledger tests still pass; no new dependencies.

## Constraints

- Test-first. Report the observed RED.
- Never commit, stage, or push. Never edit outside Scope.
- Bun APIs or `node:` builtins only.

## Commands

```sh
export PATH="$HOME/.bun/bin:$PATH"
bun test
bun run typecheck
```

## Handoff

Same format as task 0001.
