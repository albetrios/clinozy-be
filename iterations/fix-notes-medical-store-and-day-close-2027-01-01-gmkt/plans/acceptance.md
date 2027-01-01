# Acceptance — fix-notes-medical-store-and-day-close-2027-01-01-gmkt

| Criterion | Server proof | Website proof | Status |
| --- | --- | --- | --- |
| A-8 prescriptions reachable, searchable, counted | `patients.integration.test.ts` (name, mobile `q`), `medical-prescription-queue-limits.integration.test.ts` (paging, old tab) — AS-BUILT #1, #3 | clinozy-fe row L-6 | met |
| A-9 true reminder totals beyond 100 | `medical-prescription-queue-limits.integration.test.ts` (101 buyers → 100 rows, summary 101 / ₹20,100), `medical-sales-dues.repository.unit.test.ts` — AS-BUILT #2, #3 | clinozy-fe row L-6 | met |
| A-1 – A-7, A-10 | n/a (website only) | clinozy-fe `AS-BUILT.md` | website |

## Result

Server criteria A-8 and A-9 are met with the evidence above; the website criteria close in clinozy-fe.
