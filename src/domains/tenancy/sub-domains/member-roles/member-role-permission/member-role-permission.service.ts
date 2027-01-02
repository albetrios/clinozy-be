import { ForbiddenError, NotFoundError } from '@/shared/errors/index.js';
import {
  withAppDatabaseContext,
  type OrganizationPrincipalDatabaseScope,
} from '@/infrastructure/database/contexts/database-context.js';
import type { OrganizationRepository } from '@/domains/tenancy/sub-domains/organization/organization.repository.js';
import type { MemberRoleRepository } from '@/domains/tenancy/sub-domains/member-roles/member-role.repository.js';
import type { MembershipRepository } from '@/domains/tenancy/sub-domains/membership/membership.repository.js';
import type { MemberRolePermissionRepository } from './member-role-permission.repository.js';
import { invalidateOrganizationPermissions } from '@/domains/tenancy/sub-domains/permission/permission-cache.service.js';
import {
  validatePatchMemberRolePermissions,
  validatePutMemberRolePermissions,
} from './member-role-permission.validator.js';
import type { AuthorizationService } from '@/domains/tenancy/sub-domains/permission/authorization.service.js';
import type { PermissionRepository } from '@/domains/tenancy/sub-domains/permission/permission.repository.js';
import { assertCallerCanGrantPermissionCodes } from '@/domains/tenancy/sub-domains/permission/assert-grantable-permissions.util.js';
import { APP_PERMISSIONS } from '@/domains/app/app.permissions.js';
import type { MembershipLeavePort } from '@/domains/tenancy/sub-domains/membership/membership.service.js';

/** The codes that decide who may own a task (iteration 21, QA #171): losing one may move tasks. */
const TASK_ACCESS_CODES: readonly string[] = [
  APP_PERMISSIONS.TASK_READ,
  APP_PERMISSIONS.BRANCH_READ,
];

/** One save of a role's permission codes: who, on which role, with the unvalidated body. */
interface MemberRolePermissionsSave {
  scope: OrganizationPrincipalDatabaseScope;
  role_public_id: string;
  body: unknown;
  created_by_user_public_id: string | undefined;
}

/**
 * Manages the set of permission codes assigned to a member role within an
 * organization.
 *
 * @remarks
 * - **Algorithm:** every public method runs under `withAppDatabaseContext`
 *   so Postgres RLS sees `app.current_organization_public_id`; the organization and role are
 *   resolved by public id, then the repository is invoked.
 * - **Failure modes:** `NotFoundError` when the organization or role does not
 *   exist (or has been soft-deleted); Zod `ValidationError` from
 *   {@link validatePutMemberRolePermissions} / {@link validatePatchMemberRolePermissions} for
 *   malformed input; `ForbiddenError` on a locked
 *   role (`role_locked` — Owner, Admin) and on the role the owner holds as their main one
 *   (`owner_role_fixed`).
 * - **Side effects:** {@link put} replaces the role's entire permission set
 *   (DELETE then INSERT); {@link patch} writes only the codes that change. Both hold the role's
 *   row lock, so saves of one role run one after the other, then call
 *   {@link invalidateOrganizationPermissions} so every member holding the role
 *   re-resolves their permissions on the next request (a role's permission set
 *   change can affect many users, so the whole organization namespace is bumped). A save that takes
 *   `task:read` or `branch:read` away also lets the app hand on its members' open tasks they can no longer open
 *   ({@link MemberRolePermissionService.wireAccessRelease}, QA #171), in the same transaction.
 * - **Notes:** `listPermissionCodesForRole` is the read path consumed by
 *   {@link MembershipService.getPermissions}; it returns only `permission_code`
 *   strings and does not enforce organization context (callers must already be inside
 *   one).
 */
export class MemberRolePermissionService {
  constructor(
    private readonly organizationRepository: OrganizationRepository,
    private readonly memberRoleRepository: MemberRoleRepository,
    private readonly memberRolePermissionRepository: MemberRolePermissionRepository,
    private readonly authorizationService: AuthorizationService,
    private readonly permissionRepository: PermissionRepository,
    private readonly membershipRepository: MembershipRepository,
  ) {}

