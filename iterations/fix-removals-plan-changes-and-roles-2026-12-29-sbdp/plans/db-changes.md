# fix-removals-plan-changes-and-roles-2026-12-29-sbdp — database changes

Iteration `fix-removals-plan-changes-and-roles-2026-12-29-sbdp` · MODE initial (Baseline `none`, [RP1](decisions.md)) · Intake mode `brief` ·
Intake hash `32771d1d0864` · 2026-12-29.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 0 | 0 |

No table or field changes.

## Overview

```mermaid
erDiagram
  role["role · EXISTING · tenancy.roles"]
  role_permission["role_permission · EXISTING · tenancy.role_permissions"]
  organization["organization · EXISTING · tenancy.organizations"]
  subscription["subscription · EXISTING · billing.subscriptions"]
  plan["plan · EXISTING · billing.plans"]
  role ||--o{ role_permission : "grants"
  organization ||--o{ subscription : "pays by"
  plan ||--o{ subscription : "is sold as"
```
