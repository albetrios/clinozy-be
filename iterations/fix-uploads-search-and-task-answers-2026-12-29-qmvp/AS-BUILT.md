# fix-uploads-search-and-task-answers-2026-12-29-qmvp — as built

Baseline: none · KICKOFF.md approved 2026-12-29

Each card's steps were run on the running app before any change (all five seen), with the demo clinic's own staff.

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 16: the record's own right uploads and confirms its file (RC-1, RC-2) | `RECORD_FILE_WRITER_CODES` and `isOwnRecordFile`; a policy test compares the list with the routes that take files | — | — | [UA4 – UA8](plans/decisions.md) | `a296299` | 2026-12-29 · review agents · standing answer |
| 2 | Bug 18: the repair of the tasks closed with nothing booked | One migration, one statement; no visit since the task was made is the proof, and a task whose owner left goes to the queue | the first version asked what is booked now, and brought back a visit booked and then missed | the review | [UA9 – UA11, UA14, UA15](plans/decisions.md) | `a86a691`, `66f6382` | 2026-12-29 · review agents · standing answer |
| 3 | The cards' steps on the running app; reviews and gates | Real storage calls against a local S3; one review; the Close gates; `record_saved` on a task's resolve (RC-3) | one field more | the live run: the rules closed the task before the answer came | [UA16](plans/decisions.md) | `f73504d` | 2026-12-29 · review agents · standing answer |

## Revisions to upcoming rows

None.

## Review

`pnpm ci:local --selected` was green on `b77bbc8` (12,556 tests, 1 skipped), before the last merge of `main` (#292). After it: the
suites of tasks, uploads, branches and the repair (456 tests); the pull request's CI runs everything on the merged tree.

A second review, of the late `record_saved` and the final repair: one major — the answer silenced the rule, so a visit
cancelled later was forgotten — fixed with a test of both orders (UA17), and two minors (UA18, the release order).

One adversarial review of the uploads and the repair: no critical finding and no way round a permission; one major (above) and
three minors, fixed or written down in [pending-and-deferred](plans/pending-and-deferred.md).

## Summary

- Planned, not built: none.
- Built, not planned: RC-3.
- Follow-ups for the next iteration: a sweep of confirmed uploads no record names.

## Standing deviations

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
| — | — | — | — | — |
