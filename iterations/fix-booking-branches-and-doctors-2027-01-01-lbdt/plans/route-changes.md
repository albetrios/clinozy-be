# fix-booking-branches-and-doctors-2027-01-01-lbdt — route changes

Iteration `fix-booking-branches-and-doctors-2027-01-01-lbdt` · MODE initial (Baseline `none`, [BB1](decisions.md)) · Intake mode `brief` ·
Intake hash `553e2da00b1f` · 2027-01-01.

| Area | NEW | CHANGED | REMOVED |
| --- | --- | --- | --- |
| Appointments | 0 | 3 | 0 |
| Branches | 0 | 3 | 0 |
| Billing | 0 | 0 | 0 |
| Memberships (as built) | 0 | 2 | 0 |

| # | Change | Method | Path | Access | Operation | Source | Built |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RC-1 | CHANGED — refuses an offering not active or not sold at the branch, and a doctor who does not work there (`400`, plain words); a closed time names its reason in words | POST | `/api/v1/app/appointments` | appointment · create | bugs 198, 202, 118 | `BRIEF.md:10`, `BRIEF.md:13`, `BRIEF.md:16` | as proposed; also a `400` on `therapist_membership_id`; each closed reason its own sentence — [AS-BUILT #2](../AS-BUILT.md) |
| RC-2 | CHANGED — the same checks, the offering's only when the offering or the branch changes; the refusal after check-in says the status in plain words | PATCH | `/api/v1/app/appointments/{appointment_id}` | appointment · update | bugs 156, 198, 202, 118 | `BRIEF.md:10` – `BRIEF.md:16` | as proposed; also the therapist, and the same checks on reinstate, restore and copy (their descriptions updated) — [AS-BUILT #2](../AS-BUILT.md) |
| RC-3 | CHANGED — `closed_reason` may be `doctor_not_at_branch` | GET | `/api/v1/app/appointments/slots` | appointment · read | bug 202 | `BRIEF.md:16` | as proposed — [AS-BUILT #2](../AS-BUILT.md) |
| RC-4 | CHANGED — each branch answers `default_doctor_membership_id`, `default_therapist_membership_id`, `default_front_desk_membership_id`, `default_pharmacist_membership_id` | GET | `/api/v1/app/branches/my` | organization · read | bug 199 | `BRIEF.md:14` | as proposed — [AS-BUILT #1](../AS-BUILT.md) |
| RC-5 | CHANGED — answers the upcoming appointments per removed member at that branch | PUT | `/api/v1/app/branches/{branch_id}/members` | branch · update | bug 202 | `BRIEF.md:16` | `meta.removed_members` `[{ membership_id, upcoming_appointments }]` — [AS-BUILT #3](../AS-BUILT.md) |
| RC-6 | CHANGED (as built, not planned) — when `membership_ids` is sent, `meta.removed_members` as RC-5: the website's branch editor saves the team here | PATCH | `/api/v1/app/branches/{branch_id}` | branch · update | bug 202 | [AS-BUILT #3](../AS-BUILT.md) | built |
| RC-7 | CHANGED (as built, not planned) — `meta.removed_branches` `[{ branch_id, upcoming_appointments }]` when a revived member was taken off a branch | POST | `/api/v1/tenancy/organization/memberships` | membership · create | bug 202 | [AS-BUILT #3](../AS-BUILT.md) | built |
| RC-8 | CHANGED (as built, not planned) — `meta.removed_branches` per branch the edit's `branch_ids` took the member off | PATCH | `/api/v1/tenancy/organization/memberships/{membership_id}` | membership · update | bug 202 | [AS-BUILT #3](../AS-BUILT.md) | built |

`POST /api/v1/app/invoices` and the other bill routes are unchanged: they only move to the shared offering helper ([BB5](decisions.md)).

## Before → after

| # | Route | What changes | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| RC-1 | appointment create | validation, errors | any offering and any doctor at any branch; `No bookings on this day (doctor_off)` | active and sold here; a doctor who works here or reads every branch; one plain sentence per reason | BB4, BB5, BB7 |
| RC-2 | appointment update | validation, errors | the same; `A checked_in appointment cannot be moved` | the same checks, the offering's only on a change of it or of the branch; plain words per status | BB3, BB5 |
| RC-3 | slots | output | a doctor of another branch has free times | `is_open: false`, `closed_reason: doctor_not_at_branch` | BB4 |
| RC-4 | my branches | output | no default people | the four default ids, null when unset or not active | BB8 |
| RC-5 | branch members | output | the members | also `meta.removed_members` per removed member; nothing is blocked | BB6 |
| RC-6 – RC-8 | branch change, member add and edit | output | no count | `meta.removed_members` / `meta.removed_branches`; nothing is blocked | BB6 (as built) |

Every output change adds; the website of today keeps working. The new `400`s refuse only what was wrong before.
