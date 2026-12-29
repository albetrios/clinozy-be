# fix-lane-six-edge-cases-2026-12-29-ddez — route changes

Iteration `fix-lane-six-edge-cases-2026-12-29-ddez` · MODE initial (Baseline `none`, [LS1](decisions.md)) · Intake mode `brief` ·
Intake hash `70cc70cb1635` · 2026-12-29.

| Area | NEW | CHANGED | REMOVED |
| --- | --- | --- | --- |
| Appointments | 0 | 6 | 0 |
| Tasks | 0 | 3 | 0 |
| Patients | 0 | 5 | 0 |

| # | Change | Method | Path | Access | Operation | Source | Built |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RC-1 | CHANGED — a clinical reason is null for who may not read it, `is_why_hidden` says so; `q` does not search it | GET | `/api/v1/app/tasks` | task · read | list tasks | `BRIEF.md:7` | 2026-12-29 |
| RC-2 | CHANGED — as RC-1 | GET | `/api/v1/app/tasks/{task_id}` | task · read | open a task | `BRIEF.md:7` | 2026-12-29 |
| RC-3 | CHANGED — as RC-1 | GET | `/api/v1/app/tasks/exports` | task · export | download tasks | `BRIEF.md:7` | 2026-12-29 |
| RC-4 | CHANGED — an inactive doctor or therapist is refused | POST | `/api/v1/app/appointments` | appointment · create | book | `BRIEF.md:9` | 2026-12-29 |
| RC-5 | CHANGED — as RC-4 for a new time or place; a moved walk-in is a planned booking | PATCH | `/api/v1/app/appointments/{appointment_id}` | appointment · update | change or move | `BRIEF.md:9, 11` | 2026-12-29 |
| RC-6 | CHANGED — as RC-4 | POST | `/api/v1/app/appointments/{appointment_id}/copy` | appointment · create | book again | `BRIEF.md:9` | 2026-12-29 |
| RC-7 | CHANGED — as RC-4 | POST | `/api/v1/app/appointments/{appointment_id}/reinstate` | appointment · update | bring back a cancel | `BRIEF.md:9` | 2026-12-29 |
| RC-8 | CHANGED — `closed_reason` `doctor_inactive` | GET | `/api/v1/app/appointments/slots` | appointment · read | free times | `BRIEF.md:9` | 2026-12-29 |
| RC-9 | CHANGED — the status the visit had | POST | `/api/v1/app/appointments/{appointment_id}/undo-check-in` | appointment · update | undo a check-in | `BRIEF.md:10` | 2026-12-29 |
| RC-10 | CHANGED — its call-back closes, or says the new rating | PATCH | `/api/v1/app/patients/{patient_id}/reviews/{patient_review_id}` | patient · update | correct a review | `BRIEF.md:8` | 2026-12-29 |
| RC-11 | CHANGED — its call-back is open again | POST | `/api/v1/app/patients/{patient_id}/reviews/{patient_review_id}/restore` | patient · update | undo a delete | `BRIEF.md:8` | 2026-12-29 |
| RC-12 | CHANGED — as RC-10 | PATCH | `/api/v1/app/patients/{patient_id}/check-ins/{patient_check_in_id}` | patient · update | correct a check-in | `BRIEF.md:8` | 2026-12-29 |
| RC-13 | CHANGED — as RC-11 | POST | `/api/v1/app/patients/{patient_id}/check-ins/{patient_check_in_id}/restore` | patient · update | undo a delete | `BRIEF.md:8` | 2026-12-29 |
| RC-14 | CHANGED — as RC-11, for all of the patient's | POST | `/api/v1/app/patients/{patient_id}/restore` | patient · delete | undo a delete | `BRIEF.md:8` | 2026-12-29 |

## Before → after

| # | Route | What changes | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| RC-1 – RC-3 | task reads | output | the treatment's name to everyone with `task:read` | null, and `is_why_hidden` | LS4–LS6 |
| RC-4 – RC-7 | booking writes | behaviour | saved with a suspended doctor | 400 on the field | LS12–LS14 |
| RC-5 | a move | behaviour | a moved walk-in holds no time | a planned booking | LS17 |
| RC-8 | free times | output | the suspended doctor's hours | closed, `doctor_inactive` | LS12 |
| RC-9 | undo a check-in | output | always `confirmed` | the status before it | LS15, LS16 |
| RC-10 – RC-14 | reviews, check-ins, patients | behaviour | the call-back stays as it was opened | it follows its record | LS7, LS8 |
