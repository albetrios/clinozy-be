# fix-lane-seven-edge-cases-2026-12-29-pqqe — database changes

Iteration `fix-lane-seven-edge-cases-2026-12-29-pqqe` · MODE initial (Baseline `none`, [LS1](decisions.md)) · Intake mode `brief` ·
Intake hash `dddb629ce397` · 2026-12-29.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 0 | 0 |

**None.** No table, column, index or policy changes, and no stored row is repaired ([LS7](decisions.md)).

## Overview

```mermaid
erDiagram
  branch["branch · EXISTING · app.branches"]
  branch_member["branch_member · EXISTING · app.branch_members"]
  appointment["appointment · EXISTING · app.appointments"]
  preference_branch["preference_branch · EXISTING · app.membership_preference_branches"]
  branch ||--o{ branch_member : "is worked at by"
  branch ||--o{ appointment : "is booked at"
  branch ||--o{ preference_branch : "is chosen in"
```
