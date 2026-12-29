# fix-lane-nine-edge-cases-2026-12-29-dmpa — as built

Baseline: none · KICKOFF.md approved 2026-12-29, again after LN16

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 39: repeats of one browser (BC1, BC2, BC4) | `resolveSessionRenewal` decides each renewal on the locked row: the key last accepted is accepted again for 60 s, each time with a successor of its own; the first successor used moves the session on, the others are a replay | no new column and no migration; two holders of one cookie are caught | the two reviews | [LN19, LN20, LN22](plans/decisions.md) | `f54c71b`, `7a798ab`, `b40ab6e` | 2026-12-29 · review agents · standing answer |
| 2 | Bug 49: the reasons (BC3) | As planned | — | — | [LN13](plans/decisions.md) | `f54c71b` | 2026-12-29 · review agent · standing answer |
| 3 | Bug 45: a blank first name (BC5) | As planned, on both profile routes, and for a name a sign-in provider sends | the provider's name | the review | [LN11, LN12, LN21](plans/decisions.md) | `f54c71b`, `7a798ab` | 2026-12-29 · review agent · standing answer |
| 4 | Every card's steps on the running app; reviews, gates | `plans/acceptance.md`; one adversarial reviewer; the Close gates | — | — | — | the closing commits | 2026-12-29 · standing answer |

## Revisions to upcoming rows

- Bug 40's row left the plan before any code of it was committed: the user chose way two, which needs no server change — [LN16](plans/decisions.md).

## Review

Two adversarial reviews. The first: no critical or major finding, six minors and two nits, all fixed. The second, of the
rework: one major — two holders of one cookie could stay side by side — fixed by [LN22](plans/decisions.md), with tests. Its two nits (parallel renewals during a deploy, a browser without
Web Locks) are accepted: both need two renewals of one browser at once, which the website prevents. Clean: the key derivation, theft detection, deadlocks, row-level security, both
directions of a rolling deploy.

## Summary

- Planned, not built: none.
- Built, not planned: LN19 – LN22.
- Follow-ups for the next iteration: `plans/pending-and-deferred.md`.

## Standing deviations

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
| — | — | — | — | — |
