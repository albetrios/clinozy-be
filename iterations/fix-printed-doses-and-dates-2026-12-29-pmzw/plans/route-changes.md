# fix-printed-doses-and-dates-2026-12-29-pmzw — route changes

Iteration `fix-printed-doses-and-dates-2026-12-29-pmzw` · MODE initial (Baseline `none`, [PD1](decisions.md)) · Intake mode `brief` ·
Intake hash `e78a3d0f9a8d` · 2026-12-29.

| Area | NEW | CHANGED | REMOVED |
| --- | --- | --- | --- |
| Branches | 1 | 0 | 0 |
| Prescriptions and kits | 0 | 4 | 0 |
| Leads | 0 | 2 | 0 |
| Tasks | 0 | 1 | 0 |

| # | Change | Method | Path | Access | Operation | Source | Built |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RC-1 | NEW | GET | `/api/v1/app/branches/{branch_id}/contact` | organization · read | a paper's phone and GST number | `BRIEF.md` › 44 | 2026-12-29 |
| RC-2 | CHANGED — a line takes and returns `days` | POST | `/api/v1/app/patients/{patient_id}/prescriptions` | patient_prescription · create | write a prescription | `BRIEF.md` › 48, 50 | 2026-12-29 |
| RC-3 | CHANGED — as RC-2 | PATCH | `/api/v1/app/patients/{patient_id}/prescriptions/{patient_prescription_id}` | patient_prescription · update | change a draft | `BRIEF.md` › 48, 50 | 2026-12-29 |
| RC-4 | CHANGED — as RC-2 | POST | `/api/v1/app/prescription-kits` | patient_prescription · create | make a kit | `BRIEF.md` › 48 | 2026-12-29 |
| RC-5 | CHANGED — as RC-2 | PATCH | `/api/v1/app/prescription-kits/{prescription_kit_id}` | patient_prescription · create | change a kit | `BRIEF.md` › 48 | 2026-12-29 |
| RC-6 | CHANGED — tells the owner it was made for | POST | `/api/v1/app/leads` | lead · create | add a lead | `BRIEF.md` › 46 | 2026-12-29 |
| RC-7 | CHANGED — tells a new owner | PATCH | `/api/v1/app/leads/{lead_id}` | lead · update | assign a lead | `BRIEF.md` › 46 | 2026-12-29 |
| RC-8 | CHANGED — a lead's task: the lead's new owner is told, the old one stays involved | POST | `/api/v1/app/tasks/{task_id}/reassign` | task · update | hand a task over | review ([PD9](decisions.md)) | 2026-12-29 |

The notification preferences and policies take the new type `lead.assigned`.
