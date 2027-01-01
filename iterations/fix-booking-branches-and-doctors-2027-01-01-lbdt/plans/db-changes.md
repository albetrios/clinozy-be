# fix-booking-branches-and-doctors-2027-01-01-lbdt — database changes

Iteration `fix-booking-branches-and-doctors-2027-01-01-lbdt` · MODE initial (Baseline `none`, [BB1](decisions.md)) · Intake mode `brief` ·
Intake hash `553e2da00b1f` · 2027-01-01.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 0 | 0 |

None. No table, column, index or migration: the branch's default people (`app.branches.default_*_membership_id`), who works
where (`app.branch_members`) and where an offering is sold already exist; this iteration only reads them in more places.
RLS unchanged.

## Overview

```mermaid
erDiagram
  branch["branch · EXISTING · app.branches"]
  branch_member["branch_member · EXISTING · app.branch_members"]
  offering["offering · EXISTING · app.offerings"]
  appointment["appointment · EXISTING · app.appointments"]
  branch ||--o{ branch_member : "has"
  branch ||--o{ appointment : "holds"
  offering |o--o{ appointment : "is booked as"
```
