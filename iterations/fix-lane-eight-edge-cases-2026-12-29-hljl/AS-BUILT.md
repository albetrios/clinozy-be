# fix-lane-eight-edge-cases-2026-12-29-hljl — as built

Baseline: none · KICKOFF.md approved 2026-12-29

The suite's first nine tests fail on `main` at `b22efe0` and pass here; the reviews added four more and the repair's histories.

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bugs 57, 58, 63: ordering and receiving medicines (BC1–BC3) | As planned, plus: two deliveries into the same new batch at once are both received | one more path of bug 63 closed; with the review: a medicine's lines are limited together, a big batch goes back to its supplier, batch numbers can be swapped | found by the race test and the reviews | [LE6–LE9, LE13, LE18, LE20, LE21, LE23](plans/decisions.md) | `cf34bfc`, `9f7cb38` | 2026-12-29 · review agents · standing answer |
| 2 | Bugs 53, 65: returning packs of a sale (BC4) | As planned, the running share kept over the whole sale | an old return that gave a paisa too much no longer blocks the last pack | the reviews | [LE4, LE5, LE19](plans/decisions.md) | `cf34bfc`, `9f7cb38` | 2026-12-29 · review agents · standing answer |
| 3 | Bugs 59, 60, 63: clinic stock (BC5–BC7) | As planned; the restore receives its stock before the row comes back, as a voided sale's undo does | a trace too small to show can be counted away; a deleted stock item is named | the reviews; the row still holds the delete's time then | [LE10–LE13, LE22, LE24](plans/decisions.md) | `cf34bfc`, `9f7cb38` | 2026-12-29 · review agents · standing answer |
| 4 | Repair of the stock the bugs left wrong | One migration for the columns, one for the repair, tested on damaged and on right histories | the first version changed right balances where a rest had been cleared by hand; it now changes only what nothing contradicts | the migration's review | [LE14, LE26](plans/decisions.md) | `cf34bfc`, `9f7cb38` | 2026-12-29 · review agents · standing answer |
| 5 | Acceptance on the running app, reviews, gates | `plans/acceptance.md`; two reviews; the Close gates; every card's steps through the running API; 5,000 random stock histories through the repair | — | — | — | the closing commits | 2026-12-29 · standing answer |

## Revisions to upcoming rows

None.

## Review

An adversarial correctness review of `cf34bfc`: no critical finding; two major ones (a sale returned under the old
rounding could still lose its last pack; a big batch could not go back to its supplier) and six minor ones, all fixed with
tests but one rounding rule of supplier credits ([LE25](plans/decisions.md)); one suspected race was not reproduced
([pending](plans/pending-and-deferred.md)). A review of the repair migration: one critical and two major findings (right
balances it would have moved, a second undo it missed), all fixed; a hole its corrected version still had was found by a
further test. The website's review is in clinozy-fe.

## Summary

- Planned, not built: none.
- Built, not planned: LE18–LE24, LE26.
- Follow-ups for the next iteration: the two items in [pending-and-deferred](plans/pending-and-deferred.md).

## Standing deviations

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
| — | — | — | — | — |
