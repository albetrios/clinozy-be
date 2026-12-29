# fix-lane-seven-edge-cases-2026-12-29-pqqe — as built

Baseline: none · KICKOFF.md approved 2026-12-29

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 35: a branch and its team in one save (BC1) | As planned, plus: two saves of one team take turns; the team's own audit event is written | a race and an audit gap closed | the reviews | [LS11, LS12, LS23, LS24](plans/decisions.md) | `02140f3`, `00b2be2` | 2026-12-29 · review agents · standing answer |
| 2 | Bug 30: a close with coming visits is refused (BC2) | As planned, plus: a visit does not come back to a closed branch by a restore or an undone check-in | two more ways in closed | LS9 for every way in | [LS5, LS6, LS9, LS20](plans/decisions.md) | `02140f3` | 2026-12-29 · review agents · standing answer |
| 3 | Bug 30: a closed branch's records stay visible (BC3) | As planned, plus: money there stands without `branch:read`; a visit moved to another branch is a move and takes its open tasks along | the reads opened writes that were a 404 before; the website had no way to move a visit | the reviews; seen on the running app | [LS7, LS8, LS16–LS22](plans/decisions.md) | `02140f3`, `00b2be2` | 2026-12-29 · review agents · standing answer |
| 4 | Bug 29: a closed branch leaves every saved choice (BC4) | As planned | — | — | [LS10](plans/decisions.md) | `02140f3` | 2026-12-29 · review agents · standing answer |
| 5 | Every card's steps on the running app; reviews and gates | `plans/acceptance.md`; two reviewers; the Close gates | — | — | — | the closing commits | 2026-12-29 · standing answer |

## Revisions to upcoming rows

None.

## Review

Tenant isolation, and an adversarial correctness and idempotency review of `02140f3`: no critical finding and no way
across organizations. Two major findings, one found by both: money at a closed branch could be changed, put back, or
returned as store credit. Both fixed at one check (`assertMoneyBranch`), with tests. Every minor finding fixed with a test: a rare
deadlock, a task left behind, two teams kept together, the audit event, a test that proved too little.

## Summary

- Planned, not built: none.
- Built, not planned: LS16–LS24.
- Follow-ups for the next iteration: none ([pending-and-deferred](plans/pending-and-deferred.md)).

## Standing deviations

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
| — | — | — | — | — |
