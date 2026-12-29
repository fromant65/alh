# 0085 — Documentation closure for roles info and model discovery

## Goal

Close documentation for D-36 (dev-0080..dev-0084): document the read-only
informational Roles TUI tab, model discovery option A (generated gitignored
`models.lock` JSON v1 cache, merged configured/discovered models, explicit
`refresh-models`, provider adapters, validation cleanup, cache-only TUI with
confirmed refresh and cloud provider error notices), and the remaining open
TODOs. Update `README.md`, `docs/NEXT-SESSION.md`, `docs/OPEN-DECISIONS.md`
(new D-36, 2026-12-29), and `docs/tui-spec.md`; no code changes.

## Scope (allowed paths)

- `README.md`
- `docs/NEXT-SESSION.md`
- `docs/OPEN-DECISIONS.md`
- `docs/tui-spec.md`
- `dev/tasks/0085-docs-model-discovery.md`

## Verification

- `bun test`
- `bun run typecheck`
- `python3 core/schemas/validate.py`
