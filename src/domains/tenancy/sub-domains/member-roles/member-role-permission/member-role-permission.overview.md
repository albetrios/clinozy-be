`src/domains/tenancy/sub-domains/member-roles/member-role-permission/`

# Member role permissions (nested resource)

Parent: [member-roles](../member-roles.overview.md)

## Purpose

Manages the set of permission codes assigned to a member role — the role↔permission join. The read path (`listPermissionCodesForRole`) feeds `MembershipService.getPermissions`, which the Redis-cached authorization layer consumes.

## Layout

- `member-role-permission.controller.ts` / `member-role-permission.service.ts` — thin HTTP + application layer
- `member-role-permission.repository.ts` / `member-role-permission.schema.ts` — join-table persistence
- `member-role-permission.dto.ts` / `member-role-permission.validator.ts` / `member-role-permission.serializer.ts` / `member-role-permission.types.ts` — request/response shaping
- `__tests__/unit/` — service/validator/serializer unit suites

No routes file: the parent `member-roles` routes register this resource's endpoints. No seed/workers/events.

## Key invariants

- `PATCH` (`add_permission_codes`, `remove_permission_codes`) changes only the codes it names: missing ones are inserted, held ones deleted, every other row keeps who added it and when; a code already there or already gone is no error.
- `PUT` replaces the role's **entire** permission set atomically (DELETE + INSERT in one transaction).
- Both take the role's row `FOR UPDATE` before reading its current codes, so saves of one role run one after the other and a role deleted meanwhile is a 404. After the commit both call `invalidateOrganizationPermissions` — an O(1) bump of the whole org's permission-cache namespace, so stale grants never survive a role edit.
- Both share one guard path: a locked role and the owner's main role are refused, and the caller must hold every code of the role before and after.
