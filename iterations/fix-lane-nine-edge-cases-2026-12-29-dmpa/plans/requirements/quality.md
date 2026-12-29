# Quality requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `quality.renewal-window` | CHANGED | A retired session cookie is accepted for 60 seconds, then it is a replay | `BRIEF.md:31` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `quality.renewal-window` | 10 seconds; every renewal moves to a new key | 60 seconds; one new key per window | LN18, LN19 |
