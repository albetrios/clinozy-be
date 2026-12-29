# fix-lane-four-edge-cases-2026-12-29-ssrp — database changes

Iteration `fix-lane-four-edge-cases-2026-12-29-ssrp` · MODE initial (Baseline `none`, [LF1](decisions.md)) · Intake mode `brief` ·
Intake hash `b16ce30f0aab` · 2026-12-29.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 0 | 0 |

No table or field changes.

## Data repair

One migration, `20261229044800_repair_deleted_patients_sessions_and_plan_lines.sql` ([LF18](decisions.md)), one transaction, tenant rules back in force at its end:

| Repairs | From what the records prove |
| --- | --- |
| bug 20: what a person bought, left on a deleted file | the person has a live file |
| bug 24: two live sessions of one package with one number | the earlier session keeps it, the later takes the lowest free one |
| bug 25: a plan line doubled by adds at the same moment | same patient and service, within ten seconds, the later one untouched, not billed and saying nothing the first does not ([LF26](decisions.md)) |

## Overview

```mermaid
erDiagram
  contact["contact · EXISTING · app.contacts"]
  patient["patient · EXISTING · app.patients"]
  patient_offering["patient_offering · EXISTING · app.patient_offerings"]
  patient_treatment["patient_treatment · EXISTING · app.patient_treatments"]
  patient_offering_suggestion["patient_offering_suggestion · EXISTING · app.patient_offering_suggestions"]
  contact ||--o{ patient : "has one live file"
  patient ||--o{ patient_offering : "holds what they bought"
  patient_offering ||--o{ patient_treatment : "is spent by"
  patient ||--o{ patient_offering_suggestion : "plans"
```
