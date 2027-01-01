# fix-leads-tasks-and-search-2027-01-01-fjry — background work

Iteration `fix-leads-tasks-and-search-2027-01-01-fjry` · MODE initial (Baseline `none`, [LT1](decisions.md)) · Intake mode `brief` ·
Intake hash `273c0c051bf7` · 2027-01-01.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 1 | 0 |

| Piece | Change | When | On failure | Who is told |
| --- | --- | --- | --- | --- |
| The task rules of a clinic | **CHANGED** — each run also moves an open task whose owner can no longer open it (paused, left, no task rights, not in the task's branch) to its role's list, with a "was <name>" row, the same release as a change of role ([LT14](decisions.md)) | on every run, as today | retried as today; the next run catches what one missed | the clinic owner, once per person whose tasks a run moves ([LT13](decisions.md)) |

## Before → after

| Piece | Before | After | Why |
| --- | --- | --- | --- |
| The task rules of a clinic | open their own tasks to an owner who can open them; a task already on someone who cannot stays there | the same, and they heal those tasks | LT14 |
