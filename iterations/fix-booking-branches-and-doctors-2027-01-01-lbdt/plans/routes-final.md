# Clinozy API — final routes, sub-domain by sub-domain (fix-booking-branches-and-doctors-2027-01-01-lbdt)

**Route review final — 2027-01-01.** Every sub-domain is confirmed ([BB13](decisions.md)); the frontend may kick off on these routes.

Started from `main` at `ebd8514` on branch `fix/booking-branches-and-doctors`. Shaped by
[`routes-final-template.md`](../../../docs/design-workflow/process/routes-final-template.md). Paths are under `/api/v1`.

## Sub-domains (in build order)

| # | Sub-domain | Folder (`src/domains/…`) | Routes | Builds on | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Branches | `app/sub-domains/branches/` | 0 new, 2 changed (as built: + `PATCH /app/branches/{branch_id}`) | — | **final (rev 1, confirmed 2027-01-01)** |
| 2 | Appointments | `app/sub-domains/appointments/` | 0 new, 3 changed | — | **final (rev 1, confirmed 2027-01-01)** |
| 3 | Branch members | `app/sub-domains/branches/branch-members/` | 0 new, 1 changed | — | **final (rev 1, confirmed 2027-01-01)** |
| 4 | Memberships (as built, not planned) | `tenancy/sub-domains/membership/` | 0 new, 2 changed | 3 | **as built — see [AS-BUILT](../AS-BUILT.md) row 3** |

Total: **0 routes added, 0 removed**; no table or column; no permission changes; no background work. The bill routes
(`app/sub-domains/billing/invoices/`) keep their behaviour and move to the shared offering helper of section 2.

---

## 1. Branches — final (rev 1, confirmed 2027-01-01)

### 1.1 Decisions

BB8 in [decisions.md](decisions.md).

### 1.2 Open questions

None.

### 1.3 Tables and relations

Unchanged: `app.branches.default_doctor_membership_id`, `default_therapist_membership_id`, `default_front_desk_membership_id`,
`default_pharmacist_membership_id` already exist.

### 1.4 Permissions

Unchanged.

### 1.5 Common to every route

As today: Bearer, `200` with `{ data, meta }`.

### 1.6 Objects returned

