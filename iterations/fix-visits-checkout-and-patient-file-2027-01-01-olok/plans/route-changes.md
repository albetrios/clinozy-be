# fix-visits-checkout-and-patient-file-2027-01-01-olok — route changes

Iteration `fix-visits-checkout-and-patient-file-2027-01-01-olok` · MODE initial (Baseline `none`, [VC1](decisions.md)) · Intake mode `brief` ·
Intake hash `ee7d02572f4c` · 2027-01-01.

| Area | NEW | CHANGED | REMOVED |
| --- | --- | --- | --- |
| Invoices | 0 | 2 | 0 |

## Invoices

| # | Change | Method | Path | Access | Operation | Source |
| --- | --- | --- | --- | --- | --- | --- |
| RC-1 | CHANGED (behaviour: the number) | POST | `/api/v1/app/invoices` | as today | createInvoice | `BRIEF.md:8` |
| RC-2 | CHANGED (behaviour: the number) | POST | `/api/v1/app/medical-sales` | as today | createMedicalSale | `BRIEF.md:8` |
| RC-3 | CHANGED (output: one field added) | GET | `/api/v1/app/appointments/{appointment_id}` | as today (appointments · view) | getAppointment | VC20 |

## Before → after

| # | Route | What changes | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| RC-1 | `POST /api/v1/app/invoices` | the invoice number given | counted per branch and year | counted per GST number and year; a branch without one keeps its own count | VC3 |
| RC-2 | `POST /api/v1/app/medical-sales` | the bill number given | counted per branch and year | the same count as the clinic's bills of that GST number | VC3 |
| RC-3 | `GET /api/v1/app/appointments/{appointment_id}` | output | no word on prescriptions | `has_prescription_to_fill`: yes when an approved, not yet filled prescription of this visit exists | VC20 |

No input or output changes. The website's bugs (187, 95, 159, 163, 165, 209, 189, 193) use the routes as they are:
`GET /app/appointments/{appointment_id}`, `POST /app/appointments/{appointment_id}/stage`, `POST …/complete`, reviews and check-ins.
