## Batch builder addendum

- TDD: if the task touches code without dedicated tests or adds logic, write sufficient tests for robust behavior. Write tests first in RED, then implement to GREEN.
- Scope: read only the files named in the brief and their immediate direct dependencies. Do not explore the wider repository or edit outside allowed paths.
- Mandatory lightweight checks: run only focused tests for the touched area; run a cheap typecheck when practical, explicitly ignoring type errors in files outside your scope. Never run the full test suite; the batch gate runs it at close.
- Short structured handoff: what changed, focused test/check command and observed result, docs updated or not required (with reason), and doubts/blockers.
