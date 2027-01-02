# fix-task-names-its-failed-message-2027-01-02-daxm — route changes

Iteration `fix-task-names-its-failed-message-2027-01-02-daxm` · MODE initial (Baseline `none`, [FM1](decisions.md)) · no drop · 2027-01-02.

| Area | NEW | CHANGED | REMOVED |
| --- | --- | --- | --- |
| Tasks | 0 | 9 | 0 |

| # | Change | Method | Path | Access | Operation | Source | Built |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RC-1 | CHANGED — each task returns `failed_message_id` | GET | `/api/v1/app/tasks` | task · read | list tasks | FM2 | `0e338b7a` |
| RC-2 | CHANGED — as RC-1 | GET | `/api/v1/app/tasks/{task_id}` | task · read | read a task (the drawer) | FM2 | `0e338b7a` |
| RC-3 | CHANGED — as RC-1 | POST | `/api/v1/app/tasks` | task · create | make a task | FM5 | `0e338b7a` |
| RC-4 | CHANGED — as RC-1 | PATCH | `/api/v1/app/tasks/{task_id}` | task · update | change a task | FM5 | `0e338b7a` |
| RC-5 | CHANGED — as RC-1 | POST | `/api/v1/app/tasks/{task_id}/snooze` | task · update | snooze a task | FM5 | `0e338b7a` |
| RC-6 | CHANGED — as RC-1 | POST | `/api/v1/app/tasks/{task_id}/resolve` | task · update | close a task | FM5 | `0e338b7a` |
| RC-7 | CHANGED — as RC-1 | POST | `/api/v1/app/tasks/{task_id}/reassign` | task · update | give a task to someone | FM5 | `0e338b7a` |
| RC-8 | CHANGED — as RC-1 | POST | `/api/v1/app/tasks/{task_id}/restore` | task · delete | restore a task | FM5 | `0e338b7a` |
| RC-9 | CHANGED — the CSV gains a `failed_message_id` column | GET | `/api/v1/app/tasks/exports` | task · export | download tasks | FM5 | `0e338b7a` |

Not changed: `DELETE /api/v1/app/tasks/{task_id}` (204), and
`POST /api/v1/app/contacts/{contact_id}/activities/{contact_activity_id}/resend`, which keeps its own permission check (FM4).

## Before → after

| # | Route | What changes | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| RC-1 – RC-8 | tasks | output | nothing named the message; the website took the latest sent message of the contact's activity list, which leaves out entries the reader may not read | also `failed_message_id` (`string \| null`): on a `failed_message` task the contact's latest sent message while it is a failed one the app did not stop, whoever reads the task; null otherwise, on a done task and on every other task | FM2 – FM6 |
| RC-9 | tasks' CSV | output | no such column | a `failed_message_id` column | FM5 |
