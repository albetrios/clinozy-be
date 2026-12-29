# fix-lane-nine-edge-cases-2026-12-29-dmpa — as built

Baseline: none · KICKOFF.md approved 2026-12-29, again after LN16

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 39: repeats of one browser (BC1, BC2, BC4) | `resolveSessionRenewal` decides each renewal on the locked row: a session moves to a new key, derived from the last, at most once per 60 s; inside that window the current key and the one it replaced are both answered with the current one | no new column and no migration; a repeat on a session just ended is no theft | the review | [LN7, LN18 – LN20](plans/decisions.md) | `f54c71b`, `7a798ab` | 2026-12-29 · review agent · standing answer |
| 2 | Bug 49: the reasons (BC3) | As planned | — | — | [LN13](plans/decisions.md) | `f54c71b` | 2026-12-29 · review agent · standing answer |
| 3 | Bug 45: a blank first name (BC5) | As planned, on both profile routes, and for a name a sign-in provider sends | the provider's name | the review | [LN11, LN12, LN21](plans/decisions.md) | `f54c71b`, `7a798ab` | 2026-12-29 · review agent · standing answer |
| 4 | Every card's steps on the running app; reviews, gates | `plans/acceptance.md`; one adversarial reviewer; the Close gates | — | — | — | the closing commits | 2026-12-29 · standing answer |

## Revisions to upcoming rows

- Bug 40's row left the plan before any code of it was committed: the user chose way two, which needs no server change — [LN16](plans/decisions.md).

## Review

One adversarial review: no critical or major finding; six minors and two nits, all fixed with tests or by the simpler
design of [LN18](plans/decisions.md). Clean: the key derivation, theft detection, deadlocks, row-level security, both
directions of a rolling deploy.

## Summary

- Planned, not built: none.
- Built, not planned: LN18 – LN21.
- Follow-ups for the next iteration: `plans/pending-and-deferred.md`.

## Standing deviations

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
| — | — | — | — | — |
