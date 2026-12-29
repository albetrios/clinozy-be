# Data requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `data.old-visits-repaired` | NEW | A walk-in moved before the fix holds its time after the deploy | the user ([LS19](../decisions.md)) |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `data.old-visits-repaired` | holds no time | holds it, unless it is taken | LS19 |
