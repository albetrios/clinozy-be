# fix-prints-prescriptions-and-bills-2027-01-01-yuhl — as built

Baseline: none · KICKOFF.md approved 2027-01-01

Each card's steps were run on the running app before any change; both server bugs were seen (pictures in the iteration's tracker).

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 97: a removed medicine kept as an outside line (RC-1 – RC-4) | `linesWithLiveMedicines` (`patient-prescriptions.rules.ts`): a line naming a medicine of the organization deleted since saves with `medicine_id` null and its written name, on create and change of a prescription and a kit; another clinic's or an unknown id stays a 400; `resolveRecordIds` reads deleted rows on request | approving a draft as it is turns such a line outside too | the review: an approved prescription can never be fixed later | [SB4, SB5, SB11](plans/decisions.md) | `154a2c5` | 2027-01-01 · review agent · standing answer |
| 2 | Bug 210: a used credit's message and Activity line | the receipt message and the Activity line name money received and credit used apart (credit only, money only, both); a reversed credit use reads "Credit use reversed" | the reversal line | the review: the same wrong word one step later | [SB6, SB7, SB12](plans/decisions.md) | `2d536de` | 2027-01-01 · review agent · standing answer |
| 3 | The cards' steps on the running app; reviews and gates | reviews by agents who built nothing; gates below; three dependency advisories published that day fixed (`22d7d17`; `main` then fixed the same ones, and its version was kept at the merge) | the dependency fix | the audit gate blocked every change | [SB13](plans/decisions.md) | `22d7d17` | 2027-01-01 · standing answer |
| 4 | Bug 197 (server part): the "below what is paid" refusal | `errors:invoiceBelowPaid` (en, es) and the invoices route description now say "the money this invoice has taken in, refunds included" — the check it names was already right | words only | the website shows the server's words | [SB15](plans/decisions.md) | `71ed9fc`, `bb3c082` | 2027-01-01 · review agent · standing answer |
| 5 | Bug 190 (server part): no follow-up before the date | `assertFollowUpNotBeforeDate` (`patient-prescriptions.rules.ts`) run from the prescriptions' `checkValues` after every create, change and approve, on the values the write leaves; 400 on `follow_up_date`, `errors:validation.prescriptionFollowUpBeforeDate` (en, es); route descriptions and OpenAPI examples | the approval of an old draft is checked too | the review: an approved paper can never be fixed | [SB14](plans/decisions.md) | `2399a18`, `bb3c082`, `86ee591` | 2027-01-01 · review agent · standing answer |

## Revisions to upcoming rows

None.

## Limit list — proof

| Bug | Situation | Test |
| --- | --- | --- |
| 97 | old information on screen (a drawer opened before the delete); old data (a draft written before, changed or approved as it is); a retry of the same save makes one prescription; another clinic's medicine still refused; an approved one still 409 | `patient-prescriptions-deleted-medicine.integration.test.ts` (also under the application role, `pnpm test:rls-role`) |
| 210 | two rules runs at once queue one message per payment; a retry queues nothing; a reversed payment gets none; messages already written untouched | `task-rules-receipts.integration.test.ts` |
| 190 | two people changing the two dates at once: one saves, the other is a 400, the kept pair is never backwards; old data (a draft saved before the rule) is refused at approve until fixed; a retry of a refused save is refused again | `patient-prescriptions-follow-up-date.integration.test.ts` |
| 197 | the words only: every role reads the same server message | `invoices` route tests (the `below_paid` 409) |

## Review

One reviewer per bug who built nothing. Bug 97: no critical or major; approving an old draft as it is kept the deleted id — fixed with a test. Bug 210: no critical or major; a reversed credit use, two overviews, a test name and a wording nit — all fixed. Bugs 190 and 197: the rule moved into the one value check (so no write path can skip it), the route descriptions and examples corrected — all fixed.

## Summary

- Planned, not built: none.
- Built, not planned: SB11 (approve), SB12 (reversal line), SB13 (dependency advisories); bugs 190 and 197's server parts (SB14, SB15), found when the website's rows were planned.
- Follow-ups for the next iteration: none.

## Standing deviations

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
| — | — | — | — | — |

## Gates

Run on the branch merged with `main` (`ef1f8d4` plus these notes), 2027-01-02 IST:

| Gate | Result |
| --- | --- |
| `pnpm ci:local --selected` | pass — every quality step; fast lane 884 files / 7,865 tests; database lanes 455 files / 5,081 tests (1 skipped) |
| `pnpm test:rls-role:changed` | pass — 1,003 tests as the application role |
| `pnpm sonar:scan` | pass — 0 issues, 0 hotspots |
| `pnpm docs:check`, `routes:catalog:check`, `tsdoc:check` | pass (inside `ci:local`) |
| Earlier full run | one test (`app-visit-edge-cases` A-3) failed once near midnight IST and passed alone and on every later run — time-of-day, not this change |
