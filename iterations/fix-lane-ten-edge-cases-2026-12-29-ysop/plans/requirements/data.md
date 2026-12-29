# Data requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `data.owners-repaired` | NEW | An owner left suspended or removed is active again | the user ([LT12](../decisions.md)) |
| `data.roles-repaired` | NEW | A deleted role a live member holds is back, unless a live role has its name | the user ([LT12](../decisions.md)) |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `data.owners-repaired` | as the bug left it | the owner opens the clinic | LT12 |
| `data.roles-repaired` | as the bug left it | the member has their role | LT12 |
