import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  EXPORT_AUTHED_RATE_LIMIT,
  ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
} from '@/shared/middlewares/rate-limit/rate-limit-presets.constants.js';
import { requireOrganizationPermission } from '@/shared/utils/auth/authorization.util.js';
import { recordDeleteQuerySchema } from '@/shared/utils/validation/record-fields.util.js';
import { APP_PERMISSIONS } from '@/domains/app/app.permissions.js';
import type { LeadsService } from './leads.service.js';
import { createLeadsController } from './leads.controller.js';
import {
  CreateLeadDto,
  LeadInvolvedMemberDto,
  UpdateLeadDto,
  leadInvolvedMemberParamsDto,
  leadsIdParamsDto,
  listLeadsQueryDto,
} from './leads.dto.js';

/** Registers the `leads` routes (prefix `/api/v1/app`). */
export function leadsRoutes(service: LeadsService): FastifyPluginAsync {
  const controller = createLeadsController(service);

  return async (app) => {
    const zodApplication = app.withTypeProvider<ZodTypeProvider>();
    zodApplication.get(
      '/leads',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.LEAD_READ)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'List leads',
          description:
            "Returns one page of the active organization's leads, each with its contact's summary (`contact`), `last_activity_at` and `is_awaiting_reply` (L1, M3). `q` searches the contact's names, numbers and contact number (`C-12345`) — every word of it, in any order — and the lead number (`#2371`) — text needs 3+ characters, a number 4+ digits (a 400 otherwise). Filters: `status`, `source`, `interests` (comma-separated — any of), `kind`, `contact_id`, the contact's age (`age_from` / `age_to`, whole years, inclusive), `owner_membership_id` (\"Mine\"), `team_membership_id` (owner or involved), `is_awaiting_reply` (\"Unreplied\" = mine + awaiting reply), `ownership` (`open` · `held` · `releasing_today`), `branch_id` (one) or `branch_ids` (several, comma-separated — the list form of the branch filter here; Tasks and Payments take a list in `branch_id`), the follow-up and created ranges. Sort `created_at` (default, newest first), `name`, `status`, `source`, `follow_up_at` or `last_activity_at` — rows without a value come last (L7). A caller without `branch:read` sees their branches' leads and leads with no branch. Requires lead:read.",
          tags: ['Lead'],
          querystring: listLeadsQueryDto,
        },
      },
      controller.list,
    );
    zodApplication.get(
      '/leads/exports',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.LEAD_EXPORT)],
        ...EXPORT_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'Export leads',
          description:
            'Returns the leads the same filters and sort as the list would (every page, up to 5,000 rows; `limit` and `after` ignored) as a CSV file inside the JSON envelope (`file_name` `leads-YYYY-MM-DD.csv`, `content_type`, `row_count`, `is_truncated`, `content` — the lead fields as columns, the contact summary as JSON, lists joined with `|`). Each download is audited (who, the filters, the row count); at most 5 per 5 minutes per member and 2 at a time per clinic, else a 429 with Retry-After (B1-3, D-4). Requires lead:export (L4) and lead:read.',
          tags: ['Lead'],
          querystring: listLeadsQueryDto,
        },
      },
      controller.export,
    );
    zodApplication.post(
      '/leads',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.LEAD_CREATE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Create lead',
          description:
            'Adds a lead for a contact (an owner other than the caller gets one in-app `lead.assigned` notification): `contact_id`, or `contact` — a new contact (the contact create body) written in the same transaction (L1; needs contact:create too — a 403 otherwise). Exactly one of them (a 400 on `contact_id`). The contact may have one open lead (`new`, `contacted`, `follow_up`, `appointment_scheduled`, `no_response`): another is a 409 `lead_open_exists` naming it (L6) — by its number and `error.details` when you may open its branch, else only as open in another branch; an inline number on another household is a 409 `contact_phone_exists`. `appointment_scheduled` is set by the bookings of the person only (a 409 `lead_status_by_booking`, L11) — a lead for someone with a scheduled or confirmed appointment starts in it; `clinic_visited` is set by check-in only (a 409 `lead_closed`, L8). An owner starts holding it for `lead_hold_days` (D40); the owner and involved members handle the contact (CT11). `branch_id` must be one of yours unless you hold branch:read. Requires lead:create.',
          tags: ['Lead'],
          body: CreateLeadDto,
        },
      },
      controller.create,
    );
    zodApplication.get<{ Params: { lead_id: string } }>(
      '/leads/:lead_id',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.LEAD_READ)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'Get lead',
          description:
            'Returns one lead with its contact summary, `patient_id` (the patient file check-in opened, L8), `closed_at` (when it last closed — null while open, D10), `last_activity_at` and `is_awaiting_reply`. A lead in a branch you cannot see is a 404. Requires lead:read.',
          tags: ['Lead'],
          params: leadsIdParamsDto,
        },
      },
      controller.get,
    );
    zodApplication.patch<{ Params: { lead_id: string } }>(
      '/leads/:lead_id',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.LEAD_UPDATE)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'Update lead',
          description:
            "Changes any of a lead's fields (at least one); null clears an optional one; `involved_membership_ids` replaces the set (the owner is never also involved — a 400 when both name them; a member new to the set must be active, have a role that can view leads and work at the lead's branch or hold branch:read — a 400 on `involved_membership_ids` otherwise; members already on it keep their place). A new owner starts holding it for `lead_hold_days` and the one replaced stays involved while the team has fewer than ten (L9); no owner, no hold. A new owner other than the caller, who may open the lead, gets one in-app `lead.assigned` notification. `clinic_visited` is set by check-in only and is final — setting it, or changing the status of a lead in it, is a 409 `lead_closed` (its other fields stay editable, L8). `appointment_scheduled` follows the person's bookings (L11): setting it is a 409 `lead_status_by_booking`, and while a scheduled or confirmed appointment is still to happen the lead leaves it only for `not_interested`, `invalid` or `lost` — another status is the same 409 (cancel the appointment to move it back to `follow_up`); a lead reopened while one is booked answers in `appointment_scheduled`. A closing status (`not_interested`, `invalid`, `lost`) stamps `closed_at`, a reopen empties it; `closed_at` is never sent (D10, D11). Reopening a closed lead while the contact has another open one is a 409 `lead_open_exists` (L6) naming it by its number, with `error.details.lead_id` and `lead_number` — when you may open its branch; otherwise it says only that one is open in another branch, with no details. A closed lead reopened into `follow_up` with no `follow_up_at` and no booking to come is dated now, so its follow-up task opens. Send `expected_updated_at` (the `updated_at` you read) and a save over a newer change is a 409 `record_changed` (D43). Requires lead:update.",
          tags: ['Lead'],
          params: leadsIdParamsDto,
          body: UpdateLeadDto,
        },
      },
      controller.update,
    );
    zodApplication.post<{ Params: { lead_id: string } }>(
      '/leads/:lead_id/claim',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.LEAD_UPDATE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Claim lead',
          description:
            "Takes the lead: the caller becomes its owner and holds it for the organization's `lead_hold_days` (D40); claiming again extends the hold. Taken over from another owner (their hold ran out, or they left the team), they stay involved while the team has fewer than ten (L9). A lead in a branch the caller cannot see is a 404 — from a lead's task too. Another member's running hold is a 409 `lead_held` whose `error.details` name the lead (`lead_id`), the holder (`owner_membership_id`, `owner_name`) and when the hold ends (`held_until`) — the words name the holder, never a time, so show `held_until` in the clinic's clock; two claims at once queue on the lead, one wins and the other gets this 409. The same claim runs for \"Claim it\" on a lead's task. A closed lead is a 409 `lead_closed`; a caller who is not a team member (an API key) a 403 `not_a_member`. Requires lead:update.",
          tags: ['Lead'],
          params: leadsIdParamsDto,
        },
      },
      controller.transition('claim'),
    );
    zodApplication.post<{ Params: { lead_id: string } }>(
      '/leads/:lead_id/release',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.LEAD_UPDATE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Release lead',
          description:
            'Gives the lead back to the team \u2014 no owner, no hold; the owner stays involved while the team has fewer than ten. Only its owner releases it (a 403 `lead_not_yours`; an admin reassigns with PATCH); a closed lead is a 409 `lead_closed`. Requires lead:update.',
          tags: ['Lead'],
          params: leadsIdParamsDto,
        },
      },
      controller.transition('release'),
    );
    zodApplication.post<{ Params: { lead_id: string } }>(
      '/leads/:lead_id/involved-members',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.LEAD_UPDATE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Add a lead team member',
          description:
            "Adds one member to the lead's involved members and answers the lead — only that one, so a colleague's add at the same moment is never lost (the whole-list `PATCH` is kept for a full edit). At most ten: an eleventh is a 409 `lead_involved_full`. The owner is never also involved, and the member must be an active member whose role can view leads and who works at the lead's branch (or holds branch:read) — a 400 on `membership_id` otherwise, as for an unknown one. Adding a member already there changes nothing (no audit row) and answers 200, so a retry is safe. The member also handles the contact (CT11). A lead in a branch you cannot see is a 404. Requires lead:update.",
          tags: ['Lead'],
          params: leadsIdParamsDto,
          body: LeadInvolvedMemberDto,
        },
      },
      controller.addInvolvedMember,
    );
    zodApplication.delete<{ Params: { lead_id: string; membership_id: string } }>(
      '/leads/:lead_id/involved-members/:membership_id',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.LEAD_UPDATE)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'Remove a lead team member',
          description:
            "Takes one member off the lead's involved members — only that one. A member who is not on it (the owner included) changes nothing (no audit row) and answers 204 too, so a retry is safe; a `membership_id` that is no member of this clinic is a 400. A lead in a branch you cannot see is a 404. Requires lead:update.",
          tags: ['Lead'],
          params: leadInvolvedMemberParamsDto,
        },
      },
      controller.removeInvolvedMember,
    );
    zodApplication.delete<{ Params: { lead_id: string } }>(
      '/leads/:lead_id',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.LEAD_DELETE)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'Delete lead',
          description:
            "Soft-deletes a lead with why: `reason` (mistake, duplicate, not_needed, other) and a `note`, required for other. The contact and its conversation stay. Restorable until the organization's purge window ends (D38). Requires lead:delete.",
          tags: ['Lead'],
          params: leadsIdParamsDto,
          querystring: recordDeleteQuerySchema,
        },
      },
      controller.remove,
    );
    zodApplication.post<{ Params: { lead_id: string } }>(
      '/leads/:lead_id/restore',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.LEAD_DELETE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Restore lead',
          description:
            "Undoes a lead's delete. A live lead is a 409 `record_not_deleted`; an open lead whose contact has another open one a 409 `lead_open_exists` naming it (L6) when you may open its branch; a lead whose contact was removed a 409 `record_restore_conflict`. Requires lead:delete.",
          tags: ['Lead'],
          params: leadsIdParamsDto,
        },
      },
      controller.restore,
    );
  };
}
