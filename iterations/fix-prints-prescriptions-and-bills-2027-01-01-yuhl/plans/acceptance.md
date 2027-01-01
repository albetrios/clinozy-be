# fix-prints-prescriptions-and-bills-2027-01-01-yuhl — acceptance

| Item | Source | Result | Evidence |
| --- | --- | --- | --- |
| A-1 A removed store medicine: Repeat last Rx, an open draft and a saved kit save; the line is outside; another clinic's medicine is still refused | `BRIEF.md:7` | pass | `patient-prescriptions-deleted-medicine.integration.test.ts` |
| A-7 Cash ₹500 and a used ₹500 credit on one bill: one "we have received ₹500.00" and one "your credit of ₹500.00 was used"; running the rules again adds nothing | `BRIEF.md:13` | pass | `task-rules-receipts.integration.test.ts`, `task-rules-messages.unit.test.ts` |
| A-4 (server part) A follow-up date before the prescription date is refused by the server on create, change and approve; the same day saves; two people changing both dates at once never leave a backwards pair | `BRIEF.md` (bug 190) | pass | `patient-prescriptions-follow-up-date.integration.test.ts`, `patient-prescriptions-follow-up-date.rules.unit.test.ts` |
| A-5 (server part) The "below what is paid" refusal says money taken in, refunds included | `BRIEF.md` (bug 197) | pass | `errors` locale keys, invoices route description |

A-2 – A-6 and A-8 – A-10 are the website's (clinozy-fe `KICKOFF.md` › 8); A-4 and A-5 also have the server parts above.
