# fix-uploads-search-and-task-answers-2026-12-29-qmvp — database changes

Iteration `fix-uploads-search-and-task-answers-2026-12-29-qmvp` · MODE initial (Baseline `none`, [UA1](decisions.md)) · Intake mode `brief` ·
Intake hash `69a438b0dacd` · 2026-12-29.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 0 | 0 |

No table or field changes.

## Data repair

One migration ([UA9, UA10](decisions.md)), one transaction, tenant rules back in force at its end:

| Repairs | From what the records prove |
| --- | --- |
| bug 18: a `rebook` task closed as "Rebooked" | a person closed it, the missed visit is at most 30 days old, the person got no other visit since the task was made, no open lead, no other open task for the visit |
| bug 18: a `next_visit` task closed as "Book next visit" | a person closed it, the last visit is at most 30 days old, the person got no visit since the task was made, nothing is booked from today on, no follow-up date, the patient file is live, no other open task for the person |

## Overview

```mermaid
erDiagram
  contact["contact · EXISTING · app.contacts"]
  appointment["appointment · EXISTING · app.appointments"]
  task["task · EXISTING · app.tasks"]
  contact ||--o{ appointment : "books"
  contact ||--o{ task : "is followed up by"
  appointment ||--o{ task : "is rebooked by"
```
