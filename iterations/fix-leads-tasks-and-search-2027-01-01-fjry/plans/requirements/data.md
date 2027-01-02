# Data requirements

No table changes; what is written differently is in [db-changes](../db-changes.md).

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `data.lead-join-bumps-version` | CHANGED | A member who joins an open lead changes the lead's version | `BRIEF.md:7` |
| `data.task-done-timeline-line` | NEW | A task a person closes as done writes a line on its person's timeline | `BRIEF.md:10` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `data.lead-join-bumps-version` | `updated_at` unchanged by a join | bumped | LT6 |
