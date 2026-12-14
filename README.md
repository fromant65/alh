# local_harness

Start here: **`docs/NEXT-SESSION.md`** — decision log and clean-context handoff.

Before writing code: **`docs/OPEN-DECISIONS.md`** — P0/P1/P2 decisions; only P0 blocks the first slice.

Core specs:
- `docs/fsm-spec.md` — FSM v0.1 (states, events, guards, transitions, counters).
- `docs/runtime-spec.md` — runtime architecture, CLI/API, adapter, controllers.
- `core/README.md` — contracts, schemas, charters, validation rules.

Benchmark:
- `docs/benchmark-protocol.md` — experimental design, baselines, evaluator, decision rule.
- `benchmark/metrics-spec.md` — tokens and turns.

Contracts:
- `core/schemas/` — JSON Schemas v1.1 + validator.
- `core/charters/` — Orchestrator, Builder, Verifier, Researcher, Architect.
- `core/roles.yaml`, `core/models.yaml`, `core/providers.yaml`, `core/policies/*`.

Status: specs mostly documented; phase 0 (core driver/ledger/gate) starts after P0 decisions.
