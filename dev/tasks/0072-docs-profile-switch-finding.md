# Task 0072 — Record profile-switch investigation finding

## Goal

Append the verified 2026-12-29 investigation result to
`docs/NEXT-SESSION.md` §6.8: switching Qwen4 1M↔p4-256k does not download
model files, but it does stop/restart Strata and reload the model in memory
(~73-80s observed for 1M; p4 not measured); note the existing
`ud-iq4_xs-256k.json` custom launch config caveat. Docs-only; no model
loading/unloading.

## Scope (allowed paths)

- `docs/NEXT-SESSION.md`
- `dev/tasks/0072-docs-profile-switch-finding.md`
