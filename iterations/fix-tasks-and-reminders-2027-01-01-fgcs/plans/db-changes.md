# fix-tasks-and-reminders-2027-01-01-fgcs — database changes

Iteration `fix-tasks-and-reminders-2027-01-01-fgcs` · MODE initial (Baseline `none`, [TR1](decisions.md)) · Intake mode `brief` ·
Intake hash `28c97e97314f` · 2027-01-01.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 0 | 0 |

No table or field changes, and no data repair ([TR12](decisions.md)): the next rules run corrects the open tasks.

## Overview

```mermaid
erDiagram
  invoice["invoice · EXISTING · app.invoices"]
  pending_credit["pending_credit · EXISTING · app.pending_credits"]
  patient["patient · EXISTING · app.patients"]
  appointment["appointment · EXISTING · app.appointments"]
  task["task · EXISTING · app.tasks"]
  lead["lead · EXISTING · app.leads"]
  invoice ||--o{ task : "is collected by"
  pending_credit ||--o{ task : "is settled by"
  patient ||--o{ task : "is followed up by"
  patient ||--o{ appointment : "books"
  patient ||--o{ lead : "is re-targeted by"
```
