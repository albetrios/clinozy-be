import { parseWithSchema } from '@/shared/utils/validation/parse-with-schema.util.js';
import {
  patchMemberRolePermissionsDto,
  putMemberRolePermissionsDto,
  type PatchMemberRolePermissionsInput,
  type PutMemberRolePermissionsInput,
} from './member-role-permission.dto.js';

/**
 * Validates a `PUT /organization/roles/:role_id/permissions` body against
 * {@link putMemberRolePermissionsDto}, throwing `ValidationError` (i18n key
 * `errors:invalidInput`) with per-field details on failure.
 */
export function validatePutMemberRolePermissions(data: unknown): PutMemberRolePermissionsInput {
  return parseWithSchema({ schema: putMemberRolePermissionsDto, data });
}

/**
 * Validates a `PATCH /organization/roles/:role_id/permissions` body against
 * {@link patchMemberRolePermissionsDto}, throwing `ValidationError` (i18n key
 * `errors:invalidInput`) with per-field details on failure.
 */
export function validatePatchMemberRolePermissions(data: unknown): PatchMemberRolePermissionsInput {
  return parseWithSchema({ schema: patchMemberRolePermissionsDto, data });
}
