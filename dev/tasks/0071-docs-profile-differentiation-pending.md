# Task 0071 — Record pending sequential/parallel profile differentiation

## Goal

Record in `docs/NEXT-SESSION.md` §6 the pending design/implementation of
differentiated sequential and parallel local-model profiles, including the
user's rationale about memory, p1/pN slots, context per slot, Muse vs Qwen4,
and task atomicity. Docs-only; no model loading/unloading or config changes.

## Scope (allowed paths)

- `docs/NEXT-SESSION.md`
- `dev/tasks/0071-docs-profile-differentiation-pending.md`

## Acceptance

- A1 Pending item captures: single current `alh-builder` profile; need for
  sequential/parallel profiles; memory tradeoff p1 vs pN and per-slot context;
  example alternatives (Qwen4 1M p1, Qwen4 p4-256k, Muse actual configured
  262144); worker context reality 400-600k/800k and task atomicity; reload
  cost condition and Muse as specialized sequential option; no decision taken.
- A2 Gate passes (`validate.py`, `bun test`, `bun run typecheck`) and nothing
  else changed.
