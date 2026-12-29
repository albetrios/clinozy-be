# fix-uploads-search-and-task-answers-2026-12-29-qmvp — route changes

Iteration `fix-uploads-search-and-task-answers-2026-12-29-qmvp` · MODE initial (Baseline `none`, [UA1](decisions.md)) · Intake mode `brief` ·
Intake hash `69a438b0dacd` · 2026-12-29.

| Area | NEW | CHANGED | REMOVED |
| --- | --- | --- | --- |
| Uploads | 0 | 2 | 0 |

| # | Change | Method | Path | Access | Operation | Source | Built |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RC-1 | CHANGED — who may call it | POST | `/api/v1/uploads` | an organization file: uploads · manage, or the right to add a file to a record | request an upload | `BRIEF.md:7` | — |
| RC-2 | CHANGED — who may call it | POST | `/api/v1/uploads/{upload_id}/confirm` | as RC-1 for one's own organization file, else uploads · manage | confirm an upload | `BRIEF.md:7` | — |

## Before → after

| # | Route | What changes | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| RC-1 | request | access | `upload:manage`: Owner and Admin | also whoever may add a file to a photo, report, review, payment or message | UA4, UA5 |
| RC-2 | confirm | access | `upload:manage` | also the uploader of an organization file, while they hold such a right | UA6 |
