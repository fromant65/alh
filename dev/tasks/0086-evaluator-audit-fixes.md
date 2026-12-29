# 0086 — Benchmark evaluator audit remediation

## Goal

Fix audit findings B-1, m-9, m-10, m-11, m-14 (evaluator part) and n-8 in the
benchmark evaluator without using real Docker containers:

- Make workspaces owned by the child safe under dropped capabilities via a
  post-order chown with injectable filesystem operations for ordering tests.
- Convert agent-induced hidden test target collisions (symlink, directory,
  escape, `.git`) into structured gate-fail integrity results instead of
  uncaught errors.
- Bound and truncate command stdout/stderr per stream and in total with an
  explicit truncation marker so container results stay below host buffers and
  valid under `validateContainerResult`.
- Reject option-like `baseCommit` and image values, resolve `baseCommit` to a
  full commit OID, and reject root group IDs (`gid === 0`) in host and
  container user validation.
- Treat `pyproject.toml` and `setup.cfg` as test infrastructure and remove the
  unused test local.

## Scope (allowed paths)

- `benchmark/evaluator/**`
- `tests/evaluator.test.ts`
- `dev/tasks/0086-evaluator-audit-fixes.md`

## Verification

- `bun test`
- `bun run typecheck`
- `python3 core/schemas/validate.py`

No real Docker runs, network access, or root-only tests are used; fixtures,
fakes and local shell processes cover the new behavior.
