import type { FastifyReply, FastifyRequest } from 'fastify';
import { paginatedResponse } from '@/shared/utils/http/response.util.js';
import { validatePublicIdParam } from '@/shared/utils/identity/public-id-param.util.js';
import {
  getActingUserPublicId,
  getRequestIdentifier,
  requireOrganizationScope,
  requirePrincipal,
} from '@/shared/utils/http/request.util.js';
import {
  buildAuditActorFields,
  recordScopedAuditEvent,
} from '@/shared/utils/infrastructure/audit-request-context.util.js';
import type { MemberRolePermissionOutput } from './member-role-permission.types.js';
import type { MemberRolePermissionService } from './member-role-permission.service.js';
import { serializeMemberRolePermission } from './member-role-permission.serializer.js';

/** The `role_id` path param, validated at the boundary like the other role routes (TC14). */
function readRoleIdParam(request: FastifyRequest): string {
  const params = (request.params as { role_id?: string }) ?? {};
  return validatePublicIdParam({ value: params.role_id ?? '', fieldName: 'role_id' });
}

/** T15: the role's whole list in one page — the answer of the `GET`, the `PUT` and the `PATCH`. */
function rolePermissionsResponse({
  request,
  data,
}: {
  request: FastifyRequest;
  data: MemberRolePermissionOutput[];
}) {
  return paginatedResponse({
    data,
    request_id: getRequestIdentifier(request),
    pagination: {
      per_page: data.length,
      next: null,
      has_more: false,
      estimated_total: data.length,
    },
  });
}

/**
 * Builds the HTTP handler map for role-to-permission assignment endpoints
 * (`GET /organization/roles/:role_id/permissions` and the matching `PUT` and `PATCH`).
 * Resolves the active organization from the signed JWT `org` claim and the
 * role public id from the path param, then forwards to
 * {@link MemberRolePermissionService}. A replacement records the new permission set in the
 * organization's audit log; a change records the codes that were added and removed as well.
 */
export function createMemberRolePermissionController(service: MemberRolePermissionService) {
  return {
    listRolePermissions: async (request: FastifyRequest, _reply: FastifyReply) => {
      const scope = requireOrganizationScope(request);
      const _organizationId = scope.organizationPublicId;
      // TC14: the role id format is checked like the other role routes.
      const roleId = readRoleIdParam(request);
      const rows = await service.list({ scope, role_public_id: roleId });
      const data = rows.map((row) => serializeMemberRolePermission(row));
      return rolePermissionsResponse({ request, data });
    },
    putRolePermissions: async (request: FastifyRequest, _reply: FastifyReply) => {
      const auth = requirePrincipal(request);
      const scope = requireOrganizationScope(request);
      const _organizationId = scope.organizationPublicId;
      const roleId = readRoleIdParam(request);
      const rows = await service.put({
        scope,
        role_public_id: roleId,
        body: request.body,
        created_by_user_public_id: getActingUserPublicId(auth),
      });
      const data = rows.map((row) => serializeMemberRolePermission(row));
      await recordScopedAuditEvent({
        request,
        input: {
          ...buildAuditActorFields(auth),
          action: 'tenancy.role_permissions.put',
          resource_type: 'role',
          organizationPublicId: scope.organizationPublicId,
          metadata: {
            role_public_id: roleId,
            permission_codes: data.map((permission) => permission.permission_code),
          },
        },
      });
      return rolePermissionsResponse({ request, data });
    },
    patchRolePermissions: async (request: FastifyRequest, _reply: FastifyReply) => {
      const auth = requirePrincipal(request);
      const scope = requireOrganizationScope(request);
      const roleId = readRoleIdParam(request);
      const { rows, added, removed } = await service.patch({
        scope,
        role_public_id: roleId,
        body: request.body,
        created_by_user_public_id: getActingUserPublicId(auth),
      });
      const data = rows.map((row) => serializeMemberRolePermission(row));
      // A tick that was already there changes nothing, so there is nothing to audit.
      if (added.length + removed.length === 0) return rolePermissionsResponse({ request, data });
      await recordScopedAuditEvent({
        request,
        input: {
          ...buildAuditActorFields(auth),
          action: 'tenancy.role_permissions.patch',
          resource_type: 'role',
          organizationPublicId: scope.organizationPublicId,
          metadata: {
            role_public_id: roleId,
            added_permission_codes: added,
            removed_permission_codes: removed,
            permission_codes: data.map((permission) => permission.permission_code),
          },
        },
      });
      return rolePermissionsResponse({ request, data });
    },
  };
}
