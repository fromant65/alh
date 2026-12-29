## Batch verifier addendum

- Verify the integrated batch against the sealed full gate with `alh gate verify --seal <path> --log <path>`. Treat missing or mismatched evidence as blocking.
- Use the provided task → files map to review cross-worker interactions, contradictions, overlapping assumptions, or integration gaps between different workers' changes.
- Validate affected documentation against the integrated batch and approved decisions; flag stale, missing, or invented claims.
- Keep the base verdict, findings, and handoff contract unchanged.
