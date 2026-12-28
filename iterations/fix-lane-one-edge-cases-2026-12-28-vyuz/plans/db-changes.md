# fix-lane-one-edge-cases-2026-12-28-vyuz — database changes

Iteration `fix-lane-one-edge-cases-2026-12-28-vyuz` · MODE initial (Baseline `none`, [LO1](decisions.md)) · Intake mode `brief` ·
Intake hash `610379151a97` · 2026-12-28.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 0 | 0 |

**None.** Every fix is a rule on data already stored ([LO10](decisions.md)).

## Overview

```mermaid
erDiagram
  invoice["invoice · EXISTING · app.invoices"]
  payment["payment · EXISTING · app.payments"]
  patient_offering["patient_offering · EXISTING · app.patient_offerings"]
  invoice ||--o{ payment : "is paid by"
  invoice ||--o{ patient_offering : "sells"
```
