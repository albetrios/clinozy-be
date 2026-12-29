import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { testApiPath } from '@/tests/helpers/test-api-prefix.helper.js';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { injectAuthenticated } from '@/tests/helpers/test-http-inject.helper.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { getOperatorDatabase } from '@/tests/helpers/operator-database.js';
import { generateTestToken } from '@/tests/helpers/test-auth.js';
import { createTestUser } from '@/tests/factories/user.factory.js';
import {
  createMembership,
  createRoleWithPermissions,
  seedAllPermissions,
} from '@/domains/tenancy/__tests__/factories/permission.factory.js';
import { provisionOrganizationWithOwner } from '@/domains/tenancy/sub-domains/organization/organization-provisioning.js';
import { MEMBERSHIP_STATUS } from '@/domains/tenancy/sub-domains/membership/membership.constants.js';
import { memberships } from '@/domains/tenancy/sub-domains/membership/membership.schema.js';
import { membership_additional_roles } from '@/domains/tenancy/sub-domains/membership/membership-additional-roles/membership-additional-roles.schema.js';
import { roles } from '@/domains/tenancy/sub-domains/member-roles/member-role.schema.js';
import { organizations } from '@/domains/tenancy/sub-domains/organization/organization.schema.js';
import { TENANCY_PERMISSIONS } from '@/domains/tenancy/tenancy.permissions.js';
import { users } from '@/domains/user/user.schema.js';
import { generatePublicId } from '@/shared/utils/identity/public-id.util.js';

/** How often each pair is sent together; before the fix nearly every try broke the rule. */
const ROUNDS = 5;

type Answer = { statusCode: number; body: string };
const reasonOf = (answer: Answer) =>
  (JSON.parse(answer.body) as { error?: { reason?: string } }).error?.reason;

/**
 * Two writes about one member sent at the same moment run one after the other, so the second sees
 * what the first did: the owner is always an active member (bug 13), and nobody live holds a deleted
 * role (bugs 14, 15).
 */
