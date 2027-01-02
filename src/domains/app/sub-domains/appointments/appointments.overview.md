`src/domains/app/sub-domains/appointments/`

# Appointment

Parent: [app](../../app.overview.md)

## Purpose

One booking of a contact with a doctor, at a branch, in a room or on a machine — and, once they
arrive, its stage across the clinic floor (launch ROUTE #132 — routes-final §6). **The visit is not a
table of its own** (A10): the floor stage, its times and pause are columns of `app.appointments`,
set only while checked in; the visit's start is `checked_in_at`, its end `completed_at`. One folder,
no nested sub-domains (`visits/` went).

## Layout

| File | Role |
| --- | --- |
| `appointments.schema.ts` | `app.appointments` — the generated `time_range`, the CHECKs (status stamps, the floor stage only while checked in), indexes, RLS; the three `EXCLUDE` constraints live in the baseline migration only |
| `appointments.constants.ts` | types, statuses (slot-holding, movable), floor stages in order, cancel reasons, the length rules, the constraint → resource map |
| `appointments.{dto,validator,serializer,types}.ts` | request shapes (a booking or a walk-in; the copy's internal create), the list's `q` and inclusive day range, the response (`end_time`, the contact summary; the one read's `has_prescription_to_fill`) |
| `appointments.rules.ts` | the slot rules (past, closed day, branch hours, doctor's days and hours), a room or machine of the same branch, the service label from the offering, walk-ins, moves, the lifecycle's own checks, the check-in conversion, the lead that follows the bookings (L11), the team on the contact, the `slots` and `daily-counts` reads |
| `appointments.repository.ts` | the shared app record layers on this table: sorts (`appointment_date`, `visit_stage_changed_at`, `created_at`), the `search` filter, a contact's last and next visit, the busy spans, the in-use read |
| `appointments.service.ts` / `.controller.ts` / `.routes.ts` | routes 1–20 below: the transitions, the `slot_taken` mapping, copy through the create path |

## Routes

| Route | Gate |
| --- | --- |
| `GET /app/appointments` (and the floor: `status=checked_in`) | `appointment:read` |
| `GET /app/appointments/exports` | `appointment:export` (+ `appointment:read`) |
| `GET /app/appointments/slots` | `appointment:read` |
| `GET /app/appointments/daily-counts` | `appointment:read` |
| `POST /app/appointments` (a booking or a walk-in) | `appointment:create` |
| `GET /app/appointments/{appointment_id}` | `appointment:read` |
| `PATCH /app/appointments/{appointment_id}` | `appointment:update` |
| `DELETE /app/appointments/{appointment_id}` | `appointment:delete` |
| `POST /app/appointments/{appointment_id}/restore` | `appointment:delete` |
| `POST …/confirm`, `…/check-in`, `…/complete`, `…/no-show`, `…/cancel`, `…/reinstate`, `…/undo-check-in` | `appointment:update` |
| `POST …/copy` | `appointment:create` |
| `POST …/stage`, `…/pause`, `…/resume` | `appointment:update` |

## Key invariants

- **No double booking — the database's (A3):** `excl_appointments_doctor_time`, `_room_time` and
  `_machine_time` (`btree_gist` over the generated `time_range`) on live scheduled, confirmed,
  checked-in and completed bookings, walk-ins exempt; a clash is a 409 `slot_taken` naming the
  resource — on create, move, reinstate, copy and restore.
- **The slot rules (6.9):** a past start, a closed day (`branch_inactive`, `closed_day`, `holiday`,
  `doctor_off` — the doctor's days and hours, A4) and a time outside the branch's hours are 409s.
- **An active doctor (fix-lane-six-edge-cases):** a booking, a walk-in, a move, a copy and a reinstate
  with a doctor who is suspended, has not joined or has left are a 400 on `doctor_membership_id`, and
  the slots read answers `is_open: false`, `doctor_inactive`; a therapist is checked when a write names
  one, and a copy leaves out one who is not active. A visit already booked with them stays: a note saves, it can be checked in or cancelled.
- **No coming visit at a closed branch (fix-lane-seven-edge-cases LS5, LS9):** a branch with visits
  still to come does not close (`countComingAtBranch`), and every write that leaves one there — a
  create, a move, a reinstate, a copy, a restore, an undone check-in — holds the branch row
  `FOR SHARE` until it commits, so a close and a booking wait for each other. The slots read holds
  nothing. A branch-team save holds its members `FOR NO KEY UPDATE`, then the branch (iteration 21,
  S1d): the visit's foreign key on its doctor or therapist (`FOR KEY SHARE`) never waits for that
  hold, so a booking that already holds the branch and a team save never wait for each other in a
  circle (40P01).
- **The slots read leaves out only the booking being moved (6.8 #3):** `GET /app/appointments/slots`
  drops every start that overlaps a slot-holding booking of the named doctor, room or machine;
  `exclude_appointment_id` (Edit, Reschedule) leaves that one booking out of the busy spans
  (`findBusySpans`), so its own start and the starts overlapping only it are offered, while every
  other booking still blocks. The id must be a live booking of the organization (else a 400 on
  the field — another clinic's id answers as an unknown one) in a branch the caller can see (else
  a 404 `Appointment`, as its own read answers). The read only offers; the save still runs the
  slot rules and the exclusion constraints.
- **The lifecycle (A5):** `scheduled` → `confirmed` · `checked_in` · `cancelled` · `no_show`;
  `confirmed` → `checked_in` · `cancelled` · `no_show`; `checked_in` → `completed`; a move —
  another day, start or branch, even at the same hour (LS17) — returns a confirmed booking to
  `scheduled`, counts in `move_count`, stamps `slot_set_at` and, when the slot changed, `rescheduled_from`;
  its open tasks go to the new branch with it; another doctor, room, machine or
  length does not; `checked_in_at` / `completed_at` set exactly with their status. A
  check-in keeps the status it came from in `status_before_check_in`, and undo-check-in puts it back
  (null, from the release before the column: `scheduled`; a walk-in: `confirmed`) and stamps
  `check_in_undone_at`.
- **A moved walk-in is a planned booking:** a move turns `is_walk_in` off, so the busy
  spans and the exclusion constraints hold its time.
- **When it took its time (`slot_set_at`):** a booking, a move, a reinstate and a restore of a
  scheduled visit stamp it; the
  `confirm`, `arrive` and `rebook` tasks count from it, so any other edit opens no finished one again.
- **The booking's messages (D34, D78):** the rules run queues the confirm request (WC-5,
  `confirm_requested`) and the day-before reminder (WC-6, `reminder_queued` → `reminder_sent`, or
  `failed`) when the clinic's WhatsApp is connected; a move, a reinstate and a restore of a
  scheduled visit start them over (`not_sent`, `is_confirmed_by_reply` false — bug 104); a confirmed
  one restored keeps its confirmation, and a day-before reminder its delete stopped (`reminder_queued`,
  no reminder of its current slot left but the stopped one) goes back to `not_sent`, so the next run queues it again; a move, a cancel, a no-show, a reinstate or a delete
  stops the one still waiting (WC-7); a "Yes" on WhatsApp confirms the next asked booking (WC-8,
  `is_confirmed_by_reply`). A booking, a move, a status change (a confirm, a check-in, a cancel, a
  reinstate — D81 T7, WC-48), a delete and a restore ask for the rules run after the commit, so the booking's
  task opens or closes at once.
- **The floor (A10, A11):** the stage exists only while checked in, moves forward only; pause and
  resume toggle `visit_paused_at`; undo check-in only while `waiting`.
- **Check-in converts (A14, D2):** the contact's open lead moves to `clinic_visited` (a `system`
  line "Moved to Clinic visited at check-in"); with no open lead, the person's latest live lead closed
  as `lost` or `not_interested` within `LEAD_WIN_BACK_DAYS` (90) is won back to `clinic_visited`
  ("Won back: moved to Clinic visited at check-in" — `LeadsRepository.winBack`; never `invalid`,
  nobody notified). A contact without a patient file gets one linked to that lead; an existing file
  keeps its link (D15). All in the check-in's transaction — a walk-in's create included.
- **A walk-in keeps the other bookings (D3):** a walk-in after a cancel converts like any check-in;
  a later booking of the person stays as it is (the app shows a heads-up).
- **The lead follows the bookings (L11):** after every write the contact's open lead is
  `appointment_scheduled` while a scheduled or confirmed booking is still to happen, and back in
  `follow_up` (dated now) once the last one is cancelled, marked no-show or removed — a `system`
  line in its stream when it moves (`LeadsRepository.followBookings`). A move (a reschedule) keeps
  the booking, so the lead stays; a check-in still ends it in `clinic_visited`.
- **A prescription to fill (VC20, bug 189):** the one-appointment read answers
  `has_prescription_to_fill` — true when the visit is in progress (`checked_in`) and a live,
  approved prescription of it (its patient file live) is not yet filled by a live medical sale (`PatientPrescriptionsRepository.hasPrescriptionToFill`,
  the pharmacy queue's rule). Only a visit in progress says it: any other status answers false
  without asking, so Front desk learns no more than Today's Pharmacy stage shows. A yes or no
  only, so `appointment:read` is enough (Front desk takes the payment without
  `patient_prescription:read`): the checkout moves a paid visit to Pharmacy, else completes it. Only that read asks — the list, the writes and the copy keep their shape.
- **The contact (A1, CT7, CT11):** `ON DELETE RESTRICT` and a live booking blocks the contact's
  delete; the doctor and therapist handle the contact.
- **Tenant isolation:** ENABLE + FORCE RLS on the organization GUC with the retention-cleanup arm;
  branch visibility is the service's (D9) — a closed branch's visits stay visible to who works
  there, who may cancel them or move them to an open branch (LS7, LS8); the list's
  `meta.covers_every_branch` says whether it is over every branch, closed ones too (PF20).
