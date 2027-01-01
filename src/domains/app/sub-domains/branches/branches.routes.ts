import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT } from '@/shared/middlewares/rate-limit/rate-limit-presets.constants.js';
import { requireOrganizationPermission } from '@/shared/utils/auth/authorization.util.js';
import { APP_PERMISSIONS } from '@/domains/app/app.permissions.js';
import { TENANCY_PERMISSIONS } from '@/domains/tenancy/tenancy.permissions.js';
import type { BranchesService } from './branches.service.js';
import { createBranchesController } from './branches.controller.js';
import {
  branchIdParamsDto,
  CreateBranchDto,
  listBranchesQueryDto,
  UpdateBranchDto,
} from './branches.dto.js';

/** Registers the `/app/branches` routes (prefix `/api/v1/app`). */
export function branchesRoutes(service: BranchesService): FastifyPluginAsync {
  const controller = createBranchesController(service);

  return async (app) => {
    const zodApplication = app.withTypeProvider<ZodTypeProvider>();
    zodApplication.get(
      '/branches/my',
      {
        onRequest: [app.authenticate],
        // Every role holds organization:read — "any member", with the organization's MFA policy.
        preHandler: [requireOrganizationPermission(TENANCY_PERMISSIONS.ORGANIZATION_READ)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'List my branches',
          description:
            'Returns the active branches of the active organization the caller works in — their branch accesses; a caller holding branch:read gets every active branch. Each with its name, tone, main flag, opening hours and working days, the address (`address_line_one`, `address_line_two`, `area`, `city`, `state`, `postal_code`), `phone` and `gst_number` a printed GST invoice carries (D81), and `review_link` — the branch’s Google review link (`https://…`), or null when it has none — which the payment received view and the chat’s Review message send, and the default staff as membership ids (`default_doctor_membership_id`, `default_front_desk_membership_id`, `default_therapist_membership_id`, `default_pharmacist_membership_id`) — each null when unset or when that member is no longer active — which the booking form preselects. Main branch first, then by name; not paginated. Used by every member (branch picker, booking rules and the booking form’s default doctor, the invoice print, the review ask).',
          tags: ['Branch'],
        },
      },
      controller.listMyBranches,
    );
    zodApplication.get(
      '/branches',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.BRANCH_READ)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'List branches',
          description:
            'Returns every branch of the active organization with its full details — inactive ones too with include_inactive=true. Main branch first, then by name; not paginated. Requires branch:read.',
          tags: ['Branch'],
          querystring: listBranchesQueryDto,
        },
      },
      controller.listBranches,
    );
    zodApplication.get<{ Params: { branch_id: string } }>(
      '/branches/:branch_id',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.BRANCH_READ)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'Get branch',
          description: 'Returns one branch of the active organization. Requires branch:read.',
          tags: ['Branch'],
          params: branchIdParamsDto,
        },
      },
      controller.getBranch,
    );
    zodApplication.get<{ Params: { branch_id: string } }>(
      '/branches/:branch_id/contact',
      {
        onRequest: [app.authenticate],
        // Every role holds organization:read — any member prints a paper with the branch on it.
        preHandler: [requireOrganizationPermission(TENANCY_PERMISSIONS.ORGANIZATION_READ)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'Get branch contact',
          description:
            'Returns what a printed paper says of a branch — its `name`, address (`address_line_one`, `address_line_two`, `area`, `city`, `state`, `postal_code`), `phone` and `gst_number` — and nothing else of it. Any member reads it for every branch of the active organization, one they do not work at and a closed one too, so a patient’s prescription and a bill’s print carry the same header and footer whoever prints them (bug 76). A bill prints its own `gst_number`, kept when it was made. Another organization’s or an unknown branch is a 404.',
          tags: ['Branch'],
          params: branchIdParamsDto,
        },
      },
      controller.getBranchContact,
    );
    zodApplication.post(
      '/branches',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.BRANCH_CREATE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Create branch',
          description:
            "Adds a branch with who works there from day one — `membership_ids` (team member ids), else its creator (D13). Each default-staff member must be one of them, else a 400 (D10). A clinic's first branch becomes its main branch even when `is_main` is not sent. A name already used here, or `is_main: true` while another branch is main, is a 409. Requires branch:create.",
          tags: ['Branch'],
          body: CreateBranchDto,
        },
      },
      controller.createBranch,
    );
    zodApplication.patch<{ Params: { branch_id: string } }>(
      '/branches/:branch_id',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.BRANCH_UPDATE)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'Update branch',
          description:
            'Changes any of a branch’s fields (close it with `is_active=false` — a branch is never deleted); null clears an optional one. `membership_ids` is the exact list of who works there, saved with the branch or not at all: an id that is no member here is a 400, a stored default who is not on it is cleared, and absent leaves the team alone (LS11). Each default-staff member must be one of the branch’s members — of that list when it is sent — else a 400 (D10). Closing an open branch while scheduled or confirmed visits are still to come (from the organization’s today on) is a 409 `branch_has_coming_visits` with the number; closing or reopening takes the branch out of every member’s saved branch filter. Send `expected_updated_at` (the `updated_at` you read) and a save over a newer change is a 409 naming who changed it (D43). A name already used here, or a second main branch, is a 409. Any refusal changes nothing. `meta.removed_members` lists each member this save took off the team, as `{ membership_id, upcoming_appointments }` — their scheduled or confirmed visits here from the organization’s today on, which stay as they are — and is empty when `membership_ids` is not sent or no one left. Requires branch:update.',
          tags: ['Branch'],
          params: branchIdParamsDto,
          body: UpdateBranchDto,
        },
      },
      controller.updateBranch,
    );
  };
}
