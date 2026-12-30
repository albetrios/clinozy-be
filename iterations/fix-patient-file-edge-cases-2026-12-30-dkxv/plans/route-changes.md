# fix-patient-file-edge-cases-2026-12-30-dkxv — route changes

Iteration `fix-patient-file-edge-cases-2026-12-30-dkxv` · MODE initial (Baseline `none`, [PF1](decisions.md)) · Intake mode `brief` ·
Intake hash `e2c55f32c3bb` · 2026-12-30.

| Area | NEW | CHANGED | REMOVED |
| --- | --- | --- | --- |
| Patients | 0 | 4 | 0 |
| Billing | 0 | 2 | 0 |
| Appointments | 0 | 1 | 0 |
| Medical store | 0 | 1 | 0 |
| Upload | 0 | 1 | 0 |

| # | Change | Method | Path | Access | Operation | Source | Built |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RC-1 | CHANGED — a treatment fully billed is planned again; the answer names what the plan already held | POST | `/api/v1/app/patients/{patient_id}/check-ins` | patient · update | bug 65 | `BRIEF.md:10` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-2 | CHANGED — `.jfif` is a JPG photo | POST | `/api/v1/uploads` | as today | bug 67 | `BRIEF.md:12` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-3 | CHANGED — takes `has_no_known_allergies` | POST | `/api/v1/app/patients` | patient · create | bug 69 | `BRIEF.md:14` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-4 | CHANGED — takes `has_no_known_allergies`; writing an allergy clears it | PATCH | `/api/v1/app/patients/{patient_id}` | patient · update | bug 69 | `BRIEF.md:14` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-5 | CHANGED — answers `has_no_known_allergies`, null to who may not see allergies (list and export alike) | GET | `/api/v1/app/patients/{patient_id}` | patient · read | bug 69 | `BRIEF.md:14` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-6 | CHANGED — `meta` says whether the totals cover every branch | GET | `/api/v1/app/invoices` | payment · read | bug 72 | `BRIEF.md:17` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-7 | CHANGED — `meta` says whether the list covers every branch | GET | `/api/v1/app/payments` | payment · read | bug 72 | `BRIEF.md:17` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-8 | CHANGED — `meta` says whether the list covers every branch | GET | `/api/v1/app/appointments` | appointment · read | bug 72 | `BRIEF.md:17` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-9 | CHANGED — `meta` says whether the store's payments cover every branch (the ledger's service) | GET | `/api/v1/app/medical-payments` | medicine · read | bug 72 | `BRIEF.md:17` | as proposed ([AS-BUILT](../AS-BUILT.md)) |

## Before → after

| # | Route | What changes | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| RC-1 | check-in create | behaviour, output | any accepted plan line blocks a new one, unsaid | only a line not fully billed blocks; what was held is in the answer | PF7 |
| RC-2 | upload | input | `.jpg`, `.jpeg` | also `.jfif` | bug 67 |
| RC-3 – RC-5 | patient | input, output | a list of allergies | also whether the patient has no known allergy | PF11 |
| RC-6 | invoices list | output | the totals | also whether they cover every branch | PF16 |
| RC-7 – RC-9 | payments list, appointments list, store payments list | output | the rows | also whether they cover every branch | PF20 |

Every change adds; the website of today keeps working.
