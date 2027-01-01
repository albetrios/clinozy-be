# fix-day-close-and-bill-form-2026-12-30-xgbp — as built

Baseline: none · KICKOFF.md approved 2026-12-30

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Day-close events keep their figures; the kind `carried` | `app.day_close_events` gains `counted_cash`, `expected_cash`, `difference_reason`, `opening_cash` and the kind `carried`; older events filled once from their text; a previous-release trigger fills the figures the old server leaves out; the auto-close sweep's maintenance read arm on events (`20261230075717`, `20261230075811`) | the fill from text and the previous-release trigger | events written before and during the deploy must carry figures too | DC6, DC7, DC14, DC15, DC16 | `95a9227f` | 2026-12-30 · independent reviewer (findings fixed in `08749727`, DC17) · Claude under the user’s standing go · `0874972` |
| 2 | Bug 80: the close checks the expected cash seen | `POST …/close` takes an optional `expected_cash`; a different live figure → 409 `expected_cash_moved`; a payment and a close, two closes and a double click race on the day's `FOR UPDATE` | none | — | DC2, DC3 | `95a9227f`, `08749727` | 2026-12-30 · independent reviewer (findings fixed in `08749727`, DC17) · Claude under the user’s standing go · `0874972` |
| 3 | Bug 81: reopen today and yesterday; a day of grace; figures on each close | reopen → 422 `reopen_too_old` before yesterday; the auto-close leaves a day reopened in the last 24 h, and re-reads the reopen once it holds the day; each close's figures on its event | the job's re-read under the lock | the reviewer found the job's grace check read an old snapshot | DC4, DC5, DC6, DC17 | `95a9227f`, `08749727` | 2026-12-30 · independent reviewer (findings fixed in `08749727`, DC17) · Claude under the user’s standing go · `0874972` |
| 4 | Bug 77: a carried opening follows a later close | a close (person or auto-close) carries its count to the later open carried days up to the next closed day, with a `carried` event; a reopened day takes a close it missed; every day lock in date order; a one-time repair of the open days the previous release left stale (`20261230092209`) | the reopen carry, the lock order and the repair | reviewer findings (DC17); the repair is a past-money change, asked of the user (DC19) | DC7, DC13, DC17, DC19 | `95a9227f`, `08749727`, `ce9d8f08` | 2026-12-30 · independent reviewer (findings fixed in `08749727`, DC17) · Claude under the user’s standing go · `0874972` |
| 5 | Invoices keep the GSTIN | `app.invoices.gst_number`, every bill filled once from its branch, a previous-release trigger, the check validated in a second file (`20261230081818`, `20261230081851`); the seed writes it | the seed | the reviewer: seeded bills relied on the trigger | DC10 | `6b692af2`, `c9242409` | 2026-12-30 · independent reviewer (3 minor, 2 nits, fixed in `c9242409`) · Claude under the user’s standing go · `c9242409` |
| 6 | Bug 76: a paper's branch and the bill's GSTIN | `GET /app/branches/{branch_id}/contact` answers every member with organization:read, a closed branch too, 10 printed fields, 404 to another clinic; bills answer `gst_number` | the create test runs with the previous-release trigger off | the reviewer: the test passed with the app's line removed | DC9, DC10 | `6b692af2`, `c9242409` | 2026-12-30 · independent reviewer (3 minor, 2 nits, fixed in `c9242409`) · Claude under the user’s standing go · `c9242409` |
| 7 | Bug 79: the undo path proven | the refund's delete undoes a give-back (tests: the bug, roles, two at once, a closed day); credit reads gain `given_back_amount`, and `undoable_given_back_amount` — the part the reader can undo: on a day still open, at a branch they may write in, with `payment:delete` (tests: a reopened day, a closed and an open day on one credit, another branch, a closed branch of their own, the Front desk, the Owner's own deletes, the medical store's list) | planned as no change; both fields added | the website cannot tell from a credit whether money was given back, nor whether its day closed (the website review) | DC11, DC18, DC25, DC26 | `738c5748`, `8296a474`, `36faeab0`, S8_COMMIT | 2026-12-30 · independent reviewer (3 minor, 2 nits, fixed in `c9242409`); 2027-01-01 · second reviewer of `36faeab0` (5 minor, 1 nit, fixed in S8_COMMIT); its re-check (2 minor, 2 nits, fixed in S9_COMMIT) · Claude under the user’s standing go · `c9242409` |

## Revisions to upcoming rows

None.

## Summary

- Planned, not built (deferred — user OK): none. Bug 73 was not planned: the user asked to skip it.
- Built, not planned: `given_back_amount` and `undoable_given_back_amount` on credit reads (DC18, DC25); the one-time repair of stale carried
  openings (DC19, asked of the user); the GSTIN in the bill seed; a live auto-close test for bug 82.
- Follow-ups for the next iteration: drop the previous-release triggers of `20261230075717` and
  `20261230081818` in a contract migration once no previous release runs; bug 73.

## Standing deviations

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
