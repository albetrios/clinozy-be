# fix-team-leads-and-store-payments-2027-01-01-zkxb — route changes

Iteration `fix-team-leads-and-store-payments-2027-01-01-zkxb` · MODE initial (Baseline `none`, [TL1](decisions.md)) · Intake mode `brief` ·
Intake hash `bb0506cfcb89` · 2027-01-01.

| Area | NEW | CHANGED | REMOVED |
| --- | --- | --- | --- |
| Medical store | 0 | 2 | 0 |

| # | Change | Method | Path | Access | Operation | Source | Built |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RC-1 | CHANGED — lists the money settling a medicine bill's credit, both ways, and its reversal | GET | `/api/v1/app/medical-payments` | medicine · read | bug 192 | `BRIEF.md:12` | — |
| RC-2 | CHANGED — the file follows the same filter | GET | `/api/v1/app/medical-payments/exports` | medicine · export | bug 192 | `BRIEF.md:12` | — |

## Before → after

| # | Route | What changes | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| RC-1, RC-2 | store payments list and file | output | a credit's settle shows only when a return left it | also when the credit's bill is a medicine bill | TL3 |

Read as today (no change): `PATCH /tenancy/organization/memberships/{membership_id}`, `POST /tenancy/organization/leave`,
`GET /app/appointments`, `GET /app/leads`. Every change adds rows; the website of today keeps working.
