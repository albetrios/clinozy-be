# fix-team-leads-and-store-payments-2027-01-01-zkxb — as built

Baseline: none · KICKOFF.md approved 2027-01-01

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 192: Medical › Payments and its export list the money settling a medicine bill's credit, both ways, and its reversal | `medicalStorePayment()` also takes a payment whose `pending_credit_id` names a credit of a `medical` invoice — the same join the credits list uses | none | — | TL3 | `5c779ff` | 2027-01-01 · Claude (standing go) · `5c779ff` |
| 2 | Limit tests, reviews, gates | Two settlements at once and a retry with one key (`medical.integration.test.ts`); [acceptance](plans/acceptance.md), [test report](plans/test-report.md). A public `glob` advisory failed the dependency audit: its two production paths moved to glob 15 (`1d2c15d`, `75d485f`); main then carried the same lift, and the merge of main keeps main's | The `glob` lift | The audit gate fails every push until it is fixed | — | this commit | 2027-01-01 · Claude (standing go) |

Reviews before the merge: store payments (no finding above minor — a medicine credit used on a clinic bill lists in the
store too, decided in TL3; the two-at-once test also covers the credit's lock).

## Revisions to upcoming rows

none.

## Summary

- Planned, not built (deferred — user OK): none.
- Built, not planned: the `glob` 15 lift on two production paths — the same as main's, so no difference remains after the merge of main.
- Follow-ups for the next iteration: [pending-and-deferred.md](plans/pending-and-deferred.md).

## Standing deviations

The complete list of where the code differs from the drop.

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
| — | none | — | — | — |
