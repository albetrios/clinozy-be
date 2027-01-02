import type { FastifyReply, FastifyRequest } from 'fastify';
import { APP_PERMISSIONS } from '@/domains/app/app.permissions.js';
import {
  getRequestIdentifier,
  requireOrganizationScope,
} from '@/shared/utils/http/request.util.js';
import { successResponse } from '@/shared/utils/http/response.util.js';
import { BaseRecordController } from '@/domains/app/base-record.controller.js';
import { teamChangeWasNoOp } from './leads.rules.js';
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
   * `POST /app/leads/{lead_id}/involved-members` (bug 123) — puts one member on the lead's team
   * through the `add_involved_member` action; audited with the member, only when it changed the
   * team (iteration 21 S2c); answers the lead.
   */
  readonly addInvolvedMember = async (request: FastifyRequest, _reply: FastifyReply) => {
    const body = request.body as { membership_id: string };
    const data = await this.changeTeam({
      request,
      action: 'add_involved_member',
      body: { membership_id: body.membership_id },
    });
    return successResponse({
      data: await this.present({ request, output: data }),
      request_id: getRequestIdentifier(request),
    });
  };

  /**
   * `DELETE /app/leads/{lead_id}/involved-members/{membership_id}` (bug 123) — takes one member off
   * the lead's team through the `remove_involved_member` action; audited with the member, only
   * when it changed the team (iteration 21 S2c); 204.
   */
  readonly removeInvolvedMember = async (request: FastifyRequest, reply: FastifyReply) => {
    const { membership_id } = request.params as { membership_id: string };
    await this.changeTeam({ request, action: 'remove_involved_member', body: { membership_id } });
    return reply.code(204).send();
  };

  /**
   * Runs one team action and writes its audit row (`metadata.membership_id`) — none when the
   * action found the team already as asked ({@link teamChangeWasNoOp}).
   */
  private async changeTeam({
    request,
    action,
    body,
  }: {
    request: FastifyRequest;
    action: 'add_involved_member' | 'remove_involved_member';
    body: { membership_id: string };
  }): Promise<LeadOutput> {
    const publicId = this.readId(request);
    const data = await this.service.transition({
      scope: requireOrganizationScope(request),
      publicId,
      action,
      body,
      actingUserPublicId: this.actor(request),
      visibility: await this.visibility(request),
      parentPublicId: this.readParentId(request),
    });
    if (!teamChangeWasNoOp(body)) {
      await this.audit({
        request,
        verb: action,
        publicId,
        metadata: { membership_id: body.membership_id },
      });
    }
    return data;
  }
}

/** The `leads` controller the routes register. */
export function createLeadsController(service: LeadsService): LeadsController {
  return new LeadsController(service);
}
