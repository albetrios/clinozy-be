import type { FastifyReply, FastifyRequest } from 'fastify';
import { APP_PERMISSIONS } from '@/domains/app/app.permissions.js';
import { requireOrganizationScope } from '@/shared/utils/http/request.util.js';
import { BaseRecordController } from '@/domains/app/base-record.controller.js';
import type { LeadsService } from './leads.service.js';
import type { LeadOutput } from './leads.types.js';

/**
 * HTTP handlers for the `leads` routes — {@link BaseRecordController} on {@link LeadsService}: an
 * inline new `contact` on create needs `contact:create` too (5.4), the export needs `lead:read`
 * with its own `lead:export` gate (L4).
 */
export class LeadsController extends BaseRecordController<LeadOutput> {
  constructor(service: LeadsService) {
    super(service, {
      resource: 'lead',
      idParam: 'lead_id',
      readPermission: APP_PERMISSIONS.LEAD_READ,
      exportName: 'leads',
      guardedFields: { contact: APP_PERMISSIONS.CONTACT_CREATE },
    });
  }

  /**
   * `DELETE /app/leads/{lead_id}/involved-members/{membership_id}` (bug 123) — takes one member off
   * the lead's team through the `remove_involved_member` action, audited like any action; 204.
   */
  readonly removeInvolvedMember = async (request: FastifyRequest, reply: FastifyReply) => {
    const publicId = this.readId(request);
    const { membership_id } = request.params as { membership_id: string };
    await this.service.transition({
      scope: requireOrganizationScope(request),
      publicId,
      action: 'remove_involved_member',
      body: { membership_id },
      actingUserPublicId: this.actor(request),
      visibility: await this.visibility(request),
      parentPublicId: this.readParentId(request),
    });
    await this.audit({
      request,
      verb: 'remove_involved_member',
      publicId,
      metadata: { membership_id },
    });
    return reply.code(204).send();
  };
}

/** The `leads` controller the routes register. */
export function createLeadsController(service: LeadsService): LeadsController {
  return new LeadsController(service);
}
