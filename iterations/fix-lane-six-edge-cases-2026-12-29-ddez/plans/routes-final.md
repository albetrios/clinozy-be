# Clinozy API — final routes, sub-domain by sub-domain (fix-lane-six-edge-cases-2026-12-29-ddez)

**Route review final — 2026-12-29.** Every sub-domain is confirmed ([LS21](decisions.md)); the frontend may kick off on these routes.

Started from `main` at `b69cf72` on branch `fix/lane-six-edge-cases`. Shaped by
[`routes-final-template.md`](../../../docs/design-workflow/process/routes-final-template.md). Paths are under `/api/v1/app`.

## Sub-domains (in build order)

| # | Sub-domain | Folder (`src/domains/app/sub-domains/…`) | Routes | Builds on | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Tasks | `tasks/` | 0 new, 3 changed | check-ins, treatments | **final (rev 1, confirmed 2026-12-29)** |
| 2 | Patients — reviews, check-ins | `patients/` | 0 new, 5 changed | tasks | **final (rev 1, confirmed 2026-12-29)** |
| 3 | Appointments | `appointments/` | 0 new, 6 changed | members | **final (rev 1, confirmed 2026-12-29)** |

App total: **0 routes added, 0 removed**; one answer field and one closed reason added; no permission changes.

---

## 1. Tasks — final (rev 1, confirmed 2026-12-29)

### 1.1 Decisions

LS4–LS6 in [decisions.md](decisions.md).

### 1.2 Open questions

None.

### 1.3 Tables and relations

None changed.

### 1.4 Permissions

Unchanged. A clinical reason needs any one of `patient:clinical_record:read`, `patient:update`, `patient_prescription:read` —
for an aftercare call also `patient_treatment:read`.

### 1.5 Common to every route

As today: Bearer, `200` with `{ data, meta }`.

### 1.6 Objects returned

A task gains `is_why_hidden` (boolean): `why` is null because the caller may not read it.

### 1.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | GET | `/tasks` | List **(changed: the reason, `q`)** | `task:read` | — |
| 2 | GET | `/tasks/{task_id}` | One **(changed: the reason)** | `task:read` | — |
| 3 | GET | `/tasks/exports` | CSV **(changed: the reason, `q`)** | `task:export` | — |

### 1.8 Request details

`q` matches the title, the person's name and the reasons the caller may read.

### 1.9 Errors

As today.

### 1.10 Rules worth knowing

- The writes' answers hide the same.

---

## 2. Patients — reviews, check-ins — final (rev 1, confirmed 2026-12-29)

### 2.1 Decisions

LS7, LS8 in [decisions.md](decisions.md).

### 2.2 Open questions

None.

### 2.3 Tables and relations

None changed.

### 2.4 Permissions

Unchanged.

### 2.5 Common to every route

As today.

### 2.6 Objects returned

Unchanged.

### 2.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | PATCH | `/patients/{patient_id}/reviews/{patient_review_id}` | Correct **(changed: its call-back)** | as today | as today |
| 2 | POST | `/patients/{patient_id}/reviews/{patient_review_id}/restore` | Undo a delete **(changed: its call-back)** | as today | as today |
| 3 | PATCH | `/patients/{patient_id}/check-ins/{patient_check_in_id}` | Correct **(changed: its call-back)** | as today | as today |
| 4 | POST | `/patients/{patient_id}/check-ins/{patient_check_in_id}/restore` | Undo a delete **(changed: its call-back)** | as today | as today |
| 5 | POST | `/patients/{patient_id}/restore` | Undo a delete **(changed: the patient's call-backs)** | as today | as today |

### 2.8 Request details

Unchanged.

### 2.9 Errors

As today.

### 2.10 Rules worth knowing

- A call-back is needed while its record is live, low (`worse`, score ≤ 4, rating ≤ 3) and has no action.

---

## 3. Appointments — final (rev 1, confirmed 2026-12-29)

### 3.1 Decisions

LS9, LS12–LS18 in [decisions.md](decisions.md).

### 3.2 Open questions

None.

### 3.3 Tables and relations

DB-1, DB-2 in [db-changes.md](db-changes.md) — neither is in an answer.

### 3.4 Permissions

Unchanged.

### 3.5 Common to every route

As today.

### 3.6 Objects returned

The slots' `closed_reason` may be `doctor_inactive`.

### 3.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | POST | `/appointments` | Book **(changed: an active doctor and therapist)** | `appointment:create` | as today |
| 2 | PATCH | `/appointments/{appointment_id}` | Change or move **(changed: as 1; a moved walk-in)** | `appointment:update` | as today |
| 3 | POST | `/appointments/{appointment_id}/copy` | Book again **(changed: as 1)** | `appointment:create` | as today |
| 4 | POST | `/appointments/{appointment_id}/reinstate` | Bring back a cancel **(changed: an active doctor)** | `appointment:update` | as today |
| 5 | GET | `/appointments/slots` | Free times **(changed: `doctor_inactive`)** | `appointment:read` | — |
| 6 | POST | `/appointments/{appointment_id}/undo-check-in` | Undo a check-in **(changed: the status)** | `appointment:update` | as today |

### 3.8 Request details

Unchanged.

### 3.9 Errors

| Route | Status | When |
| --- | --- | --- |
| 1, 2, 3, 4 | 400 `doctor_membership_id` | the doctor is suspended, has not joined yet or has left |
| 1, 2, 3 | 400 `therapist_membership_id` | the therapist named is |

### 3.10 Rules worth knowing

- A change that does not move the visit saves with any doctor.
- A walk-in is checked too: someone suspended sees nobody today either.