  /** The app's hand-over of what members can no longer open; null in minimal test harnesses. */
  private accessRelease: Pick<MembershipLeavePort, 'releaseLostAccess'> | null = null;

  /**
   * Late-wires the app's hand-over (iteration 21, QA #171): a role that loses codes — `task:read`,
   * `branch:read` — hands on its members' open tasks they can no longer open.
   */
  wireAccessRelease(accessRelease: Pick<MembershipLeavePort, 'releaseLostAccess'>): void {
    this.accessRelease = accessRelease;
  }

  async listPermissionCodesForRole(role_id: number): Promise<string[]> {
    const rows = await this.memberRolePermissionRepository.findByRoleId(role_id);
    return rows.map((row) => row.permission_code);
  }

  async list({
    scope,
    role_public_id,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    role_public_id: string;
  }) {
    const organization_public_id = scope.organizationPublicId;
    return withAppDatabaseContext({
      scope,
      callback: async () => {
        const organization =
          await this.organizationRepository.findByPublicId(organization_public_id);
        if (!organization) throw new NotFoundError('Organization');
        const role = await this.memberRoleRepository.findByPublicId(
          role_public_id,
          organization.id,
        );
        if (!role) throw new NotFoundError('Role');
        return this.memberRolePermissionRepository.findByRoleId(role.id);
      },
    });
  }

  async put({ scope, role_public_id, body, created_by_user_public_id }: MemberRolePermissionsSave) {
    const { permission_codes } = validatePutMemberRolePermissions(body);
    return this.saveUnderRoleLock({
      scope,
      role_public_id,
      created_by_user_public_id,
      requestedCodes: permission_codes,
      write: ({ roleId, userId }) =>
        this.memberRolePermissionRepository.replace(roleId, permission_codes, userId),
    });
  }

  /**
   * Gives a role some codes and takes others away, leaving the rest of its list alone.
   *
   * @remarks
   * - **Algorithm:** under the role's row lock, inserts only the codes the role lacks and deletes
   *   only those it holds; a code already there, or already gone, changes nothing. Returns the
   *   role's whole list and the codes that really changed.
   * - **Failure modes:** the same as {@link put}.
   * - **Side effects:** as {@link put}; untouched rows keep their `created_by_user_id` and
   *   `created_at`.
   */
  async patch({
    scope,
    role_public_id,
    body,
    created_by_user_public_id,
  }: MemberRolePermissionsSave) {
    const { add_permission_codes = [], remove_permission_codes = [] } =
      validatePatchMemberRolePermissions(body);
    return this.saveUnderRoleLock({
      scope,
      role_public_id,
      created_by_user_public_id,
      requestedCodes: [...add_permission_codes, ...remove_permission_codes],
      write: async ({ roleId, userId, currentCodes }) => {
        const held = new Set(currentCodes);
        const added = add_permission_codes.filter((code) => !held.has(code));
        const removed = remove_permission_codes.filter((code) => held.has(code));
        await this.memberRolePermissionRepository.remove(roleId, removed);
        await this.memberRolePermissionRepository.add(roleId, added, userId);
        const rows = await this.memberRolePermissionRepository.findByRoleId(roleId);
        return { rows, added, removed };
      },
      isUnchanged: ({ added, removed }) => added.length + removed.length === 0,
    });
  }

