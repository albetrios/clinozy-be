# AS-BUILT — fix-notes-medical-store-and-day-close-2027-01-01-gmkt

Date: 2027-01-01 · Branch `fix/notes-medical-store-and-day-close` · Built under the user's go (Parallel lanes): rows 1 and 2 ran as parallel lanes, row 3 after both; reviews at Close.

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `GET /app/patient-prescriptions?q=` reads the patient's name and mobile, not only the Rx number (RC-1, RC-2) | `q` matches the patient's name and the digits in their contacts through one inline subquery (`PATIENT_SEARCH_TEXT`); `RX-<n>`, `#<n>` and a bare `<n>` still read the Rx number, and a bare number also reads the contact digits. The number-only 400 is gone; the stale route example was replaced by a captured 400 | A bare number now also reads contact digits | Same reading as the invoice and payment searches; a mobile typed as digits must find its patient | SN13, SN16 | `427be16`, `543281b` | Close review (pre-merge review: mergeable) |
| 2 | `GET /app/medical-sales/dues` answers the true count and total beyond its 100 rows (RC-3) | `meta.summary { customer_count, due_total }` from window functions in the same statement as the rows; `BaseRecordCollectionPage` + `collectionResponse` carry it; OpenAPI declares it (`wrapSuccess` extra meta) | One statement, no REPEATABLE READ transaction; no `covers_every_branch` flag | The rows and their totals come from one snapshot by construction; branches are already intersected server-side | SN12, SN14 | `394ff6b` | Close review |
| 3 | Limits on the running app; reviews and gates | `medical-prescription-queue-limits.integration.test.ts`: two fills at once (200 + 409), paging while the queue changes (no duplicate, no skip), old tab's `RX-n`/`#n`/bare `n`, 101 buyers → 100 rows with summary 101 / ₹20,100, a branch-limited member. Dependency audit fixed by lifting glob to 15 | glob override lifted in this iteration | `ci:local`'s dependency audit failed on a new advisory; a red gate cannot merge | SN15 | `8c93351`, `430701b` | Close review |

## Standing deviations

None new.

## Verification

- Limit tests: 5/5 (`TEST_DATABASE_NAME_SUFFIX=rxlimits`), and 5/5 under the application role (`pnpm test:rls-role`).
- Application role, medical + patients: 42 files, 291 tests passed.
- `pnpm audit --prod`: no known vulnerabilities; `validate:lockfile` OK; queue-dashboard security tests 7/7.
- Full `pnpm ci:local`: see `plans/test-report.md`.
