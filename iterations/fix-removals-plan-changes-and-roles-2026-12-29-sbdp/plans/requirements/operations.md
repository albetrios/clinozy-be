# Operations requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `operations.one-permission` | CHANGED | One change to a role leaves every other permission as somebody else set it, also at the same moment | `BRIEF.md:10` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `operations.one-permission` | each change rewrites the whole list as that screen knew it | only the codes that change are sent | RP4, RP5 |