  /**
   * The one path every change to an existing role's codes takes: lock the role, refuse what may
   * not change, check the caller against every code before and after, write, then drop the
   * organization's cached permissions.
   */
  private async saveUnderRoleLock<T>({
    scope,
    role_public_id,
    created_by_user_public_id,
    requestedCodes,
    write,
    isUnchanged,
  }: Omit<MemberRolePermissionsSave, 'body'> & {
    requestedCodes: string[];
    write: (locked: {
      roleId: number;
      userId: number | null;
      currentCodes: string[];
    }) => Promise<T>;
    /** Whether the save changed nothing, so the cached permissions still hold. */
    isUnchanged?: (result: T) => boolean;
  }): Promise<T> {
    const organization_public_id = scope.organizationPublicId;
    const result = await withAppDatabaseContext({
      scope,
      callback: async () => {
        const organization =
          await this.organizationRepository.findByPublicId(organization_public_id);
        if (!organization) throw new NotFoundError('Organization');
        // The lock comes before the current codes are read, so a save that waited sees what the save
        // before it wrote; a role deleted meanwhile is no longer found.
        const role = await this.memberRoleRepository.findByPublicId(
          role_public_id,
          organization.id,
          { lock: 'update' },
        );
        if (!role) throw new NotFoundError('Role');
        // Launch RC-6 (D40, D81 (4)): a locked role's access is fixed — Owner and Admin are locked.
        if (role.is_locked) {
          throw new ForbiddenError('errors:roleLocked').withReason('role_locked');
        }
        /**
         * Owner-role protection (sec-T2): a `ROLE_UPDATE` holder must not be able to alter
         * the permission set on the role currently assigned to the organization owner — that
         * would strip every permission for everyone holding the role (including the owner)
         * and lock them out of every PERM-gated route until `/transfer-ownership` is invoked.
         * Owner-role permission changes belong to a separate elevated path (admin tooling /
         * future "owner survival" guarantee), not the generic PUT or PATCH.
         */
        const ownerMembership = await this.membershipRepository.findByUserAndOrganization(
          organization.owner_user_id,
          organization.id,
        );
        if (!ownerMembership) {
          throw new NotFoundError('Owner membership');
        }
        // The owner's main role only: their extra roles (D81 (4)) are not what keeps them in.
        if (ownerMembership.role_id === role.id) {
          throw new ForbiddenError('errors:cannotModifyOwnerRolePermissions').withReason(
            'owner_role_fixed',
          );
        }
        /**
         * Held-permissions-on-remove (sec-T2): an empty-array PUT (or partial replacement)
         * is *also* a permission *wipe* — the diff between the role's current set and the
         * requested set is exactly the set of codes being removed. The grant-guard must
         * therefore verify the caller holds every code being **added** AND every code being
         * **removed**, not just the new set. Without this, a delegated `ROLE_UPDATE` holder
         * who does not themselves possess `subscription:manage` could still PUT a smaller
         * set that strips `subscription:manage` from a finance role — a downgrade attack
         * the guard would have refused for the equivalent grant. A PATCH is held to the same
         * rule: every code of the role before and after (RP6).
         */
        const currentCodes = await this.listPermissionCodesForRole(role.id);
        await assertCallerCanGrantPermissionCodes({
          authorizationService: this.authorizationService,
          permissionRepository: this.permissionRepository,
          callerUserPublicId: created_by_user_public_id,
          organizationPublicId: organization_public_id,
          requestedPermissionCodes: [...new Set([...requestedCodes, ...currentCodes])],
        });
        const userId = created_by_user_public_id
          ? await this.organizationRepository.resolveUserIdByPublicId(created_by_user_public_id)
          : null;
        const written = await write({ roleId: role.id, userId: userId ?? null, currentCodes });
        // QA #171: `task:read` or `branch:read` taken away may leave members with tasks they can
        // no longer open; no other code decides who may own a task.
        if (this.accessRelease !== null) {
          const codesNow = new Set(await this.listPermissionCodesForRole(role.id));
          if (
            TASK_ACCESS_CODES.some((code) => currentCodes.includes(code) && !codesNow.has(code))
          ) {
            await this.accessRelease.releaseLostAccess({
              organizationId: organization.id,
              change: { roleId: role.id },
            });
          }
        }
        return written;
      },
    });
    // sec-R11: invalidate AFTER the write transaction commits. Doing it inside the transaction
    // (pre-commit) left a race where a concurrent permission recompute read the old committed set
    // and re-cached it, so a downgraded/removed member kept access until the cache TTL.
    if (!isUnchanged?.(result)) await invalidateOrganizationPermissions(organization_public_id);
    return result;
  }
}
