# fix-leads-tasks-and-search-2027-01-01-fjry — background work

Iteration `fix-leads-tasks-and-search-2027-01-01-fjry` · MODE initial (Baseline `none`, [LT1](decisions.md)) · Intake mode `brief` ·
Intake hash `273c0c051bf7` · 2027-01-01.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 1 | 0 |

| Piece | Change | When | On failure | Who is told | Built |
| --- | --- | --- | --- | --- | --- |
| The task rules of a clinic | **CHANGED** — each run also moves an open task whose owner can no longer open it (paused, left, no task rights, not in the task's branch) to its role's list, with a "was <name>" row, the same release as a change of role ([LT14](decisions.md)) | on every run, as today | retried as today; the next run catches what one missed | the clinic owner, once per person whose tasks a run moves ([LT13](decisions.md)) | `runTaskRulesJob` first holds the active members `FOR SHARE`, then `releaseUnworkable` (count `releasedCount`), then `tellTaskReleases` once per member at the end · `c53890c`, `f5708ed`, `058db02` |

## Before → after

| Piece | Before | After | Why |
| --- | --- | --- | --- |
| The task rules of a clinic | open their own tasks to an owner who can open them; a task already on someone who cannot stays there | the same, and they heal those tasks | LT14 |

## As built — the in-process event and notice

No new queue or job. The release sweep (`releaseLostTaskAccess`, `src/domains/app/sub-domains/tasks/tasks.access-release.ts`)
runs inside the request that takes access away and inside each task-rules run; it emits the in-process event
`app.task.released` (`TASK_EVENT.RELEASED`), and the notify domain writes one in-app `task.released` notification to
the clinic owner, naming the member, the count and the translated queues (`common.json` › `taskReleasedMessage_one` /
`_other`, `taskQueues`). A failed notice never fails the change (a savepoint, logged). See [AS-BUILT.md](../AS-BUILT.md) S1, S1b.
