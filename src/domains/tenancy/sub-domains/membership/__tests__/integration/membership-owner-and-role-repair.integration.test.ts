import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { getOperatorDatabase, getOperatorPool } from '@/tests/helpers/operator-database.js';
import { createTestOrganization } from '@/tests/factories/organization.factory.js';
import { createTestUser } from '@/tests/factories/user.factory.js';
import {
  createMembership,
  createRoleWithPermissions,
  seedAllPermissions,
} from '@/domains/tenancy/__tests__/factories/permission.factory.js';
import { roles } from '@/domains/tenancy/sub-domains/member-roles/member-role.schema.js';
import { membership_additional_roles } from '@/domains/tenancy/sub-domains/membership/membership-additional-roles/membership-additional-roles.schema.js';
import { MEMBERSHIP_STATUS } from '@/domains/tenancy/sub-domains/membership/membership.constants.js';
import { memberships } from '@/domains/tenancy/sub-domains/membership/membership.schema.js';
import { TENANCY_PERMISSIONS } from '@/domains/tenancy/tenancy.permissions.js';
import { users } from '@/domains/user/user.schema.js';

const REPAIR = '20261229131500_repair_owner_memberships_and_held_roles.sql';

/**
 * What bugs 13 and 15 left behind (iteration fix-lane-ten-edge-cases-2026-12-29-ysop, LT12): each
 * record is damaged here as the race damaged it, the repair migration runs, and a re-run changes
 * nothing.
 */
