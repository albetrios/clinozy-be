# Test selection log

One row per frozen iteration, written by `pnpm iteration:test-report <iteration>` at Close (rule T-8). Read it to
tune the selection: a **miss** (a failure a later run caught that this selection skipped) becomes a new rule or an
escalation entry, and a fixture in `tooling/vitest/selector-fixtures.json`; a **waste** (a full run a change could not
need) becomes a narrower rule. Record each rule change here with its evidence. The rules:
[testing-conventions.md › Selecting the affected tests](testing-conventions.md#selecting-the-affected-tests).

| Date | Iteration | Changed files | Selected / total | Mode — why | Checks (scope, duration) | Misses |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-12-28 | `fix-lane-one-edge-cases-2026-12-28-vyuz` | 84 | all 1,340 | all — migrations/20261228133200_patient_offerings_validity_days.sql changes audit.logs, a core audit table, so everything runs | tests:fast full 5.6 min · tests:db-bound full 24.5 min · rls-role — · sonar full 2.4 min | none known |
