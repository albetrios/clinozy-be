# fix-tasks-and-reminders-2027-01-01-fgcs — database changes

Iteration `fix-tasks-and-reminders-2027-01-01-fgcs` · MODE initial (Baseline `none`, [TR1](decisions.md)) · Intake mode `brief` ·
Intake hash `28c97e97314f` · 2027-01-01.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 1 | 0 |

One field added to `app.invoices` ([TR15](decisions.md), [TR17](decisions.md)): `paid_in_full_at`, the last moment the bill was paid in full, kept by the database. Bills already paid in full take their last update; no existing value changes. The next rules run corrects the open tasks.

## Overview

```mermaid
erDiagram
  invoice["invoice · CHANGED · app.invoices"]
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

## Stage 1 — invoice

- **Holds:** a bill; now also the last moment it was paid in full.
- **Table:** `app.invoices`
- **Sources:** `intake-files/BRIEF.md` (bug 134); review of ROUTE row 1.
- **Added:** `paid_in_full_at` ([TR15](decisions.md)).
- **Open:** none.

```mermaid
erDiagram
  invoice["invoice · CHANGED · app.invoices"] {
    id id PK
    money due_amount
    datetime created_at
    datetime paid_in_full_at "ADDED"
  }
```
