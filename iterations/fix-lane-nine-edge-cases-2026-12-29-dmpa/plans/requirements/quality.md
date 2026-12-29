# Quality requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `quality.renewal-window` | CHANGED | A retired session cookie is accepted for 60 seconds, then it is a replay | `BRIEF.md:31` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `quality.renewal-window` | 10 seconds, the last key only | 60 seconds, every key, from its own retirement | LN5, LN6 |
