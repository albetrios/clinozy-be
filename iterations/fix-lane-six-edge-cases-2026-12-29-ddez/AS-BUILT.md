# fix-lane-six-edge-cases-2026-12-29-ddez — as built

Baseline: none · KICKOFF.md approved 2026-12-29

The new suite fails on `main` for bugs 12, 28, 33, 34, 37 and 50 and passes here; bug 38's date was already refused with a 400
(the website's side is in clinozy-fe).

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | The two columns and the repair (DB-1, DB-2, LS19) | Three columns — `check_in_undone_at` too — and the repair, which says how many rows it changed | one more column | the reviews | [LS19, LS23, LS30, LS31](plans/decisions.md) | `f4bdc44`, `44a8bca`, `36a14c2` | 2026-12-29 · review agents · standing answer |
| 2 | Bug 12: the reason of a task (RC-1 – RC-3) | As planned; the API document says a check-in's `context` can be null | the document was wrong | the live replay | [LS4–LS6, LS32](plans/decisions.md) | `f4bdc44`, `59e8f2c` | 2026-12-29 · review agents · standing answer |
| 3 | Bugs 28, 50: when a task closes and opens (RC-10 – RC-14, WK-1) | As planned; the next run opens a call-back an undo missed; a visit moved within the day gets a fresh task; Has arrived is asked again after an undone check-in | three more cases | the reviews | [LS7–LS11, LS23, LS25, LS26, LS29](plans/decisions.md) | `f4bdc44`, `36a14c2` | 2026-12-29 · review agents · standing answer |
| 4 | Bugs 33, 34, 37, 38: the booking rules (RC-4 – RC-9) | As planned; a copy leaves out a therapist who is not active; the free times of a doctor who has left say so; an older walk-in's undo reads Confirmed | three more cases | the reviews | [LS12–LS18, LS24, LS27, LS28](plans/decisions.md) | `f4bdc44`, `36a14c2` | 2026-12-29 · review agents · standing answer |
| 5 | Acceptance on the running app, reviews, gates | `plans/acceptance.md`; two reviews; the Close gates; every bug's steps through the running app | — | — | — | the closing commits | 2026-12-29 · standing answer |

## Revisions to upcoming rows

None.

## Review

An adversarial correctness review of `f4bdc44`: no critical finding, two major ones (Has arrived stayed silent after a
mistaken check-in was undone; a copy was refused for a therapist nobody could change) and six minor ones. A tenant isolation
and migration review: no isolation finding, three minor ones and a nit. All fixed with tests, but two accepted with a reason
([LS28, LS29](plans/decisions.md)) and the deploy window ([LS30](plans/decisions.md)). The website's review is in clinozy-fe.

## Summary

- Planned, not built: none.
- Built, not planned: LS23–LS27, LS32.
- Follow-ups for the next iteration: the items in [pending-and-deferred](plans/pending-and-deferred.md).

## Standing deviations

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
| — | — | — | — | — |
