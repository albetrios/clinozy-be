# fix-printed-doses-and-dates-2026-12-29-pmzw — database changes

Iteration `fix-printed-doses-and-dates-2026-12-29-pmzw` · MODE initial (Baseline `none`, [PD1](decisions.md)) · Intake mode `brief` ·
Intake hash `e78a3d0f9a8d` · 2026-12-29.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 0 | 0 |

No table, column or migration changes. The lines of `app.patient_prescriptions.items` and `app.prescription_kits.items` are `jsonb`;
a line may now carry `days` ([PD2, PD3](decisions.md)).

## Overview

```mermaid
erDiagram
  patient_prescription["patient_prescription · EXISTING · app.patient_prescriptions"]
  branch["branch · EXISTING · app.branches"]
  lead["lead · EXISTING · app.leads"]
  notification["notification · EXISTING · notify.notifications"]
  lead ||--o{ notification : "tells its new owner"
```
