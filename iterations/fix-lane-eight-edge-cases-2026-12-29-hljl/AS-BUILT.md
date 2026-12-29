# fix-lane-eight-edge-cases-2026-12-29-hljl — as built

Baseline: none · KICKOFF.md approved 2026-12-29

The suite's nine tests fail on `main` at `b22efe0` and pass here.

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bugs 57, 58, 63: ordering and receiving medicines (BC1–BC3) | As planned, plus: two deliveries into the same new batch at once are both received | one more path of bug 63 closed | found by the race test | [LE6–LE9, LE13, LE18](plans/decisions.md) | the build commit | — |
| 2 | Bugs 53, 65: returning packs of a sale (BC4) | As planned | — | — | [LE4, LE5](plans/decisions.md) | the build commit | — |
| 3 | Bugs 59, 60, 63: clinic stock (BC5–BC7) | As planned; the restore receives its stock before the row comes back, as a voided sale's undo does | — | the row still holds the delete's time then | [LE10–LE13](plans/decisions.md) | the build commit | — |
| 4 | Repair of the stock the bugs left wrong | One migration for the columns, one for the repair, tested on damaged and on right histories | — | — | [LE14](plans/decisions.md) | the build commit | — |

## Revisions to upcoming rows

None.
