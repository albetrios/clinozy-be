import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  EXPORT_AUTHED_RATE_LIMIT,
  ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
} from '@/shared/middlewares/rate-limit/rate-limit-presets.constants.js';
import { requireOrganizationPermission } from '@/shared/utils/auth/authorization.util.js';
import { recordDeleteQuerySchema } from '@/shared/utils/validation/record-fields.util.js';
import { APP_PERMISSIONS } from '@/domains/app/app.permissions.js';
import type { AppointmentsService } from './appointments.service.js';
import { createAppointmentsController } from './appointments.controller.js';
import {
  CreateAppointmentDto,
  UpdateAppointmentDto,
  appointmentsIdParamsDto,
  cancelAppointmentDto,
  copyAppointmentDto,
  dailyCountsAppointmentsQueryDto,
  listAppointmentsQueryDto,
  slotsAppointmentsQueryDto,
  stageAppointmentDto,
} from './appointments.dto.js';

/** Registers the `appointments` routes (prefix `/api/v1/app`, routes-final 6.7 — 20 routes). */
export function appointmentsRoutes(service: AppointmentsService): FastifyPluginAsync {
  const controller = createAppointmentsController(service);

  return async (app) => {
    const zodApplication = app.withTypeProvider<ZodTypeProvider>();
    zodApplication.get(
      '/appointments',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.APPOINTMENT_READ)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'List appointments',
          description:
            "Returns one page of the active organization's appointments, each with its contact's summary (`contact`) and the contact's patient file and open lead (`patient_id`, `lead_id`, A1). `q` searches the service, the contact's names, numbers and contact number (`C-12345`) — every word of it, in any order — and the appointment number (`#2841`) — text needs 3+ characters, a number 4+ digits. Filters: `contact_id`, `branch_id` (one) or `branch_ids` (several, comma-separated — the list form of the branch filter here; Tasks and Payments take a list in `branch_id`), `doctor_membership_id`, `branch_room_id`, `branch_machine_id`, `offering_id`, `type`, `status` and `visit_stage` (comma-separated — any of), `is_walk_in`, `appointment_date_from` / `appointment_date_to` (whole days, both inclusive, A8). The clinic floor is `status=checked_in` (with `visit_stage`, sorted by `visit_stage_changed_at`). Sort `appointment_date` (default: date, then start, ascending — the day view), `visit_stage_changed_at` (longest in a stage first) or `created_at` (newest first). A caller without `branch:read` sees their branches' appointments; `meta.covers_every_branch` says whether the list is over every branch of the clinic, closed ones included — false when the caller sees some branches only, or `branch_id` / `branch_ids` leaves one out, or a filter names no record here; the room and machine filters do not count. Requires appointment:read.",
          tags: ['Appointment'],
          querystring: listAppointmentsQueryDto,
        },
      },
      controller.list,
    );
    zodApplication.get(
      '/appointments/exports',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.APPOINTMENT_EXPORT)],
        ...EXPORT_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'Export appointments',
          description:
            'Returns the appointments the same filters and sort as the list would (every page, up to 5,000 rows; `limit` and `after` ignored) as a CSV file inside the JSON envelope (`file_name` `appointments-YYYY-MM-DD.csv`, `content_type`, `row_count`, `is_truncated`, `content`). Each download is audited (who, the filters, the row count); at most 5 per 5 minutes per member and 2 at a time per clinic, else a 429 with Retry-After (B1-3, D-4). Requires appointment:export (A9) and appointment:read.',
          tags: ['Appointment'],
          querystring: listAppointmentsQueryDto,
        },
      },
      controller.export,
    );
    zodApplication.get(
      '/appointments/slots',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.APPOINTMENT_READ)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'Free slots for a day',
          description:
            "Returns a day's free slots for a booking of `duration_minutes` at `branch_id`, every `step_minutes` (default 15): the branch's hours, working days and holidays, the doctor's working days and hours (A4), and the named doctor's, room's and machine's bookings. `exclude_appointment_id` names the booking being moved (Edit, Reschedule): its own span does not block it, every other booking still does; an id that is no live booking of this organization is a 400 on the field, and a booking in a branch you cannot see is a 404. A closed day answers `is_open: false` with `closed_reason` (`past`, `branch_inactive`, `closed_day`, `holiday`, `doctor_off`, `doctor_inactive` — the doctor is suspended, has not joined yet or has left — or `doctor_not_at_branch` — the doctor does not work at this branch and holds no branch:read) and the holiday's `closed_label`. A branch you cannot see is a 404. Requires appointment:read.",
          tags: ['Appointment'],
          querystring: slotsAppointmentsQueryDto,
        },
      },
      controller.collectionView('slots'),
    );
    zodApplication.get(
      '/appointments/daily-counts',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.APPOINTMENT_READ)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'Daily appointment counts',
          description:
            'Returns one entry per day from `date_from` to `date_to` (both inclusive, up to 62 days — a 400 on `date_to` otherwise): `appointment_date`, `total` and `by_status` (every status, zeros included), within `branch_ids` and for `doctor_membership_id` when named. Requires appointment:read.',
          tags: ['Appointment'],
          querystring: dailyCountsAppointmentsQueryDto,
        },
      },
      controller.collectionView('daily-counts'),
    );
    zodApplication.post(
      '/appointments',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.APPOINTMENT_CREATE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Book an appointment',
          description:
            "Books a contact with a doctor at a branch: `contact_id`, `branch_id` (one of yours unless you hold branch:read), `doctor_membership_id`, `appointment_date`, `start_time`; optional `type`, `offering_id`, `service_label` (defaults to the offering's name — a 400 without either), `therapist_membership_id`, `branch_room_id` / `branch_machine_id` (of the same branch — a 400 otherwise, A2), `duration_minutes` (5–240, a multiple of 5), `reason`, `notes`, `follow_up_at`. A walk-in sends `is_walk_in: true` and no date or start: it is placed at now and checked in at once, exempt from clashes (A6). A doctor or therapist who is not an active member is a 400 on the field; so is a doctor or therapist who does not work at the branch (a walk-in too) — unless a role of theirs holds branch:read (owner, admin), as they see every branch's visits. An `offering_id` that is deleted, switched off or not offered at the branch (its `branch_ids`; none = every branch, O5, O13) is a 400 on `offering_id`, a walk-in too. Refused with a 409: `slot_in_past`; `slot_closed` (the branch inactive, a closed day, a holiday, the doctor off that day or the visit outside their hours — A4; the message says which in plain words, naming the doctor's hours or the holiday); `slot_outside_hours`; `slot_taken` when the doctor, room or machine is booked then (A3). The doctor and therapist handle the contact (CT11); the contact's open lead moves to `appointment_scheduled` (with a line in its activity, L11); a walk-in's check-in converts as route 11 does. Requires appointment:create.",
          tags: ['Appointment'],
          body: CreateAppointmentDto,
        },
      },
      controller.create,
    );
    zodApplication.get<{ Params: { appointment_id: string } }>(
      '/appointments/:appointment_id',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.APPOINTMENT_READ)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'Get appointment',
          description:
            "Returns one appointment with its contact summary, the contact's patient file and open lead, and the floor stage while checked in, and `has_prescription_to_fill` — true when the visit is in progress (checked in) and a live, approved prescription of it is not yet filled by a medical sale; only a visit in progress says it, any other status is false (a yes or no only, no clinical content, so appointment:read is enough; the checkout moves a paid visit to Pharmacy, else completes it). The list does not carry it. An appointment in a branch you cannot see is a 404. Requires appointment:read.",
          tags: ['Appointment'],
          params: appointmentsIdParamsDto,
        },
      },
      controller.get,
    );
    zodApplication.patch<{ Params: { appointment_id: string } }>(
      '/appointments/:appointment_id',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.APPOINTMENT_UPDATE)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'Change or move appointment',
          description:
            "Changes any field of the booking but `contact_id` and `is_walk_in` (at least one; null clears an optional one). A new `offering_id` must be switched on and offered at the visit's branch, and a new branch must offer the offering the visit keeps — a 400 on `offering_id`; an offering switched off since does not stop any other change (a new day, a note). Changing the branch, date, start, length, doctor, room or machine places it again: only a scheduled or confirmed booking (a 409 `appointment_not_movable` whose message says why for the status — a checked-in visit keeps its time, doctor and length, while its reason and notes still save), with an active doctor who works at the branch — or holds branch:read (a 400 on `doctor_membership_id` — send another one); a new therapist, or a new branch with one, must work there too (a 400 on `therapist_membership_id`), the slot rules again (the create's 409s) and a room and machine of its branch (a 400 otherwise — send null to drop the old branch's). A new branch, date or start is a move: it adds one to `move_count`, stamps `rescheduled_from` when the day or the start changed, makes a walk-in a planned booking that holds its time, and returns a confirmed booking to `scheduled` (A5); its open tasks go to a new branch with it — a reschedule, so the contact's lead stays `appointment_scheduled` (L11). Send `expected_updated_at` (the `updated_at` you read) and a save over a newer change is a 409 `record_changed` (D43). Requires appointment:update.",
          tags: ['Appointment'],
          params: appointmentsIdParamsDto,
          body: UpdateAppointmentDto,
        },
      },
      controller.update,
    );
    zodApplication.delete<{ Params: { appointment_id: string } }>(
      '/appointments/:appointment_id',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.APPOINTMENT_DELETE)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'Delete appointment',
          description:
            "Soft-deletes a booking with why: `reason` (mistake, duplicate, not_needed, other) and a `note`, required for other. Its slot is free again; with no other scheduled or confirmed booking left, the contact's `appointment_scheduled` lead goes back to `follow_up`, its follow-up date now (L11). Restorable at any time — a clinical record is never purged (G2-4). Requires appointment:delete.",
          tags: ['Appointment'],
          params: appointmentsIdParamsDto,
          querystring: recordDeleteQuerySchema,
        },
      },
      controller.remove,
    );
    zodApplication.post<{ Params: { appointment_id: string } }>(
      '/appointments/:appointment_id/restore',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.APPOINTMENT_DELETE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Restore appointment',
          description:
            "Undoes a booking's delete. A live booking is a 409 `record_not_deleted`; a slot booked meanwhile is a 409 `slot_taken` (A3); a scheduled or confirmed one still to come at a branch closed since is a 409 `slot_closed`, and one whose doctor or therapist no longer works at its branch a 400 on that field. A scheduled booking comes back with its messages started over (`reminder_status` `not_sent`, `is_confirmed_by_reply` false), so it is asked to confirm again; a confirmed one keeps its confirmation, and a day-before reminder the delete stopped (`reminder_queued`, no reminder of its current slot left but the stopped one) goes back to `not_sent`, so the next rules run queues a new one; a reminder already sent is not sent again. Requires appointment:delete.",
          tags: ['Appointment'],
          params: appointmentsIdParamsDto,
        },
      },
      controller.restore,
    );
    zodApplication.post<{ Params: { appointment_id: string } }>(
      '/appointments/:appointment_id/confirm',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.APPOINTMENT_UPDATE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Confirm appointment',
          description:
            'They said yes: a scheduled booking becomes `confirmed` (a 409 `transition_not_allowed` otherwise, A5). Requires appointment:update.',
          tags: ['Appointment'],
          params: appointmentsIdParamsDto,
        },
      },
      controller.transition('confirm'),
    );
    zodApplication.post<{ Params: { appointment_id: string } }>(
      '/appointments/:appointment_id/check-in',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.APPOINTMENT_UPDATE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Check in',
          description:
            "They arrived: a scheduled or confirmed booking becomes `checked_in` at stage `waiting` (`checked_in_at` — the visit's start); a booking on a later day is a 409 `appointment_not_due`. Check-in converts (A14): the contact's open lead moves to `clinic_visited` (with a line in its activity); with no open lead, their latest lead closed as `lost` or `not_interested` within 90 days is won back to `clinic_visited` (D2). A contact without a patient file gets one, linked to that lead — home branch and usual doctor from the appointment. Any other booking of the person stays as it is. Requires appointment:update.",
          tags: ['Appointment'],
          params: appointmentsIdParamsDto,
        },
      },
      controller.transition('check-in'),
    );
    zodApplication.post<{ Params: { appointment_id: string } }>(
      '/appointments/:appointment_id/complete',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.APPOINTMENT_UPDATE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Complete appointment',
          description:
            'The visit is done: a checked-in booking becomes `completed` (`completed_at`; the floor stage cleared). Requires appointment:update.',
          tags: ['Appointment'],
          params: appointmentsIdParamsDto,
        },
      },
      controller.transition('complete'),
    );
    zodApplication.post<{ Params: { appointment_id: string } }>(
      '/appointments/:appointment_id/no-show',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.APPOINTMENT_UPDATE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Mark no-show',
          description:
            "They did not come: a scheduled or confirmed booking becomes `no_show` and frees its slot; with no other scheduled or confirmed booking left, the contact's `appointment_scheduled` lead goes back to `follow_up`, its follow-up date now (L11). Before its start it is a 409 `appointment_not_due`. Requires appointment:update.",
          tags: ['Appointment'],
          params: appointmentsIdParamsDto,
        },
      },
      controller.transition('no-show'),
    );
    zodApplication.post<{ Params: { appointment_id: string } }>(
      '/appointments/:appointment_id/cancel',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.APPOINTMENT_UPDATE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Cancel appointment',
          description:
            "Cancels a scheduled or confirmed booking with `cancel_reason` (patient_asked, unreachable, doctor_unavailable, resource_unavailable, rescheduling_later, booked_by_mistake, other) and an optional `cancel_note`; its slot is free again. With no other scheduled or confirmed booking left, the contact's `appointment_scheduled` lead goes back to `follow_up`, its follow-up date now, with a line in its activity (L11) — a reschedule is a move (route 7), not a cancel. Requires appointment:update.",
          tags: ['Appointment'],
          params: appointmentsIdParamsDto,
          body: cancelAppointmentDto,
        },
      },
      controller.transition('cancel'),
    );
    zodApplication.post<{ Params: { appointment_id: string } }>(
      '/appointments/:appointment_id/reinstate',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.APPOINTMENT_UPDATE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Reinstate appointment',
          description:
            "Undoes a cancel: the booking is `scheduled` again if its slot is still bookable — the create's 409s (`slot_in_past`, `slot_closed`, `slot_outside_hours`, `slot_taken`, and a 400 on `doctor_membership_id` when the doctor is not active or no longer works at the branch — on `therapist_membership_id` likewise); the contact's open lead moves to `appointment_scheduled` again (L11). Requires appointment:update.",
          tags: ['Appointment'],
          params: appointmentsIdParamsDto,
        },
      },
      controller.transition('reinstate'),
    );
    zodApplication.post<{ Params: { appointment_id: string } }>(
      '/appointments/:appointment_id/undo-check-in',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.APPOINTMENT_UPDATE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Undo check-in',
          description:
            'Undoes a mistaken check-in while the visit is still `waiting` (a 409 `visit_started` after): the booking has the status it had before — `scheduled` or `confirmed`; a walk-in, who came in person, is `confirmed` — not at a branch closed since, a 409 `slot_closed`; the lead stays `clinic_visited` and the patient file stays. Requires appointment:update.',
          tags: ['Appointment'],
          params: appointmentsIdParamsDto,
        },
      },
      controller.transition('undo-check-in'),
    );
    zodApplication.post<{ Params: { appointment_id: string } }>(
      '/appointments/:appointment_id/copy',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.APPOINTMENT_CREATE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Copy appointment',
          description:
            "Books again on another day (`appointment_date`, `start_time`): the booking's contact, branch, people, places, service and length (a therapist who is no longer active, or no longer works at the branch, is left out; a doctor who no longer works there is a 400 on `doctor_membership_id`), through the create path — every slot rule and refusal, including a 400 on `offering_id` when the source's treatment was switched off, deleted or is no longer offered at the branch (O5, O13; the message asks for another treatment for the copy) — with `copied_from_appointment_id` (A7). Works on any live booking; answers the new one. Requires appointment:create.",
          tags: ['Appointment'],
          params: appointmentsIdParamsDto,
          body: copyAppointmentDto,
        },
      },
      controller.copy,
    );
    zodApplication.post<{ Params: { appointment_id: string } }>(
      '/appointments/:appointment_id/stage',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.APPOINTMENT_UPDATE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Move floor stage',
          description:
            'Moves a checked-in visit to a later floor stage (`visit_stage`: waiting, with_doctor, treatment, checkout, pharmacy — skipping allowed, never back; a 409 `transition_not_allowed` otherwise, A11) and stamps `visit_stage_changed_at`. Requires appointment:update.',
          tags: ['Appointment'],
          params: appointmentsIdParamsDto,
          body: stageAppointmentDto,
        },
      },
      controller.transition('stage'),
    );
    zodApplication.post<{ Params: { appointment_id: string } }>(
      '/appointments/:appointment_id/pause',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.APPOINTMENT_UPDATE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Pause visit',
          description:
            'Pauses a running checked-in visit (`visit_paused_at`); a paused one, or a booking not checked in, is a 409 `transition_not_allowed` (A11). Requires appointment:update.',
          tags: ['Appointment'],
          params: appointmentsIdParamsDto,
        },
      },
      controller.transition('pause'),
    );
    zodApplication.post<{ Params: { appointment_id: string } }>(
      '/appointments/:appointment_id/resume',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.APPOINTMENT_UPDATE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Resume visit',
          description:
            'Resumes a paused visit; a running one, or a booking not checked in, is a 409 `transition_not_allowed` (A11). Requires appointment:update.',
          tags: ['Appointment'],
          params: appointmentsIdParamsDto,
        },
      },
      controller.transition('resume'),
    );
  };
}
