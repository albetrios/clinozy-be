# fix-tasks-and-reminders-2027-01-01-fgcs — as built

Baseline: none · KICKOFF.md approved 2027-01-01 (the user's standing go for every step)

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bugs 125, 132, 133, 134 in the task rules, no migration (TR12) | 125: open payment and credit tasks take the record's words each run. 133: re-targeting uses the rules' `nothingBooked`. 134: `payment_due` counts from the bill's creation or the moment it was last paid in full. 132: a follow-up date still to come keeps `next_visit` away; a passed one is a new occasion from the end of its clinic-local day | 134 needed one additive column, `invoices.paid_in_full_at`, kept by a trigger with `clock_timestamp()` and filled for already-paid bills | the first anchor (a task closed as paid) missed bills whose task was handled or closed by a person; the review found it | TR15 (supersedes TR5), TR16, TR17, TR19, TR20 | c239834, cf9ddf2, 2d1c159 | 3 adversarial reviews (c239834, cf9ddf2, 2d1c159) |
| 1a | — | The closing note of a session or check-in task is hidden with its reason from roles that may not read the session | not planned | the website now shows the note (bug 138); without this an Accountant would read clinical text | TR18 | 34c200b | reviewed with 2d1c159 |
| 1b | — | Checks kept green: glob 15 past two new advisories (production tree), a test helper that books only on working days, the nightly load check sends only accepted fields | not planned | the audit failed every PR since the advisories appeared; a booking from a Thursday landed on a Sunday; the load check broke on 30 Dec | — | d2caaba, 7ff3c2d, d9fe116 | reviewed with 2d1c159 |
| 2 | The bugs' steps on the running app; reviews and gates | Bugs repeated on the local stack before the fix (pictures in the tracker); Close gates below; steps repeated on the test site after merge | — | — | — | this commit | — |

## Revisions to upcoming rows

- none

## Summary

- Planned, not built: none.
- Built, not planned: rows 1a and 1b above.
- Follow-ups for the next iteration:
  - `settle_by` still counts from `pending_credits.updated_at`: a part settlement after a person closed the task opens a fresh one (documented as intended in `tasks.overview.md`; review it with the clinic).
  - No STOP (opt-out) handling exists for payment, confirm and feedback messages, though `tasks.overview.md` mentions it (D32).
  - Time the `paid_in_full_at` fill on a copy of production before release (locally: 70 bills in ~4 ms).
  - A feedback call-back task copies the feedback note into its `why`; it is not treated as clinical today.

## Standing deviations

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
| none | — | — | — | — |
