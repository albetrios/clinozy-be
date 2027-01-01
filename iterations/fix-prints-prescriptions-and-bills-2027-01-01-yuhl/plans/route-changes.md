# fix-prints-prescriptions-and-bills-2027-01-01-yuhl — route changes

Iteration `fix-prints-prescriptions-and-bills-2027-01-01-yuhl` · MODE initial (Baseline `none`, [SB1](decisions.md)) · Intake mode `brief` ·
Intake hash `e8187bee01ea` · 2027-01-01.

| Area | NEW | CHANGED | REMOVED |
| --- | --- | --- | --- |
| Prescriptions and kits | 0 | 4 | 0 |

| # | Change | Method | Path | Access | Operation | Source | Built |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RC-1 | CHANGED — a line whose medicine of this organization was removed is kept as an outside line | POST | `/api/v1/app/patients/{patient_id}/prescriptions` | as today | write a prescription | `BRIEF.md:7` | `154a2c5` |
| RC-2 | CHANGED — the same on a change of a draft | PATCH | `/api/v1/app/patients/{patient_id}/prescriptions/{patient_prescription_id}` | as today | change a draft | `BRIEF.md:7` | `154a2c5` |
| RC-3 | CHANGED — the same for a kit | POST | `/api/v1/app/prescription-kits` | as today | save a kit | `BRIEF.md:7` | `154a2c5` |
| RC-4 | CHANGED — the same for a kit | PATCH | `/api/v1/app/prescription-kits/{prescription_kit_id}` | as today | change a kit | `BRIEF.md:7` | `154a2c5` |

## Before → after

| # | Route | What changes | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| RC-1 – RC-4 | prescriptions and kits | behaviour | 400 "Line 1: this medicine was not found" | saved; the line has no `medicine_id`, its written name kept | [SB4](decisions.md) |
