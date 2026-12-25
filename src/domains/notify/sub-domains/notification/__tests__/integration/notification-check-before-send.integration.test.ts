import { and, eq, like } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAndDispatchNotification,
  type DispatchNotificationInput,
} from '@/domains/notify/sub-domains/notification/notification-dispatch.service.js';
import { notifications } from '@/domains/notify/sub-domains/notification/notification.schema.js';
import { organization_notification_policies } from '@/domains/tenancy/sub-domains/organization/organization-notification-policy/organization-notification-policy.schema.js';
import { user_notification_preferences } from '@/domains/user/sub-domains/user-notification-preferences/user-notification-preferences.schema.js';
import {
  PRINCIPAL_SCOPE,
  withAppDatabaseContext,
} from '@/infrastructure/database/contexts/database-context.js';
import { mail_outbox } from '@/infrastructure/mail/mail-outbox.schema.js';
import { generatePublicId } from '@/shared/utils/identity/public-id.util.js';
import { createTestOrganization } from '@/tests/factories/organization.factory.js';
import { createTestUser } from '@/tests/factories/user.factory.js';
import { getOperatorDatabase } from '@/tests/helpers/operator-database.js';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';

vi.mock('@/infrastructure/mail/mail.service.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isMailConfigured: () => true,
}));

const NOTIFICATION_TYPE = 'membership.invite_accepted';
const ONE_HOUR_MS = 60 * 60 * 1000;

/**
 * The check before each send, against Postgres: the recipients' choices are read through the
 * SECURITY DEFINER reader from the organization's own RLS context, the organization's rules decide
 * in order — a live mute, `is_mandatory`, the person's choice, `default_enabled` — and an email
 * without an inbox row lands in the mail outbox once. `pnpm test:rls-role` runs this as the
 * application role, where a plain read of the choices would find none.
 */
