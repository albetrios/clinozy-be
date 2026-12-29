# fix-lane-four-edge-cases-2026-12-29-ssrp — as built

Baseline: none · KICKOFF.md approved 2026-12-29

Each card's steps were run on the running app before any change (all six seen) and again after it, with the demo clinic's
own owner, admin and front desk.

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 18: the words of a note (BC1, BC2) | As planned, plus: a stored `reason` is not replaced or cleared by who cannot read it | a blind overwrite closed | the reviews | [LF4, LF5, LF22](plans/decisions.md) | `da72408`, `9c933ad` | 2026-12-29 · review agents · standing answer |
| 2 | Bug 22: ideas that fit (BC1) | As planned, plus: a denial may hold a few words, a denied service in a note is not suggested, a note takes the service named most like it | "peeling" and "no waxing" read wrong in the first version | the reviews | [LF12 – LF14, LF23, LF24](plans/decisions.md) | `da72408`, `9c933ad` | 2026-12-29 · review agents · standing answer |
| 3 | Bug 23: lists of live patients (BC5) | `listedWith` in the shared record list, used by prescriptions and treatments | — | — | [LF15](plans/decisions.md) | `da72408` | 2026-12-29 · review agents · standing answer |
| 4 | Bug 24: a free session number (BC4) | `freeSessionNumber`, read after the use is counted, so the package row is held | — | — | [LF16](plans/decisions.md) | `da72408` | 2026-12-29 · review agents · standing answer |
| 5 | Bug 25: one line per service (BC2, BC3) | `holdPlan` (`FOR NO KEY UPDATE` on the patient) before every check, plus: more of a fully billed line is checked too | one more path closed | the reviews | [LF17, LF25](plans/decisions.md) | `da72408`, `9c933ad` | 2026-12-29 · review agents · standing answer |
| 6 | Bug 20: what was bought follows the person; the contact (BC6, BC7) | `followPerson` on a create, a restore and the check-in | — | — | [LF6 – LF8, LF10, LF11, LF27 – LF29](plans/decisions.md) | `da72408` | 2026-12-29 · review agents · standing answer |
| 7 | Repair of the records the bugs left wrong | One migration of three statements; a doubled line goes only when it says nothing the first does not | the first version compared quantity and price only | the reviews | [LF18, LF26](plans/decisions.md) | `da72408`, `b70120e`, `9c933ad` | 2026-12-29 · review agents · standing answer |
| 8 | Every card's steps on the running app; reviews and gates | `plans/acceptance.md`; two reviewers; the Close gates | — | — | — | the closing commits | 2026-12-29 · standing answer |

## Revisions to upcoming rows

None.

## Review

Tenant isolation and an adversarial correctness review of `b70120e`: no critical finding. Two majors, both in the new idea
words ("peeling" no longer a peel, "no waxing" read as a wish), and the minors were fixed with tests or decided in
[LF22 – LF29](plans/decisions.md). The task list's check-in text, also named by the review, is bug 12 of another lane.

## Summary

- Planned, not built: none.
- Built, not planned: LF22 – LF26.
- Follow-ups for the next iteration: none; what needs a person is in [pending-and-deferred](plans/pending-and-deferred.md).

## Standing deviations

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
| — | — | — | — | — |
