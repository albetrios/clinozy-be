import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import {
  injectAuthenticated,
  injectUnauthenticated,
} from '@/tests/helpers/test-http-inject.helper.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { createTestUser } from '@/tests/factories/user.factory.js';
import { createTestOrganization } from '@/tests/factories/organization.factory.js';
import { createTestNotification } from '@/tests/factories/notification.factory.js';
import { generateTestToken } from '@/tests/helpers/test-auth.js';
import {
  seedPermissions,
  createRoleWithPermissions,
  createMembership,
} from '@/domains/tenancy/__tests__/factories/permission.factory.js';
import { testApiPath } from '@/tests/helpers/test-api-prefix.helper.js';

const PERMISSIONS = ['notify:read'];

describe('Notification Sub-Domain — Integration', () => {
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
    await seedPermissions(PERMISSIONS);
  });

  async function createAuthorizedContext() {
    const user = await createTestUser();
    const organization = await createTestOrganization({ ownerUserId: user.id });
    const role = await createRoleWithPermissions({
      organizationId: organization.id,
      permissionCodes: PERMISSIONS,
    });
    await createMembership({
      userId: user.id,
      organizationId: organization.id,
      roleId: role.id,
    });
    const token = await generateTestToken({
      userId: user.public_id,
      organizationPublicId: organization.public_id,
    });
    return { user, organization, token };
  }

  it('returns 401 without authentication', async () => {
    const response = await injectUnauthenticated(app, {
      method: 'GET',
      url: testApiPath('/notify/notifications'),
    });
    expect(response.statusCode).toBe(401);
  });

  it('returns 200 for authorized notification list', async () => {
    const { token } = await createAuthorizedContext();
    const response = await injectAuthenticated(app, {
      method: 'GET',
      url: testApiPath('/notify/notifications'),
      token,
    });
    expect(response.statusCode).toBe(200);
  });

  /**
   * `POST /notify/notifications/mark-all-read` was the worst-covered route in the domain: it
   * declares 200, and the only HTTP case anywhere was a 401. The `updated_count` payload was
   * proven in the controller unit and again in the repository DB unit — but nothing proved the
   * route wiring between the two, which is exactly where a status-policy or serializer
   * regression would land.
   */
  describe('POST /api/v1/notify/notifications/mark-all-read', () => {
    it('returns 200 with updated_count matching the rows marked', async () => {
      const { user, organization, token } = await createAuthorizedContext();
      for (let index = 0; index < 3; index += 1) {
        await createTestNotification({
          userId: user.id,
          organizationId: organization.id,
          title: `Unread ${String(index)}`,
        });
      }

      const response = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/notify/notifications/mark-all-read'),
        token,
      });

      // 200 is the method→status policy for POST, enforced by the middleware rewrite — this is
      // the only place it is observed for this route.
      expect(response.statusCode, response.body).toBe(200);
      const body = response.json() as { data?: { updated_count?: number } };
      expect(body.data?.updated_count).toBe(3);
    });

    it('returns 200 with updated_count 0 when nothing is unread', async () => {
      const { token } = await createAuthorizedContext();

      const response = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/notify/notifications/mark-all-read'),
        token,
      });

      expect(response.statusCode, response.body).toBe(200);
      const body = response.json() as { data?: { updated_count?: number } };
      expect(body.data?.updated_count).toBe(0);
    });

    it('counts only the caller-owned notifications', async () => {
      // markAllReadForUser is user-scoped. A count that leaked another user's rows would be a
      // cross-tenant read surfacing as a number.
      const { user, organization, token } = await createAuthorizedContext();
      const otherUser = await createTestUser({ email: `other-${Date.now()}@test.com` });
      await createTestNotification({ userId: user.id, organizationId: organization.id });
      await createTestNotification({ userId: otherUser.id, organizationId: organization.id });
      await createTestNotification({ userId: otherUser.id, organizationId: organization.id });

      const response = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/notify/notifications/mark-all-read'),
        token,
      });

      expect(response.statusCode, response.body).toBe(200);
      const body = response.json() as { data?: { updated_count?: number } };
      expect(body.data?.updated_count).toBe(1);
    });

    it('is effectively idempotent — a second call reports nothing left to mark', async () => {
      const { user, organization, token } = await createAuthorizedContext();
      await createTestNotification({ userId: user.id, organizationId: organization.id });

      const first = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/notify/notifications/mark-all-read'),
        token,
      });
      const second = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/notify/notifications/mark-all-read'),
        token,
      });

      expect((first.json() as { data?: { updated_count?: number } }).data?.updated_count).toBe(1);
      expect((second.json() as { data?: { updated_count?: number } }).data?.updated_count).toBe(0);
    });

    it('returns 401 without authentication', async () => {
      const response = await injectUnauthenticated(app, {
        method: 'POST',
        url: testApiPath('/notify/notifications/mark-all-read'),
      });
      expect(response.statusCode).toBe(401);
    });
  });

  /**
   * The list, the unread count and mark-all-read take the open organization from the signed `org`
   * claim: a person in two clinics must not see, count or clear the other clinic's notices.
   */
  describe('the bell answers only for the open organization', () => {
    async function createTwoOrganizationContext() {
      const { user, organization: organizationA, token: tokenA } = await createAuthorizedContext();
      const organizationB = await createTestOrganization({ ownerUserId: user.id });
      const roleB = await createRoleWithPermissions({
        organizationId: organizationB.id,
        permissionCodes: PERMISSIONS,
      });
      await createMembership({
        userId: user.id,
        organizationId: organizationB.id,
        roleId: roleB.id,
      });
      const tokenB = await generateTestToken({
        userId: user.public_id,
        organizationPublicId: organizationB.public_id,
      });
      for (const title of ['Clinic A one', 'Clinic A two', 'Clinic A three']) {
        await createTestNotification({ userId: user.id, organizationId: organizationA.id, title });
      }
      await createTestNotification({
        userId: user.id,
        organizationId: organizationB.id,
        title: 'Clinic B',
      });
      await createTestNotification({
        userId: user.id,
        organizationId: null,
        title: 'No organization',
      });
      const tokenNoOrganization = await generateTestToken({ userId: user.public_id });
      return { tokenA, tokenB, tokenNoOrganization };
    }

    it('lists only the open organization and the no-organization notices', async () => {
      const { tokenB } = await createTwoOrganizationContext();

      const response = await injectAuthenticated(app, {
        method: 'GET',
        url: testApiPath('/notify/notifications'),
        token: tokenB,
      });

      expect(response.statusCode, response.body).toBe(200);
      const titles = (response.json() as { data: { title: string }[] }).data.map(
        (notification) => notification.title,
      );
      expect(titles.sort()).toEqual(['Clinic B', 'No organization']);
    });

    it('counts only the open organization and the no-organization unread notices', async () => {
      const { tokenB } = await createTwoOrganizationContext();

      const response = await injectAuthenticated(app, {
        method: 'GET',
        url: testApiPath('/notify/notifications/unread-count'),
        token: tokenB,
      });

      expect(response.statusCode, response.body).toBe(200);
      expect((response.json() as { data: { count: number } }).data.count).toBe(2);
    });

    it('never serves the count cached in one organization to another organization', async () => {
      // Clinic A's count (3 + the no-organization one) is read first and cached for the user; switching to
      // Clinic B must recount, not hand Clinic B the cached 4.
      const { tokenA, tokenB } = await createTwoOrganizationContext();
      const readCount = async (token: string) => {
        const response = await injectAuthenticated(app, {
          method: 'GET',
          url: testApiPath('/notify/notifications/unread-count'),
          token,
        });
        expect(response.statusCode, response.body).toBe(200);
        return (response.json() as { data: { count: number } }).data.count;
      };

      expect(await readCount(tokenA)).toBe(4);
      expect(await readCount(tokenB)).toBe(2);
    });

    it('answers only for the no-organization notices when no organization is open', async () => {
      const { tokenA, tokenNoOrganization } = await createTwoOrganizationContext();

      const list = await injectAuthenticated(app, {
        method: 'GET',
        url: testApiPath('/notify/notifications'),
        token: tokenNoOrganization,
      });
      expect(list.statusCode, list.body).toBe(200);
      expect(
        (list.json() as { data: { title: string }[] }).data.map(
          (notification) => notification.title,
        ),
      ).toEqual(['No organization']);

      const count = await injectAuthenticated(app, {
        method: 'GET',
        url: testApiPath('/notify/notifications/unread-count'),
        token: tokenNoOrganization,
      });
      expect(count.statusCode, count.body).toBe(200);
      expect((count.json() as { data: { count: number } }).data.count).toBe(1);

      const markAll = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/notify/notifications/mark-all-read'),
        token: tokenNoOrganization,
      });
      expect(markAll.statusCode, markAll.body).toBe(200);
      expect((markAll.json() as { data: { updated_count: number } }).data.updated_count).toBe(1);

      const organizationACount = await injectAuthenticated(app, {
        method: 'GET',
        url: testApiPath('/notify/notifications/unread-count'),
        token: tokenA,
      });
      expect(organizationACount.statusCode, organizationACount.body).toBe(200);
      expect((organizationACount.json() as { data: { count: number } }).data.count).toBe(3);
    });

    it('marks only the open organization and the no-organization notices read, leaving the other organization unread', async () => {
      const { tokenA, tokenB } = await createTwoOrganizationContext();

      const markAll = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/notify/notifications/mark-all-read'),
        token: tokenB,
      });
      expect(markAll.statusCode, markAll.body).toBe(200);
      expect((markAll.json() as { data: { updated_count: number } }).data.updated_count).toBe(2);

      const organizationAList = await injectAuthenticated(app, {
        method: 'GET',
        url: testApiPath('/notify/notifications'),
        token: tokenA,
      });
      const organizationANotifications = (
        organizationAList.json() as { data: { title: string; is_read: boolean }[] }
      ).data.filter((notification) => notification.title.startsWith('Clinic A'));
      expect(organizationANotifications).toHaveLength(3);
      expect(organizationANotifications.every((notification) => !notification.is_read)).toBe(true);
    });
  });
});
