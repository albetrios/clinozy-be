import { z } from 'zod';
import { PERMISSION_CODES_MAX } from '@/domains/tenancy/tenancy.permissions.js';
import { trimmedStringMinMax } from '@/shared/utils/validation/validation.util.js';

/** A list of permission codes, each once. TC14: a repeated code is a 400 (it was a database error). */
const permissionCodesSchema = z
  .array(trimmedStringMinMax({ min: 1, max: 100 }))
  .min(0)
  .max(PERMISSION_CODES_MAX)
  .refine((codes) => new Set(codes).size === codes.length, {
    message: 'errors:validation.eachCodeOnce',
  });

/**
 * Zod schema for the `PUT /organization/roles/:role_id/permissions` request
 * body. The provided `permission_codes` array replaces the role's full permission
 * set (set semantics, not append).
 */
export const putMemberRolePermissionsDto = z
  .object({
    permission_codes: permissionCodesSchema,
  })
  .strict();

/** Validated body inferred from {@link putMemberRolePermissionsDto}. */
export type PutMemberRolePermissionsInput = z.infer<typeof putMemberRolePermissionsDto>;

/**
 * Zod schema for the `PATCH /organization/roles/:role_id/permissions` request body: only the codes
 * that change, so another person's change to the same role stays. At least one code overall; a code
 * in both lists is a 400.
 */
export const patchMemberRolePermissionsDto = z
  .object({
    add_permission_codes: permissionCodesSchema.optional(),
    remove_permission_codes: permissionCodesSchema.optional(),
  })
  .strict()
  .superRefine((value, context) => {
    const codesToAdd = new Set(value.add_permission_codes);
    const codesToRemove = value.remove_permission_codes ?? [];
    if (codesToAdd.size + codesToRemove.length === 0) {
      context.addIssue({
        code: 'custom',
        path: ['add_permission_codes'],
        message: 'errors:validation.sendAtLeastOneCode',
      });
    }
    if (codesToRemove.some((code) => codesToAdd.has(code))) {
      context.addIssue({
        code: 'custom',
        path: ['remove_permission_codes'],
        message: 'errors:validation.addOrRemoveCodeNotBoth',
      });
    }
  });

/** Validated body inferred from {@link patchMemberRolePermissionsDto}. */
export type PatchMemberRolePermissionsInput = z.infer<typeof patchMemberRolePermissionsDto>;
