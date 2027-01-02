# Access requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `access.task-owner-can-open` | CHANGED | A task is owned only by an active member who may see tasks and reads its branch; otherwise it sits in its role's list | `BRIEF.md:8`, `BRIEF.md:14` |
| `access.task-claim-is-lead-claim` | CHANGED | "Claim it" on a task claims the lead with the lead's own checks | `BRIEF.md:12` |
| `access.search-openable-only` | CHANGED | A search may ask only for the people the caller may open | `BRIEF.md:13` |
| `access.task-line-for-task-readers` | NEW | A task's line on a person's timeline is shown only to people who may see tasks, never to patients | `BRIEF.md:10` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `access.task-owner-can-open` | checked by the worker's rules only, and never the branch; a role change, a pause or a branch taken away left tasks on the person | one check on every write and in each rules run; tasks move at each such change | LT9 – LT15 |
| `access.task-claim-is-lead-claim` | the task wrote the owner and the hold itself, past a colleague's hold and a closed lead | the lead's claim, its refusals and its team | LT17, LT18 |
| `access.search-openable-only` | every contact; the website dropped the ones it could not open | `is_openable=true` returns only those | LT22 |
