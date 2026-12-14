# local_harness

Start here: **`docs/NEXT-SESSION.md`** — decision log and clean-context handoff.

Before writing code: **`docs/OPEN-DECISIONS.md`** — P0 resolved (D-01..D-15); D-09/D-10 are P1.

Core specs:
- `docs/fsm-spec.md` — FSM v0.1 (states, events, guards, transitions, counters).
- `docs/runtime-spec.md` — runtime architecture, CLI/API, adapter, controllers.
- `core/README.md` — contracts, schemas, charters, validation rules.

Runtime (TypeScript + Bun):

```sh
bun test                              # ledger tests
bun run typecheck
bun src/cli.ts runs                   # list runs
bun src/cli.ts status --run <id>      # replayed state (JSON)
bun src/cli.ts log --run <id>         # raw JSONL
bun run build                         # dist/harness (single binary)
```

Store: `<git-common-dir>/harness/runs/<id>/events.jsonl` (append-only, one log per run).

Benchmark:
- `docs/benchmark-protocol.md` — experimental design, baselines, evaluator, decision rule.
- `benchmark/metrics-spec.md` — tokens and turns.

Contracts:
- `core/schemas/` — JSON Schemas v1.1 + validator.
- `core/charters/` — Orchestrator, Builder, Verifier, Researcher, Architect.
- `core/roles.yaml`, `core/models.yaml`, `core/providers.yaml`, `core/policies/*`.
- `core/catalog/go.catalog.json` — pinned Go model catalog (D-07).

Status: phase 0 started — ledger slice landed (append-only log + deterministic replay + CLI). Next: gate and artifact store.