describe('Membership writes take turns', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    const { app: testApplication } = await createTestApp();
    app = testApplication;
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanupDatabase();
    await seedAllPermissions();
  });

  async function send(options: {
    token: string;
    method: 'POST' | 'PATCH' | 'DELETE';
    path: string;
    payload?: Record<string, unknown>;
  }): Promise<Answer> {
    const response = await injectAuthenticated(app, {
      method: options.method,
      url: testApiPath(options.path),
      token: options.token,
      headers: { 'x-idempotency-key': `idem-${randomUUID()}` },
      ...(options.payload === undefined ? {} : { payload: options.payload }),
    });
    return { statusCode: response.statusCode, body: response.body };
  }

  /** A provisioned clinic with its owner, two Admins and a role nobody holds. */
  async function clinic() {
    const owner = await createTestUser({ email: `owner-${randomUUID()}@test.com` });
    const { organization, roleId: ownerRoleId } = await provisionOrganizationWithOwner({
      name: 'Turns Clinic',
      slug: `turns-${generatePublicId('organization').slice(4, 14)}`,
      type: 'TEAM',
      ownerUserId: owner.id,
    });
    const [adminRole] = await getOperatorDatabase()
      .select({ id: roles.id, public_id: roles.public_id })
      .from(roles)
      .where(and(eq(roles.organization_id, organization.id), eq(roles.name, 'Admin')));
    const member = async (name: string) => {
      const user = await createTestUser({ email: `${name}-${randomUUID()}@test.com` });
      const membership = await createMembership({
        userId: user.id,
        organizationId: organization.id,
        roleId: adminRole!.id,
      });
      return { user, membership, token: await tokenFor(user.public_id, organization.public_id) };
    };
    const successor = await member('successor');
    const admin = await member('admin');
    const spareRole = await createRoleWithPermissions({
      organizationId: organization.id,
      permissionCodes: [TENANCY_PERMISSIONS.ORGANIZATION_READ],
    });
    return {
      owner,
      organization,
      ownerRoleId,
      adminRole: adminRole!,
      successor,
      admin,
      spareRole,
      ownerToken: await tokenFor(owner.public_id, organization.public_id),
    };
  }

  type Clinic = Awaited<ReturnType<typeof clinic>>;

  const tokenFor = (userId: string, organizationPublicId: string) =>
    generateTestToken({ userId, organizationPublicId, stepUp: true });

  const transfer = (fixture: Clinic, payload: Record<string, unknown> = {}) =>
    send({
      token: fixture.ownerToken,
      method: 'POST',
      path: '/tenancy/organization/transfer-ownership',
      payload: { new_owner_user_id: fixture.successor.user.public_id, ...payload },
    });

  const membershipPath = (fixture: Clinic) =>
    `/tenancy/organization/memberships/${fixture.successor.membership.public_id}`;

  async function expectOwnerCanOpen(organizationId: number) {
    const [row] = await getOperatorDatabase()
      .select({
        status: memberships.status,
        ended: memberships.deleted_at,
        account_deleted: users.deleted_at,
      })
      .from(organizations)
      .innerJoin(users, eq(users.id, organizations.owner_user_id))
      .innerJoin(
        memberships,
        and(
          eq(memberships.organization_id, organizations.id),
          eq(memberships.user_id, organizations.owner_user_id),
        ),
      )
      .where(eq(organizations.id, organizationId));
    expect(row).toEqual({ status: MEMBERSHIP_STATUS.ACTIVE, ended: null, account_deleted: null });
  }

  /** No live member holds a deleted role, as their main or an extra one. */
  async function expectNobodyHoldsADeletedRole(organizationId: number) {
    const held = await getOperatorDatabase()
      .select({
        ended: memberships.deleted_at,
        main_deleted: roles.deleted_at,
      })
      .from(memberships)
      .innerJoin(roles, eq(roles.id, memberships.role_id))
      .where(eq(memberships.organization_id, organizationId));
    expect(held.filter((row) => row.ended === null && row.main_deleted !== null)).toEqual([]);
    const extra = await getOperatorDatabase()
      .select({ ended: memberships.deleted_at, extra_deleted: roles.deleted_at })
      .from(membership_additional_roles)
      .innerJoin(memberships, eq(memberships.id, membership_additional_roles.membership_id))
      .innerJoin(roles, eq(roles.id, membership_additional_roles.role_id))
      .where(eq(memberships.organization_id, organizationId));
    expect(extra.filter((row) => row.ended === null && row.extra_deleted !== null)).toEqual([]);
  }

  const succeeded = (answer: Answer) => answer.statusCode < 300;

  describe('an ownership transfer and the end of the new owner’s access (bug 13)', () => {
    const others: Record<string, (fixture: Clinic) => Promise<Answer>> = {
      'being suspended': (fixture) =>
        send({
          token: fixture.admin.token,
          method: 'PATCH',
          path: membershipPath(fixture),
          payload: { status: 'suspended' },
        }),
      'being removed': (fixture) =>
        send({
          token: fixture.admin.token,
          method: 'DELETE',
          path: `${membershipPath(fixture)}?reason=not_needed`,
        }),
      leaving: (fixture) =>
        send({
          token: fixture.successor.token,
          method: 'POST',
          path: '/tenancy/organization/leave',
        }),
      'deleting their account': (fixture) =>
        send({ token: fixture.successor.token, method: 'DELETE', path: '/users/me' }),
    };

    for (const [name, other] of Object.entries(others)) {
      it(`lets one of the two through: the new owner ${name}`, async () => {
        for (let round = 0; round < ROUNDS; round += 1) {
          const fixture = await clinic();
          const answers = await Promise.all(
            round % 2 === 0
              ? [transfer(fixture), other(fixture)]
              : [other(fixture), transfer(fixture)],
          );
          expect(
            answers.filter(succeeded),
            JSON.stringify(answers.map((answer) => [answer.statusCode, answer.body])),
          ).toHaveLength(1);
          expect(answers.every((answer) => answer.statusCode < 500)).toBe(true);
          await expectOwnerCanOpen(fixture.organization.id);
        }
      });
    }

    it('never suspends a person just made owner when the plan loses its seats', async () => {
      for (let round = 0; round < ROUNDS; round += 1) {
        const fixture = await clinic();
        await Promise.all([
          transfer(fixture),
          app.tenancyDomain.membershipService.suspendExcessActiveMembersToFitCeiling({
            organizationPublicId: fixture.organization.public_id,
            ceiling: 1,
          }),
        ]);
        await expectOwnerCanOpen(fixture.organization.id);
      }
    });

    it('leaves the whole account of a person made owner as it was when its deletion is refused', async () => {
      const fixture = await clinic();
      const elsewhere = await clinic();
      const colleague = await createMembership({
        userId: fixture.successor.user.id,
        organizationId: elsewhere.organization.id,
        roleId: elsewhere.adminRole.id,
      });
      const [handedOver, refused] = await Promise.all([
        transfer(fixture),
        send({ token: fixture.successor.token, method: 'DELETE', path: '/users/me' }),
      ]);
      // Whichever came first, the other left nothing half done.
      expect([handedOver, refused].filter(succeeded)).toHaveLength(1);
      const [account] = await getOperatorDatabase()
        .select({ started: users.deletion_started_at })
        .from(users)
        .where(eq(users.id, fixture.successor.user.id));
      const [stillThere] = await getOperatorDatabase()
        .select({ ended: memberships.deleted_at })
        .from(memberships)
        .where(eq(memberships.id, colleague.id));
      expect(account!.started === null).toBe(succeeded(handedOver));
      expect(stillThere!.ended === null).toBe(succeeded(handedOver));
      await expectOwnerCanOpen(fixture.organization.id);
    });

    it('lets one of the two through: a person creating a clinic and deleting their account', async () => {
      for (let round = 0; round < ROUNDS; round += 1) {
        const person = await createTestUser({ email: `alone-${randomUUID()}@test.com` });
        const token = await generateTestToken({ userId: person.public_id });
        const create = () =>
          send({
            token,
            method: 'POST',
            path: '/tenancy/organizations',
            payload: { name: `Alone ${round}` },
          });
        const remove = () => send({ token, method: 'DELETE', path: '/users/me' });
        const answers = await Promise.all(
          round % 2 === 0 ? [create(), remove()] : [remove(), create()],
        );
        const owned = await getOperatorDatabase()
          .select({ account_deleted: users.deleted_at, started: users.deletion_started_at })
          .from(organizations)
          .innerJoin(users, eq(users.id, organizations.owner_user_id))
          .where(and(eq(organizations.owner_user_id, person.id), eq(organizations.type, 'TEAM')));
        expect(
          owned.filter((row) => row.account_deleted !== null || row.started !== null),
          JSON.stringify(answers.map((answer) => [answer.statusCode, answer.body])),
        ).toEqual([]);
      }
    });

    it('refuses to hand a clinic to a person whose account deletion has started', async () => {
      const fixture = await clinic();
      await getOperatorDatabase()
        .update(users)
        .set({ deletion_started_at: new Date() })
        .where(eq(users.id, fixture.successor.user.id));
      const refused = await transfer(fixture);
      expect(refused.statusCode, refused.body).toBe(409);
      await expectOwnerCanOpen(fixture.organization.id);
    });
  });

  describe('giving a role and deleting it (bug 15)', () => {
    /** By another manager than the one who gives it, as when it was reported. */
    const deleteSpareRole = (fixture: Clinic) =>
      send({
        token: fixture.admin.token,
        method: 'DELETE',
        path: `/tenancy/organization/roles/${fixture.spareRole.public_id}?reason=not_needed`,
      });
    const givers: Record<string, (fixture: Clinic) => Promise<Answer>> = {
      'as the main role': (fixture) =>
        send({
          token: fixture.ownerToken,
          method: 'PATCH',
          path: membershipPath(fixture),
          payload: { role_ids: [fixture.spareRole.public_id] },
        }),
      'as an extra role': (fixture) =>
        send({
          token: fixture.ownerToken,
          method: 'PATCH',
          path: membershipPath(fixture),
          payload: { role_ids: [fixture.adminRole.public_id, fixture.spareRole.public_id] },
        }),
      'with an invite': (fixture) =>
        send({
          token: fixture.ownerToken,
          method: 'POST',
          path: '/tenancy/organization/memberships',
          payload: {
            email: `invited-${randomUUID()}@test.com`,
            role_ids: [fixture.spareRole.public_id],
          },
        }),
      'to the former owner': (fixture) =>
        transfer(fixture, { former_owner_role_id: fixture.spareRole.public_id }),
    };

    for (const [name, give] of Object.entries(givers)) {
      it(`lets one of the two through: a role given ${name}`, async () => {
        for (let round = 0; round < ROUNDS; round += 1) {
          const fixture = await clinic();
          const answers = await Promise.all(
            round % 2 === 0
              ? [give(fixture), deleteSpareRole(fixture)]
              : [deleteSpareRole(fixture), give(fixture)],
          );
          expect(
            answers.filter(succeeded),
            JSON.stringify(answers.map((answer) => [answer.statusCode, answer.body])),
          ).toHaveLength(1);
          expect(answers.every((answer) => answer.statusCode < 500)).toBe(true);
          await expectNobodyHoldsADeletedRole(fixture.organization.id);
        }
      });
    }
  });

  describe('bringing back a person whose role is gone (bug 14)', () => {
    /** Gives the member `roleIds`, removes them, then deletes the spare role. */
    async function removedThenRoleDeleted(roleIdsOf: (fixture: Clinic) => string[]) {
      const fixture = await clinic();
      for (const step of [
        () =>
          send({
            token: fixture.ownerToken,
            method: 'PATCH',
            path: membershipPath(fixture),
            payload: { role_ids: roleIdsOf(fixture) },
          }),
        () =>
          send({
            token: fixture.ownerToken,
            method: 'DELETE',
            path: `${membershipPath(fixture)}?reason=not_needed`,
          }),
        () =>
          send({
            token: fixture.ownerToken,
            method: 'DELETE',
            path: `/tenancy/organization/roles/${fixture.spareRole.public_id}?reason=not_needed`,
          }),
      ]) {
        const answer = await step();
        expect(succeeded(answer), answer.body).toBe(true);
      }
      return fixture;
    }

    const bringBack = (fixture: Clinic) =>
      send({
        token: fixture.ownerToken,
        method: 'POST',
        path: `${membershipPath(fixture)}/restore`,
      });

    for (const [name, roleIdsOf] of Object.entries({
      main: (fixture: Clinic) => [fixture.spareRole.public_id],
      extra: (fixture: Clinic) => [fixture.adminRole.public_id, fixture.spareRole.public_id],
    })) {
      it(`refuses while the ${name} role is deleted, naming it, and works once it is back`, async () => {
        const fixture = await removedThenRoleDeleted(roleIdsOf);
        const refused = await bringBack(fixture);
        expect(refused.statusCode, refused.body).toBe(409);
        expect(reasonOf(refused)).toBe('membership_role_deleted');
        expect(refused.body).toContain(fixture.spareRole.name);

        const roleBack = await send({
          token: fixture.ownerToken,
          method: 'POST',
          path: `/tenancy/organization/roles/${fixture.spareRole.public_id}/restore`,
        });
        expect(succeeded(roleBack), roleBack.body).toBe(true);
        const back = await bringBack(fixture);
        expect(back.statusCode, back.body).toBe(200);
        expect((JSON.parse(back.body) as { data: { role_ids: string[] } }).data.role_ids).toEqual(
          roleIdsOf(fixture),
        );
      });
    }

    it('lets an invite with another role bring the person back at once', async () => {
      const fixture = await removedThenRoleDeleted((one) => [one.spareRole.public_id]);
      const invited = await send({
        token: fixture.ownerToken,
        method: 'POST',
        path: '/tenancy/organization/memberships',
        payload: {
          email: fixture.successor.user.email,
          role_ids: [fixture.adminRole.public_id],
        },
      });
      expect(invited.statusCode, invited.body).toBe(200);
      const { data } = JSON.parse(invited.body) as { data: { id: string; role_ids: string[] } };
      expect(data).toMatchObject({
        id: fixture.successor.membership.public_id,
        role_ids: [fixture.adminRole.public_id],
      });
    });

    it('takes turns with the delete of the role: one of the two goes through', async () => {
      for (let round = 0; round < ROUNDS; round += 1) {
        const fixture = await clinic();
        for (const step of [
          { method: 'PATCH' as const, payload: { role_ids: [fixture.spareRole.public_id] } },
          { method: 'DELETE' as const, query: '?reason=not_needed' },
        ]) {
          const answer = await send({
            token: fixture.ownerToken,
            method: step.method,
            path: `${membershipPath(fixture)}${step.query ?? ''}`,
            ...(step.payload === undefined ? {} : { payload: step.payload }),
          });
          expect(succeeded(answer), answer.body).toBe(true);
        }
        const answers = await Promise.all([
          bringBack(fixture),
          send({
            token: fixture.ownerToken,
            method: 'DELETE',
            path: `/tenancy/organization/roles/${fixture.spareRole.public_id}?reason=not_needed`,
          }),
        ]);
        expect(
          answers.filter(succeeded),
          JSON.stringify(answers.map((answer) => [answer.statusCode, answer.body])),
        ).toHaveLength(1);
        await expectNobodyHoldsADeletedRole(fixture.organization.id);
      }
    });

    it('never answers with an internal role number for a member whose role is gone', async () => {
      const fixture = await removedThenRoleDeleted((one) => [one.spareRole.public_id]);
      const listed = await injectAuthenticated(app, {
        method: 'GET',
        url: testApiPath(membershipPath(fixture)),
        token: fixture.ownerToken,
      });
      expect(listed.statusCode, listed.body).toBe(200);
      expect((JSON.parse(listed.body) as { data: { role_ids: string[] } }).data.role_ids).toEqual(
        [],
      );
    });
  });
});
