# fix-leads-tasks-and-search-2027-01-01-fjry — route changes

Iteration `fix-leads-tasks-and-search-2027-01-01-fjry` · MODE initial (Baseline `none`, [LT1](decisions.md)) · Intake mode `brief` ·
Intake hash `273c0c051bf7` · 2027-01-01.

| Area | NEW | CHANGED | REMOVED |
| --- | --- | --- | --- |
| Tasks | 0 | 4 | 0 |
| Leads | 2 | 2 | 0 |
| Contacts | 0 | 2 | 0 |
| Membership | 0 | 5 | 0 |

Every error body may also carry `details` (additive, [LT19, LT20](decisions.md)).

As built ([AS-BUILT.md](../AS-BUILT.md)): every route as planned. Also built, not planned: a seat suspend after a plan
downgrade and an ownership transfer send the member's tasks on too (the same sweep as RC-11, S1b).

| # | Change | Method | Path | Access | Operation | Source | Built |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RC-1 | NEW | POST | `/api/v1/app/leads/{lead_id}/involved-members` | leads · update | add one person to a lead's team | `BRIEF.md:7` | as planned; `409 lead_involved_full` on the eleventh · `f55fe0b`, `b74c7c7` |
| RC-2 | NEW | DELETE | `/api/v1/app/leads/{lead_id}/involved-members/{membership_id}` | leads · update | remove one person from a lead's team | `BRIEF.md:7` | as planned · `f55fe0b`, `b74c7c7` |
| RC-3 | CHANGED — `details` on `lead_open_exists`; a join bumps `updated_at` | PATCH | `/api/v1/app/leads/{lead_id}` | leads · update | change a lead, reopen, undo | `BRIEF.md:7`, `BRIEF.md:11`, `BRIEF.md:16` | as planned; the open lead of a branch the caller cannot see is not named · `f55fe0b`, `27355e3` |
| RC-4 | CHANGED — `details` on `lead_held`; plain text | POST | `/api/v1/app/leads/{lead_id}/claim` | leads · update | claim a lead | `BRIEF.md:16` | as planned; `details` keys `lead_id`, `owner_membership_id`, `owner_name`, `held_until` · `f55fe0b` |
| RC-5 | CHANGED — owner check | POST | `/api/v1/app/tasks` | tasks · create | make a task | `BRIEF.md:14` | as planned · `c53890c` |
| RC-6 | CHANGED — owner check; a closed lead refused | POST | `/api/v1/app/tasks/{task_id}/reassign` | tasks · update | give a task to someone | `BRIEF.md:12`, `BRIEF.md:14` | as planned · `c53890c`, `f55fe0b` |
| RC-7 | CHANGED — the lead's claim; a timeline line; `record_saved`'s words | POST | `/api/v1/app/tasks/{task_id}/resolve` | tasks · update | answer a task | `BRIEF.md:9`, `BRIEF.md:10`, `BRIEF.md:12` | as planned · `f55fe0b`, `0afd3b2`, `be2206e`, `154d5b7`, `9bbfcc7` |
| RC-8 | CHANGED — owner check | POST | `/api/v1/app/tasks/{task_id}/restore` | tasks · delete | bring back a task | `BRIEF.md:14` | as planned; the owner is told · `c53890c`, `0afd3b2` |
| RC-9 | CHANGED — optional `is_openable` | GET | `/api/v1/app/contacts` | contacts · read | search people | `BRIEF.md:13` | as planned; `is_openable=false` lists the rest · `0495d7f`, `cdce2d3` |
| RC-10 | CHANGED — a task line, for task readers | GET | `/api/v1/app/contacts/{contact_id}/activities` | contacts · read (+ tasks · read for the line) | read a person's timeline | `BRIEF.md:10` | as planned · `0afd3b2`, `27355e3` |
| RC-11 | CHANGED — behaviour | PATCH | `/api/v1/tenancy/organization/memberships/{membership_id}` | memberships · update | change a member's roles, status, branches | `BRIEF.md:14` | as planned · `c53890c`, `f5708ed` |
| RC-12 | CHANGED — behaviour | PATCH | `/api/v1/tenancy/organization/roles/{role_id}/permissions` | roles · update | change a role's rights | `BRIEF.md:14` | as planned; sweeps only when `task:read` or `branch:read` leaves · `c53890c`, `f5708ed` |
| RC-13 | CHANGED — behaviour | PUT | `/api/v1/tenancy/organization/roles/{role_id}/permissions` | roles · update | set a role's rights | `BRIEF.md:14` | as planned; sweeps only when `task:read` or `branch:read` leaves · `c53890c`, `f5708ed` |
| RC-14 | CHANGED — behaviour | PUT | `/api/v1/app/branches/{branch_id}/members` | branches · update | set a branch's members | `BRIEF.md:14` | as planned · `c53890c`, `058db02`, `154d5b7` |
| RC-15 | CHANGED — behaviour | PATCH | `/api/v1/app/branches/{branch_id}` | branches · update | change a branch's members | `BRIEF.md:14` | as planned · `c53890c`, `154d5b7` |

## Before → after

| # | Route | What changes | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| RC-3 | a lead's change | output, behaviour | `lead_open_exists` text with the lead's inner id; a member's join left `updated_at` unchanged | the number only, `details.lead_id` and `details.lead_number`; a join bumps `updated_at`, so a stale `expected_updated_at` is a `409` | LT6, LT19 |
| RC-4 | a lead's claim | output | `lead_held` text with an ISO time in UTC, no holder | the holder's name in the text; `details.held_until`, `holder_membership_id`, `holder_name` | LT19 |
| RC-5 | a new task | validation | any active member with `task:read`, any branch | also reads the task's branch | LT9 |
| RC-6 | a task given on | validation, behaviour | no branch check; a closed lead's task given on | the owner check; `409 lead_closed` | LT9, LT18 |
| RC-7 | a task's answer | behaviour | "Claim it" wrote the owner and hold itself, past a colleague's hold and a closed lead; no timeline line | the lead's claim first (`409 lead_held`, `409 lead_closed`, `403`), then the close; a person's `done` writes a line | LT17, LT25 |
| RC-8 | a task brought back | behaviour | back to its old owner, whoever they are now | to its role's list when the owner cannot open it | LT15 |
| RC-9 | people search | input | every contact, the website dropped the ones it could not open | `is_openable=true` returns only the ones the caller may open | LT22 |
| RC-10 | a person's timeline | output | nothing about tasks | a line when a person closes a task as done, for task readers only | LT25 |
| RC-11 – RC-15 | a member's roles, pause, branches; a role's rights; a branch's members | behaviour | the member's open tasks stayed on their name | the tasks they can no longer open go to their role's list; the clinic owner is told | LT11 – LT13 |
