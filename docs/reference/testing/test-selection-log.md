# Test selection log

One row per frozen iteration, written by `pnpm iteration:test-report <iteration>` at Close (rule T-8). Read it to
tune the selection: a **miss** (a failure a later run caught that this selection skipped) becomes a new rule or an
escalation entry, and a fixture in `tooling/vitest/selector-fixtures.json`; a **waste** (a full run a change could not
need) becomes a narrower rule. Record each rule change here with its evidence. The rules:
[testing-conventions.md › Selecting the affected tests](testing-conventions.md#selecting-the-affected-tests).

| Date | Iteration | Changed files | Selected / total | Mode — why | Checks (scope, duration) | Misses |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-12-28 | `fix-lane-one-edge-cases-2026-12-28-vyuz` | 84 | all 1,340 | all — migrations/20261228133200_patient_offerings_validity_days.sql changes audit.logs, a core audit table, so everything runs | tests:fast full 5.6 min · tests:db-bound full 24.5 min · rls-role — · sonar full 2.4 min | none known |
| 2026-12-29 | `fix-lane-four-edge-cases-2026-12-29-ssrp` | 65 | 496 of 1,341 (37 %) | selected — 496 of 1341 test files: e2e 11, integration 80, unit 236, property 1, chaos 7, global 38, performance 10, security 100, smoke 9, unit-db 4 | tests:fast selected 3.8 min · tests:db-bound selected 23.3 min · rls-role selected 5.4 min · sonar full 2.5 min | none known |
| 2026-12-29 | `fix-medicine-stock-returns-2026-12-29-kqul` | 54 | all 1,342 | all — migrations/20261229055050_supplier_credits_units_per_pack.sql has a dollar-quoted body (a DO block or a function), so everything runs | tests:fast — · tests:db-bound full 31.6 min · rls-role full 9.8 min · sonar full 3.4 min | none known |
| 2026-12-29 | `fix-lane-eight-edge-cases-2026-12-29-hljl` | 69 | all 1,343 | all — migrations/20261229082230_repair_stock_rests_and_double_receipts.sql has a statement no single domain owns (with arrival as ( select times.stock_purchase_id, times.crea…), so everything runs | tests:fast full 7.4 min · tests:db-bound full 33.9 min · rls-role full 9.6 min · sonar full 2.9 min | none known |
| 2026-12-29 | `fix-bill-save-and-contact-form-2026-12-29-fdxv` | 58 | all 1,347 | all — migrations/20261229092210_patient_offerings_sessions_per_unit.sql has a dollar-quoted body (a DO block or a function), so everything runs | tests:fast full 5.3 min · tests:db-bound full 29.1 min · rls-role full 13.0 min · sonar full 1.9 min | none known |
| 2026-12-29 | `fix-lane-six-edge-cases-2026-12-29-ddez` | 56 | all 1,348 | all — migrations/20261229102220_repair_moved_walk_ins.sql has a dollar-quoted body (a DO block or a function), so everything runs | tests:fast full 7.2 min · tests:db-bound full 39.6 min · rls-role — · sonar full 4.5 min | none known |
| 2026-12-29 | `fix-lane-five-edge-cases-2026-12-29-yrxc` | 53 | all 1,346 | all — migrations/20261229091500_repair_stock_in_deleted_medicines.sql has a dollar-quoted body (a DO block or a function), so everything runs | tests:fast — · tests:db-bound full 29.4 min · rls-role full 14.0 min · sonar — | none known |
| 2026-12-29 | `fix-lane-seven-edge-cases-2026-12-29-pqqe` | 68 | all 1,345 | all — src/infrastructure/database/resource-quota-lock.util.ts is on the escalation list, so everything runs | tests:fast full 7.2 min · tests:db-bound full 29.7 min · rls-role full 15.9 min · sonar full 3.5 min | none known |
| 2026-12-29 | `fix-uploads-search-and-task-answers-2026-12-29-qmvp` | 43 | all 1,354 | all — migrations/20261229112207_restore_tasks_closed_without_a_visit.sql changes tenancy.organizations, a core tenancy table, so everything runs | tests:fast — · tests:db-bound — · rls-role — · sonar — | none known |
| 2026-12-29 | `fix-lane-nine-edge-cases-2026-12-29-dmpa` | 47 | all 1,353 | all — src/domains/auth/auth.http.util.ts is on the escalation list, so everything runs | tests:fast — · tests:db-bound full 36.6 min · rls-role full 15.4 min · sonar full 3.1 min | none known |