describe('Repair of locked-out owners and held roles (fix-lane-ten-edge-cases)', () => {
  beforeEach(async () => {
    await cleanupDatabase();
    await seedAllPermissions();
  });

  /**
   * Runs the repair in one transaction, as the runner does — under a role RLS applies to — and
   * answers what it leaves for a person.
   */
  async function repair(): Promise<string[]> {
    const contents = await readFile(resolve(process.cwd(), 'migrations', REPAIR), 'utf8');
    const statements = contents
      .split(/\n--> statement-breakpoint\s*\n?/g)
      .map((statement) => statement.trim())
      .filter((statement) => statement.length > 0);
    const client = await getOperatorPool().connect();
    const notices: string[] = [];
    const collect = (notice: { message?: string | undefined }) =>
      notices.push(notice.message ?? '');
    client.on('notice', collect);
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE clinozy_be_owner');
      for (const statement of statements) await client.query(statement);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.off('notice', collect);
      client.release();
    }
    return notices.filter((notice) => notice.startsWith('left for a person'));
  }

  const role = (organizationId: number, name?: string) =>
    createRoleWithPermissions({
      organizationId,
      permissionCodes: [TENANCY_PERMISSIONS.ORGANIZATION_READ],
      ...(name === undefined ? {} : { name }),
    });

  /** A clinic whose owner's membership is left as `damage` says. */
  async function clinicWithOwner(
    damage: Partial<typeof memberships.$inferInsert> = { status: MEMBERSHIP_STATUS.ACTIVE },
  ) {
    const owner = await createTestUser({ email: `owner-${randomUUID()}@test.com` });
    const organization = await createTestOrganization({ ownerUserId: owner.id });
    const ownerRole = await role(organization.id);
    const membership = await createMembership({
      userId: owner.id,
      organizationId: organization.id,
      roleId: ownerRole.id,
    });
    await getOperatorDatabase()
      .update(memberships)
      .set(damage)
      .where(eq(memberships.id, membership.id));
    return { owner, organization, ownerRole, membership };
  }

  async function memberWithRole(organizationId: number, roleId: number) {
    const user = await createTestUser({ email: `member-${randomUUID()}@test.com` });
    return createMembership({ userId: user.id, organizationId, roleId });
  }

  const deleteRole = (roleId: number) =>
    getOperatorDatabase()
      .update(roles)
      .set({ deleted_at: new Date(), delete_reason: 'mistake' })
      .where(eq(roles.id, roleId));

  /** Every membership and role as stored, to see what a run changed. */
  const everything = async () => ({
    memberships: await getOperatorDatabase()
      .select()
      .from(memberships)
      .orderBy(asc(memberships.id)),
    roles: await getOperatorDatabase().select().from(roles).orderBy(asc(roles.id)),
  });

  async function membershipState(id: number) {
    const [row] = await getOperatorDatabase()
      .select({ status: memberships.status, ended: memberships.deleted_at })
      .from(memberships)
      .where(eq(memberships.id, id));
    return row;
  }

  async function isRoleLive(id: number) {
    const [row] = await getOperatorDatabase()
      .select({ deleted: roles.deleted_at })
      .from(roles)
      .where(eq(roles.id, id));
    return row!.deleted === null;
  }

  const ended = { deleted_at: new Date(), delete_reason: 'not_needed' };
  const active = { status: MEMBERSHIP_STATUS.ACTIVE, ended: null };

  it('lets a suspended or removed owner in again, and leaves everyone else as they are', async () => {
    const suspended = await clinicWithOwner({ status: MEMBERSHIP_STATUS.SUSPENDED });
    const removed = await clinicWithOwner(ended);
    const accountDeleted = await clinicWithOwner({
      deleted_at: new Date(),
      delete_reason: 'account_deleted',
    });
    const healthy = await clinicWithOwner();
    const colleague = await memberWithRole(suspended.organization.id, suspended.ownerRole.id);
    await getOperatorDatabase()
      .update(memberships)
      .set({ status: MEMBERSHIP_STATUS.SUSPENDED })
      .where(eq(memberships.id, colleague.id));

    await repair();

    expect(await membershipState(suspended.membership.id)).toEqual(active);
    expect(await membershipState(removed.membership.id)).toEqual(active);
    expect(await membershipState(healthy.membership.id)).toEqual(active);
    expect((await membershipState(accountDeleted.membership.id))?.ended).not.toBeNull();
    expect(await membershipState(colleague.id)).toEqual({
      status: MEMBERSHIP_STATUS.SUSPENDED,
      ended: null,
    });

    const once = await everything();
    await repair();
    expect(await everything()).toEqual(once);
  });

  it('gives an owner a colleague has invited back the Owner role again, not the invite’s', async () => {
    const { organization, ownerRole, membership } = await clinicWithOwner();
    await getOperatorDatabase()
      .update(roles)
      .set({ name: 'Owner', is_system: true })
      .where(eq(roles.id, ownerRole.id));
    const invitedWith = await role(organization.id);
    await getOperatorDatabase()
      .update(memberships)
      .set({ status: MEMBERSHIP_STATUS.INVITED, joined_at: null, role_id: invitedWith.id })
      .where(eq(memberships.id, membership.id));

    await repair();

    expect(await membershipState(membership.id)).toEqual(active);
    const [row] = await getOperatorDatabase()
      .select({ role_id: memberships.role_id, joined_at: memberships.joined_at })
      .from(memberships)
      .where(eq(memberships.id, membership.id));
    expect(row!.role_id).toBe(ownerRole.id);
    expect(row!.joined_at).not.toBeNull();
  });

  it('names every clinic a person has to find an owner for, and no other', async () => {
    const membershipEnded = await clinicWithOwner({
      deleted_at: new Date(),
      delete_reason: 'account_deleted',
    });
    // As the old account deletion left it: the owner guard skipped the membership, the account went.
    const accountGone = await clinicWithOwner();
    const accountGoing = await clinicWithOwner();
    await clinicWithOwner({ status: MEMBERSHIP_STATUS.SUSPENDED });
    await getOperatorDatabase()
      .update(users)
      .set({ deletion_started_at: new Date(), deleted_at: new Date() })
      .where(eq(users.id, accountGone.owner.id));
    await getOperatorDatabase()
      .update(users)
      .set({ deletion_started_at: new Date() })
      .where(eq(users.id, accountGoing.owner.id));

    const left = await repair();

    expect(left.sort()).toEqual(
      [membershipEnded, accountGone, accountGoing]
        .map(
          ({ organization }) =>
            `left for a person: ${organization.public_id} has no owner who can open it`,
        )
        .sort(),
    );
  });

  it('keeps an owner’s live membership and leaves their older ended one ended', async () => {
    const { owner, organization, ownerRole, membership } = await clinicWithOwner(ended);
    const again = await createMembership({
      userId: owner.id,
      organizationId: organization.id,
      roleId: ownerRole.id,
    });
    await repair();
    expect(await membershipState(again.id)).toEqual(active);
    expect((await membershipState(membership.id))?.ended).not.toBeNull();
  });

  it('brings back a deleted role a live member holds, and only that', async () => {
    const { organization, ownerRole } = await clinicWithOwner();
    const heldAsMain = await role(organization.id, 'Evening shift');
    const heldAsExtra = await role(organization.id, 'Night desk');
    const heldByAnEndedMember = await role(organization.id, 'Old desk');
    const heldByNobody = await role(organization.id, 'Spare');
    const nameTaken = await role(organization.id, 'Front');
    await memberWithRole(organization.id, heldAsMain.id);
    const extraHolder = await memberWithRole(organization.id, ownerRole.id);
    await getOperatorDatabase().insert(membership_additional_roles).values({
      membership_id: extraHolder.id,
      role_id: heldAsExtra.id,
      organization_id: organization.id,
      position: 1,
    });
    const gone = await memberWithRole(organization.id, heldByAnEndedMember.id);
    await getOperatorDatabase().update(memberships).set(ended).where(eq(memberships.id, gone.id));
    await memberWithRole(organization.id, nameTaken.id);
    for (const one of [heldAsMain, heldAsExtra, heldByAnEndedMember, heldByNobody, nameTaken]) {
      await deleteRole(one.id);
    }
    await role(organization.id, 'Front');

    const left = await repair();

    expect(left).toHaveLength(1);
    expect(left[0]).toContain('holds a deleted role whose name another role has');
    expect(await isRoleLive(heldAsMain.id)).toBe(true);
    expect(await isRoleLive(heldAsExtra.id)).toBe(true);
    expect(await isRoleLive(heldByAnEndedMember.id)).toBe(false);
    expect(await isRoleLive(heldByNobody.id)).toBe(false);
    expect(await isRoleLive(nameTaken.id)).toBe(false);

    const once = await everything();
    await repair();
    expect(await everything()).toEqual(once);
  });
});
