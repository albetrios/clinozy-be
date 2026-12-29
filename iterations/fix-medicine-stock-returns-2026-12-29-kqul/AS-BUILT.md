# fix-medicine-stock-returns-2026-12-29-kqul — as built

Baseline: none · KICKOFF.md approved 2026-12-29

15 of the 22 tests in `medical-stock-returns.integration.test.ts` fail on `main` at `b22efe0` and all pass here; the
others hold what must not break, or are completed by the migration's trigger.

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 7: a rate is the cost with GST (BC1) | `packCost`; the batch, the supplier's price and a typed medicine's price | — | — | [MS7](plans/decisions.md) | `d5d2a7e` | 2026-12-29 · two rounds of review agents · the user's go |
| 2 | Bug 7: old rates, the old release (BC2) | Migration `20261229055051`; also a typed medicine whose line never came | this release marks its own writes, so the trigger completes extras too | the reviews | [MS13, MS14, MS22](plans/decisions.md) | `d5d2a7e`, `f997b37` | 2026-12-29 · two rounds of review agents · the user's go |
| 3 | Bug 8: an extra line's GST (BC3) | As planned | on a mixed order an ordered medicine keeps its own line's GST | the reviews | [MS10, MS21](plans/decisions.md) | `40b6bfc`, `f997b37` | 2026-12-29 · two rounds of review agents · the user's go |
| 4 | Bug 9: a changed order (BC4) | As planned | a receipt locks its medicines first | two receipts locked each other out | [MS11, MS23](plans/decisions.md) | `2a64d8f`, `f997b37` | 2026-12-29 · two rounds of review agents · the user's go |
| 5 | Bug 10: units per pack on a credit (BC6) | Migration `20261229055050` | it also holds the pack's price | MS18 | [MS12, MS18](plans/decisions.md) | `00dca29`, `f997b37` | 2026-12-29 · two rounds of review agents · the user's go |
| 6 | Bug 6: the price of a return (BC5) | As planned | exact in tablets | the user's answer after the review | [MS8, MS9, MS18](plans/decisions.md) | `833ab08`, `4052d30`, `f997b37` | 2026-12-29 · two rounds of review agents · the user's go |
| 7 | Reviews, gates, the running app | Four review agents and a second round; every step and limit in the running app | — | — | [MS3](plans/decisions.md) | the closing commits | 2026-12-29 · two rounds of review agents · the user's go |

## Revisions to upcoming rows

None.

## Review

Round one (server, website, tenant isolation, SQL and idempotency): no critical finding. Majors, all fixed with tests: a
typed medicine whose line never came, the old release's extras, and half a paisa rounded differently by the form and the
server, which refused some tablet returns for ever. Every minor was fixed. Round two covered what changed since: no wrong amount in 213,000 combinations; one minor (two receipts of one medicine into the same batches locked each other out) and three nits, all fixed.

## Verification

`pnpm ci:local --selected` (every static step; 12,460 tests, 1 skipped), `pnpm test:rls-role` (2,035, 16 skipped) and
`pnpm sonar:scan` (0 issues) are green. The running app was driven with the website's branch: every step of the five
bugs and the situations of [limit-check](plans/limit-check.md) marked live.

## Summary

- Planned, not built: none.
- Built, not planned: MS18, MS20–MS23 (the reviews and the user's answers).
- Follow-ups for the next iteration: none; [pending-and-deferred](plans/pending-and-deferred.md) has the deploy notes.

## Standing deviations

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
| — | — | — | — | — |
