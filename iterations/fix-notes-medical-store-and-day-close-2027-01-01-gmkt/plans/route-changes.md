# fix-notes-medical-store-and-day-close-2027-01-01-gmkt — route changes

Iteration `fix-notes-medical-store-and-day-close-2027-01-01-gmkt` · MODE initial (Baseline `none`, [SN1](decisions.md)) · Intake mode `brief` ·
Intake hash `00f64620b777` · 2027-01-01.

| Area | NEW | CHANGED | REMOVED |
| --- | --- | --- | --- |
| Patient prescriptions | 0 | 2 | 0 |
| Medical sales | 0 | 1 | 0 |

| # | Change | Method | Path | Access | Operation | Source | Built |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RC-1 | CHANGED — `q` reads the prescription number, or the patient's name or mobile; no 400 for a name | GET | `/api/v1/app/patient-prescriptions` | patient prescription · read | the pharmacy queue, searched by patient | `BRIEF.md:14` | pending |
| RC-2 | CHANGED — the same `q` | GET | `/api/v1/app/patients/{patient_id}/prescriptions` | patient prescription · read | one patient's prescriptions | `BRIEF.md:14` | pending |
| RC-3 | CHANGED — `meta.summary { customer_count, due_total }` over every matching buyer, beyond `limit` | GET | `/api/v1/app/medical-sales/dues` | medicine · read | send payment reminders | `BRIEF.md:14` | pending |