A branch of `GET /app/branches/my` adds the four `default_*_membership_id` (the membership's public id), each null when unset
or when that member is not active (suspended, not joined yet, left).

### 1.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | GET | `/app/branches/my` | The caller's open branches **(changed: default people)** | as today | — |
| 2 | PATCH | `/app/branches/{branch_id}` | Change a branch **(as built: `meta.removed_members` when `membership_ids` is sent, as section 3)** | as today | — |

### 1.8 Request details

Unchanged.

### 1.9 Errors

As today.

### 1.10 Rules worth knowing

- Only ids are answered; names come from the team list the caller may already read.

### 1.11 Code changes

| # | Change |
| --- | --- |
| BC1 | `branches.repository.ts`, `branches.serializer.ts`, `branches.routes.ts`: the four ids, active members only |
| BC1a | As built: `branches.service.ts`, `branches.controller.ts`, `branches.routes.ts` — a branch change that sends `membership_ids` answers `meta.removed_members` as section 3 (the website's branch editor saves the team there) |

### 1.12 Nested sub-domains

Branch members — section 3.

## 2. Appointments — final (rev 1, confirmed 2027-01-01)

### 2.1 Decisions

BB3, BB4, BB5, BB7 in [decisions.md](decisions.md).

### 2.2 Open questions

None.

### 2.3 Tables and relations

Unchanged. Reads `app.branch_members` (who works where) and the offering's branches.

### 2.4 Permissions

Unchanged. A member whose role holds `branch:read` (Owner, Admin) counts as working at every branch.

### 2.5 Common to every route

As today: Bearer, `200` with `{ data, meta }`.

### 2.6 Objects returned

A closed day of `GET /app/appointments/slots` may answer `closed_reason: doctor_not_at_branch`.

### 2.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | POST | `/app/appointments` | Book, or start a walk-in **(changed: offering and doctor checks)** | as today | as today |
| 2 | PATCH | `/app/appointments/{appointment_id}` | Change **(changed: the same checks; plain words after check-in)** | as today | as today |
| 3 | GET | `/app/appointments/slots` | Free times **(changed: `doctor_not_at_branch`)** | as today | — |

### 2.8 Request details

Unchanged fields. On create the offering (`offering_id`) must be active and sold at `branch_id`; on change only when
`offering_id` or `branch_id` changes. `doctor_membership_id` must work at the visit's branch, or read every branch.

### 2.9 Errors

- `400` on `offering_id`: not active, or not sold at this branch — a plain sentence.
- `400` on `doctor_membership_id`: does not work at this branch — a plain sentence naming neither id nor code word.
- `409 slot_closed`: unchanged code; one plain sentence per reason, and a new one for a visit that ends outside the doctor's
  hours, naming them.
- `409 appointment_not_movable`: unchanged code; a plain sentence per status (checked in, completed, …).

### 2.10 Rules worth knowing

- No time, doctor or length change after check-in (launch routes-final 6.9).
- Old visits are never rewritten; a visit whose offering was switched off later can still be moved.
- The offering check is one helper shared with the bill lines, so the two cannot differ.
- A doctor is never booked twice; the checks run inside the same save as the booking.

### 2.11 Code changes

| # | Change |
| --- | --- |
| BC2 | `appointments.rules.ts`, `appointments.routes.ts`: the offering and doctor checks, the new closed reason |
| BC3 | `offerings/offerings.sale.ts` (new; as built — the plan named it `offerings-sale.util.ts`): active and sold at the branch; `billing/invoices/invoices.lines.ts` uses it |
| BC4 | Whether a member works at a branch — as built, the existing `tasks/tasks.repository.ts` `membershipReadsBranch` (now with `FOR SHARE`), reused rather than a new branch-members read |
| BC5 | `src/shared/locales/en/errors.json`, `es/errors.json`: the plain sentences |

### 2.12 Nested sub-domains

None.

## 3. Branch members — final (rev 1, confirmed 2027-01-01)

### 3.1 Decisions

BB6 in [decisions.md](decisions.md).

### 3.2 Open questions

None.

### 3.3 Tables and relations

Unchanged.

### 3.4 Permissions

Unchanged.

### 3.5 Common to every route

As today: Bearer, `200` with `{ data, meta }`.

### 3.6 Objects returned

The answer adds `meta.removed_members`: `[{ membership_id, upcoming_appointments }]`, one per member this save took off the branch
(their scheduled or confirmed visits there from the organization's today on); empty when no one was removed. As built.

### 3.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | PUT | `/app/branches/{branch_id}/members` | Set who works here **(changed: upcoming appointments per removed member)** | as today | — |

### 3.8 Request details

Unchanged.

### 3.9 Errors

As today: taking a member off is never refused for their visits.

### 3.10 Rules worth knowing

- No visit changes; the desk still reads them.
- Upcoming means not yet started and not cancelled, completed or marked no-show.
- One lock order with bookings: the team → the branch rows (in id order) → the members, so a booking and a team save never
  deadlock (as built).

### 3.11 Code changes

| # | Change |
| --- | --- |
| BC6 | `branch-members.service.ts`, `branch-members.controller.ts`, `branch-members.routes.ts`, `appointments/appointments.repository.ts`: the count |

### 3.12 Nested sub-domains

None.

## 4. Memberships — as built, not planned

The member add and edit also set the branches a member works at (`branch_ids`), so they take a member off a branch too; they answer
the same count, per branch.

### 4.6 Objects returned

`meta.removed_branches`: `[{ branch_id, upcoming_appointments }]`; empty when `branch_ids` was not sent or no branch was left. No
visit changes.

### 4.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | POST | `/tenancy/organization/memberships` | Add a member **(as built: `meta.removed_branches` when a revived member was taken off a branch)** | as today | as today |
| 2 | PATCH | `/tenancy/organization/memberships/{membership_id}` | Change a member **(as built: `meta.removed_branches` per branch this save took them off)** | as today | — |
