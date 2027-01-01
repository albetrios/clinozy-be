import type { FastifyReply, FastifyRequest } from 'fastify';
import { successResponse } from '@/shared/utils/http/response.util.js';
import {
  getActingUserPublicId,
  getRequestIdentifier,
  requireOrganizationScope,
  requirePrincipal,
} from '@/shared/utils/http/request.util.js';
import { validatePublicIdParam } from '@/shared/utils/identity/public-id-param.util.js';
import { hasOrganizationPermission } from '@/shared/utils/auth/authorization.util.js';
import {
  buildAuditActorFields,
  listBodyFieldNames,
  recordScopedAuditEvent,
} from '@/shared/utils/infrastructure/audit-request-context.util.js';
import { APP_PERMISSIONS } from '@/domains/app/app.permissions.js';
import type { BranchesService } from './branches.service.js';
import { validateListBranchesQuery } from './branches.validator.js';

type BranchParams = { Params: { branch_id: string } };

/** How many members a save puts on the branch's team; null when it leaves the team alone. */
function teamSizeOf(body: unknown): number | null {
  if (body === null || typeof body !== 'object' || !('membership_ids' in body)) return null;
  return Array.isArray(body.membership_ids) ? new Set(body.membership_ids).size : null;
}

/**
 * HTTP handlers for `/app/branches` — they coordinate (scope, ids, audit) and leave every rule
 * to {@link BranchesService}.
 */
export function createBranchesController(service: BranchesService) {
  return {
    listMyBranches: async (request: FastifyRequest, _reply: FastifyReply) => {
      const auth = requirePrincipal(request);
      const data = await service.listMine({
        scope: requireOrganizationScope(request),
        userPublicId: getActingUserPublicId(auth),
        canReadAllBranches: await hasOrganizationPermission({
          request,
          permissionCode: APP_PERMISSIONS.BRANCH_READ,
        }),
      });
      return successResponse({ data, request_id: getRequestIdentifier(request) });
    },
    listBranches: async (request: FastifyRequest, _reply: FastifyReply) => {
      const query = validateListBranchesQuery(request.query);
      const data = await service.list({
        scope: requireOrganizationScope(request),
        includeInactive: query.include_inactive === 'true',
      });
      return successResponse({ data, request_id: getRequestIdentifier(request) });
    },
    getBranch: async (request: FastifyRequest<BranchParams>, _reply: FastifyReply) => {
      const data = await service.get({
        scope: requireOrganizationScope(request),
        branchPublicId: validatePublicIdParam({
          value: request.params.branch_id,
          fieldName: 'branch_id',
        }),
      });
      return successResponse({ data, request_id: getRequestIdentifier(request) });
    },
    getBranchContact: async (request: FastifyRequest<BranchParams>, _reply: FastifyReply) => {
      const data = await service.getContact({
        scope: requireOrganizationScope(request),
        branchPublicId: validatePublicIdParam({
          value: request.params.branch_id,
          fieldName: 'branch_id',
        }),
      });
      return successResponse({ data, request_id: getRequestIdentifier(request) });
    },
    createBranch: async (request: FastifyRequest, _reply: FastifyReply) => {
      const auth = requirePrincipal(request);
      const scope = requireOrganizationScope(request);
      const data = await service.create({
        scope,
        body: request.body,
        actingUserPublicId: getActingUserPublicId(auth),
      });
      await recordScopedAuditEvent({
        request,
        input: {
          ...buildAuditActorFields(auth),
          action: 'app.branch.create',
          resource_type: 'branch',
          organizationPublicId: scope.organizationPublicId,
          metadata: { branch_public_id: data.id },
        },
      });
      return successResponse({ data, request_id: getRequestIdentifier(request) });
    },
    updateBranch: async (request: FastifyRequest<BranchParams>, _reply: FastifyReply) => {
      const auth = requirePrincipal(request);
      const scope = requireOrganizationScope(request);
      const branchId = validatePublicIdParam({
        value: request.params.branch_id,
        fieldName: 'branch_id',
      });
      const { branch: data, removedMembers } = await service.update({
        scope,
        branchPublicId: branchId,
        body: request.body,
        actingUserPublicId: getActingUserPublicId(auth),
      });
      await recordScopedAuditEvent({
        request,
        input: {
          ...buildAuditActorFields(auth),
          action: 'app.branch.update',
          resource_type: 'branch',
          organizationPublicId: scope.organizationPublicId,
          metadata: {
            branch_public_id: branchId,
            changed_fields: listBodyFieldNames(request.body),
          },
        },
      });
      const teamSize = teamSizeOf(request.body);
      // The team decides who reads the branch: its change is the event `PUT …/members` leaves.
      if (teamSize !== null) {
        await recordScopedAuditEvent({
          request,
          input: {
            ...buildAuditActorFields(auth),
            action: 'app.branch.members.replace',
            resource_type: 'branch',
            organizationPublicId: scope.organizationPublicId,
            severity: 'WARNING',
            metadata: { branch_public_id: branchId, membership_count: teamSize },
          },
        });
      }
      const response = successResponse({ data, request_id: getRequestIdentifier(request) });
      // #202: who this save took off the branch, with the visits they still have coming there.
      return { ...response, meta: { ...response.meta, removed_members: removedMembers } };
    },
  };
}