describe('Notification dispatch — the check before send', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    // The app wires the dispatch singleton (notify container), as in the API.
    ({ app } = await createTestApp());
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanupDatabase();
  });

  async function setup() {
    const owner = await createTestUser();
    const member = await createTestUser();
    const organization = await createTestOrganization({ ownerUserId: owner.id });
    return { owner, member, organization };
  }

  function dispatchIn(
    organization: { id: number; public_id: string },
    input: Pick<DispatchNotificationInput, 'recipientUserIds'> & Partial<DispatchNotificationInput>,
  ) {
    return withAppDatabaseContext({
      scope: PRINCIPAL_SCOPE.VERIFIED({ organizationPublicId: organization.public_id }),
      callback: () =>
        createAndDispatchNotification({
          input: {
            organization_id: organization.id,
            type: NOTIFICATION_TYPE,
            title: 'Invitation accepted',
            message: 'Dana accepted.',
            channels: ['in_app', 'email'],
            locale: 'en',
            dedupe_key: 'inv_check',
            ...input,
          },
        }),
    });
  }

  async function choose(options: { userId: number; channel: string; isEnabled: boolean }) {
    await getOperatorDatabase().insert(user_notification_preferences).values({
      user_id: options.userId,
      notification_type: NOTIFICATION_TYPE,
      channel: options.channel,
      is_enabled: options.isEnabled,
    });
  }

  async function addRule(
    organizationId: number,
    overrides: Partial<typeof organization_notification_policies.$inferInsert>,
  ) {
    await getOperatorDatabase()
      .insert(organization_notification_policies)
      .values({
        public_id: generatePublicId('organizationNotificationPolicy'),
        organization_id: organizationId,
        notification_type: NOTIFICATION_TYPE,
        channel: 'EMAIL',
        ...overrides,
      });
  }

  /** The channels of the person's inbox row, or `null` without one. */
  async function inboxChannels(organizationId: number, userId: number) {
    const rows = await getOperatorDatabase()
      .select({ data: notifications.data })
      .from(notifications)
      .where(
        and(eq(notifications.organization_id, organizationId), eq(notifications.user_id, userId)),
      );
    return rows[0] === undefined ? null : (rows[0].data as { channels: string[] }).channels;
  }

  async function outboxRows(userPublicId: string) {
    return getOperatorDatabase()
      .select({ to: mail_outbox.to_addresses })
      .from(mail_outbox)
      .where(like(mail_outbox.dedupe_key, `notification:%:${userPublicId}`));
  }

  it("a person's own off is honoured, and everybody else still gets both channels", async () => {
    const { owner, member, organization } = await setup();
    await choose({ userId: member.id, channel: 'EMAIL', isEnabled: false });

    await dispatchIn(organization, { recipientUserIds: [owner.id, member.id] });

    expect(await inboxChannels(organization.id, owner.id)).toEqual(['in_app', 'email']);
    expect(await inboxChannels(organization.id, member.id)).toEqual(['in_app']);
  });

  it('in-app off keeps the email: no inbox row, one outbox email, and a replay adds none', async () => {
    const { member, organization } = await setup();
    await choose({ userId: member.id, channel: 'IN_APP', isEnabled: false });

    const first = await dispatchIn(organization, { recipientUserIds: [member.id] });
    await dispatchIn(organization, { recipientUserIds: [member.id] });

    expect(first.emailOnlyUserPublicIds).toEqual([member.public_id]);
    expect(await inboxChannels(organization.id, member.id)).toBeNull();
    expect(await outboxRows(member.public_id)).toEqual([{ to: [member.email] }]);
  });

  it('an off-by-default rule holds back the email, except for a person who chose it', async () => {
    const { owner, member, organization } = await setup();
    await addRule(organization.id, { default_enabled: false });
    await choose({ userId: member.id, channel: 'EMAIL', isEnabled: true });

    await dispatchIn(organization, { recipientUserIds: [owner.id, member.id] });

    expect(await inboxChannels(organization.id, owner.id)).toEqual(['in_app']);
    expect(await inboxChannels(organization.id, member.id)).toEqual(['in_app', 'email']);
  });

  it('a mandatory rule sends to a person who turned it off', async () => {
    const { member, organization } = await setup();
    await addRule(organization.id, { is_mandatory: true });
    await choose({ userId: member.id, channel: 'EMAIL', isEnabled: false });

    await dispatchIn(organization, { recipientUserIds: [member.id] });

    expect(await inboxChannels(organization.id, member.id)).toEqual(['in_app', 'email']);
  });

  it.each([
    ['a live mute silences even a mandatory rule', ONE_HOUR_MS, ['in_app']],
    ['an expired mute silences nothing', -ONE_HOUR_MS, ['in_app', 'email']],
  ])('%s', async (_label, offsetMs, expected) => {
    const { owner, organization } = await setup();
    await addRule(organization.id, {
      is_mandatory: true,
      muted_until: new Date(Date.now() + offsetMs),
    });

    await dispatchIn(organization, { recipientUserIds: [owner.id] });

    expect(await inboxChannels(organization.id, owner.id)).toEqual(expected);
  });

  it('a deleted rule, and another clinic’s rule, decide nothing', async () => {
    const { owner, organization } = await setup();
    const otherOrganization = await createTestOrganization({ ownerUserId: owner.id });
    await addRule(organization.id, { default_enabled: false, deleted_at: new Date() });
    await addRule(otherOrganization.id, { default_enabled: false });

    await dispatchIn(organization, { recipientUserIds: [owner.id] });

    expect(await inboxChannels(organization.id, owner.id)).toEqual(['in_app', 'email']);
  });

  it('a security alert ignores choices and defaults', async () => {
    const { member, organization } = await setup();
    await getOperatorDatabase().insert(user_notification_preferences).values({
      user_id: member.id,
      notification_type: 'security.alert',
      channel: 'EMAIL',
      is_enabled: false,
    });

    await dispatchIn(organization, { recipientUserIds: [member.id], type: 'security.alert' });

    expect(await inboxChannels(organization.id, member.id)).toEqual(['in_app', 'email']);
  });
});
