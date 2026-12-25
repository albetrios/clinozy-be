import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { processNotificationJob } from '@/domains/notify/sub-domains/notification/workers/notification.worker.js';
import { mail_outbox } from '@/infrastructure/mail/mail-outbox.schema.js';
import { createTestNotification } from '@/tests/factories/notification.factory.js';
import { createTestOrganization } from '@/tests/factories/organization.factory.js';
import { createTestUser } from '@/tests/factories/user.factory.js';
import { getOperatorDatabase } from '@/tests/helpers/operator-database.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';

vi.mock('@/infrastructure/mail/mail.service.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isMailConfigured: () => true,
}));

/**
 * The notification worker's read joins `auth.users` (FORCE RLS: a row only its own person may read)
 * from an organization's scope. The lanes that bypass row-level security find the address whatever
 * the scope is; `pnpm test:rls-role` runs this file as the application role, where a scope without
 * the recipient answers `skipped: not_found` and the email is never sent.
 */
describe('Notification worker — reads the recipient under row-level security', () => {
  beforeEach(async () => {
    await cleanupDatabase();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  async function createNotice(options: { withOrganization: boolean }) {
    const recipient = await createTestUser({ email: `recipient-${randomUUID()}@test.com` });
    const organization = await createTestOrganization({ ownerUserId: recipient.id });
    const notification = await createTestNotification({
      userId: recipient.id,
      ...(options.withOrganization ? { organizationId: organization.id } : {}),
      type: 'membership.invite_accepted',
      data: { channels: ['in_app', 'email'], locale: 'en' },
    });
    return { recipient, organization, notification };
  }

  async function listOutboxRecipients(): Promise<string[]> {
    const rows = await getOperatorDatabase()
      .select({ to_addresses: mail_outbox.to_addresses })
      .from(mail_outbox);
    return rows.flatMap((row) => row.to_addresses as string | string[]);
  }

  it("sends the email of an organization's notification to its recipient", async () => {
    const { recipient, organization, notification } = await createNotice({
      withOrganization: true,
    });

    const result = await processNotificationJob({
      jobData: {
        notificationPublicId: notification.public_id,
        organizationPublicId: organization.public_id,
        userPublicId: recipient.public_id,
      },
    });

    expect(result).toEqual({
      outcome: 'dispatched',
      channels: ['in_app:persisted', expect.stringMatching(/^email:/)],
    });
    expect(await listOutboxRecipients()).toEqual([recipient.email]);
  });

  it('sends the email of a notification without an organization to its recipient', async () => {
    const { recipient, notification } = await createNotice({ withOrganization: false });

    const result = await processNotificationJob({
      jobData: {
        notificationPublicId: notification.public_id,
        organizationPublicId: null,
        userPublicId: recipient.public_id,
      },
    });

    expect(result).toMatchObject({ outcome: 'dispatched' });
    expect(await listOutboxRecipients()).toEqual([recipient.email]);
  });
});
