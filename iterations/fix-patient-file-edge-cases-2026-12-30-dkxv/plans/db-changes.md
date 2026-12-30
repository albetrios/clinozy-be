# fix-patient-file-edge-cases-2026-12-30-dkxv — database changes

Iteration `fix-patient-file-edge-cases-2026-12-30-dkxv` · MODE initial (Baseline `none`, [PF1](decisions.md)) · Intake mode `brief` ·
Intake hash `e2c55f32c3bb` · 2026-12-30.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 1 | 0 |

## Stage 1 — patient

**Holds** the clinical side of a contact. **Table** `app.patients`. **Added** one yes/no field: somebody asked, and the
patient has no known allergy ([PF11](decisions.md)). It is never yes while the list holds an allergy. **Old records** start at
no, which reads "Not asked yet"; none is rewritten. **Migrations** two:
`20261230045352` adds the field, its check and the trigger for the previous release; `20261230053851` validates the check on
its own, so patients stay readable and writable meanwhile ([PF21](decisions.md)). **Sources** `BRIEF.md:14`. **Open** none. RLS unchanged.

```mermaid
erDiagram
  patient["patient · CHANGED · app.patients"] {
    id id PK
    json allergies
    boolean has_no_known_allergies "ADDED"
  }
```

## Overview

```mermaid
erDiagram
  patient["patient · CHANGED · app.patients"]
  patient_check_in["patient_check_in · EXISTING · app.patient_check_ins"]
  patient_offering_suggestion["patient_offering_suggestion · EXISTING · app.patient_offering_suggestions"]
  patient ||--o{ patient_check_in : "has"
  patient ||--o{ patient_offering_suggestion : "is planned"
```
