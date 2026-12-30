`src/domains/tenancy/sub-domains/member-roles/`

# Member roles

Parent: [tenancy](../../tenancy.overview.md)

## Purpose

Per-organization role definitions and the role ↔ permission join table (launch §2.D). A role is a
named bundle of permission codes an organization assigns to memberships. The nested
[member-role-permission](member-role-permission/member-role-permission.overview.md) resource is the
join table that ties roles to the catalog of permission codes.

| Route | Gate |
| --- | --- |
| `GET /tenancy/organization/roles` (`q`, `sort` `name` / `created_at`, paged) · `GET …/roles/{role_id}` | `role:read` |
| `POST /tenancy/organization/roles` (optionally `permission_codes`, `copy_from_role_id`) | `role:create` |
| `PATCH /tenancy/organization/roles/{role_id}` (`expected_updated_at`, T14) | `role:update` |
| `DELETE /tenancy/organization/roles/{role_id}?reason=&note=` | `role:delete` |
| `POST /tenancy/organization/roles/{role_id}/restore` (T12) | `role:delete` |
| `GET` / `PUT` / `PATCH /tenancy/organization/roles/{role_id}/permissions` — each answers the whole list, `[{ permission_code, created_at }]` (T15) | `role:read` / `role:update` / `role:update` |

## Key invariants

- **Roles are organization-scoped**: every role row carries `organization_id`; cross-organization reads are forbidden by RLS, and a membership can only hold a role of its own organization — `memberships.role_id` and `membership_additional_roles.role_id` are composite keys `(organization_id, role_id)` → `roles (organization_id, id)` (B2-5).
- **Permission catalog is global, role assignments are scoped**: the permission constants (`TENANCY_PERMISSIONS`, `BILLING_PERMISSIONS`, etc.) are platform-defined; what a role grants is per-organization.
- **Updating a role's permissions invalidates every member's cache**: role-permission replacement or change and role deletion bump the organization permission cache version (`invalidateOrganizationPermissions`), orphaning every `(user, organization)` cache key in the organization in O(1) — a role change can affect many members, so the whole organization namespace is invalidated rather than enumerating holders.
- **System roles keep their name and are never deleted (T3)**: provisioning creates "Owner" in every organization and the clinic roles (Admin, Doctor, Therapist, Front desk, Counsellor, Pharmacist, Accountant, Marketing) in a TEAM one ([`organization-provisioning.ts`](../organization/organization-provisioning.ts)), all `is_system` — their tone and description stay editable, they can be copied; renaming or deleting one is a 403 `reason: system_role_fixed`. Owner and Admin are `is_locked` (D40, D81 (4)) — their codes never change (`PUT` / `PATCH …/permissions` → 403 `reason: role_locked`); the role the owner holds as their main one is fixed too (403 `reason: owner_role_fixed` — reached when that role is not locked, e.g. after an ownership transfer). Each preset starts with the design's tone (Owner slate, Admin lav, Doctor sky, Therapist butter, Front desk mint, Counsellor sage, Pharmacist blush, Accountant peach, Marketing plum). Owner holds every permission code; Admin holds every code except `organization:delete`, which is what keeps the two tiers distinct.
- **Every member reads the role directory**: `GET /app/roles` (`organization:read`, the app's [memberships](../../../app/sub-domains/memberships/memberships.overview.md)) lists `id, name, tone, is_system, is_locked` in the order the roles were made (`MemberRoleService.listDirectory`) — no codes, no counts; managing roles stays here.
- **Deleted with why, restorable (T12)**: a custom role's delete carries `delete_reason` (+ `delete_note` for `other`); `POST …/restore` brings it back until the role tombstone retention purges it (409 when live or when its name was taken meanwhile).
- **Role reads project a live `member_count`**: the list / get / create / update role responses include `member_count` — the number of `active` or `invited` memberships holding the role, main or extra (a `suspended` member is excluded, matching the seat count), resolved per request from a single membership aggregate (`GROUP BY role_id`), never stored. The organization owner is a normal membership on the `Owner` role, so it counts naturally. `PUT /roles/:role_id/permissions` returns the permission set (not a role object), so it carries no `member_count`; a repeated code is a 400 (TC14).

## Lifecycle

```mermaid
stateDiagram-v2
  [*] --> role_created: admin creates role
  role_created --> role_active: at least one permission attached
  role_active --> role_active: permission added/removed (caches invalidated)
  role_active --> tombstoned: soft delete with a reason (no live member holds it)
  tombstoned --> role_active: restore
  tombstoned --> [*]: retention purges
```

## Failure modes

- **Deleting a role someone holds** (any status) → 409; reassign the members first. Giving a role and deleting it take turns on the role's row (`requireRoleToGive` reads it `FOR SHARE`, the delete `FOR UPDATE`): of the two sent at once, either the delete is this 409 or the role is a 400 on `role_ids`.
- **Granting a permission constant that doesn't exist** → 400.
- **Concurrent role-permission writes** → they run one after the other on the role's row lock: a `PATCH` changes only the codes it names, a `PUT` replaces what the save before it left, and a role deleted meanwhile is a 404; the organization permission cache version is bumped so every affected member re-resolves.
