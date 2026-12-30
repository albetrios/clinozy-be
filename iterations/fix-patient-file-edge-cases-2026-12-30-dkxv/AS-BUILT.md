# fix-patient-file-edge-cases-2026-12-30-dkxv — as built

Baseline: none · KICKOFF.md approved 2026-12-30

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 65: one rule for what the plan holds, and what was held is answered | `findHeldOfferingIds` serves the plan page, the restore of a line and the check-in; the create answers `held_offering_ids` | The restore of a deleted line had its own older rule too | Found while looking for copies of the rule | PF7, PF23 | `ad4a8b5`, `438220f`, `642d481` | 2026-12-30 · Claude (standing go) · `642d481` |
| 2 | Bug 67: `.jfif` is a JPG photo | `CONTENT_TYPE_TO_EXTENSIONS`; the seed reads the same list | none | — | bug 67 | `7d9b956` | 2026-12-30 · Claude (standing go) · `7d9b956` |
| 3 | Bug 69: "no known allergies" on the patient | `patients.has_no_known_allergies` with `chk_patients_has_no_known_allergies`; an allergy written clears it, the two together are a `400`; hidden where `allergies` is | A trigger clears it for a write of the previous release; the check is validated in a file of its own | The previous release writes allergies during a deploy; the read of the table does not block it | PF11, PF21 | `122c2dd`, `8313af5` | 2026-12-30 · Claude (standing go) · `8313af5` |
| 4 | Bug 72: the totals say whether they cover every branch | `coversEveryBranch` on invoices, payments (the store's too) and appointments; `false` on an empty page | Payments and visits as well as bills | The same trap: "none" said by someone who sees one branch | PF15, PF16, PF20 | `0440ba3`, `9846f90`, `6c47398` | 2026-12-30 · Claude (standing go) · `6c47398` |
| 5 | Limit tests, reviews, gates | Bug 63's two people at once (`6e7af95`); [acceptance](plans/acceptance.md), [test report](plans/test-report.md) | none | — | — | this commit | 2026-12-30 · Claude (standing go) |

Reviews before the merge: idempotency (no finding), tenant isolation and privacy (two minor, one nit), database design (one
minor), and a tester on the running app (two minor, one nit). All are fixed, or decided in PF23.

## Revisions to upcoming rows

none.

## Summary

- Planned, not built (deferred — user OK): none.
- Built, not planned: the flag on payments and appointments (PF20).
- Follow-ups for the next iteration: [pending-and-deferred.md](plans/pending-and-deferred.md).

## Standing deviations

The complete list of where the code differs from the drop.

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
| — | none | — | — | — |
