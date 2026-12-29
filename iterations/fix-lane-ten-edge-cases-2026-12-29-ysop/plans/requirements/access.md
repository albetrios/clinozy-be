# Access requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `access.owner-can-open` | CHANGED | The owner of an organization is always an active member of it | `BRIEF.md:7` |
| `access.no-deleted-role` | CHANGED | A live member never holds a deleted role | `BRIEF.md:8, 9` |
| `access.key-holds-the-list` | CHANGED | A key can hold every permission its creator holds | `BRIEF.md:10` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `access.owner-can-open` | checked in one statement that reads the past | both sides take turns on the organization | LT4, LT5 |
| `access.no-deleted-role` | as above; a restore did not look | both sides take turns on the role; a restore looks | LT6, LT7 |
| `access.key-holds-the-list` | 50 codes | 200, the limit of a role | LT8 |
