# Data requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `data.dropped-tasks-return` | CHANGED | A task closed as booked with nothing booked, for a visit of the last 30 days, is open again | `BRIEF.md:12` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `data.dropped-tasks-return` | done, and the rule quiet for good | open, once | UA9, UA10 |
