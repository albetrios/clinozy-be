# fix-tasks-and-reminders-2027-01-01-fgcs — as built

Baseline: none · KICKOFF.md approved 2027-01-01 (the user's standing go for every step)

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bugs 125, 132, 133, 134 in the task rules, no migration (TR12) | 125: open payment and credit tasks take the record's words each run. 133: re-targeting uses the rules' `nothingBooked`. 134: `payment_due` counts from the bill's creation or the moment it was last paid in full. 132: a follow-up date still to come keeps `next_visit` away; a passed one is a new occasion from the end of its clinic-local day | 134 needed one additive column, `invoices.paid_in_full_at`, kept by a trigger with `clock_timestamp()` and filled for already-paid bills | the first anchor (a task closed as paid) missed bills whose task was handled or closed by a person; the review found it | TR15 (supersedes TR5), TR16, TR17, TR19, TR20, TR22 | c239834, cf9ddf2, 2d1c159, 180beb1 | separate reviewer agents on c239834, cf9ddf2, 2d1c159 (no Blocker or High left) |
| 1a | — | The closing note of a session or check-in task is hidden with its reason from roles that may not read the session | not planned | the website now shows the note (bug 138); without this an Accountant would read clinical text | TR18 | 34c200b | separate reviewer agent, with 2d1c159 |
| 1b | — | Checks kept green: glob 15 past two new advisories (production tree), a test helper that books only on working days, the nightly load check sends only accepted fields | not planned | the audit failed every PR since the advisories appeared; a booking from a Thursday landed on a Sunday; the load check broke on 30 Dec | — | d2caaba, 7ff3c2d, d9fe116 | separate reviewer agent, with 2d1c159 |
| 1c | — | Every task linked to a session or check-in the reader may not open hides its `why`, note, outcome and outcome words, and search skips its `why` (TR21); such a reader may not change a `why` they cannot read, a resolve keeps an earlier attempt's words, and a task with no words is not said to hide any (TR23) | not planned; round 4 (TR25): a resolve by such a reader keeps the earlier note and adds its own after a separator line, never cutting either, and a `why` is refused only over stored words; round 5 (TR26): the refusal names no length and counts characters | reviews of 34c200b and a02fe4b: follow-ups and hand tasks carry the session link and the closer's words | TR21, TR23, TR24 | TR21, TR23, TR24, TR25, TR26 | a02fe4b, 5d0cc98, 6600b52, round 5 | separate reviewer agents on a02fe4b, 5d0cc98 and 6600b52 (round 5 answers the last) 
| 1d | — | One working-day helper (`workingCalendarDays`) for every suite that books ahead; the settings load test restores only saved choices | not planned | review of 7ff3c2d and d9fe116 | — | 067a631 | separate reviewer agent on 067a631 |
| 1e | — | The refusal of a note beside a hidden one names no length (TR27); rewording reads only bills and credits that have an open task | not planned | pre-merge review: the length could be probed; the reword read every bill each run | TR27 | 440f2a2, 9c1643f, 8cdb592 | be-pre-merge-review (RLS, production-hardening, idempotency, SQL design, verifier) on bc295ac; verifier on 8cdb592 |
| 1f | — | The idempotency store answers a lost claim race with the in-flight reply, `409 conflict_in_flight`, not a plain `conflict` | not planned | clinozy-fe's task-answer retries read `conflict` as a refusal and could repeat a record write (bug 138) | TR28 | 7bd0829, 61d7d6a | be-idempotency-reviewer on 7bd0829 (findings fixed in 61d7d6a) |
| 1g | — | Two test fixes found by the full gate: the arrive check waits out the clinic's first quarter hour; a copied patient row never reuses its own public id | not planned | both failed now and then (just after clinic midnight; 1 run in 36) | — | bc295ac, 6835581 | gate green on 61d7d6a |
| 2 | The bugs' steps on the running app; reviews and gates | Bugs repeated on the local stack before the fix (pictures in the tracker). Close gates green on 61d7d6a: `pnpm ci:local --selected` (every lane), `pnpm test:rls-role:changed` (977 tests), SonarQube 0 issues; the pre-merge review clean. The bugs' steps on the test site follow the merge (tracker) | — | — | — | 61d7d6a | be-pre-merge-review; be-idempotency-reviewer |

## Revisions to upcoming rows

- none

## Summary

- Planned, not built: none.
- Built, not planned: rows 1a to 1g above.
- Follow-ups for the next iteration:
  - `settle_by` still counts from `pending_credits.updated_at`: a part settlement after a person closed the task opens a fresh one (documented as intended in `tasks.overview.md`; review it with the clinic).
  - No STOP (opt-out) handling exists for payment, confirm and feedback messages, though `tasks.overview.md` mentions it (D32).
  - Time the `paid_in_full_at` fill on a copy of production before release (locally: 70 bills in ~4 ms).
  - A feedback call-back task copies the feedback note into its `why`; it is not treated as clinical today.

## Standing deviations

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
| none | — | — | — | — |
