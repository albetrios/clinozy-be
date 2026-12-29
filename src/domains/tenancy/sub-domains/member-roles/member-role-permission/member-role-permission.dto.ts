import { z } from 'zod';
import { PERMISSION_CODES_MAX } from '@/domains/tenancy/tenancy.permissions.js';
import { trimmedStringMinMax } from '@/shared/utils/validation/validation.util.js';

/**
 * Zod schema for the `PUT /organization/roles/:role_id/permissions` request
 * body. The provided `permission_codes` array replaces the role's full permission
 * set (set semantics, not append).
 */
export const putMemberRolePermissionsDto = z
  .object({
    permission_codes: z
      .array(trimmedStringMinMax({ min: 1, max: 100 }))
      .min(0)
      .max(PERMISSION_CODES_MAX)
      // TC14: a repeated code is a 400 (it was a database error).
      .refine((codes) => new Set(codes).size === codes.length, {
        message: 'errors:validation.eachCodeOnce',
      }),
  })
  .strict();

/** Validated body inferred from {@link putMemberRolePermissionsDto}. */
export type PutMemberRolePermissionsInput = z.infer<typeof putMemberRolePermissionsDto>;
