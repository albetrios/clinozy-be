# Clinozy API — final routes, sub-domain by sub-domain (fix-leads-tasks-and-search-2027-01-01-fjry)

**Route review final — 2027-01-01.** Every sub-domain is confirmed ([LT26](decisions.md)); the frontend may kick off on these routes.

Started from `main` at `ebd8514` on branch `fix/leads-tasks-and-search`. Shaped by
[`routes-final-template.md`](../../../docs/design-workflow/process/routes-final-template.md).

## Sub-domains (in build order)

| # | Sub-domain | Folder (`src/domains/…`) | Routes | Builds on | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Tasks | `app/sub-domains/tasks/` | 0 new, 4 changed | membership, branches, check-ins, reviews | **final (rev 1, confirmed 2027-01-01)** |
| 2 | Leads | `app/sub-domains/leads/` | 2 new, 2 changed | 1, membership | **final (rev 1, confirmed 2027-01-01)** |
| 3 | Contacts | `app/sub-domains/contacts/` | 0 new, 2 changed | 1, 2 | **final (rev 1, confirmed 2027-01-01)** |
| 4 | Membership | `tenancy/sub-domains/membership/`, roles, `app/sub-domains/branches/` | 0 new, 5 changed | 1 | **final (rev 1, confirmed 2027-01-01)** |

App total: **2 routes added, 0 removed, 13 changed**; one optional field added to the error body (`details`); no table,
no permission code added.

## Common to every route — the error body

An error may carry `details`, an object of plain values beside `code`, `reason` and `detail` ([LT19, LT20](decisions.md)).
It is additive: a caller that reads only `detail` is unchanged. Today only `lead_held` and `lead_open_exists` set it
(2.5). `docs/reference/api/response-codes.md` says so.

---

## 1. Tasks — final (rev 1, confirmed 2027-01-01)

### 1.1 Decisions

LT9 – LT16, LT17, LT18, LT24, LT25 in [decisions.md](decisions.md).

### 1.2 Open questions

None blocking.

### 1.3 Tables and relations

Unchanged. A release writes a `task_owner_changes` row for each task it moves (see [db-changes](db-changes.md)).

### 1.4 Permissions

Unchanged: `task:create`, `task:update`, `task:delete`. An owner is an active member who holds `task:read` and reads the
task's branch (LT9).

### 1.5 Routes

| # | Method | Path | Change |
| --- | --- | --- | --- |
| 1 | POST | `/app/tasks` | the owner check of LT9, branch included: `400` on `owner_membership_id` for someone who cannot open the task |
| 2 | POST | `/app/tasks/{task_id}/reassign` | the same owner check; a lead's task whose lead is closed is `409 lead_closed` (LT18) |
| 3 | POST | `/app/tasks/{task_id}/resolve` | a claim task's answer runs the lead's own claim first: `409 lead_held` (with `details`), `409 lead_closed`, `403` without `lead:update`; the task closes only after a good claim (LT17). A person's `done` writes a line on the person's timeline (LT25). `record_saved`'s words name every answer whose record step wrote (LT24); its behaviour is unchanged |
| 4 | POST | `/app/tasks/{task_id}/restore` | a task whose owner can no longer open it comes back to its role's list, with no owner (LT15) |

### 1.6 Rules worth knowing

- The call-backs of a bad check-in, a 1-star review and an "Unhappy" answer go to the visit's doctor only while that doctor
  passes the owner check; otherwise to the Doctor list, urgent, the same due time (LT10).
- Each task-rules run moves an open task whose owner fails the owner check to its role's list (LT14).

---

## 2. Leads — final (rev 1, confirmed 2027-01-01)

### 2.1 Decisions

LT5 – LT8, LT17 – LT21 in [decisions.md](decisions.md).

### 2.2 Open questions

None.

### 2.3 Tables and relations

Unchanged. A member who joins an open lead bumps `leads.updated_at` (LT6).

### 2.4 Permissions

Unchanged: `lead:update` for the two new routes, as for the PATCH that sets the team today.

### 2.5 Routes

| # | Method | Path | Idem | Change |
| --- | --- | --- | --- | --- |
| 5 | POST | `/app/leads/{lead_id}/involved-members` | req | **NEW** — adds one person: body `membership_id*`; `200` with the lead. Already listed: `200`, nothing changes. `400` on `membership_id` for the owner or a member who is not active or cannot read the lead's branch; `409 lead_team_full` on the eleventh |
| 6 | DELETE | `/app/leads/{lead_id}/involved-members/{membership_id}` | — | **NEW** — removes one person: `204`; not listed: `204`, nothing changes |
| 7 | PATCH | `/app/leads/{lead_id}` | — | `409 lead_open_exists` carries `details.lead_id` and `details.lead_number`; its text names the lead by its number only. `expected_updated_at` now sees a member's join (LT6). A status `follow_up` on a person with a live visit is set to Booked, as today (LT21) |
| 8 | POST | `/app/leads/{lead_id}/claim` | req | `409 lead_held` carries `details.held_until`, `details.holder_membership_id`, `details.holder_name`; its text names the holder and no ISO time |

### 2.6 Rules worth knowing

- The task's claim and the lead's claim are one function: the same guards and the same team (LT17).
- The owner is never also involved; at most ten involved; a replaced owner stays involved.

---

## 3. Contacts — final (rev 1, confirmed 2027-01-01)

### 3.1 Decisions

LT22, LT25 in [decisions.md](decisions.md).

### 3.2 Open questions

None.

### 3.3 Tables and relations

Unchanged.

### 3.4 Permissions

Unchanged: `contact:read`; a task line in a contact's stream needs `task:read` as well.

### 3.5 Routes

| # | Method | Path | Change |
| --- | --- | --- | --- |
| 9 | GET | `/app/contacts` | optional `is_openable=true`: only people the caller may open — a patient file, or a lead for a holder of `lead:read`; the order (best match first) and `has_more` as today |
| 10 | GET | `/app/contacts/{contact_id}/activities` | a `system` entry for a task a person closed as done (`group=tasks`), shown only to a holder of `task:read` |

---

## 4. Membership — final (rev 1, confirmed 2027-01-01)

### 4.1 Decisions

LT11 – LT13 in [decisions.md](decisions.md).

### 4.2 Open questions

None blocking.

### 4.3 Tables and relations

Unchanged.

### 4.4 Permissions

Unchanged.

### 4.5 Routes

| # | Method | Path | Change |
| --- | --- | --- | --- |
| 11 | PATCH | `/tenancy/organization/memberships/{membership_id}` | a change of `role_ids`, `status` or `branch_ids` moves the open tasks the member can no longer open to their role's list |
| 12 | PATCH | `/tenancy/organization/roles/{role_id}/permissions` | taking `task:read` from a role moves its members' open tasks, unless another of their roles sees tasks |
| 13 | PUT | `/tenancy/organization/roles/{role_id}/permissions` | as 12 |
| 14 | PUT | `/app/branches/{branch_id}/members` | a member taken off a branch loses only that branch's open tasks |
| 15 | PATCH | `/app/branches/{branch_id}` | as 14, for a change of the branch's members |

A pause to fit the seat limit moves tasks the same way. Bodies and answers are unchanged.
