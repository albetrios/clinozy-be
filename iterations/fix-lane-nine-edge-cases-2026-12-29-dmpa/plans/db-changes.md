# fix-lane-nine-edge-cases-2026-12-29-dmpa — database changes

Iteration `fix-lane-nine-edge-cases-2026-12-29-dmpa` · MODE initial (Baseline `none`, [LN1](decisions.md)) · Intake mode `brief` ·
Intake hash `d1ccb864b017` · 2026-12-29.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 1 | 0 |

| # | Table | Field | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| DB-1 | `auth.sessions` | `retired_refresh_tokens` | — | list of { hash, retired at }, empty by default | [LN5, LN8](decisions.md) |

`previous_refresh_token_hash` and `refresh_token_rotated_at` stay, still written, for the release before this one; a
later migration drops them ([pending-and-deferred.md](pending-and-deferred.md)). No policy, index or grant changes. No data repair.

## Overview

```mermaid
erDiagram
  user["user · EXISTING · auth.users"]
  session["session · CHANGED · auth.sessions"] {
    list retired_refresh_tokens "NEW"
  }
  user ||--o{ session : "signs in"
```
