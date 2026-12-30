# fix-printed-doses-and-dates-2026-12-29-pmzw — as built

Baseline: none · KICKOFF.md approved 2026-12-29

Of the suite's first 12 tests, 8 fail on `main`; the other 4 hold what must not break and pass on both.

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bugs 48, 50: the days of a line (RC-2 – RC-5) | `days` on the shared line; a draft saved by an older tab keeps them | the older tab | the review | [PD2, PD3, PD11](plans/decisions.md) | `aa076dd`, the closing commits | 2026-12-29 · review agents · standing answer |
| 2 | Bug 44: a branch's contact (RC-1) | As planned | — | — | [PD4](plans/decisions.md) | `aa076dd` | 2026-12-29 · review agent · standing answer |
| 3 | Bug 46: the new owner is told (RC-6, RC-7) | One step after every change of owner (`followLeadOwner`), the lead's task included (RC-8); only a member who reads the lead's branch is told | one more route; the branch | the review | [PD5 – PD7, PD9, PD10](plans/decisions.md) | `aa076dd`, `e00f586` | 2026-12-29 · review agent · standing answer |
| 4 | The cards' steps on the running app; reviews and gates | `plans/acceptance.md`; two reviews; the Close gates | — | — | — | the closing commits | 2026-12-29 · standing answer |

## Revisions to upcoming rows

None.

## Review

An adversarial review of `aa076dd`: two major findings (a lead given away through its task told nobody; a member outside the lead's
branch was told a name they may not read) and two minor ones (two lists of notification types in the load scripts; route descriptions).
The website's review added one (an older tab erased the days). All fixed, the first three with tests.

## Summary

- Planned, not built: none.
- Built, not planned: PD9 – PD11.
- Follow-ups for the next iteration: the items in [pending-and-deferred](plans/pending-and-deferred.md).

## Standing deviations

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
| — | — | — | — | — |
