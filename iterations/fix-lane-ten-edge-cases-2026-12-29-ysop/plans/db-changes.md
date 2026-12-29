# fix-lane-ten-edge-cases-2026-12-29-ysop — database changes

Iteration `fix-lane-ten-edge-cases-2026-12-29-ysop` · MODE initial (Baseline `none`, [LT1](decisions.md)) · Intake mode `brief` ·
Intake hash `4725642a3023` · 2026-12-29.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 0 | 0 |

No table changes; every row lock is on an existing row. RLS: unchanged.

## Data repair

| Migration | Does |
| --- | --- |
| `repair_owner_memberships_and_held_roles` | bug 13: an owner's suspended or removed membership is active again · bug 15: a deleted role a live member holds is back ([LT12](decisions.md)) |

## Overview

```mermaid
erDiagram
  organization["organization · EXISTING · tenancy.organizations"]
  membership["membership · EXISTING · tenancy.memberships"]
  role["role · EXISTING · tenancy.roles"]
  membership_additional_role["membership_additional_role · EXISTING · tenancy.membership_additional_roles"]
  organization ||--o{ membership : "has"
  role ||--o{ membership : "is the main role of"
  membership ||--o{ membership_additional_role : "also holds"
  role ||--o{ membership_additional_role : "is held as"
```
