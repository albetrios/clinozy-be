# fix-lane-one-edge-cases-2026-12-28-vyuz — as built

Baseline: none · KICKOFF.md approved 2026-12-28

The suite's ten first-round tests, one per bug path, fail on `main` at `ae0cd3b` and pass here; the reviews added three
more.

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bugs 1, 10: undone payments locked, a payment stays with its payer (BC1) | As planned, plus: a bill money came in on keeps its contact even when refunded; a bill that moved is no longer named by a pending credit, so its settlement is a plain refund | three more paths of bug 10 closed | the reviews | [LO4–LO6, LO21–LO23, LO28](plans/decisions.md) | `68098ca`, review fixes | 2026-12-28 · review agents · standing answer |
| 2 | Bugs 2, 3, 9, 10: kept bill lines, the end date, the plan row (BC3, BC4) | As planned, plus: an unchanged session count is not written; a left-out line's plan row is released too | a race and a missed line closed | the reviews | [LO7–LO11, LO24](plans/decisions.md) | `68098ca`, review fixes | 2026-12-28 · review agents · standing answer |
| 3 | Bugs 11, 27: the years a date takes (BC6) | 1900–2199 on dates and instants, 1900 on for a month; the audit log and the notification policy too | a month has no last year; two more dates | a month to come has its own refusal | [LO12, LO20, LO26](plans/decisions.md) | `68098ca`, review fixes | 2026-12-28 · review agents · standing answer |
| 4 | Bug 8: the credit's state (BC2) | As planned | — | — | [LO15](plans/decisions.md) | `68098ca` | 2026-12-28 · review agents · standing answer |
| 5 | Bugs 6, 62: the reference message; a purchase needs its supplier (BC5, BC7) | As planned, plus: a line's deleted service or medicine names the line | plain words for lines as well | the reviews | [LO13, LO14, LO16, LO25](plans/decisions.md) | `68098ca`, review fixes | 2026-12-28 · review agents · standing answer |
| 6 | Acceptance, reviews, gates | `plans/acceptance.md`; four reviewers; the Close gates | — | — | — | the closing commits | 2026-12-28 · standing answer |

## Revisions to upcoming rows

None.

## Review

Tenant isolation, idempotency, hardening and an adversarial correctness review of `68098ca`: no critical finding, one
major root (a refunded bill could move) and one major regression (a typed party's refund refused), both fixed with
tests; every minor finding fixed, but the one in [pending-and-deferred](plans/pending-and-deferred.md). An
independent verification then found one more path (a typed party's credit on a moved bill), fixed with a test (LO28).

## Summary

- Planned, not built: none.
- Built, not planned: LO20–LO26, LO28.
- Follow-ups for the next iteration: [pending-and-deferred](plans/pending-and-deferred.md).

## Standing deviations

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
| — | — | — | — | — |
