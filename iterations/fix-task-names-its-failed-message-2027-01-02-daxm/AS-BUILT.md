# fix-task-names-its-failed-message-2027-01-02-daxm — as built

Baseline: none · KICKOFF.md lite go 2027-01-02 (the owner's standing go, FM1)

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `failed_message_id` on every task | `TaskOutput.failed_message_id` (`string \| null`), filled by the task rules' `decorate` from `TasksRepository.findFailedMessageIds` — one read for a page, only for its open `failed_message` tasks, on the SQL the rule itself reads (`FAILED_LAST_MESSAGE` in `task-rule-conditions.repository.ts`, lifted out of `failedMessageRule`); the CSV column; the list route's description, the OpenAPI record and its example, the captured examples, the tasks overview; tests `task-failed-message.integration.test.ts` (9) and `tasks-failed-message.rules.unit.test.ts` (2), failing before | a done task names no message | a later failure is not what the closed task was about | FM2 – FM6 | `0e338b7a`, `e4b843c1`, `1594607d` | 2027-01-02 · four independent reviews (adversarial, idempotency, tenant isolation, verifier) under the owner's standing go; every finding fixed |
| 2 | The Close gates, the frontend map, the test report | all green on the merge with iterations 16 and 21 (`dd811db5`): `pnpm ci:local --selected` (exit 0), `pnpm test:rls-role:changed` (927 tests, exit 0), `pnpm sonar:scan` (0 issues, 0 hotspots); after the merge of iteration 22 (`981b69c3`, no file of this change touched) type-check, `docs:all`, the commit guard and the 133 task tests | the merged `main` brought iteration 21's changes to the same rules ([clinozy-be#313](https://github.com/albetrios/clinozy-be/pull/313)); iterations 16 and 22 followed; the gates ran on the merge | — | — | `dd811db5`, `981b69c3` and the closing commit | 2027-01-02 · Claude under the owner's standing go |

## Revisions to upcoming rows

None.

## Summary

- Planned, not built: none.
- Built, not planned: none.
- Follow-ups: the website's Retry resends by the field (clinozy-fe, `fix-privacy-prices-and-messages-2027-01-01-lotj`).

## Standing deviations

None.
