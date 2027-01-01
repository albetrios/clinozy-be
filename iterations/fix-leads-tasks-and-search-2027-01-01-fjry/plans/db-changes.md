# fix-leads-tasks-and-search-2027-01-01-fjry — database changes

Iteration `fix-leads-tasks-and-search-2027-01-01-fjry` · MODE initial (Baseline `none`, [LT1](decisions.md)) · Intake mode `brief` ·
Intake hash `273c0c051bf7` · 2027-01-01.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 0 | 0 |

No table or field changes; no migration — as built, `git diff --stat origin/main -- migrations` is empty.

## What is written differently

| Table | Change | Decision |
| --- | --- | --- |
| `app.leads` | a member who joins an open lead (a note, a message) bumps `updated_at` | [LT6](decisions.md) |
| `app.tasks` | `owner_membership_id` cleared and `owner_role` set when the owner can no longer open the task — at a change of role, pause or branch, at restore, and in each task-rules run | [LT9 – LT15](decisions.md) |
| `app.task_owner_changes` | one row for each task a release moves (from whom, to which role, who made the change), so "was <name>" shows who had it | [LT12](decisions.md) |
| `app.contact_activities` | a `system` entry linked to the task when a person closes it as done | [LT25](decisions.md) |

## Overview

```mermaid
erDiagram
  membership["membership · EXISTING · tenancy.memberships"]
  lead["lead · EXISTING · app.leads"]
  task["task · EXISTING · app.tasks"]
  task_owner_change["task_owner_change · EXISTING · app.task_owner_changes"]
  contact["contact · EXISTING · app.contacts"]
  contact_activity["contact_activity · EXISTING · app.contact_activities"]
  membership ||--o{ task : "owns"
  membership ||--o{ lead : "owns, is involved in"
  task ||--o{ task_owner_change : "moved by"
  contact ||--o{ lead : "is followed by"
  contact ||--o{ task : "is followed up by"
  contact ||--o{ contact_activity : "has on the timeline"
  task ||--o{ contact_activity : "is noted by"
```
