# Background requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `background.owner-never-suspended` | CHANGED | The seat check after a downgrade never suspends the owner, one made a moment before included | `BRIEF.md:7` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `background.owner-never-suspended` | reads the owner, then suspends | locks the organization, reads the owner, then suspends | LT4 |
