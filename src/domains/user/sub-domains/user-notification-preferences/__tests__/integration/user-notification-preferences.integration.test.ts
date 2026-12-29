import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import {
  injectAuthenticated,
  injectUnauthenticated,
} from '@/tests/helpers/test-http-inject.helper.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { createTestNotificationPolicy } from '@/tests/factories/organization-notification-policy.factory.js';
import { createTestOrganization } from '@/tests/factories/organization.factory.js';
import { createTestUser } from '@/tests/factories/user.factory.js';
import { getOperatorDatabase } from '@/tests/helpers/operator-database.js';
import { organization_notification_policies } from '@/domains/tenancy/sub-domains/organization/organization-notification-policy/organization-notification-policy.schema.js';
import {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_TYPES,
} from '@/shared/constants/notification.constants.js';
import { generateTestToken } from '@/tests/helpers/test-auth.js';
import { testApiPath } from '@/tests/helpers/test-api-prefix.helper.js';

describe('User Notification Preferences Sub-Domain — Integration', () => {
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
  });

  describe('PUT /api/v1/users/me/notification-preferences', () => {
    it('returns 401 without authentication', async () => {
      const response = await injectUnauthenticated(app, {
        method: 'PUT',
        url: testApiPath('/users/me/notification-preferences'),
        payload: { preferences: [] },
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 400 or 422 for invalid preferences payload', async () => {
      const user = await createTestUser();
      const token = await generateTestToken({ userId: user.public_id });
      const response = await injectAuthenticated(app, {
        method: 'PUT',
        url: testApiPath('/users/me/notification-preferences'),
        token,
        payload: { unknown_field: true },
      });
      expect(response.statusCode).toBe(400);
    });

    it('returns 400 (not 500) for a channel outside the allowed set', async () => {
      const user = await createTestUser();
      const token = await generateTestToken({ userId: user.public_id });
      // An unknown channel must be rejected by the DTO, not slip through to the
      // chk_user_notif_prefs_channel database check and surface as a 500.
      const response = await injectAuthenticated(app, {
        method: 'PUT',
        url: testApiPath('/users/me/notification-preferences'),
        token,
        payload: {
          preferences: [
            {
              notification_type: 'billing.usage_threshold',
              channel: 'TELEPATHY',
              is_enabled: true,
            },
          ],
        },
      });
      // Unknown enum value is a request-SHAPE failure → 400 per the response-codes contract
      // (a DTO rejection, not a business-rule 422); it must not reach the DB channel check as a 500.
      expect(response.statusCode).toBe(400);
    });

    it('returns 400 for an organization_id field — preferences are global, the field does not exist', async () => {
      const user = await createTestUser();
      const token = await generateTestToken({ userId: user.public_id });
      // Organization-scoped preferences are tenancy notification policies; the strict body schema
      // refuses the unknown key.
      const response = await injectAuthenticated(app, {
        method: 'PUT',
        url: testApiPath('/users/me/notification-preferences'),
        token,
        payload: {
          preferences: [
            {
              notification_type: 'billing.usage_threshold',
              channel: 'EMAIL',
              organization_id: 12345,
              is_enabled: true,
            },
          ],
        },
      });
      expect(response.statusCode).toBe(400);
    });

    it('accepts a valid uppercase channel', async () => {
      const user = await createTestUser();
      const token = await generateTestToken({ userId: user.public_id });
      const response = await injectAuthenticated(app, {
        method: 'PUT',
        url: testApiPath('/users/me/notification-preferences'),
        token,
        payload: {
          preferences: [
            { notification_type: 'billing.usage_threshold', channel: 'EMAIL', is_enabled: true },
          ],
        },
      });
      expect(response.statusCode).toBe(200);
    });
  });

  describe('GET /api/v1/users/me/notification-preferences', () => {
    it('returns 401 without authentication', async () => {
      const response = await injectUnauthenticated(app, {
        method: 'GET',
        url: testApiPath('/users/me/notification-preferences'),
      });
      expect(response.statusCode).toBe(401);
    });

    /** One switch as the API answers it. */
    type Switch = {
      notification_type: string;
      channel: string;
      is_enabled: boolean;
      is_saved: boolean;
      is_locked: boolean;
    };

    async function readSwitches(token: string): Promise<Switch[]> {
      const response = await injectAuthenticated(app, {
        method: 'GET',
        url: testApiPath('/users/me/notification-preferences'),
        token,
      });
      expect(response.statusCode, response.body).toBe(200);
      return (response.json() as { data: Switch[] }).data;
    }

    const switchOf = (switches: Switch[], type: string, channel: string) =>
      switches.find((one) => one.notification_type === type && one.channel === channel);

    it('answers every switch with what is really sent before any choice (lane ten, bug 41)', async () => {
      const user = await createTestUser();
      const switches = await readSwitches(await generateTestToken({ userId: user.public_id }));

      expect(switches).toHaveLength(NOTIFICATION_TYPES.length * NOTIFICATION_CHANNELS.length);
      expect(switches.some((one) => one.is_saved)).toBe(false);
      const state = (type: string, channel: string) => {
        const one = switchOf(switches, type, channel)!;
        return [one.is_enabled, one.is_locked];
      };
      expect(state('membership.invite_accepted', 'EMAIL')).toEqual([true, false]);
      expect(state('membership.invite_accepted', 'IN_APP')).toEqual([true, false]);
      expect(state('membership.invite_accepted', 'WEB_PUSH')).toEqual([false, false]);
      expect(state('membership.invite_accepted', 'SMS')).toEqual([false, true]);
      expect(state('security.alert', 'EMAIL')).toEqual([true, true]);
      expect(state('system.maintenance', 'IN_APP')).toEqual([true, true]);
      expect(state('security.alert', 'WEB_PUSH')).toEqual([false, false]);
    });

    it('keeps every other switch at its default when one is saved', async () => {
      const user = await createTestUser();
      const token = await generateTestToken({ userId: user.public_id });
      const put = await injectAuthenticated(app, {
        method: 'PUT',
        url: testApiPath('/users/me/notification-preferences'),
        token,
        payload: {
          preferences: [
            {
              notification_type: 'membership.invite_accepted',
              channel: 'IN_APP',
              is_enabled: false,
            },
          ],
        },
      });
      expect(put.statusCode, put.body).toBe(200);
      const answered = (put.json() as { data: Switch[] }).data;
      expect(await readSwitches(token)).toEqual(answered);
      expect(answered.filter((one) => one.is_saved)).toEqual([
        {
          notification_type: 'membership.invite_accepted',
          channel: 'IN_APP',
          is_enabled: false,
          is_saved: true,
          is_locked: false,
        },
      ]);
      expect(switchOf(answered, 'membership.invite_accepted', 'EMAIL')?.is_enabled).toBe(true);
    });

    it('shows what the open organization’s rules decide, and only there', async () => {
      const user = await createTestUser();
      const clinic = await createTestOrganization({ ownerUserId: user.id });
      const otherClinic = await createTestOrganization({ ownerUserId: user.id });
      const rule = (notificationType: string, options: Record<string, unknown>) =>
        createTestNotificationPolicy({
          organizationId: clinic.id,
          notificationType,
          channel: 'EMAIL',
          ...options,
        });
      await rule('billing.payment_failed', { isMandatory: true });
      await rule('billing.payment_succeeded', { defaultEnabled: false });
      const muted = await rule('membership.invite_accepted', {});
      await getOperatorDatabase()
        .update(organization_notification_policies)
        .set({ muted_until: new Date(Date.now() + 3_600_000) })
        .where(eq(organization_notification_policies.id, muted.id));

      const inClinic = async (organizationPublicId: string) => {
        const switches = await readSwitches(
          await generateTestToken({ userId: user.public_id, organizationPublicId }),
        );
        return [
          'billing.payment_failed',
          'billing.payment_succeeded',
          'membership.invite_accepted',
        ].map((type) => {
          const one = switchOf(switches, type, 'EMAIL')!;
          return [one.is_enabled, one.is_locked];
        });
      };
      expect(await inClinic(clinic.public_id)).toEqual([
        [true, true],
        [false, false],
        [false, true],
      ]);
      expect(await inClinic(otherClinic.public_id)).toEqual([
        [true, false],
        [true, false],
        [true, false],
      ]);
    });

    it('keeps the choice of a switch the organization mutes, for when the mute ends', async () => {
      const user = await createTestUser();
      const clinic = await createTestOrganization({ ownerUserId: user.id });
      const token = await generateTestToken({
        userId: user.public_id,
        organizationPublicId: clinic.public_id,
      });
      const save = async (preferences: Record<string, unknown>[]) => {
        const response = await injectAuthenticated(app, {
          method: 'PUT',
          url: testApiPath('/users/me/notification-preferences'),
          token,
          payload: { preferences },
        });
        expect(response.statusCode, response.body).toBe(200);
      };
      const invite = {
        notification_type: 'membership.invite_accepted',
        channel: 'EMAIL',
        is_enabled: true,
      };
      const other = {
        notification_type: 'billing.payment_failed',
        channel: 'EMAIL',
        is_enabled: false,
      };
      await save([invite]);
      const rule = await createTestNotificationPolicy({
        organizationId: clinic.id,
        notificationType: invite.notification_type,
        channel: 'EMAIL',
        defaultEnabled: false,
      });
      const muteUntil = (muted_until: Date | null) =>
        getOperatorDatabase()
          .update(organization_notification_policies)
          .set({ muted_until })
          .where(eq(organization_notification_policies.id, rule.id));
      await muteUntil(new Date(Date.now() + 3_600_000));

      // Left out, then sent back as it reads while muted: neither is the person's choice.
      await save([other]);
      await save([other, { ...invite, is_enabled: false }]);

      await muteUntil(null);
      expect(switchOf(await readSwitches(token), invite.notification_type, 'EMAIL')).toEqual({
        ...invite,
        is_saved: true,
        is_locked: false,
      });
    });

    it('reads back the preference set written by PUT', async () => {
      const user = await createTestUser();
      const token = await generateTestToken({ userId: user.public_id });

      const put = await injectAuthenticated(app, {
        method: 'PUT',
        url: testApiPath('/users/me/notification-preferences'),
        token,
        payload: {
          preferences: [
            { notification_type: 'billing.usage_threshold', channel: 'EMAIL', is_enabled: false },
          ],
        },
      });
      expect(put.statusCode, put.body).toBe(200);

      const read = await injectAuthenticated(app, {
        method: 'GET',
        url: testApiPath('/users/me/notification-preferences'),
        token,
      });
      expect(read.statusCode, read.body).toBe(200);
      expect((read.json() as { data: Array<Record<string, unknown>> }).data).toContainEqual(
        expect.objectContaining({
          notification_type: 'billing.usage_threshold',
          channel: 'EMAIL',
          is_enabled: false,
        }),
      );
    });
  });
});
