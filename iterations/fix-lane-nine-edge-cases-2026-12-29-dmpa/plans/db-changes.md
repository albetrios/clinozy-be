# fix-lane-nine-edge-cases-2026-12-29-dmpa — database changes

Iteration `fix-lane-nine-edge-cases-2026-12-29-dmpa` · MODE initial (Baseline `none`, [LN1](decisions.md)) · Intake mode `brief` ·
Intake hash `d1ccb864b017` · 2026-12-29.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 0 | 0 |

**None** ([LN18](decisions.md)): `auth.sessions` already keeps the previous key's hash and the time of the last rotation.

## Overview

```mermaid
erDiagram
  user["user · EXISTING · auth.users"]
  session["session · EXISTING · auth.sessions"]
  user ||--o{ session : "signs in"
```
