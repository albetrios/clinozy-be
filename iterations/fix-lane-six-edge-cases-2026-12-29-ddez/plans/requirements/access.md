# Access requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `access.task-reason` | CHANGED | A reason the app copied from a clinical record is read only by who may read that record | `BRIEF.md:7` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `access.task-reason` | everyone with `task:read` | the record's readers; the others see that it is hidden | LS4–LS6 |
