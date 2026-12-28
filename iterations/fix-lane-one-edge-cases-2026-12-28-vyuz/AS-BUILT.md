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
| 7 | Money owed again brings its supplier back; the days a package was sold with | As planned; an order's supplier is held while the order is written | a race with the supplier's delete closed | the same rule | [LO33, LO34, LO38](plans/decisions.md) | the repair commit | 2026-12-28 · review agents · standing answer |
| 8 | Repair of the records the bugs left wrong | Two migrations, tested on records damaged by hand and on right ones that must stay | the first version moved bills and merged suppliers on a guess; it now changes only what is proven | the migration's review | [LO30–LO32, LO35–LO37](plans/decisions.md) | the repair commit | 2026-12-28 · review agents · standing answer |
| 9 | Every card's steps on the running app; reviews and gates again | Website for bugs 1, 2, 3, 6, 8, 9, 62; the API for 10, 11, 27, which no screen can send | — | — | — | the closing commits | 2026-12-28 · standing answer |

## Revisions to upcoming rows

None.

## Review

Tenant isolation, idempotency, hardening and an adversarial correctness review of `68098ca`: no critical finding, one
major root (a refunded bill could move) and one major regression (a typed party's refund refused), both fixed with
tests; every minor finding fixed. An
independent verification then found one more path (a typed party's credit on a moved bill), fixed with a test (LO28).
The later rows had their own two reviews: the first version of the repair had two critical and five major findings
(right records it would have changed), all fixed by changing only what is proven; the code had minor ones, all fixed.

## Summary

- Planned, not built: none.
- Built, not planned: LO20–LO26, LO28; rows 7–9 (LO29–LO38, the user's rules for fixing).
- Follow-ups for the next iteration: none; three kinds of old record need a person ([pending-and-deferred](plans/pending-and-deferred.md)).

## Standing deviations

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
| — | — | — | — | — |
