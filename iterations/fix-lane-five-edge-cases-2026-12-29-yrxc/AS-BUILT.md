# fix-lane-five-edge-cases-2026-12-29-yrxc — as built

Baseline: none · KICKOFF.md approved 2026-12-29

Each card's steps were run on the running app before any change (every bug seen: 13 of 16 checks failed) and again after
it (16 of 16 pass).

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 51: the discount by batch; the leftover ones (BC1, BC2, BC4) | As planned: each batch a sale draws carries its own discount | — | — | [LF5 – LF8](plans/decisions.md) | `c001ba9` | 2026-12-29 · review agents · standing answer |
| 2 | Bugs 52, 54: a deleted maker is none; levels count what sells (BC2, BC3) | As planned, plus: the sort `sellable_quantity`; the index of the old level dropped | the Stock column sorted by packs it no longer shows | the reviews | [LF9, LF10, LF23](plans/decisions.md) | `c001ba9`, `7e00f84`, `8a33be2` | 2026-12-29 · review agents · standing answer |
| 3 | Bug 55: stock brings its medicine back; units received (BC1, BC5) | `bringBackStockedMedicine`, called by the one place every stock move passes, plus: an order, a draft prescription and a kit keep a line whose medicine was deleted since | the same cause blocked every change of them | the reviews | [LF11 – LF13, LF19](plans/decisions.md) | `c001ba9`, `7e00f84` | 2026-12-29 · review agents · standing answer |
| 4 | Bug 56: a kept batch's supplier (BC3) | As planned | — | — | [LF14](plans/decisions.md) | `c001ba9` | 2026-12-29 · review agents · standing answer |
| 5 | Repair of stock in deleted medicines (BC6) | One migration; it says in the deploy log which order lines a person must look at | — | the reviews | [LF15, LF16](plans/decisions.md) | `c001ba9`, `7e00f84` | 2026-12-29 · review agents · standing answer |
| 6 | Every card's steps on the running app; reviews, gates | `plans/acceptance.md`; two reviewers; the Close gates | — | — | — | the closing commits | 2026-12-29 · standing answer |

## Revisions to upcoming rows

None.

## Review

Tenant isolation: clean. An adversarial correctness review: no critical or major finding; five minors and two nits, all
fixed with tests ([LF19 – LF22](plans/decisions.md)). The website's review added the sort of [LF23](plans/decisions.md).

## Summary

- Planned, not built: none.
- Built, not planned: LF19 – LF23.
- Follow-ups for the next iteration: bug 66 (packs of one medicine with different MRPs), kept out by the user's word —
  [pending-and-deferred](plans/pending-and-deferred.md).

## Standing deviations

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
| — | — | — | — | — |
